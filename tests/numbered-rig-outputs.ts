import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { readPartsManifest, FIGURE_MASK_FILE, PAINTING_IN_RIG_FILE, partsFileReferences } from '@rig-c/parts/src/parts.ts';
import { asArray, isObject } from '../src/check.ts';
import { DRAFT_ID } from '../src/draft-reuse.ts';
import { validateRunRecord } from '../src/run-record.ts';
import { rigPartsApproval } from '../src/structure.ts';
import type { JsonObject } from '../src/templates.ts';
import type { RigEvidence } from './numbered-rig-evidence.ts';

export function copyRigOutputs(dir: string, out: string, project: JsonObject, options: Record<string, string>): string {
  const partsAbs = realpathSync(resolve(dir, options['--parts']!));
  mkdirSync(join(dir, out, 'out'), { recursive: true });
  writeFileSync(join(dir, out, 'out/parts.json'), readFileSync(join(partsAbs, 'parts.json')));
  if (existsSync(join(partsAbs, 'parts'))) {
    cpSync(join(partsAbs, 'parts'), join(dir, out, 'out/parts'), { recursive: true });
  }
  const sourceManifest = readPartsManifest(join(partsAbs, 'parts.json'));
  const extraPartRefs = partsFileReferences(partsAbs).map(r => r.path);
  if (sourceManifest.painting_in_rig && !extraPartRefs.includes(PAINTING_IN_RIG_FILE)) {
    extraPartRefs.push(PAINTING_IN_RIG_FILE);
  }
  for (const relRef of extraPartRefs) {
    const srcRef = join(partsAbs, relRef);
    const dstRef = join(dir, out, 'out', relRef);
    if (existsSync(srcRef) && !existsSync(dstRef)) {
      mkdirSync(dirname(dstRef), { recursive: true });
      cpSync(srcRef, dstRef, { recursive: true });
    }
  }
  cpSync(resolve(dir, options['--rig']!), join(dir, out, 'out/rig'), { recursive: true });
  cpSync(resolve(dir, options['--build']!), join(dir, out, 'out/check/build'), { recursive: true });
  cpSync(resolve(dir, options['--idle']!), join(dir, out, 'idle'), { recursive: true });

  // Optional plate assembly sources from draft if matching.
  const matchingDraft = asArray(project.drafts).filter(isObject).find(d =>
    typeof d.id === 'string' && DRAFT_ID.test(d.id) && isObject(d.parts) && typeof d.parts.path === 'string'
    && d.parts.path.endsWith('/rig') && existsSync(join(dir, d.parts.path))
    && realpathSync(join(dir, d.parts.path)) === partsAbs);
  if (matchingDraft && isObject(matchingDraft.parts)) {
    const assemblyRel = posix.dirname(String(matchingDraft.parts.path));
    const runPath = join(dir, assemblyRel, 'run.json');
    if (existsSync(runPath)) {
      try {
        const runBytes = readFileSync(runPath);
        const { spec, record } = validateRunRecord(runBytes, `${assemblyRel}/run.json`, { allowAssembleInputs: true });
        const manifest = readPartsManifest(join(dir, out, 'out/parts.json'));
        if (spec === 'rig-run/1' && record.command === 'assemble' && manifest.scene?.figure_mask === FIGURE_MASK_FILE) {
          const plateDir = join(dir, out, 'plate-assemble');
          mkdirSync(plateDir, { recursive: true });
          writeFileSync(join(plateDir, 'run.json'), runBytes);
          for (const o of asArray(record.outputs).filter(isObject)) {
            const p = String(o.path);
            const src = join(dir, assemblyRel, p);
            const dst = join(plateDir, p);
            if (existsSync(src)) {
              mkdirSync(dirname(dst), { recursive: true });
              writeFileSync(dst, readFileSync(src));
            }
          }
        }
      } catch { /* optional */ }
    }
  }
  return partsAbs;
}

export function retainRigDepth(
  { dir, evidence, retain }: RigEvidence,
  { out, partsAbs, outputs, configObj, options, depthMapBindings, project, at }: {
    out: string;
    partsAbs: string;
    outputs: { path: string; sha256: string }[];
    configObj: JsonObject;
    options: Record<string, string>;
    depthMapBindings: string[];
    project: JsonObject;
    at: string;
  },
): JsonObject | undefined {
  let depthRecord: JsonObject | undefined;
  const drPath = join(partsAbs, 'depth-report.json');
  const sheetsOutput = outputs.find(f => f.path === `${out}/out/rig/depth_sheets.json`);
  const usesConfigDepth = isObject(configObj.depth) || (isObject(configObj.turn) && Object.values(configObj.turn).some(g =>
    isObject(g) && isObject(g.roles) && Object.values(g.roles).some(r => isObject(r) && typeof r.depth === 'number')));
  if (usesConfigDepth || sheetsOutput || options['--depth-manifest'] || existsSync(drPath) || depthMapBindings.length > 0) {
    const perPart = options['--depth-manifest'] !== undefined || existsSync(drPath) || !isObject(configObj.depth);
    const sheets = sheetsOutput ? { path: sheetsOutput.path, sha256: sheetsOutput.sha256 } : undefined;
    if (perPart) {
      depthRecord = { route: 'per-part' };
      const approval = rigPartsApproval(project, { at });
      const approvedDraft = asArray(project.drafts).filter(isObject).find(d => d.id === approval?.draft_id);
      if (approval && isObject(approvedDraft?.parts) && typeof approvedDraft.parts.path === 'string') {
        const originalParts = resolve(dir, approvedDraft.parts.path, 'parts.json');
        if (existsSync(originalParts)) {
          depthRecord.source_parts = retain(`${evidence}/depth-source-parts.json`, readFileSync(originalParts));
          if (realpathSync(resolve(dir, approvedDraft.parts.path)) === partsAbs && existsSync(drPath)) {
            depthRecord.source_parts_applied = true;
          }
        }
      }
      if (sheets) depthRecord.sheets = sheets;
      if (options['--depth-manifest']) {
        depthRecord.manifest = retain(`${evidence}/depth-manifest.json`, readFileSync(resolve(dir, options['--depth-manifest'])));
      }
      if (existsSync(drPath)) {
        depthRecord.report = retain(`${evidence}/depth-report.json`, readFileSync(drPath));
      }
      if (depthMapBindings.length) {
        depthRecord.map_bindings = depthMapBindings.map((p, idx) => {
          const bBytes = readFileSync(resolve(dir, p));
          const bDoc = JSON.parse(bBytes.toString('utf8')) as JsonObject;
          const retained = retain(`${evidence}/depth-map-bindings/${idx}.json`, bBytes);
          return { ...retained, spec: bDoc.spec!, part: bDoc.part! };
        });
      }
    } else if (sheets) {
      depthRecord = { route: 'per-layer', sheets };
    }
  }
  return depthRecord;
}
