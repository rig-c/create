import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { asArray, isObject, type Finding } from '../src/check.ts';
import { closed, DIRECTION_SPEC, directionHash } from '../src/direction.ts';
import { composeRoot, composeScenePath, DIRECTION_COMPOSE_SPEC, readComposeRun } from '../src/direction-compose.ts';
import { parseFeedbackPair } from '../src/feedback.ts';
import { checkPlateRegistrations } from '../src/plate-receipt.ts';
import { refuse } from '../src/refusal.ts';
import { resolveAgentCitationSpec, validateAgentPlateRegistration } from '../src/scene-authority.ts';
import { plateRegistration, pngDimensions, SCENE_SPEC, SceneError, sceneEntries, scenePath, sceneRig, validateSceneAcceptance } from '../src/scene.ts';
import type { JsonObject } from '../src/templates.ts';
import { readProjectJson, writeProjectJson, walkFiles } from './numbered-io.ts';

/** Seed a retained `scenes[]` entry and `evidence/scene/s<N>.json` file. */
export function seedRetainedScene(args: string[], now = Date.UTC(2026, 10, 7)): { stdout: string; exit: number } {
  try {
    const opts: Record<string, string> = {};
    const positional: string[] = [];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!;
      if (['--rig', '--background', '--foreground', '--background-rect', '--foreground-rect', '--citations-file', '--animation'].includes(arg)) {
        opts[arg] = args[++i]!;
      } else {
        positional.push(arg);
      }
    }
    const dir = resolve(positional[0] ?? process.cwd());
    const { project } = readProjectJson(dir);
    const entries = sceneEntries(project);
    const n = entries.length + 1;
    const binding = sceneRig(dir, project, Number(opts['--rig']!), undefined, opts['--animation']);
    const citations = JSON.parse(readFileSync(join(dir, opts['--citations-file']!), 'utf8')) as JsonObject;
    if (!closed(citations, ['background'], opts['--foreground'] ? ['foreground'] : [])) {
      throw new Error('Invalid citations map in seedRetainedScene');
    }
    const plates: JsonObject[] = [];
    for (const role of ['background', 'foreground'] as const) {
      const p = opts[`--${role}`];
      if (!p) continue;
      const bytes = readFileSync(join(dir, p));
      const size = pngDimensions(bytes, p);
      const identity = { path: p, sha256: directionHash(bytes) };
      const registered = plateRegistration(project, identity);
      if (!registered) refuse('SCENE_PLATE_UNREGISTERED', `${p}: register this plate as an input or a receipted prepared-input chain`);
      let rect = binding.stage;
      const rectOpt = opts[`--${role}-rect`];
      if (rectOpt !== undefined) {
        const [x, y, width, height] = rectOpt.split(',').map(Number);
        rect = { x: x!, y: y!, width: width!, height: height! };
      } else {
        const spec = resolveAgentCitationSpec(dir, project, citations[role]!);
        rect = role === 'foreground' ? spec.foreground!.rect : spec.background.rect;
      }
      plates.push({ role, ...identity, ...size, rect, registered, citation: citations[role]! });
    }
    validateAgentPlateRegistration(dir, project, plates);
    const plateRefusals: Finding[] = [];
    checkPlateRegistrations({ dir, project, refusals: plateRefusals, warnings: [] });
    if (plateRefusals[0]) refuse(plateRefusals[0].code, plateRefusals[0].message);
    const doc: JsonObject = {
      schema: SCENE_SPEC,
      n,
      rig: binding.rig,
      frame: { space: 'rig-world-y-up', stage: binding.stage },
      plates,
      layers: opts['--foreground'] ? ['background', 'rig', 'foreground'] : ['background', 'rig'],
    };
    validateSceneAcceptance(project, binding.rig as JsonObject);
    const docBytes = Buffer.from(`${JSON.stringify(doc, null, 2)}\n`);
    const relPath = scenePath(n);
    mkdirSync(dirname(join(dir, relPath)), { recursive: true });
    writeFileSync(join(dir, relPath), docBytes);
    const entry = { n, path: relPath, sha256: directionHash(docBytes), at: new Date(now).toISOString(), by: 'agent' };
    project.scenes = [...entries, entry];
    writeProjectJson(dir, project);
    return { stdout: `scene: s${n} recorded; stage unchanged`, exit: 0 };
  } catch (error) {
    if (error instanceof SceneError) refuse(error.code, error.message);
    throw error;
  }
}

/** Seed a retained `versions[]` post entry (`direction@1`, `direction@2`, or `direction@3`). */
export function seedRetainedDirectionPost(args: string[], now = Date.UTC(2026, 10, 7)): { stdout: string; exit: number } {
  const positional: string[] = [];
  const opts: Record<string, string> = {};
  const answerValues: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--answers') answerValues.push(args[++i]!);
    else if (['--file', '--rig', '--compose-out', '--compose-scene'].includes(arg)) opts[arg] = args[++i]!;
    else positional.push(arg);
  }
  const n = Number(positional[0]);
  const dir = resolve(positional[1] ?? process.cwd());
  const { project } = readProjectJson(dir);
  const answersFeedback = answerValues.map(v => parseFeedbackPair(v)!);
  let bytes = readFileSync(join(dir, opts['--file']!));
  let doc = JSON.parse(bytes.toString('utf8')) as JsonObject;
  let inventoryRows: JsonObject[] = [];
  if (doc.schema === DIRECTION_COMPOSE_SPEC) {
    const rigN = Number(opts['--rig']!);
    const rigBinding = sceneRig(dir, project, rigN);
    const outRoot = composeRoot(n);
    const srcOut = resolve(dir, opts['--compose-out']!);
    const dstOut = join(dir, outRoot);
    mkdirSync(dirname(dstOut), { recursive: true });
    cpSync(srcOut, dstOut, { recursive: true });
    inventoryRows = walkFiles(dstOut).map(({ path, sha256 }) => ({ path: `${outRoot}/${path}`, sha256 }));
    const sceneSrcBytes = readFileSync(resolve(dir, opts['--compose-scene']!));
    const dstSceneRel = composeScenePath(n);
    mkdirSync(dirname(join(dir, dstSceneRel)), { recursive: true });
    writeFileSync(join(dir, dstSceneRel), sceneSrcBytes);
    const sceneBinding = { path: dstSceneRel, sha256: directionHash(sceneSrcBytes) };
    const findRow = (suffix: string) => {
      const row = inventoryRows.find(r => r.path === `${outRoot}/${suffix}`);
      if (!row) throw new Error(`Missing compose output ${suffix}`);
      return row;
    };
    const runBinding = findRow('compose-run.json');
    const parsedRun = readComposeRun(readFileSync(join(dir, String(runBinding.path))), String(runBinding.path));
    const clipped = parsedRun.characters.find(c => c.placement !== undefined)?.placement?.clipped_bounds;
    doc = {
      ...doc,
      rig: { version: rigN, acceptance: (rigBinding.rig as JsonObject).acceptance! },
      compose: {
        scene: sceneBinding,
        out: outRoot,
        report: findRow('scene.json'),
        check: findRow('check/check.json'),
        run: runBinding,
        ...(clipped ? { clipped_bounds: [...clipped] } : {}),
      },
      model: findRow('check/build/skeleton.model.json'),
    };
    bytes = Buffer.from(`${JSON.stringify(doc, null, 2)}\n`);
  }
  const dirRel = `evidence/direction/v${n}.json`;
  mkdirSync(dirname(join(dir, dirRel)), { recursive: true });
  writeFileSync(join(dir, dirRel), bytes);
  const binding = { path: dirRel, sha256: directionHash(bytes) };
  const citations = (doc.citations ?? {}) as JsonObject;
  const version: JsonObject = {
    n,
    kind: 'post',
    rig_version: Number((doc.rig as JsonObject).version),
    at: new Date(now).toISOString(),
    built_by: 'agent',
    built_with: { create: String(doc.schema ?? DIRECTION_SPEC).slice('rig-create/'.length) },
    changed: doc.schema === DIRECTION_COMPOSE_SPEC ? 'Composed idle direction' : 'Authored camera and timing direction',
    outputs: doc.schema === DIRECTION_COMPOSE_SPEC
      ? [binding, ...inventoryRows, (doc.compose as JsonObject).scene!]
      : [binding],
    evidence: [],
    verdicts: [],
    answers_feedback: answersFeedback,
    review_origin: null,
    provenance: {
      config: binding,
      direction: binding,
      sections: {
        camera: [{ entry: 'camera', ...(isObject(citations.camera) ? citations.camera : {}) }],
        timing: [{ entry: 'timing', ...(isObject(citations.timing) ? citations.timing : {}) }],
      },
    },
  };
  project.versions = [...asArray(project.versions), version];
  writeProjectJson(dir, project);
  return { stdout: `direction: v${n} committed without publishing; stage unchanged`, exit: 0 };
}
