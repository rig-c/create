import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { isRunRecordFile, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { jobHash, publicationVersionHash, writePrivateJson } from '../src/job-outbox.ts';
import type { NextReport } from '../src/next.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

const EXAMPLE = join(TEMPLATES_DIR, 'example-current');
const AT = new Date(EXAMPLE_NOW).toISOString();
const CODE = 'RIG_PARTS_MEMBERSHIP_CHANGED';
const REBUILT = 'RIG_PARTS_MANIFEST_REBUILT';
const PARTS_RUN = 'outputs/parts/run.json';
const BUILD_RUN = 'outputs/rig/build-run.json';
const RIG_MANIFEST = 'outputs/rig/parts.json';
const PARTS_STAGE = 'outputs/parts.next';
const ASSEMBLE_CONFIG = 'specs/rig/assemble.json';
const BASE_NAMES = Array.from({ length: 23 }, (_, index) => `part_${index + 1}`);
const ADDED = ['cut_b', 'cut_a', 'cut_d', 'cut_c', 'cut_e'];

function read(dir: string, path: string): JsonObject {
  return JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
}

function write(dir: string, path: string, value: JsonObject): string {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  const bytes = JSON.stringify(value);
  writeFileSync(join(dir, path), bytes);
  return sha256(bytes);
}

function invoke<T>(dir: string, ...args: string[]): T {
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), AT, ...args, dir, '--json'],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const json = JSON.parse(result.stdout.toString()) as T & { refusals?: Finding[] };
  expect(result.exitCode, result.stderr.toString() + JSON.stringify(json.refusals)).toBe(0);
  return json;
}

function membership(report: { warnings?: Finding[] }): Finding[] {
  return (report.warnings ?? []).filter(finding => finding.code === CODE);
}

function manifest(names: string[]): JsonObject {
  const source = read(EXAMPLE, 'outputs/parts/rig/parts.json');
  const sample = (source.parts as JsonObject[])[0]!;
  return { rig_size: source.rig_size!, scale_rig_per_source: 1, ghost_px: {},
    parts: names.map(name => ({ ...sample, name })) };
}

function stageParts(dir: string, names: string[]): void {
  const digest = write(dir, `${PARTS_STAGE}/rig/parts.json`, manifest(names));
  write(dir, `${PARTS_STAGE}/run.json`, {
    ...read(EXAMPLE, PARTS_RUN), outputs: [{ path: 'rig/parts.json', sha256: digest }],
  });
  write(dir, `${PARTS_STAGE}/check/parts-check.json`, {
    spec: 'rig-parts-parts-check/1', stage: 'parts',
    inputs: [{ path: 'parts.json', status: 'read', sha256: digest }],
    parts: { primary: names, alternates: [] }, refusals: [], reported: [], holes: [], exit_code: 0,
  });
}

function recordParts(dir: string): void {
  invoke(dir, 'record', 'parts', '--from', PARTS_STAGE, '--config', ASSEMBLE_CONFIG);
}

function seed(builtNames = [...BASE_NAMES, ...ADDED], spec = 'rig-run/3', produced = manifest(builtNames)): string {
  const dir = tempDir('rig-parts-membership-');
  cpSync(EXAMPLE, dir, { recursive: true });
  const project = read(dir, 'project.json');
  const current = project.current as JsonObject;
  const originalRig = current.rig as JsonObject;
  // Keep the historical advance and its report in this synthetic motion-stage project.
  project.stage = 'motion';
  project.advances = (project.advances as JsonObject[]).slice(0, 2);
  project.current = { parts: current.parts! };
  // This scenario has reached motion but has not rendered it yet.
  const motion = ((project.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'motion')!;
  motion.status = 'pending';
  delete motion.status_history;
  project.signoffs = (project.signoffs as JsonObject[]).slice(0, 1);
  const post = (project.interview as JsonObject).post as JsonObject;
  const composition = (post.items as JsonObject[])[0]!;
  delete composition.guide;
  write(dir, 'project.json', project);
  stageParts(dir, BASE_NAMES);
  recordParts(dir);

  const { parts_input: _partsInput, outputs: _outputs, ...split } = read(dir, 'outputs/rig/run.json');
  rmSync(join(dir, 'outputs/rig/run.json'));
  mkdirSync(join(dir, 'outputs/rig/rig'));
  cpSync(join(dir, 'outputs/rig/rig.json'), join(dir, 'outputs/rig/rig/rig.json'));
  const rigDigest = sha256(readFileSync(join(dir, 'outputs/rig/rig/rig.json')));
  const digest = write(dir, RIG_MANIFEST, produced);
  const assemble = read(dir, PARTS_RUN);
  const inputs = assemble.inputs as { role: string; path: string; sha256: string }[];
  // The combined fixture reads the same wrapper leaves as assemble, in receipt order.
  const wrapperReads = spec === 'rig-run/3'
    ? (assemble.wrapper_pngs as { role: string; path: string }[]).map(({ role, path }) => {
        const input = inputs.find(row => row.role === role)!;
        const projectPath = posix.join(posix.dirname(BUILD_RUN), posix.dirname(input.path), path);
        return { role, path, projectPath, sha256: sha256(readFileSync(join(dir, projectPath))) };
      })
    : [];
  const run = write(dir, BUILD_RUN, {
    ...split, spec, command: 'build',
    ...(spec === 'rig-run/3' ? { inputs, wrapper_pngs: wrapperReads.map(({ role, path, sha256 }) => ({ role, path, sha256 })) } : {}),
    outputs: [{ path: 'parts.json', sha256: digest }, { path: 'rig/rig.json', sha256: rigDigest }],
    argv: ['build', '--config', '../../specs/rig/config.json', '--source', '../../inputs/painting.png',
      '--full', '../../derived/layers', '--out', '.'],
  });
  const nextProject = read(dir, 'project.json');
  const files = treeFiles(dir, 'outputs/rig');
  (nextProject.current as JsonObject).rig = {
    ...originalRig, files, files_sha256: outputSetHash(files.filter(file => !isRunRecordFile(file.path))),
    built_from: [
      ...wrapperReads.map(({ projectPath, sha256 }) => ({ path: projectPath, sha256 })),
      ...(originalRig.built_from as JsonObject[]).filter(row => row.path !== 'outputs/parts'),
    ],
    run: { path: BUILD_RUN, sha256: run }, rebuild: { recorded: false, note: 'Synthetic combined receipt.' },
  };
  write(dir, 'project.json', nextProject);
  return dir;
}

test('both CLI readers warn once on 23 → 28 and next offers usable state-dependent remedies', () => {
  const dir = seed();
  const checked = invoke<{ refusals: Finding[]; warnings: Finding[] }>(dir, 'interview', '--check');
  const next = invoke<NextReport>(dir, 'next');
  expect(checked.refusals).toEqual([]);
  expect(membership(checked)).toEqual([{ code: CODE, path: 'current.rig', message: expect.stringContaining(
    '23 parts and the combined rig build declares 28 parts. Added (5): ["cut_a","cut_b","cut_c","cut_d","cut_e"]. Removed (0): [].',
  ) }]);
  expect(membership(next)).toEqual(membership(checked));
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain("rig-parts rig --config '<rig-config.json>'");
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain('--parts outputs/parts/rig --out outputs/rig.next');
  const parts = next.moves.find(move => move.field === 'current.parts');
  expect(parts?.command).toBeNull();
  expect(parts?.act).toContain(" --current parts --reviewer '<reviewer>' --role owner");
  // The fixture registers replacement Parts after the retained rig, so motion must wait for the rig rebuild.
  expect(next.moves.some(move => move.field === 'current.motion')).toBe(false);
});

test('equal membership with different bytes is silent, and same-count substitutions identify removals', () => {
  expect(membership(invoke<NextReport>(seed([...BASE_NAMES].reverse()), 'next'))).toEqual([]);
  const changed = membership(invoke<NextReport>(seed([...BASE_NAMES.slice(1), 'replacement']), 'next'));
  expect(changed).toHaveLength(1);
  expect(changed[0]?.message).toContain('23 parts and the combined rig build declares 23 parts. Added (1): ["replacement"]. Removed (1): ["part_1"].');
});

test('missing, malformed, changed or unstamped evidence cannot establish membership drift', () => {
  const missing = seed();
  rmSync(join(missing, PARTS_RUN));
  const changed = seed();
  write(changed, RIG_MANIFEST, manifest([...BASE_NAMES.slice(1), ...ADDED]));
  for (const dir of [missing, changed, seed(undefined, 'rig-run/2'), seed(undefined, undefined, { parts: ADDED })]) {
    expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  }
});

test('record parts moves the warning baseline and preserves the historical advance and report', () => {
  const dir = seed();
  const before = read(dir, 'project.json').advances as JsonObject[];
  const report = String((before[0]!.parts_check as JsonObject).path);
  const bytes = readFileSync(join(dir, report));
  stageParts(dir, [...BASE_NAMES, ...ADDED].reverse());
  const next = invoke<NextReport>(dir, 'next');
  expect(membership(next)).toHaveLength(1);
  expect(next.moves.find(move => move.field === 'current.parts')?.command)
    .toBe(`rig-create record parts ${dir} --from ${PARTS_STAGE} --config ${ASSEMBLE_CONFIG}`);
  recordParts(dir);
  expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  expect(membership(invoke<{ warnings: Finding[] }>(dir, 'interview', '--check'))).toEqual([]);
  expect(read(dir, 'project.json').advances).toEqual(before);
  expect(readFileSync(join(dir, report))).toEqual(bytes);
});

test.each([[0, false], [1, true]] as const)('split rig review with %i changed part images', (_count, changedPixels) => {
  const dir = tempDir('rig-parts-split-review-');
  cpSync(EXAMPLE, dir, { recursive: true });
  const project = read(dir, 'project.json');
  const path = 'outputs/parts/rig/parts.json';
  const built = sha256(readFileSync(join(dir, path)));
  // A changed PNG can leave the manifest bytes themselves identical.
  const shown = changedPixels ? built : sha256('synthetic older manifest');
  const boundary = (project.advances as JsonObject[])[0]!.parts_check as JsonObject;
  const reportPath = String(boundary.path);
  const report = read(dir, reportPath);
  (report.inputs as JsonObject[]).find(row => row.path === 'parts.json')!.sha256 = shown;
  const manifest = readPartsManifest(join(dir, path));
  const changedName = manifest.parts[0]!.name;
  const changedFile = `parts/${changedName}.png`;
  const images = declaredPartsFiles(manifest).map(image => ({
    ...image, sha256: changedPixels && image.path === changedFile ? sha256('synthetic displayed PNG')
      : sha256(readFileSync(join(dir, dirname(path), image.path))),
  }));
  if (changedPixels) {
    (report.inputs as JsonObject[]).find(row => row.path === changedFile)!.sha256 =
      images.find(image => image.path === changedFile)!.sha256;
  }
  boundary.sha256 = write(dir, reportPath, report);

  const jobId = 'synthetic-parts-review';
  const publicationId = 'part-display-1';
  const projectSha = sha256('synthetic displayed record');
  const result = { path: 'review-live.json', selector: { kind: 'current', output: 'parts', record: projectSha } } as const;
  const bytes = JSON.stringify({
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA, jobId, publicationId, actId: 'comment-1', kind: 'comments',
    at: new Date(Date.parse(String((project.current as Record<string, JsonObject>).parts!.at)) + 1000).toISOString(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'owner', role: 'owner' } },
    source: {
      sourceHash: sha256('synthetic source'), projectHash: projectSha, package: { id: 'create', revision: 'synthetic' },
      selector: result.selector, model: null, direction: null, optionSet: null, plan: null, appliedResult: null,
      parts: { enumeratorVersion: PINNED_PACKAGES['@rig-c/parts'], manifest: { path, sha256: shown }, images },
    },
    value: { comments: [{ text: 'The displayed Parts are ready.' }] },
  });
  const act = decodeReviewAct(bytes, 'comments');
  project.comments = [commentEntry(act, 'user', null)];
  project.review_acts = [{ schema: 'rig-create/review-act@1', jobId, actId: act.actId, kind: 'comments', comment: 0, sha256: jobHash(bytes), bytes }];
  write(dir, 'project.json', project);
  const original = readFileSync(join(dir, 'project.json'));

  const next = invoke<NextReport>(dir, 'next');
  const checked = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), AT, 'interview', '--check', dir, '--json'],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  const check = JSON.parse(checked.stdout.toString()) as { refusals: Finding[]; warnings: Finding[] };
  expect(checked.exitCode).toBe(changedPixels ? 1 : 0);
  if (changedPixels) {
    expect(next.refusals).toEqual([expect.objectContaining({ code: CODE, field: 'current.rig',
      message: expect.stringContaining(`Added (0): []. Removed (0): []. Changed pixels (1): ${JSON.stringify([changedName])}.`) })]);
    expect(check.refusals.map(finding => finding.code)).toEqual([CODE]);
    expect(next.accepted).toBe(false);
  } else {
    expect(next.refusals).toEqual([]);
    expect(check.refusals).toEqual([]);
    expect(check.warnings).toEqual([expect.objectContaining({ code: REBUILT,
      message: expect.stringContaining(`manifest ${shown} and the recorded rig consumed ${built}`) })]);
    expect(next.warnings?.map(finding => finding.code)).toContain(REBUILT);
    expect(next.accepted).toBe(true);
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(original);

  const acknowledge = (id: string, generation: number, versionHash: string | null): void => {
    const name = jobHash(JSON.stringify([jobId, id]));
    writePrivateJson(join(dir, '.rig-create-review/acknowledged-publications', `${name}.json`), {
      schema: 'rig-create/job-acknowledged@1', jobId, publicationId: id, generation, requestId: id, result, versionHash,
    });
  };
  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-2', 2, publicationVersionHash(original, result));
  const republished = invoke<NextReport>(dir, 'next');
  expect(republished.refusals).toEqual([]);
  expect(republished.warnings?.map(finding => finding.code) ?? []).not.toContain(REBUILT);
});
