import { expect, spyOn } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { JOB_COMMENT_ONLY_ACT_SCHEMA } from '@rig-c/review/job-host';
import { commentCommand, type CommentHooks } from '../src/comment-act.ts';
import { outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { JOB_BINDING_FILE, jobHash, readWriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { Refusal } from '../src/refusal.ts';
import { stageIndex } from '../src/stages.ts';
import { type JsonObject } from '../src/templates.ts';
import { main, testClock } from './clock.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { cli } from './helpers.ts';

export const JOB = 'synthetic-comment-closure-job';
export const ORIGIN = 'http://127.0.0.1:43126';
export const load = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;

export function noChangeReply(dir: string, actSha: string, words: string, saidAt = testClock.iso()) {
  const file = join(dir, 'owner-no-change-reply.txt');
  writeFileSync(file, words);
  return ['--answers-comment', actSha, '--by', 'owner', '--owner-chat', file, '--said-at', saidAt, '--relayed-by', 'operator'];
}

export const retainedReply = (actSha: string, words: string) => ({
  by: 'owner', answers_comment: actSha, owner_words: words, said_at: testClock.iso(), relayed_by: 'operator', source: 'owner chat, relayed',
});
export const save = (dir: string, project: JsonObject): void => {
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
};

export function writeDiskFile(dir: string, rel: string, content: string): string {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return sha256(Buffer.from(content));
}

export function makeCurrentCommentProject(): {
  dir: string;
  modelPath: string;
  manifestPath: string;
  partPath: string;
  modelSha: string;
  manifestSha: string;
  partSha: string;
} {
  const dir = realpathSync(fixture(project => {
    project.stage = 'rigging';
    project.painting = 'inputs/painting.png';
    project.signoffs = arr(project.signoffs).filter(entry => stageIndex(String(obj(entry).stage)) < stageIndex('rigging'));
    project.versions = [];
    delete project.drafts;
    delete project.scenes;
  }));

  const builtAt = new Date(testClock.now() - 10_000).toISOString();
  const modelPath = 'outputs/rig/check/build/skeleton.model.json';
  const manifestPath = 'outputs/parts/rig/parts.json';
  const partPath = 'outputs/parts/rig/parts/sleeve_l.png';
  const modelSha = writeDiskFile(dir, modelPath, '{"skeleton":"initial"}\n');
  writeDiskFile(dir, 'outputs/rig/run.json', '{}\n');
  writeDiskFile(dir, 'outputs/rig/check/check.json', '{"ok":true}\n');
  const manifestSha = writeDiskFile(dir, manifestPath, '{"parts":["sleeve_l"]}\n');
  const partSha = writeDiskFile(dir, partPath, 'initial-sleeve-bytes');

  const rigFiles = treeFiles(dir, 'outputs/rig');
  const rigBinding = (rel: string) => {
    const found = rigFiles.find(file => file.path === rel)!;
    return { path: found.path, sha256: found.sha256 };
  };

  const identity = currentJobIdentity({
    root: dir,
    stateDir: 'unused-private-state',
    fingerprint: 'synthetic',
    reviewer: { id: 'synthetic-owner', role: 'owner' },
  }, dir);
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1',
    identity,
    jobId: JOB,
    origin: ORIGIN,
    fetchCapability: 'synthetic-read-grant',
  }, true);

  const project = load(dir);
  project.current = {
    rig: {
      at: builtAt,
      built_by: 'agent',
      built_from: [
        { path: manifestPath, sha256: manifestSha },
        { path: partPath, sha256: partSha },
      ],
      built_with: { '@rig-c/parts': '2.60.0' },
      files: rigFiles.map(({ bytes, path, sha256: hash }) => ({ bytes, path, sha256: hash })),
      files_sha256: outputSetHash(rigFiles),
      rebuild: { recorded: false, note: 'synthetic fixture' },
      report: rigBinding('outputs/rig/check/check.json'),
      run: rigBinding('outputs/rig/run.json'),
    },
  };
  project.review_job = { jobId: JOB, origin: ORIGIN };
  save(dir, project);

  return { dir, modelPath, manifestPath, partPath, modelSha, manifestSha, partSha };
}

export function buildCommentAct(
  dir: string,
  files: {
    modelPath: string; modelSha: string; manifestPath: string; manifestSha: string; partSha: string;
    partImage?: string; enumeratorVersion?: string;
  },
  actId = 'comment-act-1',
  text = 'Adjust the left sleeve fold.',
): JsonObject {
  const recordHash = jobHash(readFileSync(join(dir, 'project.json')));
  return {
    schema: JOB_COMMENT_ONLY_ACT_SCHEMA,
    actId,
    jobId: JOB,
    publicationId: 'synthetic-publication',
    kind: 'comments',
    at: testClock.iso(),
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
    source: {
      sourceHash: '1'.repeat(64),
      projectHash: recordHash,
      package: { id: 'synthetic-package', revision: 'one' },
      selector: null,
      model: { path: files.modelPath, sha256: files.modelSha },
      direction: null,
      optionSet: null,
      appliedResult: null,
      plan: null,
      parts: {
        enumeratorVersion: files.enumeratorVersion ?? '2.60.0',
        manifest: { path: files.manifestPath, sha256: files.manifestSha },
        images: [{ role: 'part', path: files.partImage ?? 'parts/sleeve_l.png', sha256: files.partSha }],
      },
    },
    value: { comments: [{ text }] },
  };
}

export function ingestComment(dir: string, act: JsonObject): string {
  const hooks: CommentHooks = { fetch: () => ({ bytes: JSON.stringify(act) }) };
  const result = commentCommand(['--from-review', String(act.actId), dir, '--json'], testClock.now(), hooks);
  expect(result.exit).toBe(0);
  const receipt = (load(dir).review_acts as JsonObject[]).find(
    row => row.kind === 'comments' && row.actId === act.actId,
  );
  expect(receipt).toBeDefined();
  return String(receipt!.sha256);
}

export function withExplicitCorrection(act: JsonObject, text: string): JsonObject {
  obj(act.value).comments = [{ text, anchor: {
    id: 'rig-placement', frameStart: 0, frameEnd: 0, target: { kind: 'rig', name: 'synthetic-package' },
    category: 'defect', context: { correction: { path: 'described', selector: { kind: 'rig', stage: 'rig-review', version: 1 } } },
  } }];
  return act;
}

export function expectRefusedByteIdentical(dir: string, fn: () => unknown, expectedCode: string): Refusal {
  const before = readFileSync(join(dir, 'project.json'));
  let caught: unknown;
  try { fn(); } catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(Refusal);
  expect((caught as Refusal).code).toBe(expectedCode);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  return caught as Refusal;
}

export function bindCurrentExampleCommentJob(dir: string): void {
  writePrivateJson(join(dir, JOB_BINDING_FILE), {
    schema: 'rig-create/job-binding@1',
    identity: currentJobIdentity({
      root: dir,
      stateDir: 'unused-private-state',
      fingerprint: 'synthetic',
      reviewer: { id: 'synthetic-owner', role: 'owner' },
    }, dir),
    jobId: JOB,
    origin: ORIGIN,
    fetchCapability: 'synthetic-read-grant',
  }, true);
}

export function buildCurrentExampleComment(dir: string, actId: string, text: string): JsonObject {
  const current = obj(load(dir).current);
  const rig = obj(current.rig);
  const parts = obj(current.parts);
  const modelPath = 'outputs/rig/check/build/skeleton.model.json';
  const manifestPath = 'outputs/parts/rig/parts.json';
  const partImage = 'parts/face.png';
  const recordedHash = (output: JsonObject, path: string): string => {
    const hash = obj(arr(output.files).find(file => obj(file).path === path)).sha256;
    if (typeof hash !== 'string') throw new Error(`Current example inventory lacks ${path}`);
    return hash;
  };
  const enumeratorVersion = obj(parts.built_with)['@rig-c/parts'];
  if (typeof enumeratorVersion !== 'string') throw new Error('Current example inventory lacks the Parts version');
  const act = buildCommentAct(dir, {
    modelPath,
    modelSha: recordedHash(rig, modelPath),
    manifestPath,
    manifestSha: recordedHash(parts, manifestPath),
    partImage,
    partSha: recordedHash(parts, `outputs/parts/rig/${partImage}`),
    enumeratorVersion,
  }, actId, text);
  // These comment-carrier controls still inject the act bytes. When run
  // under the real direction job, route them through its actual job identity.
  const binding = readWriterBinding(dir);
  if (binding) {
    act.jobId = binding.jobId;
    obj(obj(act.authority).reviewer).id = binding.identity.reviewer.id;
  }
  return act;
}

export function runCommentCli(args: string[]): ReturnType<typeof cli> {
  let stdout = '';
  let stderr = '';
  const out = spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
  const err = spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true; });
  try {
    return { code: main(args), stdout, stderr };
  } finally {
    err.mockRestore();
    out.mockRestore();
  }
}

export const openCommentCode = 'OUTPUT_COMMENT_OPEN';

export function buildRecordedRigComment(dir: string, actId: string, text: string): JsonObject {
  const act = buildCurrentExampleComment(dir, actId, text);
  const source = obj(act.source);
  source.selector = { kind: 'current', output: 'rig', record: source.projectHash! };
  return act;
}

export function outputCommentFinding(index: number) {
  return expect.objectContaining({ code: openCommentCode, path: `comments[${index}]` });
}
