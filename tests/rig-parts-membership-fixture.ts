import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { commentEntry } from '../src/comment-record.ts';
import { isRunRecordFile, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { jobHash, writePrivateJson } from '../src/job-outbox.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { structureSnapshotCommand } from '../src/structure-snapshot.ts';
import { TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { setRigPartsPublicationStamp } from './fixtures.ts';
import { tempDir } from './helpers.ts';

export const EXAMPLE = join(TEMPLATES_DIR, 'example-current');
export const AT = new Date(EXAMPLE_NOW).toISOString();
const EARLY_RIG_AT = '2026-12-04T04:59:59.999Z';
export const PUBLISHED_AT = new Date(EXAMPLE_NOW - 120_000).toISOString();
export const OBSERVED_AT = new Date(EXAMPLE_NOW - 60_000).toISOString();
export const CODE = 'RIG_PARTS_MEMBERSHIP_CHANGED';
export const REBUILT = 'RIG_PARTS_MANIFEST_REBUILT';
export const REPUBLISHED = 'RIG_PARTS_MEMBERSHIP_REPUBLISHED';
export const PARTS_RUN = 'outputs/parts/run.json';
export const BUILD_RUN = 'outputs/rig/build-run.json';
export const RIG_MANIFEST = 'outputs/rig/parts.json';
export const PARTS_STAGE = 'outputs/parts.next';
export const RIG_STAGE = 'outputs/rig.next';
export const ASSEMBLE_CONFIG = 'specs/rig/assemble.json';
export const BASE_NAMES = Array.from({ length: 23 }, (_, index) => `part_${index + 1}`);
export const ADDED = ['cut_b', 'cut_a', 'cut_d', 'cut_c', 'cut_e'];

export function read(dir: string, path: string): JsonObject {
  return JSON.parse(readFileSync(join(dir, path), 'utf8')) as JsonObject;
}

export function write(dir: string, path: string, value: JsonObject): string {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  const bytes = JSON.stringify(value);
  writeFileSync(join(dir, path), bytes);
  return sha256(bytes);
}

export function invokeAt(dir: string, at: string, ...args: string[]) {
  return Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), at, ...args, dir, '--json'],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
}

export function invoke<T>(dir: string, ...args: string[]): T {
  const result = invokeAt(dir, AT, ...args);
  const json = JSON.parse(result.stdout.toString()) as T & { refusals?: Finding[] };
  expect(result.exitCode, result.stderr.toString() + JSON.stringify(json.refusals)).toBe(0);
  return json;
}

export function membership(report: { warnings?: Finding[] }): Finding[] {
  return (report.warnings ?? []).filter(finding => finding.code === CODE);
}

export function manifest(names: string[]): JsonObject {
  const source = read(EXAMPLE, 'outputs/parts/rig/parts.json');
  const sample = (source.parts as JsonObject[])[0]!;
  return { rig_size: source.rig_size!, scale_rig_per_source: 1, ghost_px: {},
    parts: names.map(name => ({ ...sample, name })) };
}

export function stageParts(dir: string, names: string[]): void {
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

export function recordParts(dir: string, config = ASSEMBLE_CONFIG): void {
  invoke(dir, 'record', 'parts', '--from', PARTS_STAGE, '--config', config);
}

export function setPreRenderStage(project: JsonObject, stage: 'rigging' | 'motion'): void {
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

export function combinedBuildInputs(dir: string) {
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

export function seed(builtNames = [...BASE_NAMES, ...ADDED], spec = 'rig-run/3', produced = manifest(builtNames), stage: 'rigging' | 'motion' = 'motion'): string {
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

export function seedSplitReview(display: 'unchanged' | 'manifest' | 'pixels', removedName?: string) {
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

export function recordRigAt(dir: string, at: string, from = RIG_STAGE) {
  return invokeAt(dir, at, 'record', 'rig', '--from', from, '--config', 'specs/rig/config.json');
}

export function expectMembershipRefusal(result: ReturnType<typeof recordRigAt>): void {
  expect(result.exitCode, result.stderr.toString()).toBe(1);
  expect(result.stderr.toString()).toContain(`${CODE}: current.rig:`);
}

export function signPartsAt(dir: string, saidAt: string, publicationId?: string, writeAt = AT) {
  return invokeAt(dir, writeAt, 'signoff', 'parts-review', '--by', 'owner', '--relayed-by', 'operator',
    '--owner-chat', 'owner.txt', '--said-at', saidAt, ...(publicationId ? ['--parts-publication', publicationId] : []));
}

export function prepareWords(dir: string): void {
  writeFileSync(join(dir, 'owner.txt'), 'I agree with the Parts set in that publication.');
  expect(structureSnapshotCommand([dir]).exit).toBe(0);
}

export function closePartsComment(dir: string, index: string, actSha: string): void {
  const reason = 'Keep the displayed Parts. The comment requested no change.';
  writeFileSync(join(dir, 'owner-comment-reply.txt'), 'Keep the displayed Parts.');
  invoke(dir, 'comment', '--close', index, '--act-sha256', actSha, '--no-change', '--reason', reason,
    '--answers-comment', actSha, '--by', 'owner', '--owner-chat', 'owner-comment-reply.txt', '--said-at', AT, '--relayed-by', 'operator');
}
