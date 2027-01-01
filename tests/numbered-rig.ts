import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readPartsManifest, FIGURE_MASK_FILE, PAINTING_IN_RIG_FILE, partsFileReferences } from '@rig-c/parts/src/parts.ts';
import { asArray, isObject } from '../src/check.ts';
import { configInputReferences } from '../src/config-inputs.ts';
import { DRAFT_ID } from '../src/draft-reuse.ts';
import { parseFeedbackPair } from '../src/feedback.ts';
import { readOwnerChat } from '../src/owner-chat.ts';
import { decodeReviewAct, draftReviewStillEvidence, isDraftReviewVerdict, retainedActBy, reviewActVerdict } from '../src/review-act.ts';
import { validCarriedRigDraftVerdict } from '../src/rig-draft-verdict.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_FILE, SOURCE_EXPOSURE_ID } from '../src/rig-check-report.ts';
import { FROZEN_RUN_SPECS, validateRunRecord } from '../src/run-record.ts';
import { isScratchBindingPath } from '../src/scratch-bindings.ts';
import { approvedStructureDelta, rigPartsApproval } from '../src/structure.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { lockedPackage, type ToolchainKind } from '../src/toolchain-lock.ts';
import { sha, readProjectJson, writeProjectJson, walkFiles } from './numbered-io.ts';
import { escapePointer, seedPathAdapter } from './numbered-adapter.ts';
import { materializeReviewPackageOnVersion } from './numbered-review.ts';

function setJsonPointer(doc: Json, pointer: string, nextVal: string): void {
  const tokens = pointer.slice(1).split('/').map(t => t.replaceAll('~1', '/').replaceAll('~0', '~'));
  let cur: Json = doc;
  for (let i = 0; i < tokens.length - 1; i++) {
    const k = tokens[i]!;
    cur = Array.isArray(cur) ? cur[Number(k)]! : (cur as JsonObject)[k]!;
  }
  const last = tokens.at(-1)!;
  if (Array.isArray(cur)) cur[Number(last)] = nextVal;
  else (cur as JsonObject)[last] = nextVal;
}

function getJsonPointer(doc: Json, pointer: string): Json | undefined {
  let cur: Json | undefined = doc;
  for (const k of pointer.slice(1).split('/').map(t => t.replaceAll('~1', '/').replaceAll('~0', '~'))) {
    if (!isObject(cur) && !Array.isArray(cur)) return undefined;
    cur = (cur as JsonObject)[k];
  }
  return cur;
}

/** Seed a retained `versions[]` rig entry with `frozen-rig/1` registration and `review_package`. */
export function seedRetainedRigVersion(args: string[], now = Date.UTC(2026, 10, 7)): { stdout: string; exit: number } {
  if (args[0] === 'adapter') {
    const pos: string[] = [];
    const opts: Record<string, string> = {};
    for (let i = 1; i < args.length; i++) {
      const a = args[i]!;
      if (a === '--config' || a === '--out') opts[a] = args[++i]!;
      else pos.push(a);
    }
    const dir = pos[0] ?? process.cwd();
    const rows = seedPathAdapter(dir, opts['--config']!, opts['--out']);
    return { stdout: JSON.stringify(rows, null, 2), exit: 0 };
  }

  const positional: string[] = [];
  const options: Record<string, string> = {};
  const runRecords: string[] = [];
  const depthMapBindings: string[] = [];
  const answerValues: string[] = [];
  const acceptedBars: string[] = [];
  const acceptedLines: string[] = [];
  let acceptExposure = false;
  let carryDraftVerdict = true;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') json = true;
    else if (arg === '--no-draft-verdict') carryDraftVerdict = false;
    else if (arg === '--accept-check-exposure') acceptExposure = true;
    else if (arg === '--run-record') runRecords.push(args[++i]!);
    else if (arg === '--depth-map-binding') depthMapBindings.push(args[++i]!);
    else if (arg === '--answers') answerValues.push(args[++i]!);
    else if (arg === '--accept-check-bar') acceptedBars.push(args[++i]!);
    else if (arg === '--accept-check-line') acceptedLines.push(args[++i]!);
    else if ([
      '--parts', '--rig', '--build', '--idle', '--config', '--path-adapter', '--compile-report',
      '--toolchain-lock', '--at-source', '--at-pointer', '--by', '--citations', '--depth-manifest',
      '--check-report', '--check-accepted-by', '--owner-chat', '--said-at', '--relayed-by',
    ].includes(arg)) {
      options[arg] = args[++i]!;
    } else {
      positional.push(arg);
    }
  }
  const n = Number(positional[0]);
  const dir = realpathSync(resolve(positional[1] ?? process.cwd()));
  const { project } = readProjectJson(dir);
  const answersFeedback = answerValues.map(v => parseFeedbackPair(v)!);
  const regAt = new Date(now).toISOString();
  const checkAccepted = acceptedBars.length > 0 || acceptedLines.length > 0 || acceptExposure
    ? readOwnerChat(
        {
          ...(options['--owner-chat'] !== undefined ? { '--owner-chat': resolve(dir, options['--owner-chat']) } : {}),
          ...(options['--said-at'] !== undefined ? { '--said-at': options['--said-at'] } : {}),
          ...(options['--relayed-by'] !== undefined ? { '--relayed-by': options['--relayed-by'] } : {}),
        },
        options['--check-accepted-by'] ?? '',
        now,
        `versions[v${n}].registration.check_report`,
        true,
      )!
    : undefined;

  const out = `outputs/v${n}`;
  const evidence = `evidence/v${n}/registration`;
  const existingVersions = asArray(project.versions).filter(isObject);
  const prevMax = Math.max(0, ...existingVersions.map(v => typeof v.n === 'number' ? v.n : 0));
  const skipped: JsonObject[] = [];
  for (let k = prevMax + 1; k < n; k++) {
    const dests = [`outputs/v${k}`, `evidence/v${k}/registration`, `derived/review/v${k}`].filter(d => existsSync(join(dir, d)));
    if (dests.length) skipped.push({ n: k, destinations: dests });
  }

  const evidenceFiles: JsonObject[] = [];
  const retain = (targetRel: string, bytes: Buffer, inInventory = true): JsonObject => {
    const full = join(dir, targetRel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes);
    const digest = sha(bytes);
    if (inInventory && !evidenceFiles.some(e => e.path === targetRel)) {
      evidenceFiles.push({ path: targetRel, sha256: digest });
    }
    return { path: targetRel, sha256: digest, bytes: bytes.length };
  };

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

  const lockAbs = resolve(dir, options['--toolchain-lock']!);
  const lockBytes = readFileSync(lockAbs);
  let lockRaw: Json;
  let strictJson = false;
  try { lockRaw = JSON.parse(lockBytes.toString('utf8')) as Json; strictJson = true; }
  catch { lockRaw = Bun.JSONC.parse(lockBytes.toString('utf8')) as Json; }
  const lockKind: ToolchainKind = strictJson && isObject(lockRaw) && lockRaw.lockfileVersion === 3 ? 'npm-lock-v3' : 'bun-lock';
  const builtWith: JsonObject = {
    '@rig-c/parts': String(lockedPackage(lockRaw as JsonObject, lockKind, '@rig-c/parts').version),
    '@rig-c/core': String(lockedPackage(lockRaw as JsonObject, lockKind, '@rig-c/core').version),
  };
  const lockTarget = `${evidence}/${lockKind === 'bun-lock' ? 'bun.lock' : 'package-lock.json'}`;
  const lockBinding = retain(lockTarget, lockBytes);

  const runs: JsonObject[] = [];
  for (let idx = 0; idx < runRecords.length; idx++) {
    const rrAbs = resolve(dir, runRecords[idx]!);
    const rrBytes = readFileSync(rrAbs);
    const { spec } = validateRunRecord(rrBytes, runRecords[idx]!);
    const slug = FROZEN_RUN_SPECS.includes(spec as typeof FROZEN_RUN_SPECS[number])
      ? spec.replace('/', '-')
      : `extra-run-${idx + 1}`;
    const binding = retain(`${evidence}/${slug}.json`, rrBytes);
    runs.push({ spec, source: binding });
  }

  const compileBytes = readFileSync(resolve(dir, options['--compile-report']!));
  const compileBinding = retain(`${evidence}/compile-report.json`, compileBytes);

  const atBytes = readFileSync(resolve(dir, options['--at-source']!));
  const atDoc = JSON.parse(atBytes.toString('utf8')) as Json;
  const at = String(getJsonPointer(atDoc, options['--at-pointer']!));
  const atBinding = retain(`${evidence}/at-source.json`, atBytes);

  const configAbs = resolve(dir, options['--config']!);
  const configDir = dirname(realpathSync(configAbs));
  const configBytes = readFileSync(configAbs);
  const configObj = JSON.parse(configBytes.toString('utf8')) as JsonObject;
  const adapterInputBytes = readFileSync(resolve(dir, options['--path-adapter']!));
  const callerAdapter = JSON.parse(adapterInputBytes.toString('utf8')) as JsonObject[];
  const effectiveAdapter: JsonObject[] = callerAdapter.map(r => structuredClone(r));
  const portable = structuredClone(configObj);
  const configInputSources = new Map<string, string>();
  const isValidTarget = (p: string): boolean =>
    p.length > 0 && !isAbsolute(p) && !p.startsWith('/') && !p.split('/').some(seg => seg === '' || seg === '.' || seg === '..');
  const copySourceIntoEvidence = (srcAbs: string, relTarget: string, lexicalAbs = srcAbs) => {
    const stat = lstatSync(srcAbs);
    if (stat.isDirectory()) {
      for (const f of walkFiles(srcAbs)) {
        const fileAbs = join(srcAbs, f.path);
        const target = `${evidence}/${relTarget}/${f.path}`;
        retain(target, readFileSync(fileAbs));
        configInputSources.set(target, join(lexicalAbs, f.path));
      }
    } else {
      const target = `${evidence}/${relTarget}`;
      retain(target, readFileSync(srcAbs));
      configInputSources.set(target, lexicalAbs);
    }
  };

  interface SeedAssetRef {
    pointer: string;
    dotPath: string;
    value: string;
    autoRelocate: boolean;
    set?: (next: string) => void;
  }
  const collectRefs = (cfg: JsonObject): SeedAssetRef[] => {
    const map = new Map<string, SeedAssetRef>();
    const add = (r: SeedAssetRef) => { if (!map.has(r.pointer)) map.set(r.pointer, r); };
    for (const ref of configInputReferences(dir, cfg)) {
      const dotPath = ref.at.replace(/\[(\d+)\]/g, '.$1');
      const pointer = `/${dotPath.split('.').map(escapePointer).join('/')}`;
      add({
        pointer,
        dotPath,
        value: ref.value,
        autoRelocate: isAbsolute(ref.value) || !isValidTarget(ref.value),
        ...(ref.set ? { set: ref.set } : {}),
      });
    }
    const asm = isObject(cfg.assemble) ? cfg.assemble : undefined;
    if (isObject(asm)) {
      if (Array.isArray(asm.take)) {
        asm.take.forEach((entry, i) => {
          if (!isObject(entry)) return;
          if (typeof entry.run_dir === 'string' && entry.run_dir) add({ pointer: `/assemble/take/${i}/run_dir`, dotPath: `assemble.take.${i}.run_dir`, value: entry.run_dir, autoRelocate: true });
          if (typeof entry.st_input === 'string' && entry.st_input) add({ pointer: `/assemble/take/${i}/st_input`, dotPath: `assemble.take.${i}.st_input`, value: entry.st_input, autoRelocate: true });
          if (isObject(entry.reference) && typeof entry.reference.painting === 'string' && entry.reference.painting) {
            add({ pointer: `/assemble/take/${i}/reference/painting`, dotPath: `assemble.take.${i}.reference.painting`, value: entry.reference.painting, autoRelocate: true });
          }
        });
      }
      if (isObject(asm.editor_receipts) && Array.isArray(asm.editor_receipts.receipts)) {
        asm.editor_receipts.receipts.forEach((entry, i) => {
          if (isObject(entry) && typeof entry.file === 'string' && entry.file) {
            add({ pointer: `/assemble/editor_receipts/receipts/${i}/file`, dotPath: `assemble.editor_receipts.receipts.${i}.file`, value: entry.file, autoRelocate: true });
          }
        });
      }
      if (Array.isArray(asm.cuts)) {
        asm.cuts.forEach((entry, i) => {
          if (!isObject(entry)) return;
          if (typeof entry.under === 'string' && entry.under) add({ pointer: `/assemble/cuts/${i}/under`, dotPath: `assemble.cuts.${i}.under`, value: entry.under, autoRelocate: true });
          else if (isObject(entry.under) && typeof entry.under.plate === 'string' && entry.under.plate) add({ pointer: `/assemble/cuts/${i}/under/plate`, dotPath: `assemble.cuts.${i}.under.plate`, value: entry.under.plate, autoRelocate: true });
        });
      }
    }
    if (isObject(cfg.limbs)) {
      for (const [limbName, limb] of Object.entries(cfg.limbs)) {
        if (!isObject(limb) || !Array.isArray(limb.segments)) continue;
        limb.segments.forEach((seg, i) => {
          if (isObject(seg) && typeof seg.cap === 'string' && seg.cap) {
            add({ pointer: `/limbs/${escapePointer(limbName)}/segments/${i}/cap`, dotPath: `limbs.${limbName}.segments.${i}.cap`, value: seg.cap, autoRelocate: true });
          }
        });
      }
    }
    if (isObject(cfg.depth)) {
      for (const run of ['full', 'head'] as const) {
        const block = cfg.depth[run];
        if (!isObject(block)) continue;
        if (isObject(block.atlas) && typeof block.atlas.image === 'string' && block.atlas.image) {
          add({ pointer: `/depth/${run}/atlas/image`, dotPath: `depth.${run}.atlas.image`, value: block.atlas.image, autoRelocate: true });
        }
        if (isObject(block.layers)) {
          for (const [layer, spec] of Object.entries(block.layers)) {
            if (isObject(spec) && typeof spec.image === 'string' && spec.image) {
              add({ pointer: `/depth/${run}/layers/${escapePointer(layer)}/image`, dotPath: `depth.${run}.layers.${layer}.image`, value: spec.image, autoRelocate: true });
            }
          }
        }
      }
    }
    const scanAbs = (val: Json, ptr: string, dot: string) => {
      if (typeof val === 'string' && isAbsolute(val)) {
        add({ pointer: ptr, dotPath: dot, value: val, autoRelocate: true });
        return;
      }
      if (Array.isArray(val)) val.forEach((v, idx) => scanAbs(v, `${ptr}/${idx}`, dot ? `${dot}.${idx}` : String(idx)));
      else if (isObject(val)) {
        for (const [k, v] of Object.entries(val)) scanAbs(v, `${ptr}/${escapePointer(k)}`, dot ? `${dot}.${k}` : k);
      }
    };
    scanAbs(cfg, '', '');
    return [...map.values()];
  };

  const configRefs = collectRefs(configObj);
  const portableRefs = collectRefs(portable);
  let reqSourcePath: string | undefined;
  let portableReqRel: string | undefined;
  for (const ref of configRefs) {
    const legacyRow = isAbsolute(ref.value)
      ? callerAdapter.find(r => typeof r.at === 'string' && r.after === ref.value && `/${r.at.slice(1).split('.').map(escapePointer).join('/')}` === ref.pointer)
      : undefined;
    const pointerRow = callerAdapter.find(r => r.doc === 'config' && r.pointer === ref.pointer);
    const srcAbs = isAbsolute(ref.value) && legacyRow && typeof legacyRow.before === 'string'
      ? resolve(dir, legacyRow.before)
      : resolve(configDir, ref.value);
    let adaptedValue = ref.value;
    if (pointerRow && typeof pointerRow.after === 'string') {
      adaptedValue = pointerRow.after;
    } else if (legacyRow) {
      adaptedValue = `inputs/${ref.dotPath.split('.').join('/')}`;
    } else if (ref.autoRelocate) {
      adaptedValue = `inputs/${ref.dotPath.split('.').join('/')}`;
      effectiveAdapter.push({
        doc: 'config',
        pointer: ref.pointer,
        before: String(getJsonPointer(configObj, ref.pointer)),
        after: adaptedValue,
      });
    }
    if (adaptedValue !== ref.value || pointerRow !== undefined || (!pointerRow && !legacyRow && ref.autoRelocate)) {
      const pRef = portableRefs.find(r => r.pointer === ref.pointer);
      if (pRef?.set) pRef.set(adaptedValue);
      else setJsonPointer(portable, ref.pointer, adaptedValue);
    }
    if (ref.pointer === '/requirements') {
      reqSourcePath = srcAbs;
      portableReqRel = adaptedValue;
    } else if (existsSync(srcAbs)) {
      copySourceIntoEvidence(srcAbs, adaptedValue, resolve(dirname(configAbs), ref.value));
    }
  }

  let requirementsSourceBinding: JsonObject | undefined;
  let requirementsRuntimeBinding: JsonObject | undefined;
  if (typeof configObj.requirements === 'string' && reqSourcePath && portableReqRel) {
    const reqBytes = readFileSync(reqSourcePath);
    const reqObj = JSON.parse(reqBytes.toString('utf8')) as JsonObject;
    const portableReq = structuredClone(reqObj);
    const reqDir = dirname(reqSourcePath);
    const reqParent = dirname(portableReqRel);
    const setup = isObject(reqObj.setup_painting) ? reqObj.setup_painting : {};
    for (const key of ['figure_mask', 'backdrop'] as const) {
      const entry = setup[key];
      if (!isObject(entry) || typeof entry.path !== 'string' || !entry.path.trim()) continue;
      const pointer = `/setup_painting/${key}/path`;
      const row = callerAdapter.find(r => r.doc === 'requirements' && r.pointer === pointer);
      const assetAbs = resolve(reqDir, entry.path);
      const candidateRel = reqParent === '.' ? entry.path : `${reqParent}/${entry.path}`;
      const autoRel = key === 'backdrop' || isAbsolute(entry.path) || !isValidTarget(entry.path) || !isValidTarget(candidateRel);
      let adaptedVal = entry.path;
      if (row && typeof row.after === 'string') {
        adaptedVal = row.after;
      } else if (autoRel) {
        const fieldPath = `setup_painting/${key}/path`;
        adaptedVal = reqParent === '.' ? `inputs/${fieldPath}` : fieldPath;
        effectiveAdapter.push({ doc: 'requirements', pointer, before: entry.path, after: adaptedVal });
      }
      const relInEv = reqParent === '.' ? adaptedVal : `${reqParent}/${adaptedVal}`;
      retain(`${evidence}/${relInEv}`, readFileSync(assetAbs));
      if (adaptedVal !== entry.path) setJsonPointer(portableReq, pointer, adaptedVal);
    }
    const usesPointerFormat = effectiveAdapter.some(r => r.pointer !== undefined);
    if (usesPointerFormat) {
      const reqSourceRel = relative(dir, reqSourcePath).split(sep).join('/');
      requirementsSourceBinding = {
        ...retain(`${evidence}/requirements-source.json`, reqBytes),
        ...(!reqSourceRel.startsWith('..') && !isScratchBindingPath(reqSourceRel) ? { source_path: reqSourceRel } : {}),
      };
      const runtimeReqBytes = isDeepStrictEqual(reqObj, portableReq)
        ? reqBytes
        : Buffer.from(`${JSON.stringify(portableReq, null, 2)}\n`);
      requirementsRuntimeBinding = retain(`${evidence}/${portableReqRel}`, runtimeReqBytes);
    } else {
      retain(`${evidence}/${portableReqRel}`, reqBytes);
    }
    configInputSources.set(`${evidence}/${portableReqRel}`, reqSourcePath);
  }

  const usesPointerFormat = effectiveAdapter.some(r => r.pointer !== undefined);
  const serializedAdapterBytes = isDeepStrictEqual(callerAdapter, effectiveAdapter)
    ? adapterInputBytes
    : Buffer.from(`${JSON.stringify(effectiveAdapter, null, 2)}\n`);
  const configSourceRel = relative(dir, realpathSync(configAbs)).split(sep).join('/');
  const configSourceBinding: JsonObject = {
    ...retain(`${evidence}/config-source.json`, configBytes),
    ...(!configSourceRel.startsWith('..') && !isScratchBindingPath(configSourceRel) ? { source_path: configSourceRel } : {}),
  };
  const adapterBinding: JsonObject = {
    ...retain(`${evidence}/path-adapter.json`, serializedAdapterBytes),
    ...(usesPointerFormat ? { format: 'json-pointer/1' } : {}),
  };
  const runtimeConfigBytes = isDeepStrictEqual(configObj, portable)
    ? configBytes
    : Buffer.from(`${JSON.stringify(portable, null, 2)}\n`);
  const configBinding = retain(`${evidence}/config.json`, runtimeConfigBytes);

  let sections: JsonObject = {};
  let citationsBinding: JsonObject | undefined;
  if (options['--citations']) {
    const citBytes = readFileSync(resolve(dir, options['--citations']));
    sections = JSON.parse(citBytes.toString('utf8')) as JsonObject;
    citationsBinding = retain(`${evidence}/citations.json`, citBytes);
  }

  const outputs = walkFiles(join(dir, out)).map(f => ({ path: `${out}/${f.path}`, sha256: f.sha256, bytes: f.bytes }));
  const idleBinding = outputs.find(f => f.path === `${out}/idle/frames.json`)!;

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

  let checkReportBinding: JsonObject | undefined;
  if (options['--check-report']) {
    const crBytes = readFileSync(resolve(dir, options['--check-report']));
    const target = `${evidence}/${RIG_CHECK_REPORT_FILE}`;
    const retained = retain(target, crBytes, false);
    const parsed = parseRigCheckReport(crBytes);
    const acceptances: JsonObject[] = checkAccepted
      ? [
          ...acceptedBars.map(id => ({ kind: 'bar', id, ...checkAccepted, at: regAt })),
          ...acceptedLines.map(id => ({ kind: 'line', id, ...checkAccepted, at: regAt })),
          ...(acceptExposure ? [{ kind: 'exposure', id: SOURCE_EXPOSURE_ID, ...checkAccepted, at: regAt }] : []),
        ]
      : [];
    checkReportBinding = {
      ...retained,
      spec: parsed.spec ?? null,
      ...(acceptances.length ? { acceptances } : {}),
    };
  }

  const registration: JsonObject = {
    kind: 'frozen-rig/1',
    at: regAt,
    by: options['--by']!,
    ...(skipped.length ? { skipped } : {}),
    toolchain: { kind: lockKind, source: lockBinding },
    ...(runs.length ? { runs } : {}),
    compile: compileBinding,
    config_source: configSourceBinding,
    ...(requirementsSourceBinding ? { requirements_source: requirementsSourceBinding } : {}),
    ...(requirementsRuntimeBinding ? { requirements: requirementsRuntimeBinding } : {}),
    path_adapter: adapterBinding,
    ...(citationsBinding ? { citations: citationsBinding } : {}),
    ...(depthRecord ? { depth: depthRecord } : {}),
    ...(checkReportBinding ? { check_report: checkReportBinding } : {}),
    idle: { path: idleBinding.path, sha256: idleBinding.sha256 },
    files: evidenceFiles.sort((a, b) => String(a.path).localeCompare(String(b.path), 'en')),
    copied: { files: outputs.length, bytes: outputs.reduce((s, o) => s + o.bytes, 0) },
  };

  const version: JsonObject = {
    n,
    kind: 'rig',
    at,
    at_basis: 'not-after',
    at_source: { ...atBinding, pointer: options['--at-pointer']! },
    built_by: options['--by']!,
    built_with: builtWith,
    changed: `Frozen producer outputs registered at ${out}`,
    outputs,
    evidence: [],
    verdicts: [],
    answers_feedback: answersFeedback,
    review_origin: null,
    provenance: { config: configBinding, sections },
    registration,
  };
  const delta = approvedStructureDelta(dir, project, version, configObj);
  if (delta.length) (version.provenance as JsonObject).structure_delta = delta;

  const manifestDoc = readPartsManifest(join(dir, out, 'out/parts.json'));
  const partRefs = partsFileReferences(join(dir, out, 'out')).map(r => r.path);
  if (manifestDoc.painting_in_rig && !partRefs.includes(PAINTING_IN_RIG_FILE)) {
    partRefs.push(PAINTING_IN_RIG_FILE);
  }
  materializeReviewPackageOnVersion(dir, n, version, String(configBinding.path), `${out}/out`, partRefs);

  if (carryDraftVerdict) {
    const carried = findCarriedDraftVerdict(dir, project, version, configAbs, configInputSources, now);
    if (carried) {
      version.verdicts = [carried.verdict];
      if (carried.evidence) version.evidence = [carried.evidence];
    }
  }

  project.versions = [...asArray(project.versions), version];
  writeProjectJson(dir, project);
  return {
    stdout: json
      ? JSON.stringify(version, null, 2)
      : `seeded-rig-version: v${n}; ${String((version.review_package as JsonObject).open)}`,
    exit: 0,
  };
}

function findCarriedDraftVerdict(
  root: string,
  project: JsonObject,
  version: JsonObject,
  configAbs: string,
  copiedInputs: ReadonlyMap<string, string>,
  now: number,
): { verdict: JsonObject; evidence?: JsonObject } | undefined {
  const bySource = [...copiedInputs].map(([target, source]) => ({ target, relativePath: relative(dirname(configAbs), source) }));
  for (const receipt of [...asArray(project.review_acts)].reverse().filter(isObject)) {
    if (receipt.kind !== 'review-verdict' || typeof receipt.bytes !== 'string' || typeof receipt.draft_id !== 'string') continue;
    let act;
    try { act = decodeReviewAct(receipt.bytes); } catch { continue; }
    if (!isDraftReviewVerdict(act) || Date.parse(act.at) > now || act.value.verdict !== 'approved') continue;
    const draft = asArray(project.drafts).filter(isObject).find(d => d.id === receipt.draft_id);
    if (!draft || !isObject(draft.config)) continue;
    const configured = asArray(draft.config_inputs).filter(isObject);
    const draftConfigDir = dirname(resolve(root, String(draft.config.path)));
    const relIn = (p: unknown) => relative(draftConfigDir, resolve(root, String(p)));
    const mapped = configured.map(inp => bySource.find(r => r.relativePath === relIn(inp.path))?.target);
    if (mapped.some(m => m === undefined)) continue;
    const inputs = mapped as string[];
    const by = retainedActBy(act, isObject(receipt.verdict) ? receipt.verdict.by : undefined);
    const verdict: JsonObject = {
      ...reviewActVerdict(act, by),
      source: `carried from draft review act ${act.jobId}/${act.actId}`,
      carried_from_draft: { draft_id: act.source.selector.id, job_id: act.jobId, act_id: act.actId, config_inputs: inputs },
    };
    const still = receipt.evidence !== undefined ? draftReviewStillEvidence(act) : undefined;
    const candidateVersion: JsonObject = { ...version, verdicts: [verdict], ...(still ? { evidence: [still] } : {}) };
    if (!validCarriedRigDraftVerdict(root, project, candidateVersion, verdict)) continue;
    return { verdict, ...(still ? { evidence: still } : {}) };
  }
}
