import { expect, test } from 'bun:test';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { asArray, isObject, type CheckReport } from '../src/check.ts';
import { currentShapeFindings, outputSetHash, sha256 } from '../src/current.ts';
import { type OpenDirectionComment } from '../src/feedback.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { type JsonObject } from '../src/templates.ts';
import { fixture as exampleFixture } from './fixtures.ts';
import { at, fixture } from './record-adopt-fixture.ts';

function numberedPostFixture(bounce = false): string {
  const composeFiles: Record<string, string> = {
    'outputs/v4/compose/compose-run.json': '{"spec":"rig-compose-run/1"}',
    'outputs/v4/compose/check/check.json': '{"spec":"rig-parts-check/1","PASS":true}',
    'outputs/v4/compose/check/build/skeleton.model.json': '{"spec":"rigc-compiled/3"}',
    'outputs/v4/compose/check/extremes/actor:body_turn/extremes.json': '{"extremes":[]}',
    'outputs/v4/compose/check/extremes/actor:body_turn/extremes.png': 'synthetic extreme pose',
    'outputs/v4/compose/check/extremes/actor:tilt/extremes.json': '{"extremes":[]}',
  };
  return exampleFixture(project => {
    if (bounce) {
      project.stage = 'direction-review';
      project.signoffs = asArray(project.signoffs).filter(row => isObject(row) && row.stage !== 'direction-review');
      project.advances = asArray(project.advances).filter(row => isObject(row) && row.stage !== 'accepted');
    }
    const post = (project.versions as JsonObject[]).find(version => version.n === 4)!;
    post.outputs = [
      ...(post.outputs as JsonObject[]),
      ...Object.entries(composeFiles).map(([path, body]) => ({
        path, sha256: sha256(body), bytes: Buffer.byteLength(body),
      })),
    ];
  }, 'example-numbered/example-project.json', composeFiles);
}

test('adopts a numbered post with <id>:<pose> output directories and checks with 0 refusals', () => {
  const checkNow = EXAMPLE_ANCHOR + 60 * 60_000;
  const dir = numberedPostFixture();
  const adopted = recordCommand(['direction', dir, '--adopt', '--json'], checkNow);
  expect(adopted.exit).toBe(0);
  expect(adopted.stderr).toBeUndefined();
  const node = JSON.parse(adopted.stdout) as JsonObject;
  expect(node.adopted).toEqual({ version: 4 });
  const paths = (node.files as { path: string }[]).map(file => file.path);
  expect(paths).toContain('outputs/v4/compose/check/extremes/actor:body_turn/extremes.json');
  expect(paths).toContain('outputs/v4/compose/check/extremes/actor:body_turn/extremes.png');
  expect(paths).toContain('outputs/v4/compose/check/extremes/actor:tilt/extremes.json');

  const checked = interviewCommand(['--check', dir, '--json'], checkNow);
  const report = JSON.parse(checked.stdout) as CheckReport;
  expect(report.refusals.map(finding => finding.code)).toEqual([]);
  expect(report.feedback.some(feedback => feedback.open_direction_comment !== undefined)).toBe(false);
  expect(checked.exit).toBe(0);
});

test('adopts a bounced post in place and exposes its open comment through the legacy binding', () => {
  const dir = numberedPostFixture(true);
  const checkNow = EXAMPLE_ANCHOR + 60 * 60_000;
  const file = join(dir, 'project.json');
  const words = 'The beam still starts too early.\nKeep the last sweep.';
  const wordsFile = join(dir, 'owner-words.txt');
  writeFileSync(wordsFile, words);
  seedStoredVerdict(dir, 4, { review: 'direction-review', verdict: 'bounced', by: 'user', at: checkNow,
    verbatim: words, source: 'synthetic chat', on_items: [{ id: 'post_timing', answer_was: 'user' }] });
  const before = readFileSync(file);
  const composeRun = join(dir, 'outputs/v4/compose/compose-run.json');
  renameSync(composeRun, `${composeRun}.kept`);
  expect(() => recordCommand(['direction', dir, '--adopt'], checkNow + 1))
    .toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_SOURCE_INVALID' }));
  expect(readFileSync(file)).toEqual(before);
  renameSync(`${composeRun}.kept`, composeRun);

  const adopted = recordCommand(['direction', dir, '--adopt', '--json'], checkNow + 1);
  expect(adopted.exit).toBe(0);
  expect(adopted.stderr).toContain('WARN [RECORD_ADOPT_DIRECTION_BOUNCED]');
  expect(adopted.stderr).toContain('versions[v4].verdicts[1]');
  const saved = readFileSync(file);
  const project = JSON.parse(saved.toString()) as JsonObject;
  expect(JSON.parse(adopted.stdout)).toMatchObject({ adopted: { version: 4 } });
  // The 1.26.0 writer added only current.direction. The view reads those same bytes.
  expect(project).toEqual({ ...JSON.parse(before.toString()), current: { direction: JSON.parse(adopted.stdout) } });

  const comment: OpenDirectionComment = {
    field: 'current.direction', verdict: 'versions[v4].verdicts[1]', by: 'user',
    at: new Date(checkNow).toISOString(), source: 'synthetic chat', verbatim: words,
    on_items: [{ id: 'post_timing', answer_was: 'user' }],
  };
  const check = interviewCommand(['--check', dir, '--json'], checkNow + 1);
  expect(check.exit).toBe(0);
  const report = JSON.parse(check.stdout) as CheckReport;
  expect(report.refusals).toEqual([]);
  expect(report.feedback.flatMap(feedback => feedback.open_direction_comment ?? [])).toEqual([comment]);
  const next = JSON.parse(nextCommand([dir, '--json'], checkNow + 1).stdout) as NextReport;
  expect(next.open_direction_comments).toEqual([comment]);
  for (const result of [interviewCommand(['--check', dir], checkNow + 1), nextCommand([dir], checkNow + 1)]) {
    expect(result.stdout).toContain('FEEDBACK_OPEN');
    expect(result.stdout).toContain(`Open comment from user: ${JSON.stringify(words)}`);
  }
  expect(readFileSync(file)).toEqual(saved);
});

test.each([
  'outputs/v7/compose\\extremes.json',
  'outputs/v7/compose/\0extremes.json',
  '/outputs/v7/compose/extremes.json',
  'C:/outputs/v7/compose/extremes.json',
  'outputs/v7/compose//extremes.json',
  'outputs/v7/compose/./extremes.json',
  'outputs/v7/compose/../compose/extremes.json',
])('continues refusing non-literal adopted or current paths (%j)', malformedPath => {
  const f = fixture();
  const valid = f.write('outputs/v7/compose/check/extremes/actor:turn/extremes.json', '{}');
  f.project.versions = [f.version, {
    n: 7, kind: 'post', rig_version: 4, at, built_by: f.version.built_by, built_with: f.version.built_with,
    ...(malformedPath.startsWith('outputs/v7/compose/')
      ? { outputs: [{ path: malformedPath, sha256: valid.sha256 }] }
      : { provenance: { direction: { path: malformedPath, sha256: valid.sha256 } }, outputs: [valid] }),
  }];
  f.save();
  const original = f.original();
  if (malformedPath.startsWith('outputs/v7/compose/')) {
    expect(() => f.record('direction')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_SOURCE_INVALID' }));
    expect(f.original()).toEqual(original);
  } else {
    const adopted = f.record('direction');
    expect(adopted.built_from).toEqual([]);
  }
  const files = [{ path: malformedPath, sha256: valid.sha256, bytes: valid.bytes }];
  expect(currentShapeFindings('direction', {
    at, built_by: 'synthetic-builder', built_with: {}, files, files_sha256: outputSetHash(files), built_from: [],
    run: { path: malformedPath, sha256: valid.sha256 }, report: { path: malformedPath, sha256: valid.sha256 },
  }).map(finding => finding.code)).toContain('CURRENT_MALFORMED');
});
