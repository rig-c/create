import { afterEach, expect, test } from 'bun:test';
import { ok } from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INTERVIEW_VALUE_READERS, VALUE_QUESTIONS } from '../src/stages.ts';
import { testClock } from './clock.ts';
import { REPO } from './step-plans-fixture.ts';

afterEach(() => testClock.reset());

/** Value-reading sites that are not readers of an answer's value: why each is exempt. */
const NOT_VALUE_READERS: Record<string, string> = {
  'check-stage-cursor.ts assemble': 'checks for an assemble plan step when deciding whether Parts work is complete; reads only step id and status',
  'check-planned-outputs.ts motion': 'checks for a rig-phase motion plan row before requiring the recorded render; reads only step id and phase',
  'next-derive-outputs.ts seethrough': 'checks step id, phase and status when deciding whether to offer a Layers binding move',
};
const GUIDE_IDS = ['rig_type', 'reference', 'seethrough', 'assemble', 'turn', 'bones', 'meshes', 'constraints', 'motion', 'camera_depth', 'post_timing', 'post_composition'];
const READ_SITE = /(\.id === |itemFor\(|resolvedValue\(|cited(?:Answer)?Values\(|\[\s*'camera'\s*,)/;
// Exact sites that map a step id or answer identity, without opening its value.
const DERIVED_METADATA_READS: Record<string, string[]> = {
  'check-stage-cursor.ts': [
    "&& !(step.id === 'motion' && derivedStepKind(project, step) === 'motion')",
  ],
  'check.ts': [
    "if (item.kind !== 'waypoint' || item.id === 'turn' || !signed(ctx, approvalStageOfStep('rig', item.id, hasStageOrder(ctx.project)))) continue;",
  ],
  'check-project-waypoints.ts': [
    "const turnInterview = asArray(interview.waypoints).some(w => isObject(w) && w.id === 'turn')",
  ],
  'check-declared-output.ts': [
    "if (kind === 'parts' && steps.some(step => step.id === 'seethrough')) {",
  ],
  'next-output-moves.ts': [
    "const motionWork = currentPath && project.stage === 'motion' && steps.some(step => step.id === 'motion' && step.phase === 'rig');",
  ],
  'check-planned-outputs.ts': [
    "const derivedLayers = outputSteps.find(step => step.id === 'seethrough' && derivedKind(step) === 'parts');",
  ],
  'derived-plan.ts': [
    "rests_on: [row.id === 'composition' ? 'post_composition' : row.id],",
    "if (step.id === 'turn' && step.phase === 'rig') {",
    "return rows.some(row => row.id === 'bones' && derivedStepKind(project, row) === 'rig') ? 'rig' : undefined;",
    "const turnStatus = (step: JsonObject) => step.id === 'turn' && step.phase === 'rig' ? journalStatus(step, 'rigging') : undefined;",
  ],
  'progress-writers.ts': [
    "const remedy = step.id === 'seethrough'",
  ],
  'stage-progress.ts': [
    "if (step.id === 'seethrough') entry.bound_layers_required = true;",
  ],
  'step-plans-check.ts': [
    "&& step === 'rigging' && (item.id === 'meshes' || item.id === 'turn')",
  ],
};

function valueReadSites(file: string, lines: string[]): string[] {
  return lines.flatMap(line => {
    if (!READ_SITE.test(line) || DERIVED_METADATA_READS[file]?.includes(line.trim())) return [];
    return GUIDE_IDS.filter(id => line.includes(`'${id}'`)).map(id => `${file} ${id}`);
  });
}

test('#1373 a metadata exclusion does not hide a new value read of the same question', () => {
  for (const [file, line, question] of [
    ['check.ts', 0, 'turn'],
    ['check-project-waypoints.ts', 0, 'turn'],
    ['check-declared-output.ts', 0, 'seethrough'],
    ['next-output-moves.ts', 0, 'motion'],
    ['derived-plan.ts', 1, 'turn'],
    ['progress-writers.ts', 0, 'seethrough'],
    ['stage-progress.ts', 0, 'seethrough'],
    ['step-plans-check.ts', 0, 'meshes'],
    ['step-plans-check.ts', 0, 'turn'],
  ] as const) {
    const metadata = DERIVED_METADATA_READS[file]?.[line];
    ok(metadata, `Expected the metadata exclusion for ${file} ${question}`);
    expect(valueReadSites(file, [metadata])).toEqual([]);
    expect(valueReadSites(file, [metadata, `const value = resolvedValue(itemFor(ctx, '${question}'));`]))
      .toEqual([`${file} ${question}`]);
  }
});

test('#983 every source site that reads an interview value is listed in INTERVIEW_VALUE_READERS', () => {
  const src = join(REPO, 'src');
  const found = new Set<string>();
  for (const file of readdirSync(src).filter(name => name.endsWith('.ts') && name !== 'stages.ts')) {
    for (const site of valueReadSites(file, readFileSync(join(src, file), 'utf8').split('\n'))) found.add(site);
  }
  const listed = new Set(INTERVIEW_VALUE_READERS.map(reader => `${reader.file} ${reader.question}`));
  expect([...found].filter(site => !listed.has(site) && !(site in NOT_VALUE_READERS)).sort()).toEqual([]);
  expect([...listed].filter(site => !found.has(site)).sort()).toEqual([]);
  expect(VALUE_QUESTIONS).toEqual(['rig_type', 'assemble', 'turn', 'meshes', 'camera_depth', 'post_timing', 'post_composition']);
});

test('#1688 duplicate interview reader pairs cannot disappear into the coverage set', () => {
  const sites = INTERVIEW_VALUE_READERS.map(({ file, question }) => `${file} ${question}`);
  expect(new Set(sites).size).toBe(sites.length);
});

test('#1688 a value read appended to an exempt metadata line stays visible', () => {
  const metadata = DERIVED_METADATA_READS['stage-progress.ts']![0]!;
  expect(valueReadSites('stage-progress.ts', [`${metadata} resolvedValue(itemFor(ctx, 'turn'));`]))
    .toEqual(['stage-progress.ts seethrough', 'stage-progress.ts turn']);
});
