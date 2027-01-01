import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckReport } from '../src/check.ts';
import { currentHash, currentRigFileBinding, outputRoot, sha256, type CurrentKind } from '../src/current.ts';
import { formatNext, nextProject } from '../src/next.ts';
import { readPartsSections } from '../src/parts-sections.ts';
import type { JsonObject } from '../src/templates.ts';
import { current, PARTS } from './amendment-replay-fixtures.ts';
import { arr, obj } from './fixtures.ts';

export function assertPreservedHistory(before: JsonObject, after: JsonObject) {
  const previousAdvances = arr(before.advances);
  expect(arr(after.advances).slice(0, previousAdvances.length)).toEqual(previousAdvances);
  expect(after.reopens).toEqual(before.reopens);
  expect(after.signoffs).toEqual(before.signoffs!);
  expect(after.interview).toEqual(before.interview!);
  expect(after.versions).toEqual(before.versions);
}

export function expectCleanAccepted(check: CheckReport | undefined) {
  expect(check).toMatchObject({
    ok: true, stage: 'accepted', effective_stage: 'accepted', refusals: [], warnings: [],
  });
}

export function expectReplayPending(dir: string, now: number, kinds: readonly CurrentKind[]) {
  const report = nextProject(dir, now);
  expect(report, formatNext(report)).toMatchObject({ accepted: false, refusals: [] });
  expect(report.warnings).toEqual(expect.arrayContaining(kinds.map(kind =>
    expect.objectContaining({ code: 'OUTPUT_STALE', path: `current.${kind}` }))));
  expect(report.moves.some(move => move.command?.startsWith('rig-create step-status '))).toBe(false);
  return report;
}

export function expectFreshOutputs(dir: string, project: JsonObject, kinds: readonly CurrentKind[], since: number) {
  let previous = since;
  for (const kind of kinds) {
    const node = current(project, kind);
    const at = Date.parse(String(node.at));
    expect(at, `current.${kind}.at`).toBeGreaterThan(previous);
    previous = at;
    expect(currentHash(dir, outputRoot(kind))).toBe(node.files_sha256 as string);
    const { path, sha256: runHash } = obj(node.run);
    expect(sha256(readFileSync(join(dir, String(path))))).toBe(runHash as string);
  }
  if (kinds.includes('rig')) {
    expect(current(project, 'rig').built_from).toContainEqual({ path: PARTS, sha256: current(project, 'parts').files_sha256 });
  }
  if (kinds.includes('motion')) {
    const model = currentRigFileBinding(project, 'check/build/skeleton.model.json');
    if (!model) throw new Error('fresh rig is missing its compiled model binding');
    expect(current(project, 'motion').built_from).toContainEqual({ path: model.path, sha256: model.sha256 });
  }
  if (kinds.includes('direction')) {
    expect(current(project, 'direction').built_from).toContainEqual({
      path: 'outputs/motion', sha256: current(project, 'motion').files_sha256,
    });
  }
}

export function historicalReplayWarnings(dir: string, project: JsonObject, accepted = false) {
  const questionSet = obj(project.interview).question_set;
  expect(questionSet).toBe('rig-create/interview@2 (waypoints read from @rig-c/parts 2.71.0)');
  const warnings = [{ code: 'AGENT_GUIDE_STALE', path: 'AGENTS.md' }];
  const installed = readPartsSections(dir).version;
  if (installed !== '2.71.0') warnings.push({ code: 'QUESTION_SET_STALE', path: 'interview.question_set' });
  return [
    ...warnings,
    { code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' },
    { code: 'PLANNED_RIG_PHYSICS_UNDECLARED', path: 'plan.steps[constraints].physics_required' },
    ...(accepted ? [{ code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' }] : []),
    // The replayed pick was stored by an earlier release without a registration time.
    { code: 'POST_COMPOSITION_PICK_CHRONOLOGY', path: 'interview.post.items[post_composition].guide.choice.registered_at' },
    { code: 'DIRECTION_MOTION_SEAMS_MISSING', path: 'current.direction.motion_seams' },
  ];
}
