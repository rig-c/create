import { expect, setSystemTime, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, posix } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { currentRigRun, isRunRecordFile, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { closeCreateJob, openCreateJob, openCurrentPublication } from '../src/job-host.ts';
import { inspectCurrentPublication } from '../src/job-publication.ts';
import { committedPartsPublication, jobHash, publicationVersionHash, writePrivateJson } from '../src/job-outbox.ts';
import type { NextReport } from '../src/next.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import { decodeReviewAct, reviewedPartsAct } from '../src/review-act.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { setRigPartsPublicationStamp } from './fixtures.ts';
import { gitEnv, run, tempDir, treeDigest } from './helpers.ts';

const EXAMPLE = join(TEMPLATES_DIR, 'example-current');
const AT = new Date(EXAMPLE_NOW).toISOString();
const EARLY_RIG_AT = '2026-12-04T04:59:59.999Z';
const PUBLISHED_AT = new Date(EXAMPLE_NOW - 120_000).toISOString();
const OBSERVED_AT = new Date(EXAMPLE_NOW - 60_000).toISOString();
const CODE = 'RIG_PARTS_MEMBERSHIP_CHANGED';
const REBUILT = 'RIG_PARTS_MANIFEST_REBUILT';
const REPUBLISHED = 'RIG_PARTS_MEMBERSHIP_REPUBLISHED';
const PARTS_RUN = 'outputs/parts/run.json';
const BUILD_RUN = 'outputs/rig/build-run.json';
const RIG_MANIFEST = 'outputs/rig/parts.json';
const PARTS_STAGE = 'outputs/parts.next';
const RIG_STAGE = 'outputs/rig.next';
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

function invokeAt(dir: string, at: string, ...args: string[]) {
  return Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), at, ...args, dir, '--json'],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
}

function invoke<T>(dir: string, ...args: string[]): T {
  const result = invokeAt(dir, AT, ...args);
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

function recordParts(dir: string, config = ASSEMBLE_CONFIG): void {
  invoke(dir, 'record', 'parts', '--from', PARTS_STAGE, '--config', config);
}

function setPreRenderStage(project: JsonObject, stage: 'rigging' | 'motion'): void {
  const current = project.current as JsonObject;
  project.stage = stage;
  project.advances = (project.advances as JsonObject[]).slice(0, stage === 'rigging' ? 1 : 2);
  delete current.motion;
  delete current.direction;
  const motion = ((project.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'motion')!;
  motion.status = 'pending';
  delete motion.status_history;
  project.signoffs = (project.signoffs as JsonObject[]).slice(0, 1);
  const post = (project.interview as JsonObject).post as JsonObject;
  const composition = (post.items as JsonObject[])[0]!;
  delete composition.guide;
}

function combinedBuildInputs(dir: string) {
  const assemble = read(dir, PARTS_RUN);
  const inputs = assemble.inputs as { role: string; path: string; sha256: string }[];
  // The combined fixtures read the same wrapper leaves as assemble, in receipt order.
  const wrapperReads = (assemble.wrapper_pngs as { role: string; path: string }[]).map(({ role, path }) => {
    const input = inputs.find(row => row.role === role)!;
    const projectPath = posix.join(posix.dirname(BUILD_RUN), posix.dirname(input.path), path);
    return { role, path, projectPath, sha256: sha256(readFileSync(join(dir, projectPath))) };
  });
  return {
    inputs,
    wrapper_pngs: wrapperReads.map(({ role, path, sha256 }) => ({ role, path, sha256 })),
    bindings: wrapperReads.map(({ projectPath, sha256 }) => ({ path: projectPath, sha256 })),
  };
}

function seed(builtNames = [...BASE_NAMES, ...ADDED], spec = 'rig-run/3', produced = manifest(builtNames), stage: 'rigging' | 'motion' = 'motion'): string {
  const dir = tempDir('rig-parts-membership-');
  cpSync(EXAMPLE, dir, { recursive: true });
  const project = read(dir, 'project.json');
  setPreRenderStage(project, stage);
  const current = project.current as JsonObject;
  const originalRig = current.rig as JsonObject;
  delete originalRig.parts_publication_required;
  delete current.rig;
  write(dir, 'project.json', project);
  stageParts(dir, BASE_NAMES);
  recordParts(dir);

  const { parts_input: _partsInput, outputs: _outputs, ...split } = read(dir, 'outputs/rig/run.json');
  rmSync(join(dir, 'outputs/rig/run.json'));
  mkdirSync(join(dir, 'outputs/rig/rig'));
  cpSync(join(dir, 'outputs/rig/rig.json'), join(dir, 'outputs/rig/rig/rig.json'));
  const rigDigest = sha256(readFileSync(join(dir, 'outputs/rig/rig/rig.json')));
  const digest = write(dir, RIG_MANIFEST, produced);
  const { bindings, ...inputReceipt } = spec === 'rig-run/3' ? combinedBuildInputs(dir) : { bindings: [] };
  const run = write(dir, BUILD_RUN, {
    ...split, spec, command: 'build', ...inputReceipt,
    outputs: [{ path: 'parts.json', sha256: digest }, { path: 'rig/rig.json', sha256: rigDigest }],
    argv: ['build', '--config', '../../specs/rig/config.json', '--source', '../../inputs/painting.png',
      '--full', '../../derived/layers', '--out', '.'],
  });
  const nextProject = read(dir, 'project.json');
  const files = treeFiles(dir, 'outputs/rig');
  (nextProject.current as JsonObject).rig = {
    ...originalRig, at: EARLY_RIG_AT, files, files_sha256: outputSetHash(files.filter(file => !isRunRecordFile(file.path))),
    built_from: [
      ...bindings,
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
  expect(membership(next)[0]?.message).toContain('Changed pixels: unavailable because the bound part image inventories cannot be compared.');
  // No Parts publication exists, so the remedy is the agent's alone: no publication and no owner relay.
  expect(membership(checked)[0]?.message).toContain('No Parts publication exists, so the agent repairs this without owner words');
  expect(membership(checked)[0]?.message).not.toContain('--parts-publication');
  expect(next.moves.some(move => move.field === 'signoffs.parts-review.parts_publication')).toBe(false);
  expect(next.moves.some(move => move.command?.includes('--current parts') || move.command?.includes('--parts-publication'))).toBe(false);
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain("rig-parts rig --config '<rig-config.json>'");
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain('--parts outputs/parts/rig --out outputs/rig.next');
  const parts = next.moves.find(move => move.field === 'current.parts');
  expect(parts?.command).toBeNull();
  expect(parts?.act).toContain('No Parts publication exists, so no owner words are needed.');
  expect(parts?.act).toContain('record it with rig-create record parts using the assemble config');
  expect(parts?.act).not.toContain('--current parts');
  expect(parts?.act).not.toContain('relay');
  // The fixture registers replacement Parts after the retained rig, so motion must wait for the rig rebuild.
  expect(next.moves.some(move => move.field === 'current.motion')).toBe(false);
});

test('with no Parts publication a 23 → 28 rig refuses advance and next prints only the agent repair, which clears it', () => {
  // Create 3.0.0 shape: the rig carries no parts_publication_required stamp, and no Parts publication exists.
  const dir = seed(undefined, undefined, undefined, 'rigging');
  const projectPath = join(dir, 'project.json');
  expect(Object.hasOwn((read(dir, 'project.json').current as JsonObject).rig as JsonObject, 'parts_publication_required')).toBe(false);
  const before = readFileSync(projectPath);
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  expect(readFileSync(projectPath)).toEqual(before);

  stageParts(dir, [...BASE_NAMES, ...ADDED]);
  const next = invoke<NextReport>(dir, 'next');
  expect(membership(next)).toHaveLength(1);
  expect(next.moves.some(move => move.field === 'signoffs.parts-review.parts_publication')).toBe(false);
  expect(next.moves.some(move => move.command?.includes('--current parts') || move.command?.includes('--parts-publication'))).toBe(false);
  expect(next.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);
  const repair = next.moves.find(move => move.field === 'current.parts');
  expect(repair?.command).toBe(`rig-create record parts ${dir} --from ${PARTS_STAGE} --config ${ASSEMBLE_CONFIG}`);
  expect(repair?.act).not.toContain('relay');

  // Follow the printed command as written; no owner act is recorded.
  const signoffs = read(dir, 'project.json').signoffs;
  const [, ...argv] = repair!.command!.split(' ');
  const followed = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), AT, ...argv],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(followed.exitCode, followed.stderr.toString()).toBe(0);
  expect(read(dir, 'project.json').signoffs).toEqual(signoffs);
  expect(membership(invoke<{ warnings: Finding[] }>(dir, 'interview', '--check'))).toEqual([]);
  expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  const advanced = invokeAt(dir, AT, 'advance', 'motion');
  expect(advanced.exitCode, advanced.stderr.toString()).toBe(0);
});

test('a clone without the job folder keeps the owner-saw remedy when a signoff names a Parts publication', () => {
  const dir = seed();
  expect(existsSync(join(dir, '.rig-create-review'))).toBe(false);
  const project = read(dir, 'project.json');
  // The owner's relayed words on a Parts publication are kept in project.json; the private job folder is not cloned.
  const signoff = (project.signoffs as JsonObject[]).find(row => row.stage === 'parts-review')!;
  signoff.parts_publication = { job_id: 'synthetic-parts-review', publication_id: 'part-display-1', source_sha256: sha256('part-display-1'),
    observed_at: OBSERVED_AT };
  write(dir, 'project.json', project);
  const result = invokeAt(dir, AT, 'next');
  const next = JSON.parse(result.stdout.toString()) as NextReport;
  const [finding] = membership(next);
  expect(finding?.message).not.toContain('No Parts publication exists');
  expect(finding?.message).toContain('rig-create signoff parts-review --parts-publication');
  expect(next.moves.map(move => move.field)).toContain('signoffs.parts-review.parts_publication');
  expect(next.moves.find(move => move.field === 'current.parts')?.act).not.toContain('No Parts publication exists');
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

function seedSplitReview(display: 'unchanged' | 'manifest' | 'pixels', removedName?: string) {
  const dir = tempDir('rig-parts-split-review-');
  cpSync(EXAMPLE, dir, { recursive: true });
  const project = read(dir, 'project.json');
  setRigPartsPublicationStamp(dir, project, true);
  const path = 'outputs/parts/rig/parts.json';
  const built = sha256(readFileSync(join(dir, path)));
  // A changed PNG can leave the manifest bytes themselves identical.
  const changedPixels = display === 'pixels';
  const shown = display !== 'manifest' && removedName === undefined ? built : sha256('synthetic older manifest');
  const boundary = (project.advances as JsonObject[])[0]!.parts_check as JsonObject;
  const reportPath = String(boundary.path);
  const report = read(dir, reportPath);
  (report.inputs as JsonObject[]).find(row => row.path === 'parts.json')!.sha256 = shown;
  const manifest = readPartsManifest(join(dir, path));
  const changedName = manifest.parts[0]!.name;
  const addedName = manifest.parts[1]!.name;
  const changedFile = `parts/${changedName}.png`;
  const images = declaredPartsFiles(manifest).map(image => ({
    ...image, sha256: changedPixels && image.path === changedFile ? sha256('synthetic displayed PNG')
      : sha256(readFileSync(join(dir, dirname(path), image.path))),
  }));
  if (changedPixels) {
    (report.inputs as JsonObject[]).find(row => row.path === changedFile)!.sha256 =
      images.find(image => image.path === changedFile)!.sha256;
  }
  if (removedName !== undefined) {
    const addedFile = `parts/${addedName}.png`;
    const removedFile = `parts/${removedName}.png`;
    const image = images.find(image => image.path === addedFile)!;
    const input = (report.inputs as JsonObject[]).find(row => row.path === addedFile)!;
    image.path = input.path = removedFile;
    const parts = report.parts as { primary: string[] };
    parts.primary = parts.primary.map(name => name === addedName ? removedName : name);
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
  const actSha = jobHash(bytes);
  project.comments = [commentEntry(act, 'user', null)];
  project.review_acts = [{ schema: 'rig-create/review-act@1', jobId, actId: act.actId, kind: 'comments', comment: 0, sha256: actSha, bytes }];
  write(dir, 'project.json', project);
  const displayParts = {
    enumeratorVersion: '2.72.0', manifest: { path, sha256: built },
    images: declaredPartsFiles(manifest).map(image => ({ ...image, sha256: sha256(readFileSync(join(dir, dirname(path), image.path))) })),
  };
  const acknowledge = (id: string, generation: number, versionHash: string | null, clock?: 'published' | 'observed',
    { inventory = displayParts, at }: { inventory?: typeof displayParts; at?: string } = {},
  ): void => {
    const name = jobHash(JSON.stringify([jobId, id]));
    writePrivateJson(join(dir, '.rig-create-review/acknowledged-publications', `${name}.json`), {
      schema: 'rig-create/job-acknowledged@1', jobId, publicationId: id, generation, requestId: id, result, versionHash,
      ...(clock ? { partsDisplay: { sourceHash: sha256(id), parts: inventory, observedAt: at ?? OBSERVED_AT,
        ...(clock === 'published' ? { publishedAt: at ?? PUBLISHED_AT } : { beforePublishAt: at ?? PUBLISHED_AT }) } } : {}),
    });
  };
  return { dir, project, built, shown, changedName, addedName, publicationId, result, acknowledge, displayParts, actSha };
}

function recordRigAt(dir: string, at: string, from = RIG_STAGE) {
  return invokeAt(dir, at, 'record', 'rig', '--from', from, '--config', 'specs/rig/config.json');
}

function expectMembershipRefusal(result: ReturnType<typeof recordRigAt>): void {
  expect(result.exitCode, result.stderr.toString()).toBe(1);
  expect(result.stderr.toString()).toContain(`${CODE}: current.rig:`);
}

function signPartsAt(dir: string, saidAt: string, publicationId?: string, writeAt = AT) {
  return invokeAt(dir, writeAt, 'signoff', 'parts-review', '--by', 'owner', '--relayed-by', 'operator',
    '--owner-chat', 'owner.txt', '--said-at', saidAt, ...(publicationId ? ['--parts-publication', publicationId] : []));
}

function prepareWords(dir: string): void {
  writeFileSync(join(dir, 'owner.txt'), 'I agree with the Parts set in that publication.');
  expect(structureSnapshotCommand([dir]).exit).toBe(0);
}

test.each([false, true])('a checked handoff is not an older Parts display (matching owner act: %s)', withMatchingAct => {
  const { dir, project, displayParts } = seedSplitReview('pixels');
  setPreRenderStage(project, 'rigging');
  delete (project.current as JsonObject).rig;
  project.signoffs = [];
  const handoff = (project.advances as JsonObject[])[0]!;
  handoff.signoff = null;
  handoff.signoffs_before = [];
  if (withMatchingAct) {
    const entry = (project.review_acts as JsonObject[])[0]!;
    const raw = JSON.parse(String(entry.bytes)) as JsonObject;
    (raw.source as JsonObject).parts = displayParts;
    const bytes = JSON.stringify(raw);
    entry.bytes = bytes;
    entry.sha256 = jobHash(bytes);
    project.comments = [commentEntry(decodeReviewAct(bytes, 'comments'), 'user', null)];
  } else {
    delete project.review_acts;
    delete project.comments;
  }
  write(dir, 'project.json', project);
  const reviewed = reviewedPartsAct(project, displayParts.manifest.path);
  expect(reviewed?.source.parts?.images).toEqual(withMatchingAct ? displayParts.images : undefined);
  const reportPath = String((handoff.parts_check as JsonObject).path);
  const retainedReport = readFileSync(join(dir, reportPath));
  cpSync(join(dir, 'outputs/rig'), join(dir, RIG_STAGE), { recursive: true });

  const recorded = recordRigAt(dir, AT);
  expect(recorded.exitCode, recorded.stderr.toString()).toBe(0);
  expect(JSON.parse(recorded.stdout.toString()).at).toBe(AT);
  expect(read(dir, 'project.json').advances).toEqual(project.advances);
  expect(readFileSync(join(dir, reportPath))).toEqual(retainedReport);
  const next = invoke<NextReport>(dir, 'next');
  expect([...next.refusals, ...(next.warnings ?? [])].map(finding => finding.code)).not.toContain(CODE);
  const advanced = invokeAt(dir, AT, 'advance', 'motion');
  expect(advanced.exitCode, advanced.stderr.toString()).toBe(0);
});

function closePartsComment(dir: string, index: string, actSha: string): void {
  const reason = 'Keep the displayed Parts. The comment requested no change.';
  writeFileSync(join(dir, 'owner-comment-reply.txt'), 'Keep the displayed Parts.');
  invoke(dir, 'comment', '--close', index, '--act-sha256', actSha, '--no-change', '--reason', reason,
    '--answers-comment', actSha, '--by', 'owner', '--owner-chat', 'owner-comment-reply.txt', '--said-at', AT, '--relayed-by', 'operator');
}

test.each([[0, false], [1, true]] as const)('split rig review with %i changed part images', (_count, changedPixels) => {
  const { dir, built, shown, changedName, publicationId, result, acknowledge, actSha } = seedSplitReview(changedPixels ? 'pixels' : 'manifest');
  // Keep the owner's receipt for the membership comparison and resolve the separate comment obligation.
  closePartsComment(dir, '0', actSha);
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
    expectMembershipRefusal(recordRigAt(dir, AT, 'outputs/rig'));
  } else {
    expect(next.refusals).toEqual([]);
    expect(check.refusals).toEqual([]);
    expect(check.warnings).toEqual([expect.objectContaining({ code: REBUILT,
      message: expect.stringContaining(`manifest ${shown} and the recorded rig consumed ${built}`) })]);
    expect(next.warnings?.map(finding => finding.code)).toContain(REBUILT);
    expect(next.accepted).toBe(true);
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(original);

  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-2', 2, publicationVersionHash(original, result), 'published');
  if (changedPixels) {
    prepareWords(dir);
    const signed = signPartsAt(dir, PUBLISHED_AT, 'part-display-2');
    expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  }
  const republished = invoke<NextReport>(dir, 'next');
  expect(republished.refusals).toEqual([]);
  expect(republished.warnings?.map(finding => finding.code) ?? []).not.toContain(REBUILT);
  expect((republished.warnings ?? []).filter(finding => finding.code === REPUBLISHED)).toEqual(changedPixels
    ? [expect.objectContaining({ code: REPUBLISHED, path: 'current.rig',
      message: expect.stringContaining(`Added (0): []. Removed (0): []. Changed pixels (1): ${JSON.stringify([changedName])}.`) })]
    : []);
});

test('next lists added, removed and changed Parts through publication and owner relay on a stored rig', () => {
  const removedName = 'retired_part';
  const { dir, addedName, changedName, publicationId, result, acknowledge, displayParts, actSha } = seedSplitReview('pixels', removedName);
  // Keep the owner's receipt for the membership comparison and resolve the separate comment obligation.
  closePartsComment(dir, '0', actSha);
  const projectPath = join(dir, 'project.json');
  const original = readFileSync(projectPath);
  const version = publicationVersionHash(original, result);
  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-same-generation', 1, version, 'published');
  acknowledge('part-display-wrong-version', 2, sha256('wrong current parts output version'), 'published');
  const unmatched = invoke<NextReport>(dir, 'next');
  expect(unmatched.refusals.map(finding => finding.code)).toEqual([CODE]);
  expect((unmatched.warnings ?? []).map(finding => finding.code)).not.toContain(REPUBLISHED);

  acknowledge('part-display-current', 3, version, 'published');
  const awaitingWords = invoke<NextReport>(dir, 'next');
  const steps = awaitingWords.moves.filter(move => move.field === 'current.parts' || move.field === 'signoffs.parts-review.parts_publication');
  expect(steps[0]).toMatchObject({ field: 'current.parts', command: null, act: expect.stringContaining('part-display-current') });
  expect(steps[1]).toMatchObject({ field: 'signoffs.parts-review.parts_publication', command: expect.stringContaining('--parts-publication part-display-current') });
  const pending = [...awaitingWords.refusals, ...(awaitingWords.warnings ?? [])].find(finding => finding.code === CODE);
  expect(pending?.message).toContain(`Added (1): ${JSON.stringify([addedName])}. Removed (1): ${JSON.stringify([removedName])}. Changed pixels (1): ${JSON.stringify([changedName])}.`);
  expect(readFileSync(projectPath)).toEqual(original);
  const project = read(dir, 'project.json');
  const receipts = project.review_acts as JsonObject[];
  const latest = JSON.parse(String(receipts[0]!.bytes)) as JsonObject;
  const source = latest.source as JsonObject;
  latest.publicationId = 'part-display-current';
  latest.actId = 'comment-2';
  latest.at = OBSERVED_AT;
  source.sourceHash = sha256('part-display-current');
  source.parts = displayParts;
  const latestBytes = JSON.stringify(latest);
  const act = decodeReviewAct(latestBytes, 'comments');
  (project.comments as JsonObject[]).push(commentEntry(act, 'user', null));
  receipts.push({ ...receipts[0]!, actId: act.actId, comment: 1, bytes: latestBytes, sha256: jobHash(latestBytes) });
  write(dir, 'project.json', project);
  closePartsComment(dir, '1', jobHash(latestBytes));
  const afterComment = invoke<NextReport>(dir, 'next');
  expect([...afterComment.refusals, ...(afterComment.warnings ?? [])].map(finding => finding.code)).toContain(CODE);
  expect(afterComment.moves.some(move => move.command?.includes('--parts-publication part-display-current'))).toBe(true);
  prepareWords(dir);
  const unsigned = readFileSync(projectPath);
  const beforePublication = new Date(Date.parse(PUBLISHED_AT) - 1).toISOString();
  const early = signPartsAt(dir, beforePublication, 'part-display-current');
  expect(early.exitCode).toBe(1);
  expect(early.stderr.toString()).toContain(`SIGNOFF_PARTS_PUBLICATION_INVALID: signoffs.parts-review.parts_publication: the owner words at ${beforePublication} predate the Review publication at ${PUBLISHED_AT}`);
  expect(readFileSync(projectPath)).toEqual(unsigned);
  const signed = signPartsAt(dir, PUBLISHED_AT, 'part-display-current');
  expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  const signedBytes = readFileSync(projectPath);
  const republished = invoke<NextReport>(dir, 'next');
  expect(republished.refusals).toEqual([]);
  expect(membership(republished)).toEqual([]);
  expect((republished.warnings ?? []).filter(finding => finding.code === REPUBLISHED)).toEqual([{
    code: REPUBLISHED, path: 'current.rig',
    message: 'current.rig: Review acknowledged current.parts publication part-display-current and the owner words are bound to it. '
      + "Compared with the older retained Parts display, the rig's bound Parts images differ. "
      + `Added (1): ${JSON.stringify([addedName])}. Removed (1): ${JSON.stringify([removedName])}. `
      + `Changed pixels (1): ${JSON.stringify([changedName])}.`,
  }]);
  const checked = invoke<{ warnings: Finding[]; refusals: Finding[] }>(dir, 'interview', '--check');
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(finding => finding.code)).not.toContain(REPUBLISHED);
  expect(readFileSync(projectPath)).toEqual(signedBytes);
});

test('record rig and advance require both the publication and the owner relay', () => {
  const { dir, project, publicationId, result, acknowledge } = seedSplitReview('pixels');
  // Keep the Parts handoff without an advance that could consume the candidate rig.
  setPreRenderStage(project, 'rigging');
  const current = project.current as JsonObject;
  const legacyRig = current.rig as JsonObject;
  delete legacyRig.parts_publication_required;
  delete current.rig;
  write(dir, 'project.json', project);
  const root = join(dir, 'outputs/rig');
  const staged = join(dir, RIG_STAGE);
  const projectPath = join(dir, 'project.json');
  const readCheck = () => invoke<{ warnings: Finding[] }>(dir, 'interview', '--check');
  const stage = () => cpSync(root, staged, { recursive: true });

  stage();
  const stagedNext = invoke<NextReport>(dir, 'next');
  expect(stagedNext.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
  expect(membership(stagedNext)).toEqual([expect.objectContaining({ path: RIG_STAGE,
    message: expect.stringContaining('the staged rig consumed') })]);
  expect(stagedNext.moves.some(move => move.command?.startsWith('rig-create advance motion '))).toBe(true);
  rmSync(staged, { recursive: true });
  current.rig = legacyRig;
  write(dir, 'project.json', project);
  expect(membership(readCheck())).toEqual([expect.objectContaining({ code: CODE, path: 'current.rig' })]);
  const retainedNext = invoke<NextReport>(dir, 'next');
  expect(retainedNext.refusals).toEqual([]);
  expect(membership(retainedNext)).toHaveLength(1);
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  expect(retainedNext.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);

  stage();
  writeFileSync(join(root, 'retained.txt'), 'Only in the canonical tree.');
  let original = readFileSync(projectPath);
  const outputsBefore = treeDigest(join(dir, 'outputs'));
  const assertUnchanged = () => {
    expect(readFileSync(projectPath)).toEqual(original);
    expect(treeDigest(join(dir, 'outputs'))).toEqual(outputsBefore);
  };
  expectMembershipRefusal(recordRigAt(dir, AT));
  assertUnchanged();

  const beforePublish = invoke<NextReport>(dir, 'next');
  expect(beforePublish.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
  expect(beforePublish.moves[0]?.command).toContain('--current parts');
  expect(beforePublish.moves[1]?.command).toBeNull();
  prepareWords(dir);
  const noPublication = signPartsAt(dir, PUBLISHED_AT, 'part-display-3');
  expect(noPublication.exitCode).toBe(1);
  expect(noPublication.stderr.toString()).toContain('SIGNOFF_PARTS_PUBLICATION_INVALID');
  assertUnchanged();
  const unbound = signPartsAt(dir, PUBLISHED_AT, undefined, new Date(EXAMPLE_NOW - 1000).toISOString());
  expect(unbound.exitCode, unbound.stderr.toString()).toBe(0);
  original = readFileSync(projectPath);
  expectMembershipRefusal(recordRigAt(dir, AT));
  assertUnchanged();

  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-2', 2, sha256('wrong current parts output version'), 'observed');
  expectMembershipRefusal(recordRigAt(dir, AT));
  assertUnchanged();

  acknowledge('part-display-3', 3, publicationVersionHash(original, result), 'observed');
  expectMembershipRefusal(recordRigAt(dir, AT));
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  const tooEarly = signPartsAt(dir, PUBLISHED_AT, 'part-display-3');
  expect(tooEarly.exitCode).toBe(1);
  expect(tooEarly.stderr.toString()).toContain('SIGNOFF_PARTS_PUBLICATION_INVALID');
  assertUnchanged();

  const signed = signPartsAt(dir, OBSERVED_AT, 'part-display-3');
  expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  expect(JSON.parse(signed.stdout.toString())).toMatchObject({ verbatim: 'I agree with the Parts set in that publication.',
    parts_publication: { job_id: 'synthetic-parts-review', publication_id: 'part-display-3', source_sha256: sha256('part-display-3'), observed_at: OBSERVED_AT } });
  const republished = recordRigAt(dir, AT);
  expect(republished.exitCode, republished.stderr.toString()).toBe(0);
  expect(JSON.parse(republished.stdout.toString())).toMatchObject({ at: AT, parts_publication_required: true });
  expect(membership(readCheck())).toEqual([]);
  expect(read(dir, 'project.json').review_acts).toEqual(project.review_acts);
  rmSync(join(dir, '.rig-create-review/acknowledged-publications'), { recursive: true });
  expect(membership(readCheck())).toEqual([]);
  const advance = invokeAt(dir, AT, 'advance', 'motion');
  expect(advance.exitCode, advance.stderr.toString()).toBe(0);

  const after = read(dir, 'project.json');
  const ownerRelay = (after.signoffs as JsonObject[]).find(row => row.parts_publication !== undefined)!;
  expect(ownerRelay).toBeDefined();
  delete ownerRelay.parts_publication;
  write(dir, 'project.json', after);
  const invalid = invokeAt(dir, AT, 'interview', '--check');
  expect(invalid.exitCode).toBe(1);
  expect(JSON.parse(invalid.stdout.toString()).refusals).toContainEqual(expect.objectContaining({ code: CODE, path: 'current.rig' }));
});

test('next withholds recording the mismatched staging rig and leaves the independent physics repair runnable', () => {
  const { dir, project } = seedSplitReview('pixels');
  setPreRenderStage(project, 'rigging');
  delete (project.current as JsonObject).rig;
  const constraints = ((project.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'constraints')!;
  // A compact constraints row without a recorded rig still needs the physics choice.
  delete constraints.physics_required;
  write(dir, 'project.json', project);
  cpSync(join(dir, 'outputs/rig'), join(dir, RIG_STAGE), { recursive: true });

  const next = invoke<NextReport>(dir, 'next');
  expect(next.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
  expectMembershipRefusal(recordRigAt(dir, AT));
  expect(next.moves.some(move => move.command?.startsWith('rig-create record rig '))).toBe(false);
  expect(next.awaits).not.toContain('current.rig');
  expect(next.moves.filter(move => move.field === 'plan.steps[constraints].physics_required').map(move => move.command))
    .toEqual([
      expect.stringMatching(/^rig-create plan revise constraints .+ --physics-required$/),
      expect.stringMatching(/^rig-create plan revise constraints .+ --no-physics-required$/),
    ]);
});

test.each(['comment', 'served'] as const)('record parts keeps the %s display and record rig refuses a part renamed without pixel changes', evidence => {
  const { dir, project, publicationId, result, acknowledge, displayParts } = seedSplitReview('unchanged');
  setPreRenderStage(project, 'rigging');
  if (evidence === 'served') {
    delete project.comments;
    delete project.review_acts;
  }
  write(dir, 'project.json', project);
  const projectPath = join(dir, 'project.json');
  const partsRoot = 'outputs/parts/rig';
  const manifestPath = `${partsRoot}/parts.json`;
  const oldName = 'lantern';
  const newName = 'renamed_lantern';
  const oldImage = `parts/${oldName}.png`;
  const newImage = `parts/${newName}.png`;
  const imageBytes = readFileSync(join(dir, partsRoot, oldImage));
  const partNames = readPartsManifest(join(dir, manifestPath)).parts.map(part => part.name);
  const display = reviewedPartsAct(project, manifestPath);
  if (evidence === 'comment') {
    expect(display).toMatchObject({ publicationId, authority: { actor: 'human' }, source: { parts: {
      manifest: { path: manifestPath, sha256: sha256(readFileSync(join(dir, manifestPath))) },
      images: expect.arrayContaining([{ role: 'part', path: oldImage, sha256: sha256(imageBytes) }]),
    } } });
  } else {
    expect(display).toBeUndefined();
  }
  acknowledge(publicationId, 1, publicationVersionHash(readFileSync(projectPath), result), evidence === 'served' ? 'published' : undefined);
  const acknowledgmentRoot = join(dir, '.rig-create-review/acknowledged-publications');
  const acknowledgments = treeDigest(acknowledgmentRoot);

  const config = read(dir, ASSEMBLE_CONFIG);
  const plan = (config.assemble as JsonObject).plan as string[][];
  plan.find(row => row[0] === oldName)![0] = newName;
  const renamedConfig = 'specs/rig/assemble-rename.json';
  write(dir, renamedConfig, config);
  const modules = join(import.meta.dir, '../node_modules');
  const produce = (...args: string[]): void => {
    const run = Bun.spawnSync([process.execPath, join(modules, '@rig-c/parts/bin/rig-parts.cjs'), ...args], {
      cwd: dir, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, PATH: `${join(modules, '.bin')}${delimiter}${process.env.PATH ?? ''}`, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
    });
    expect(run.exitCode, run.stderr.toString() + run.stdout.toString()).toBe(0);
  };
  produce('assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers', '--config', renamedConfig, '--out', PARTS_STAGE);
  produce('check-parts', '--parts', `${PARTS_STAGE}/rig`, '--out', `${PARTS_STAGE}/check`);
  recordParts(dir, renamedConfig);

  const recorded = read(dir, 'project.json');
  expect(recorded.review_acts).toEqual(project.review_acts);
  expect(recorded.comments).toEqual(project.comments);
  expect(recorded.signoffs).toEqual(project.signoffs);
  expect(reviewedPartsAct(recorded, manifestPath)).toEqual(display);
  expect(treeDigest(acknowledgmentRoot)).toEqual(acknowledgments);
  const renamed = readPartsManifest(join(dir, manifestPath));
  expect(renamed.parts.map(part => part.name)).toEqual(partNames.map(name => name === oldName ? newName : name));
  expect(readFileSync(join(dir, partsRoot, newImage))).toEqual(imageBytes);
  const beforeRig = invoke<{ warnings: Finding[] }>(dir, 'interview', '--check');
  expect(membership(beforeRig)).toEqual([]);

  // Model a green split producer candidate with the actual recorded Parts digest.
  cpSync(join(dir, 'outputs/rig'), join(dir, RIG_STAGE), { recursive: true });
  const digest = partsReplacementApi().replacementTreeDigest(join(dir, partsRoot));
  for (const path of [`${RIG_STAGE}/run.json`, `${RIG_STAGE}/check/check-run.json`]) {
    const receipt = read(dir, path);
    (receipt.parts_input as JsonObject).sha256 = digest;
    write(dir, path, receipt);
  }
  const before = readFileSync(projectPath);
  const outputs = treeDigest(join(dir, 'outputs'));
  const refused = recordRigAt(dir, AT);
  expectMembershipRefusal(refused);
  expect(refused.stderr.toString()).toContain(evidence === 'comment'
    ? `the owner saw Parts manifest ${display?.source.parts?.manifest.sha256}`
    : `the retained Parts publication ${publicationId} binds Parts manifest ${displayParts.manifest.sha256}`);
  const changes = `Added (1): ["${newName}"]. Removed (1): ["${oldName}"]. Changed pixels (0): [].`;
  const verb = evidence === 'comment' ? 'Reviewed' : 'Published';
  expect(refused.stderr.toString()).toContain(`${verb} ${partNames.length} parts; the rig consumed ${partNames.length}. ${changes}`);
  expect(readFileSync(projectPath)).toEqual(before);
  expect(treeDigest(join(dir, 'outputs'))).toEqual(outputs);
  if (evidence === 'served') {
    const olderReceipt = join(acknowledgmentRoot, jobHash(JSON.stringify(['synthetic-parts-review', publicationId])) + '.json');
    const olderBytes = readFileSync(olderReceipt);
    const renamedPublicationId = 'renamed-parts-display';
    acknowledge(renamedPublicationId, 2, publicationVersionHash(before, result), 'published', {
      at: AT,
      inventory: {
        ...displayParts,
        manifest: { path: manifestPath, sha256: sha256(readFileSync(join(dir, manifestPath))) },
        images: declaredPartsFiles(renamed).map(image => ({
          ...image, sha256: sha256(readFileSync(join(dir, partsRoot, image.path))),
        })),
      },
    });
    expectMembershipRefusal(recordRigAt(dir, AT));
    expect(readFileSync(projectPath)).toEqual(before);
    expect(treeDigest(join(dir, 'outputs'))).toEqual(outputs);
    prepareWords(dir);
    const signed = signPartsAt(dir, AT, renamedPublicationId);
    expect(signed.exitCode, signed.stderr.toString()).toBe(0);
    const cleared = recordRigAt(dir, AT);
    expect(cleared.exitCode, cleared.stderr.toString()).toBe(0);
    const next = invoke<NextReport>(dir, 'next');
    expect(membership(next)).toEqual([]);
    expect(next.warnings).toContainEqual(expect.objectContaining({
      code: REPUBLISHED, message: expect.stringContaining(changes),
    }));
    expect(readFileSync(olderReceipt)).toEqual(olderBytes);
  }
});

test('a combined rig cannot use an approval of different leaves under the same Parts manifest', () => {
  const { dir, project, publicationId, result, acknowledge, changedName } = seedSplitReview('pixels');
  setPreRenderStage(project, 'rigging');
  const root = 'outputs/rig';
  const partsRoot = 'outputs/parts/rig';
  const paths = declaredPartsFiles(readPartsManifest(join(dir, partsRoot, 'parts.json')))
    .filter(row => row.role === 'part' || row.role === 'alternate').map(row => row.path);
  cpSync(join(dir, partsRoot, 'parts'), join(dir, root, 'parts'), { recursive: true });
  cpSync(join(dir, partsRoot, 'parts.json'), join(dir, RIG_MANIFEST));
  mkdirSync(join(dir, root, 'rig'));
  cpSync(join(dir, root, 'rig.json'), join(dir, root, 'rig/rig.json'));
  const changedPath = `parts/${changedName}.png`;
  const recordedImage = sha256(readFileSync(join(dir, partsRoot, changedPath)));
  const differentImage = paths.find(path => sha256(readFileSync(join(dir, partsRoot, path))) !== recordedImage)!;
  cpSync(join(dir, partsRoot, differentImage), join(dir, root, changedPath));
  const { parts_input: _partsInput, outputs: _outputs, ...split } = read(dir, `${root}/run.json`);
  rmSync(join(dir, root, 'run.json'));
  const { bindings, ...inputReceipt } = combinedBuildInputs(dir);
  const run = write(dir, BUILD_RUN, { ...split, spec: 'rig-run/3', command: 'build', ...inputReceipt,
    outputs: ['parts.json', 'rig/rig.json', ...paths].sort().map(path => ({ path, sha256: sha256(readFileSync(join(dir, root, path))) })),
    argv: ['build', '--config', '../../specs/rig/config.json', '--source', '../../inputs/painting.png', '--out', '.'],
  });
  const rig = (project.current as Record<string, JsonObject>).rig!;
  const files = treeFiles(dir, root);
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  rig.run = { path: BUILD_RUN, sha256: run };
  rig.built_from = [...bindings, ...(rig.built_from as JsonObject[]).filter(row => row.path !== 'outputs/parts')];
  rig.rebuild = { recorded: false, note: 'Synthetic combined receipt.' };
  write(dir, 'project.json', project);
  expect(currentRigRun(dir, project)?.record.spec).toBe('rig-run/3');

  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-2', 2, publicationVersionHash(readFileSync(join(dir, 'project.json')), result), 'published');
  prepareWords(dir);
  const signed = signPartsAt(dir, PUBLISHED_AT, 'part-display-2');
  expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  const next = invoke<NextReport>(dir, 'next');
  const mismatch = [...next.refusals, ...(next.warnings ?? [])].find(finding => finding.code === CODE);
  expect(mismatch?.message).toContain(`Changed pixels (1): ${JSON.stringify([changedName])}.`);
  expect(next.warnings?.map(finding => finding.code) ?? []).not.toContain(REPUBLISHED);
  expect(next.moves[0]).toMatchObject({ field: 'current.parts', command: null, act: expect.stringContaining('image hashes match') });
  const before = readFileSync(join(dir, 'project.json'));
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

const FROZEN_CREATE_3 = process.env.CREATE_1513_FROZEN_ROOT
  ?? join(import.meta.dir, 'fixtures/create-3.0.0/accepted');

interface FrozenWalkHooks {
  /** Runs on the restored frozen project, before the new Parts publication. */
  readonly beforePublication?: (dir: string, at: string) => void;
  /** Runs after the owner relay and the rig re-record. */
  readonly afterRecord?: (dir: string, at: string) => void;
}

/** Publish the replacement Parts in a new job, relay the owner's words and re-record the rig on a frozen 3.0.0 snapshot. */
async function walkLegacyPartsDrift(frozen: string, stamped: boolean, hooks: FrozenWalkHooks = {}): Promise<void> {
    const root = realpathSync(tempDir('rig-parts-legacy-'));
    const dir = join(root, 'project');
    cpSync(frozen, dir, { recursive: true });
    const project = read(dir, 'project.json');
    const current = project.current as Record<string, JsonObject>;
    expect(current.rig!.parts_publication_required).toBeUndefined();
    if (stamped) current.rig!.parts_publication_required = true;

    // Isolate the publication-only path. The frozen owner act still supplies
    // the exact earlier inventory to verify the reconstructed publication commit.
    const partsAct = decodeReviewAct(String((project.review_acts as JsonObject[])[0]!.bytes), 'comments');
    delete project.comments;
    delete project.review_acts;
    delete project.comment_closures;
    const gitEnvironment = gitEnv();
    const git = (...args: string[]) => {
      const result = run(['git', ...args], dir, gitEnvironment);
      expect(result.code, result.stderr || result.stdout).toBe(0);
    };
    git('init', '-q');
    git('config', 'user.name', 'Synthetic Parts owner');
    git('config', 'user.email', 'parts@example.invalid');
    git('config', 'commit.gpgsign', 'false');

    const partsRoot = join(dir, 'outputs/parts');
    const frozenParts = join(root, 'retained-parts');
    renameSync(partsRoot, frozenParts);
    cpSync(join(EXAMPLE, 'outputs/parts'), partsRoot, { recursive: true });
    const older = read(EXAMPLE, 'project.json');
    const olderParts = (older.current as Record<string, JsonObject>).parts!;
    const record = write(dir, 'project.json', { ...project, current: { ...current, parts: olderParts } });
    const inspection = inspectCurrentPublication(dir, read(dir, 'project.json'), 'parts', record);
    expect(inspection.parts?.manifest).toEqual(partsAct.source.parts?.manifest);
    expect(inspection.parts?.images).toEqual(expect.arrayContaining(partsAct.source.parts!.images));
    const result = { path: 'review-live.json', selector: { kind: 'current', output: 'parts', record } } as const;
    writeFileSync(join(dir, result.path), inspection.manifestBytes);
    git('add', '--', 'project.json', result.path, 'outputs/parts', '.gitignore');
    git('commit', '-qm', `publish: current parts ${record.slice(0, 12)}`);
    const legacy = {
      schema: 'rig-create/job-acknowledged@1' as const, jobId: 'legacy-parts-job',
      publicationId: 'older-parts', generation: 99, requestId: 'old-request', result,
      versionHash: publicationVersionHash(readFileSync(join(dir, 'project.json')), result)!,
    };
    const ackPath = join(dir, '.rig-create-review/acknowledged-publications',
      `${jobHash(JSON.stringify([legacy.jobId, legacy.publicationId]))}.json`);
    writePrivateJson(ackPath, legacy);
    const oldBytes = readFileSync(ackPath);
    expect(committedPartsPublication(dir, legacy, inspection.parts!.manifest.path)?.inventory.images.length)
      .toBe(partsAct.source.parts!.images.length);

    rmSync(partsRoot, { recursive: true });
    renameSync(frozenParts, partsRoot);
    write(dir, 'project.json', project);
    git('add', '--', 'project.json', 'outputs/parts', 'inputs', 'specs', 'evidence', 'package.json');
    git('commit', '-qm', 'Restore the frozen project with the replacement Parts');

    const publishedAt = '2026-12-04T21:00:00Z';
    const signAt = '2026-12-04T21:00:01Z';
    hooks.beforePublication?.(dir, publishedAt);
    const readFinding = (at: string) => {
      const checked = invokeAt(dir, at, 'interview', '--check');
      return JSON.parse(checked.stdout.toString()) as { warnings: Finding[]; refusals: Finding[] };
    };
    const before = readFinding(publishedAt);
    const severity = stamped ? 'refusals' : 'warnings';
    expect(before[severity]).toContainEqual(expect.objectContaining({ code: CODE, path: 'current.rig',
      message: expect.stringContaining('the retained Parts publication older-parts') }));

    setSystemTime(new Date(publishedAt));
    try {
      const host = await openCreateJob(dir, { id: 'synthetic-owner', role: 'owner' }, Date.now());
      try {
        expect(host.session.jobId).not.toBe(legacy.jobId);
        await openCurrentPublication(dir, host, 'parts', Date.now());
        const publicationId = host.session.status().publication!.publicationId;
        await closeCreateJob(dir);
        expect(readFinding(publishedAt)[severity].some(finding => finding.code === CODE)).toBe(true);

        prepareWords(dir);
        const signed = signPartsAt(dir, publishedAt, publicationId, signAt);
        expect(signed.exitCode, signed.stderr.toString()).toBe(0);
        const after = readFinding(signAt);
        expect([...after.refusals, ...after.warnings].filter(finding => finding.code === CODE)).toEqual([]);
      } finally {
        host.stop();
      }
    } finally {
      setSystemTime();
    }
    expect(readFileSync(ackPath)).toEqual(oldBytes);

    const modules = join(import.meta.dir, '../node_modules');
    const produce = (...args: string[]) => {
      const result = run([process.execPath, join(modules, '@rig-c/parts/bin/rig-parts.cjs'), ...args], dir,
        { ...process.env, PATH: `${join(modules, '.bin')}${delimiter}${process.env.PATH ?? ''}`, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH } as Record<string, string>);
      expect(result.code, result.stderr || result.stdout).toBe(0);
    };
    const config = 'specs/rig/config.json';
    produce('rig', '--config', config, '--parts', 'outputs/parts/rig', '--out', RIG_STAGE);
    produce('check', '--rig', RIG_STAGE, '--parts', 'outputs/parts/rig', '--source', 'inputs/painting.png',
      '--requirements', 'specs/rig/interview-requirements.json', '--out', `${RIG_STAGE}/check`,
      '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
    const recorded = recordRigAt(dir, signAt);
    expect(recorded.exitCode, recorded.stderr.toString()).toBe(0);
    expect(JSON.parse(recorded.stdout.toString())).toMatchObject({ parts_publication_required: true });
    const final = readFinding(signAt);
    expect([...final.refusals, ...final.warnings].filter(finding => finding.code === CODE)).toEqual([]);
    hooks.afterRecord?.(dir, signAt);
}

test.skipIf(!existsSync(FROZEN_CREATE_3)).each([false, true])(
  'a new Review job clears legacy Parts publication drift on a frozen Create 3.0.0 rig (stamped: %s)',
  stamped => walkLegacyPartsDrift(FROZEN_CREATE_3, stamped), 30_000,
);

const FROZEN_CREATE_3_MOTION = join(dirname(FROZEN_CREATE_3), 'motion-open');

test.skipIf(!existsSync(FROZEN_CREATE_3))(
  'advance accepted refuses a Parts membership change on a frozen Create 3.0.0 rig and leaves project.json byte-identical',
  () => {
    const at = '2026-12-04T20:05:00Z';
    const dir = join(realpathSync(tempDir('rig-parts-legacy-accepted-')), 'project');
    cpSync(FROZEN_CREATE_3, dir, { recursive: true });
    // Step the frozen accepted project back to direction, one advance short of accepted.
    const project = read(dir, 'project.json');
    expect(((project.current as JsonObject).rig as JsonObject).parts_publication_required).toBeUndefined();
    project.stage = 'direction';
    project.advances = (project.advances as JsonObject[]).filter(move => move.stage !== 'accepted');
    write(dir, 'project.json', project);
    const checked = JSON.parse(invokeAt(dir, at, 'interview', '--check').stdout.toString()) as { refusals: Finding[]; warnings: Finding[] };
    expect(membership(checked)).toEqual([expect.objectContaining({ code: CODE, path: 'current.rig' })]);
    expect(checked.refusals).not.toContainEqual(expect.objectContaining({ code: CODE }));
    const before = readFileSync(join(dir, 'project.json'));
    const refused = invokeAt(dir, at, 'advance', 'accepted');
    expect(refused.exitCode, refused.stderr.toString()).toBe(1);
    expect(refused.stderr.toString()).toContain(`${CODE}: current.rig:`);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  }, 30_000,
);

test.skipIf(!existsSync(FROZEN_CREATE_3_MOTION))(
  'a frozen Create 3.0.0 motion project advances to direction only after the changed Parts are published and relayed',
  () => walkLegacyPartsDrift(FROZEN_CREATE_3_MOTION, false, {
    beforePublication: (dir, at) => {
      const project = readFileSync(join(dir, 'project.json'));
      const refused = invokeAt(dir, at, 'advance', 'direction');
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.toString()).toContain(`${CODE}: current.rig:`);
      expect(refused.stderr.toString()).toContain('Changed pixels (1): ["lantern"]');
      expect(readFileSync(join(dir, 'project.json'))).toEqual(project);
      const next = invoke<NextReport>(dir, 'next');
      expect(next.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
      expect(next.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);
    },
    afterRecord: (dir, at) => {
      const advanced = invokeAt(dir, at, 'advance', 'direction');
      expect(advanced.exitCode, advanced.stderr.toString()).toBe(0);
    },
  }), 30_000,
);
