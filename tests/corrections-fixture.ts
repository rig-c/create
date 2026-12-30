import { expect } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CORRECTION_LEGACY_VIEW_SINCE, correctionHash } from '../src/corrections.ts';
import { plantHistoricalAdvance } from './fixtures.ts';
import { PARTS_CHECK_ROOT, withPartsCheck } from './parts-check-fixture.ts';
import { partsCheckRecord } from '../src/parts-check.ts';
import { Refusal, formatRefusal } from '../src/refusal.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { LEGACY_STAGE_VALUES } from '../src/stages.ts';
import { stepHash } from '../src/step-hash.ts';
import { locateParts } from '../src/parts-sections.ts';
import type { JsonObject } from '../src/templates.ts';
import { correctionFixture } from './correction-fixture.ts';
import { checkCorrections, correctionCommand, testClock } from './clock.ts';
import { clockedCli } from './helpers.ts';
import { copyWithRunningPins } from './copied-create-pin.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { retainedCorrectionCommand } from './retained-correction-writer.ts';

const requireCore = createRequire(import.meta.url);
const { encodePng } = requireCore('@rig-c/core/plate') as { encodePng: (width: number, height: number, data: Uint8Array) => Buffer };
export const legacyViewSince = Date.parse(CORRECTION_LEGACY_VIEW_SINCE);
export const roots:string[]=[];
export function resetCorrections(): void {
  testClock.reset();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
}
export function fixture(kind:'post'|'rig'|'parts'='post'){const dir=mkdtempSync(join(tmpdir(),'correction-'));roots.push(dir);return{dir,...correctionFixture(dir,kind)};}
export const load=(d:string):JsonObject=>JSON.parse(readFileSync(join(d,'project.json'),'utf8'));
export function check(d:string,p=load(d)){const ctx={dir:d,project:p,refusals:[] as {code:string}[],warnings:[] as {code:string}[]};checkCorrections(ctx as Parameters<typeof checkCorrections>[0]);return ctx;}
export function rejected(d:string,code:string,run:()=>unknown){const before=readFileSync(join(d,'project.json'));let caught='';try{run();}catch(e){if(!(e instanceof Refusal))throw e;caught=e.code;}expect(caught).toBe(code);expect(readFileSync(join(d,'project.json'))).toEqual(before);}
export function recordPartsCorrection(dir: string, args: string[], id = 'fix', extras: string[] = []) {
  return correctionCommand(['record', dir, '--id', id, '--path', 'described', '--stage', 'parts-review',
    '--by', 'reviewer', '--verbatim-file', join(dir, 'words.txt'), ...args, ...extras]);
}

export function closePartsCorrection(dir: string, args: string[], id = 'fix') {
  return correctionCommand(['resolve', id, dir, '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt'), ...args]);
}

export function retainedCorrection(kind: 'post' | 'rig') {
  const dir = mkdtempSync(join(tmpdir(), 'retained-correction-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, 'fixtures/correction-api-path', kind), dir, { recursive: true });
  testClock.set(new Date('2026-11-04T11:00:00Z'));
  const project = load(dir);
  return { dir, project, correction: (project.corrections as JsonObject[])[0]! };
}

export function openCorrection(row: JsonObject): JsonObject {
  const open: JsonObject = { ...row, outcome: null };
  delete open.closure;
  return open;
}

function syntheticPartPngs() {
  const w = 4, h = 4;
  const beforeData = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (y < 2 && x < 2) { beforeData[i] = 200; beforeData[i + 1] = 100; beforeData[i + 2] = 80; beforeData[i + 3] = 255; }
      else if (y < 2) { beforeData[i] = 120; beforeData[i + 1] = 60; beforeData[i + 2] = 40; beforeData[i + 3] = 128; }
    }
  }
  beforeData[12 + 3] = 0;
  const maskData = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) maskData[i * 4 + 3] = 255;
  for (const x of [0, 1, 2]) {
    const i = x * 4;
    maskData[i] = 255; maskData[i + 1] = 255; maskData[i + 2] = 255; maskData[i + 3] = 255;
  }
  const afterData = new Uint8Array(beforeData);
  afterData[0] = 90; afterData[1] = 110; afterData[2] = 140; afterData[3] = 255;
  afterData[4] = 95; afterData[5] = 115; afterData[6] = 145; afterData[7] = 255;
  afterData[8 + 3] = 100; // decreased alpha inside mask is permitted
  const outsideData = new Uint8Array(afterData);
  const outIdx = (1 * w + 0) * 4; // (0,1) is outside the mask
  outsideData[outIdx] = 50;
  const addedAlphaData = new Uint8Array(afterData);
  addedAlphaData[8 + 3] = 200; // (2,0) inside mask had alpha 128 -> 200 (added alpha)
  // Restore both an antialiased fringe and entirely transparent coverage.
  const restoredData = new Uint8Array(addedAlphaData);
  restoredData[12 + 3] = 255; // (3,0), alpha 0 -> 255
  const restoredMask = new Uint8Array(maskData);
  restoredMask[12] = 255;
  const outsideAlphaData = new Uint8Array(addedAlphaData);
  outsideAlphaData[outIdx + 3] = 255; // 255 initially; use two transparent texels instead
  outsideAlphaData[(2 * w) * 4 + 3] = 255;
  outsideAlphaData[(2 * w + 1) * 4 + 3] = 1;
  const wrongBeforeData = new Uint8Array(beforeData);
  wrongBeforeData[0] = 10;
  return {
    before: encodePng(w, h, beforeData),
    mask: encodePng(w, h, maskData),
    after: encodePng(w, h, afterData),
    outside: encodePng(w, h, outsideData),
    addedAlpha: encodePng(w, h, addedAlphaData),
    restored: encodePng(w, h, restoredData),
    restoredMask: encodePng(w, h, restoredMask),
    outsideAlpha: encodePng(w, h, outsideAlphaData),
    wrongBefore: encodePng(w, h, wrongBeforeData),
    wrongSizeMask: encodePng(3, 4, new Uint8Array(3 * 4 * 4)),
  };
}

export function partImageFixture(opts: { modelless?: boolean; legacyOrder?: boolean; edited?: boolean; depth?: boolean } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'part-image-')));
  roots.push(root);
  const dir = join(root, 'project');
  copyWithRunningPins(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), dir);
  const pristine = load(dir);
  if (opts.legacyOrder) {
    const interview = pristine.interview as JsonObject;
    delete interview.order;
    pristine.stage_values = [...LEGACY_STAGE_VALUES];
    for (const raw of interview.waypoints as JsonObject[]) {
      if (raw.guide === null) raw.guide = { not_applicable: true, because: 'synthetic legacy-order fixture' };
    }
    const signoffs = pristine.signoffs as JsonObject[];
    const stepHashes = signoffs[1]!.step_hashes as JsonObject;
    for (const step of (pristine.plan as JsonObject).steps as JsonObject[]) {
      if (step.phase !== 'rig') continue;
      if (step.checkpoint === null) step.checkpoint = { delegated: false, by: 'user', at: signoffs[1]!.at, verbatim: signoffs[1]!.verbatim, value: step.checkpoint_proposed };
      stepHashes[String(step.id)] = stepHash(step);
    }
    delete signoffs[1]!.steps;
    signoffs[0]!.answer_hashes = selectAnswerHashes(dir, pristine, signoffs[0]!)!;
    signoffs[1]!.answer_hashes = selectAnswerHashes(dir, pristine, signoffs[1]!)!;
  }
  const partsRoot = 'derived/drafts/chain/input';
  // The parts-check fixture copies its input tree over the scratch checkpoint before any writer runs.
  withPartsCheck(dir, partsRoot);
  withPartsCheck(dir);
  const stackPath = `${partsRoot}/recomposite_rig.png`;
  const stackHash = correctionHash(readFileSync(join(dir, stackPath)));
  const chain = (pristine.drafts as JsonObject[]).find(draft => draft.id === 'chain')!;
  const stackBinding = (chain.files as JsonObject[]).find(file => file.path === stackPath)!;
  stackBinding.sha256 = stackHash;
  testClock.set(new Date('2026-11-06T01:02:05Z'));
  const move = plantHistoricalAdvance(dir, pristine, 'parts-review', testClock.now());
  // The helper uses the numbered layout. Bind the report to this fixture's actual chain root.
  rmSync(join(dir, PARTS_CHECK_ROOT), { recursive: true });
  const binding = partsCheckRecord(dir, 'evidence/parts-check.json', partsRoot, 'advances[].parts_check');
  if ('refusal' in binding) throw new Refusal(binding.refusal.code, binding.refusal.message);
  move.parts_check = binding.record;
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(pristine, null, 2)}\n`);
  const diffReport = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), 'utf8')) as JsonObject;
  (diffReport.stack as JsonObject).sha256 = stackHash;
  writeFileSync(join(dir, 'evidence/diff-components.json'), `${JSON.stringify(diffReport, null, 2)}\n`);
  const initial = load(dir);
  initial.drafts = [];
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(initial, null, 2)}\n`);
  const pngs = syntheticPartPngs();
  if (opts.edited) {
    // Synthetic report/loader contract, as in edited-part-inputs.test.ts;
    // no producer is run and no create-owned pixel measurements are claimed.
    const parts = locateParts(dir)!;
    const source = join(parts, 'src/config.ts');
    const version = (JSON.parse(readFileSync(join(parts, 'package.json'), 'utf8')) as { version: string }).version;
    mkdirSync(join(dir, 'node_modules/@rig-c/parts/src'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/@rig-c/parts/package.json'), JSON.stringify({ name: '@rig-c/parts', version, type: 'module' }));
    writeFileSync(join(dir, 'node_modules/@rig-c/parts/src/config.ts'), `export * from ${JSON.stringify(source)};
import { configFileReferences as original } from ${JSON.stringify(source)};
export function configFileReferences(config) {
  const refs = original(config).filter(ref => !ref.at.startsWith('assemble.edited_parts.'));
  return config?.assemble?.edited_parts ? [...refs, { at: 'assemble.edited_parts.receipts[0].file', value: 'input/parts/torso.png' }] : refs;
}`);
  }
  mkdirSync(join(dir, 'evidence/repaint'), { recursive: true });
  writeFileSync(join(dir, 'evidence/repaint/after.png'), pngs.after);
  writeFileSync(join(dir, 'evidence/repaint/mask.png'), pngs.mask);
  writeFileSync(join(dir, 'evidence/repaint/outside.png'), pngs.outside);
  writeFileSync(join(dir, 'evidence/repaint/added-alpha.png'), pngs.addedAlpha);
  writeFileSync(join(dir, 'evidence/repaint/restored.png'), pngs.restored);
  writeFileSync(join(dir, 'evidence/repaint/restored-mask.png'), pngs.restoredMask);
  writeFileSync(join(dir, 'evidence/repaint/outside-alpha.png'), pngs.outsideAlpha);
  writeFileSync(join(dir, 'evidence/repaint/wrong-before.png'), pngs.wrongBefore);
  writeFileSync(join(dir, 'evidence/repaint/wrong-size-mask.png'), pngs.wrongSizeMask);
  // A modelless draft is shaped like `parts rig` output: rig, motion, mesh_report, images and run.json, and no check/build compiled model.
  const stageDraft = (id: string, hour: string, topwearBytes: Uint8Array): string[] => {
    const draftRoot = `derived/drafts/${id}`;
    cpSync(join(dir, 'derived/drafts/chain'), join(dir, draftRoot), { recursive: true });
    if (opts.modelless) rmSync(join(dir, draftRoot, 'out/check'), { recursive: true, force: true });
    writeFileSync(join(dir, draftRoot, 'input/parts/torso.png'), topwearBytes);
    if (opts.depth) writeFileSync(join(dir, draftRoot, 'input/parts/torso_depth.png'), topwearBytes);
    if (opts.edited && id !== 'parent') {
      const receipt = { part: 'torso', file: 'torso.png', from_sha256: correctionHash(pngs.before), sha256: correctionHash(topwearBytes), editor: 'synthetic masked edit' };
      const configFile = join(dir, draftRoot, 'config.json');
      const config = JSON.parse(readFileSync(configFile, 'utf8')) as JsonObject;
      (config.assemble as JsonObject).edited_parts = { dir: 'input/parts', receipts: [receipt] };
      writeFileSync(configFile, JSON.stringify(config));
      const manifestFile = join(dir, draftRoot, 'input/parts.json');
      const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as JsonObject;
      // This hand-authored legacy manifest models a correction without an assembly reading.
      delete manifest.assembly_config;
      const torso = (manifest.parts as JsonObject[]).find(part => part.name === 'torso')!;
      torso.provenance = { ...(torso.provenance as JsonObject), edited_part: { edit: 'edited_parts[0]', dir: 'input/parts', receipt, changed_px: 1 } };
      writeFileSync(manifestFile, JSON.stringify(manifest));
    }
    testClock.set(new Date(`2026-11-06T${hour}:00:00Z`));
    return [id, dir, '--config', `${draftRoot}/config.json`, '--from', `${draftRoot}/out`, '--parts', `${draftRoot}/input`];
  };
  const writeDraft = (id: string, hour: string, topwearBytes: Uint8Array) => seedRetainedDraft(stageDraft(id, hour, topwearBytes), testClock.now());
  writeDraft('parent', '02', pngs.before);
  return { dir, pngs, writeDraft, stageDraft };
}

export const cli = (dir: string, args: string[]) => {
  const r = Bun.spawnSync([process.execPath, ...clockedCli(), ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  return { exit: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
};

export function retainedCli(args: string[]) {
  try { return { stderr: '', ...retainedCorrectionCommand(args) }; }
  catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { exit: error.exitCode, stdout: '', stderr: formatRefusal(error) };
  }
}
