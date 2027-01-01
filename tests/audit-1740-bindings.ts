import { expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { declaredStepOutputFinding } from '../src/check.ts';
import { collectSteps, type Ctx } from '../src/check-context.ts';
import { collectItems } from '../src/check-interview.ts';
import { checkPlanSteps } from '../src/check-stage-plan.ts';
import { currentShapeFindings } from '../src/current-bindings.ts';
import { currentHash, outputSetHash, sha256, treeFiles } from '../src/current-inventory.ts';
import type { Json, JsonObject } from '../src/templates.ts';

const motionRoot = 'outputs/motion';
const frame = `${motionRoot}/idle@1fps/f0000.png`;
const sourceFrame = join(import.meta.dir, '../templates/example-current', frame);
const validFrames = '{"spec":"rigc-frames/1","sets":[{"animation":"idle","fps":1,"dir":"idle@1fps","written":1}]}';
const invalidUtf8Frames = Buffer.from(validFrames);
invalidUtf8Frames[validFrames.indexOf('"idle"') + 1] = 0xff;
const missingRender = {
  code: 'PLANNED_MOTION_RENDER_MISSING',
  path: 'plan.steps[motion]',
  remedy: 'Copy the original outputs/ and any missing bound inputs from the source project to the same project-relative paths (node_modules/@rig-c/create/docs/PROJECT.md § Moving an accepted project). If rebuilding, render the rig and run rig-create record motion --from <render-out>.',
  message: 'plan.steps[motion]: the step needs the verified frame inventory bound by current.motion before done. Copy the original outputs/ and any missing bound inputs from the source project to the same project-relative paths (node_modules/@rig-c/create/docs/PROJECT.md § Moving an accepted project). If rebuilding, render the rig and run rig-create record motion --from <render-out>.',
};

function withMotionReport(report: Buffer | string, verify: (dir: string, project: JsonObject, node: JsonObject) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'create-motion-audit-'));
  try {
    mkdirSync(dirname(join(dir, frame)), { recursive: true });
    copyFileSync(sourceFrame, join(dir, frame));
    writeFileSync(join(dir, motionRoot, 'frames.json'), report);
    const files = treeFiles(dir, motionRoot);
    const node: JsonObject = {
      at: '2026-12-01T00:00:00.000Z', built_by: 'agent', built_with: {}, built_from: [],
      files, files_sha256: outputSetHash(files), rebuild: { recorded: false, note: 'The producer run is absent.' },
    };
    verify(dir, { current: { motion: node } }, node);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const motionFinding = (dir: string, project: JsonObject) => declaredStepOutputFinding(dir, project, { id: 'motion', stale: false });

test('#1740 bindings verifies one recorded frame set with escaped and prototype-named own keys', () => {
  const report = validFrames.replace('"written":1', '"writt\\u0065n":1,"__proto__":{},"constructor":{}');
  withMotionReport(report, (dir, project) => expect(motionFinding(dir, project)).toBeUndefined());
});

test.each([
  ['duplicate key', validFrames.replace('"written":1', '"written":2,"written":1')],
  ['escaped duplicate key', validFrames.replace('"written":1', '"written":2,"writt\\u0065n":1')],
  ['invalid UTF-8', invalidUtf8Frames],
  ['non-finite report number', validFrames.replace('"spec"', '"viewport":{"width":1e400},"spec"')],
] as const)('#1740 bindings refuses hash-matched frames with %s', (_label, report) => {
  withMotionReport(report, (dir, project, node) => {
    expect(currentShapeFindings('motion', node, project)).toEqual([]);
    expect(motionFinding(dir, project)).toEqual(missingRender);
  });
});

test.each([
  ['unsafe frame count', validFrames.replace('"written":1', '"written":9007199254740993')],
  ['overflowed frame rate', validFrames.replace('"fps":1', '"fps":1e400')],
  ['invalid JSON', validFrames.slice(0, -1)],
] as const)('#1740 bindings keeps refusing %s', (_label, report) => {
  withMotionReport(report, (dir, project) => expect(motionFinding(dir, project)).toEqual(missingRender));
});

test('#1740 bindings refuses a frame that is missing, corrupt, or replaced with a symlink', () => {
  withMotionReport(validFrames, (dir, project) => {
    const path = join(dir, frame);
    expect(motionFinding(dir, project)).toBeUndefined();
    unlinkSync(path);
    expect(motionFinding(dir, project)).toEqual(missingRender);
    writeFileSync(path, 'changed frame');
    expect(motionFinding(dir, project)).toEqual(missingRender);
    unlinkSync(path);
    const sibling = join(dir, 'original.png');
    copyFileSync(sourceFrame, sibling);
    symlinkSync(sibling, path);
    expect(motionFinding(dir, project)).toEqual(missingRender);
  });
});

const invalidUpstream = {
  code: 'CURRENT_MALFORMED',
  path: 'current.motion.built_from[0]',
  message: 'current.motion.built_from[0]: expected { path, sha256 } with a literal project-relative path and a 64-hex sha256; restore the record written by rig-create record, or record the output again with rig-create record <kind>',
};

test('#1740 bindings refuses an upstream path that UTF-8 would quietly replace', () => {
  withMotionReport(validFrames, (dir, project, node) => {
    const bytes = '{"model":"synthetic"}';
    const dependency = { path: 'inputs/model-\uD800.json', sha256: sha256(bytes) };
    mkdirSync(join(dir, 'inputs'));
    writeFileSync(join(dir, 'inputs/model-\uFFFD.json'), bytes);
    expect(currentHash(dir, dependency.path)).toBe(dependency.sha256);
    expect(currentShapeFindings('motion', { ...node, built_from: [dependency] }, project)).toEqual([invalidUpstream]);
    dependency.path = 'inputs/model-\u{1F642}.json';
    writeFileSync(join(dir, dependency.path), bytes);
    expect(currentShapeFindings('motion', { ...node, built_from: [dependency] }, project)).toEqual([]);
  });
});

test('#1740 bindings keeps refusing NULs and sparse upstream bindings', () => {
  withMotionReport(validFrames, (_dir, project, node) => {
    const dependency = { path: 'inputs/model\0.json', sha256: 'a'.repeat(64) };
    expect(currentShapeFindings('motion', { ...node, built_from: [dependency] }, project)).toEqual([invalidUpstream]);
    const sparse = new Array<Json>(1);
    expect(currentShapeFindings('motion', { ...node, built_from: sparse }, project)).toEqual([invalidUpstream]);
  });
});

function checkDraftOrder(draft: string, first: string | undefined, current?: string, currentPath = true) {
  const answer = { delegated: false, verbatim: 'Use the wide composition.', value: { crop: 'wide' } };
  const project: JsonObject = {
    ...(currentPath ? { current: {} } : {}),
    interview: { post: { items: [{ id: 'framing_choice', guide: { ...answer, ...(current === undefined ? {} : { at: current }) },
      history: first === undefined ? [] : [{ ...answer, at: first }] }] } },
    plan: { steps: [{ id: 'layout', phase: 'post', drafted_at: draft, rests_on: ['framing_choice'] }] },
  };
  const ctx: Ctx = {
    dir: '.', project, refusals: [], warnings: [], signoffs: [], items: collectItems(project, { collection: null }),
    steps: collectSteps(project, []), stage: 'post-interview', effectiveStage: 'post-interview', collection: null,
    predatesPartsReview: null,
  };
  checkPlanSteps(ctx, [], Date.parse('2026-12-01T00:00:00.000Z'), currentPath, false);
  return { refusals: ctx.refusals, warnings: ctx.warnings };
}

function predatesAnswer(draft: string, first: string, historical = true) {
  const path = 'plan.steps[layout]';
  const source = historical ? ' first recorded answer at' : '.at';
  return {
    code: 'PLAN_STEP_PREDATES_ANSWER', path,
    message: `${path}: ${path}.drafted_at at ${draft} precedes interview.post.items[framing_choice].guide${source} ${first}; record the answer, then use plan revise layout`,
  };
}

test('#1740 bindings dates a draft against retained answers when the current answer is undated', () => {
  const draft = '2026-11-24T00:00:00.000Z';
  const first = '2026-11-25T00:00:00.000Z';
  expect(checkDraftOrder(draft, first)).toEqual({ refusals: [predatesAnswer(draft, first)], warnings: [] });
  expect(checkDraftOrder(draft, first, 'invalid date')).toEqual({ refusals: [predatesAnswer(draft, first)], warnings: [] });
  expect(checkDraftOrder(first, first)).toEqual({ refusals: [], warnings: [] });
  expect(checkDraftOrder(draft, undefined)).toEqual({ refusals: [], warnings: [] });
});

test('#1740 bindings preserves dated latest-answer and pre-contract chronology', () => {
  const draft = '2026-11-20T00:00:00.000Z';
  const first = '2026-11-21T00:00:00.000Z';
  const latest = '2026-11-25T00:00:00.000Z';
  expect(checkDraftOrder(draft, first, latest)).toEqual({ refusals: [], warnings: [predatesAnswer(draft, first)] });
  expect(checkDraftOrder(draft, first, latest, false)).toEqual({ refusals: [predatesAnswer(draft, latest, false)], warnings: [] });
});
