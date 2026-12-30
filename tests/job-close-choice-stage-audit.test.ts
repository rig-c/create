import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeCreateJob } from '../src/job-close.ts';
import { JOB_BINDING_FILE, acquireJobLock, currentDirectionPublicationVersion, enqueuePublication, failPublication, jobPrivateRoot, type WriterBinding, writePrivateJson } from '../src/job-outbox.ts';
import { currentJobIdentity } from '../src/job-publication.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { checkProject, type Ctx } from '../src/check.ts';
import { interviewAnswerCommand, interviewDecisionCommand, interviewOptionsCommand, save } from '../src/choice-writers.ts';
import { optionContext, sha256 } from '../src/choices.ts';
import * as choiceAuditCommitGit from '../src/project-step-commit-git.ts';
import { planCommand } from '../src/plan-writers.ts';
import { type Json, type JsonObject } from '../src/templates.ts';
import { working } from './choices-fixture.ts';
import { testClock } from './clock.ts';
import { arr, copyLegacyCurrentExample, obj } from './fixtures.ts';
import { ownerChatArgs, tempDir, treeDigest } from './helpers.ts';
import { decisionArgs, freshProject } from './step-plans-fixture.ts';
import { postInterview } from './tool-write-history-fixture.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { checkAcceptedAdvance, checkAdvances, checkProgressLinkage, checkStepStatusHistory, signoffIdentity, stepStatusEntry } from '../src/stage-progress.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';

const closeAuditRoots: string[] = [];
const closeAuditNow = Date.parse('2026-11-20T12:00:00Z');

afterEach(() => {
  for (const root of closeAuditRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function closeAuditFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-close-audit-')));
  closeAuditRoots.push(root);
  const projectPath = join(root, 'project.json');
  const bindingPath = join(root, JOB_BINDING_FILE);
  const binding: WriterBinding = {
    schema: 'rig-create/job-binding@1',
    jobId: 'synthetic-job',
    origin: 'http://127.0.0.1:1',
    fetchCapability: 'a'.repeat(64),
    listenerIncarnation: 'synthetic-listener',
    identity: currentJobIdentity({
      root,
      stateDir: join(root, 'unused-host-state'),
      fingerprint: 'rig-create/live-review/1',
      reviewer: { id: 'synthetic-owner', role: 'owner' },
    }, root),
  };
  const project = {
    owner: { language: 'en' },
    versions: [{ n: 1, kind: 'rig' }],
    review_job: { jobId: binding.jobId, origin: binding.origin },
  };
  writeFileSync(projectPath, JSON.stringify(project) + '\n');
  writePrivateJson(bindingPath, binding, true);
  return { root, projectPath, bindingPath, project, binding };
}

function closeAuditTreeBytes(root: string, relative = ''): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    const path = join(relative, entry.name);
    if (entry.isDirectory()) {
      entries[path] = 'directory';
      Object.assign(entries, closeAuditTreeBytes(root, path));
    } else {
      entries[path] = readFileSync(join(root, path)).toString('hex');
    }
  }
  return entries;
}

function closeAuditUnexpectedAttach(): never {
  throw new Error('Close attempted to attach before resolving its local inputs');
}

async function closeAuditRefusesUnchanged(
  root: string, attempt: () => Promise<unknown>, code: string, exitCode = 1,
) {
  const before = closeAuditTreeBytes(root);
  await expect(attempt()).rejects.toMatchObject({ code, exitCode });
  expect(closeAuditTreeBytes(root)).toEqual(before);
}

function closeAuditMixedOutbox(root: string, binding: WriterBinding) {
  const options = { privateIgnoresChecked: true };
  const failed = enqueuePublication(root, binding, { kind: 'plan' }, undefined, undefined, options);
  const pending = enqueuePublication(root, binding, {
    path: 'synthetic-rig.json', selector: { kind: 'rig', version: 1 },
  }, undefined, undefined, options);
  failPublication(root, failed, {
    code: 'JOB_PUBLICATION_INVALID', message: 'project.json: synthetic publication refusal',
  });
  const privateRoot = jobPrivateRoot(root);
  return {
    pending,
    pendingPath: join(privateRoot, 'outbox', `${pending.id}.json`),
    failedPath: join(privateRoot, 'outbox', `${failed.id}.json`),
    archivePath: join(privateRoot, 'retired-publications', `${failed.id}.json`),
  };
}

test('#1697 close refuses absent and malformed binding or project state before attaching', async () => {
  const { root, projectPath, bindingPath, project, binding } = closeAuditFixture();
  const close = () => closeCreateJob(root, closeAuditUnexpectedAttach);
  rmSync(bindingPath);
  await closeAuditRefusesUnchanged(root, close, 'JOB_BINDING_INVALID');
  writePrivateJson(bindingPath, { ...binding, identity: { ...binding.identity, reviewer: null } }, true);
  await closeAuditRefusesUnchanged(root, close, 'JOB_BINDING_INVALID');
  writePrivateJson(bindingPath, binding, true);
  writeFileSync(projectPath, JSON.stringify({ ...project, review_job: { jobId: binding.jobId } }));
  await closeAuditRefusesUnchanged(root, close, 'JOB_BINDING_INVALID');
  writeFileSync(projectPath, '{"review_job":');
  await closeAuditRefusesUnchanged(root, close, 'PROJECT_JSON_INVALID');
});

test('#1697 same-pin stopped-host refusal preserves the binding and pending retirement', async () => {
  const { root, binding } = closeAuditFixture();
  const { pendingPath } = closeAuditMixedOutbox(root, binding);
  rmSync(pendingPath);
  let attaches = 0;
  const stopped = () => {
    attaches++;
    throw Object.assign(new Error('Synthetic stopped host'), {
      code: 'JOB_HOST_ATTACH_REFUSED', reason: 'probe', phase: 'record',
    });
  };
  await closeAuditRefusesUnchanged(root, () => closeCreateJob(root, stopped, true), 'JOB_HOST_ATTACH_REFUSED');
  expect(attaches).toBe(1);
});

test('#1697 close refuses incomplete relay metadata and missing or corrupt owner words', async () => {
  const { root } = closeAuditFixture();
  const words = join(root, 'owner-words.txt');
  const relay = { '--by': 'synthetic-owner', '--owner-chat': words, '--said-at': '2026-11-20T11:59:00Z' };
  const complete = { ...relay, '--relayed-by': 'synthetic-operator' };
  const close = (flags: Record<string, string>) => closeCreateJob(root, closeAuditUnexpectedAttach, false, flags, closeAuditNow);
  await closeAuditRefusesUnchanged(root, () => close(relay), 'OWNER_CHAT_INVALID', 2);
  await closeAuditRefusesUnchanged(root, () => close(complete), 'VERBATIM_UNREADABLE');
  writeFileSync(words, Buffer.from([0xc3, 0x28]));
  await closeAuditRefusesUnchanged(root, () => close(complete), 'VERBATIM_INVALID_UTF8', 2);
  writeFileSync(words, 'Keep this review open.\r\n');
  await closeAuditRefusesUnchanged(root, () => close({
    ...complete, '--said-at': '2026-11-20T12:01:00Z',
  }), 'OWNER_CHAT_INVALID');
});

test('#1697 stale pending job references block retirement of an otherwise eligible receipt', async () => {
  const { root, binding } = closeAuditFixture();
  const { pending, pendingPath } = closeAuditMixedOutbox(root, binding);
  for (const stale of [
    { jobId: 'different-job' },
    { origin: 'http://127.0.0.1:2' },
    { identity: { ...pending.identity, enumeratorVersion: '0.0.0' } },
  ]) {
    writePrivateJson(pendingPath, { ...pending, ...stale });
    await closeAuditRefusesUnchanged(root, () => closeCreateJob(root, closeAuditUnexpectedAttach, true), 'JOB_HOST_REUSE_MISMATCH');
  }
});

test('#1697 partial close archives only failed work once and preserves the open binding', async () => {
  const { root, projectPath, bindingPath, binding } = closeAuditFixture();
  const { pendingPath, failedPath, archivePath } = closeAuditMixedOutbox(root, binding);
  const retainedPaths = [projectPath, bindingPath, pendingPath];
  const retained = retainedPaths.map(path => readFileSync(path));
  const failedBytes = readFileSync(failedPath);
  const close = () => closeCreateJob(root, closeAuditUnexpectedAttach, true, undefined, closeAuditNow, 0);
  const release = acquireJobLock(root)!;
  try {
    await closeAuditRefusesUnchanged(root, close, 'JOB_WRITE_BUSY');
  } finally {
    release();
  }
  await closeAuditRefusesUnchanged(root, () => closeCreateJob(root, closeAuditUnexpectedAttach, true, {
    '--discard-acts': 'Superseded by updated plan', '--by': 'agent',
  }, closeAuditNow), 'JOB_PUBLISH_PENDING');
  expect(await close()).toEqual({ status: 'kept-open', retired: 1, pending: 1 });
  expect(existsSync(failedPath)).toBe(false);
  expect(readFileSync(archivePath)).toEqual(failedBytes);
  expect(retainedPaths.map(path => readFileSync(path))).toEqual(retained);
  await closeAuditRefusesUnchanged(root, close, 'JOB_PUBLISH_PENDING');
});

afterEach(() => testClock.reset());

function choiceAuditJson(file: string): JsonObject {
  return JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
}

function choiceAuditOffered(set: JsonObject): JsonObject[] {
  return arr(obj(arr(set.asks)[0]).options).map(obj);
}

function choiceAuditRefuses(dir: string, code: string, run: () => unknown, inputs: string[] = []): void {
  const files = ['project.json', ...inputs].map(path => join(dir, path));
  const before = files.map(file => readFileSync(file));
  expect(run).toThrow(expect.objectContaining({ code }));
  expect(files.map(file => readFileSync(file))).toEqual(before);
}

test('#1697 invalid rig types do not write, and a superseded plan quote warns', () => {
  const dir = freshProject();
  const start = testClock.now();
  const oldQuote = 'Use the first standing idle.';
  const currentQuote = 'Use the revised standing idle.';
  mkdirSync(join(dir, 'plans'), { recursive: true });
  const propose = (path: string, quote: string, now: number) => {
    writeFileSync(join(dir, path), quote + '\n');
    expect(planCommand(['propose', 'parts', dir, '--file', path, '--by', 'agent'], now).exit).toBe(0);
  };
  propose('plans/first.md', oldQuote, start + 1_000);
  propose('plans/revised.md', currentQuote, start + 2_000);
  const decide = (value: Json, quote: string, now: number) =>
    interviewDecisionCommand(decisionArgs(dir, 'rig_type', value, quote), now);
  for (const value of ['character.unknown', ['character.idle'], '']) {
    choiceAuditRefuses(dir, 'RIG_TYPE_UNKNOWN', () => decide(value, currentQuote, start + 3_000), ['plans/revised.md']);
  }
  const recorded = JSON.parse(decide('character.idle', oldQuote, start + 3_000)) as JsonObject;
  expect(recorded).toMatchObject({
    plan_quote: oldQuote, step_plan: { sha256: sha256(readFileSync(join(dir, 'plans/revised.md'))) },
  });
  const quoteWarnings = () => checkProject(dir, undefined, { now: start + 5_000 }).warnings
    .filter(row => row.code === 'STEP_PLAN_VALUE_UNSAID').map(row => row.path);
  expect(quoteWarnings()).toEqual(['interview.framing[rig_type].answer']);
  decide('character.idle', currentQuote, start + 4_000);
  expect(quoteWarnings()).toEqual([]);
});

test('#1697 malformed and incompatible picks leave the whole multi-ask write untouched', () => {
  const { dir, path, hash, set } = working('assemble');
  const malformed = structuredClone(set);
  malformed.id = 'audit-non-string-option';
  choiceAuditOffered(malformed)[0]!.id = ['keep'];
  const malformedPath = 'evidence/interview/audit-non-string-option.json';
  writeFileSync(join(dir, malformedPath), JSON.stringify(malformed));
  const now = testClock.now();
  choiceAuditRefuses(dir, 'INTERVIEW_OPTION_ID_INVALID',
    () => interviewOptionsCommand(['assemble', dir, '--file', malformedPath], now), [path, malformedPath]);

  const answer = (picks: string[]) => interviewAnswerCommand(['assemble', dir, '--set', path, '--sha256', hash, '--by', 'user',
    ...picks.flatMap(pick => ['--pick', pick])], now);
  const rest = arr(set.asks).slice(2).map(ask => `${String(obj(ask).id)}=keep`);
  const before = treeDigest(dir);
  choiceAuditRefuses(dir, 'INTERVIEW_CHOICE_INVALID', () => answer([]), [path]);
  choiceAuditRefuses(dir, 'INTERVIEW_OPTIONS_USAGE', () => answer(['projection=']), [path]);
  choiceAuditRefuses(dir, 'INTERVIEW_CHOICE_CONSTRAINT',
    () => answer(['projection=keep', 'ground=alternative', ...rest]), [path]);
  expect(treeDigest(dir)).toEqual(before);
  expect(JSON.parse(answer(['projection=alternative', 'ground=alternative', ...rest])))
    .toMatchObject({ value: { ground: 'busy' } });
});

test('#1697 composition validates the whole set and rolls back a saved pick on commit failure', () => {
  const { dir } = postInterview();
  const question = 'post_composition';
  const path = 'evidence/interview/audit-composition.json';
  const set = choiceAuditJson(join(dir, `evidence/interview/${question}.json`));
  const draftedAt = EXAMPLE_NOW - 1_000;
  Object.assign(set, { id: 'audit-composition', drafted_at: new Date(draftedAt).toISOString(),
    context: optionContext(choiceAuditJson(join(dir, 'project.json')), 'post-interview', draftedAt, dir) });
  const badSet = structuredClone(set);
  const alternative = choiceAuditOffered(badSet).find(option => option.id === 'alternative')!;
  obj(obj(alternative.fragment).compose).idle = { duration: '4' };
  writeFileSync(join(dir, path), JSON.stringify(badSet));
  const register = () => interviewOptionsCommand([question, dir, '--file', path], EXAMPLE_NOW);
  choiceAuditRefuses(dir, 'COMPOSE_VALUE_INVALID', register, [path]);

  const bytes = Buffer.from(JSON.stringify(set));
  writeFileSync(join(dir, path), bytes);
  const hash = sha256(bytes);
  expect(JSON.parse(register())).toEqual({ path, sha256: hash });
  const words = 'Use the retained framing.\n';
  const wordsPath = 'audit-owner.txt';
  writeFileSync(join(dir, wordsPath), words);
  const pick = (saidAt: number) => interviewAnswerCommand([question, dir, '--set', path, '--sha256', hash,
    '--by', 'owner', '--pick', `${question}=keep`, ...ownerChatArgs(join(dir, wordsPath), new Date(saidAt).toISOString())], EXAMPLE_NOW + 1_000);
  choiceAuditRefuses(dir, 'INTERVIEW_PICK_PREDATES_OPTIONS', () => pick(draftedAt - 1), [path, wordsPath]);
  choiceAuditRefuses(dir, 'POST_COMPOSITION_PICK_CHRONOLOGY', () => pick(draftedAt), [path, wordsPath]);
  const projectFile = join(dir, 'project.json');
  const before = readFileSync(projectFile);
  const originalProbe = choiceAuditCommitGit.hasProjectGit;
  let savedPick: Buffer | undefined;
  const commitFault = spyOn(choiceAuditCommitGit, 'hasProjectGit').mockImplementation(root => {
    if (root === dir) {
      const live = readFileSync(projectFile);
      if (!live.equals(before)) {
        savedPick = live;
        throw new Error('synthetic post-save commit probe failure');
      }
    }
    return originalProbe(root);
  });
  try {
    choiceAuditRefuses(dir, 'PROJECT_COMMIT_FAILED', () => pick(EXAMPLE_NOW), [path, wordsPath]);
  } finally {
    commitFault.mockRestore();
  }
  expect(savedPick?.toString('utf8')).toContain('"owner_words": "Use the retained framing.');
  expect(JSON.parse(pick(EXAMPLE_NOW))).toMatchObject({
    owner_words: words, choice: { registered_at: new Date(EXAMPLE_NOW).toISOString() },
  });
});

test('#1697 a tiled take rejects offered timing with coercible seconds or a false loop', () => {
  const dir = join(tempDir('choice-audit-'), 'project');
  copyLegacyCurrentExample(dir);
  const projectFile = join(dir, 'project.json');
  const project = choiceAuditJson(projectFile);
  const items = arr(obj(obj(project.interview).post).items).map(obj);
  const guide = obj(items.find(item => item.id === 'post_composition')!.guide);
  // Model a retained tiled selection to exercise the separate legacy timing writer.
  const compose = obj(obj(guide.value).compose);
  obj(compose.character).idle_repeats = 2;
  compose.idle = { duration: 8 };
  writeFileSync(projectFile, JSON.stringify(project));
  const question = 'post_timing';
  const path = 'evidence/interview/audit-timing.json';
  const set = choiceAuditJson(join(dir, `evidence/interview/${question}.json`));
  Object.assign(set, { id: 'audit-timing', drafted_at: new Date(EXAMPLE_NOW).toISOString(),
    context: optionContext(project, 'post-interview', EXAMPLE_NOW, dir) });
  const [keep, alternative] = choiceAuditOffered(set);
  expect(keep!.fragment).toEqual({ seconds: 4, loop: true });
  for (const fragment of [{ seconds: '4', loop: true }, { seconds: 4, loop: false }, { seconds: 8, loop: true }]) {
    alternative!.fragment = fragment;
    writeFileSync(join(dir, path), JSON.stringify(set));
    choiceAuditRefuses(dir, 'POST_TIMING_TILED_MISMATCH',
      () => interviewOptionsCommand([question, dir, '--file', path], EXAMPLE_NOW), [path, 'outputs/rig/motion.json']);
  }
});

test('#1697 a stale choice snapshot cannot overwrite later record bytes or reach the write hook', () => {
  const dir = freshProject();
  const file = join(dir, 'project.json');
  const original = choiceAuditJson(file);
  const stale = readFileSync(file);
  const candidate = structuredClone(original);
  // The concurrent writer changes only the bytes, leaving equivalent JSON.
  writeFileSync(file, Buffer.concat([stale, Buffer.from('\n')]));
  const before = treeDigest(dir);
  let writeHookReached = false;
  choiceAuditRefuses(dir, 'REVIEW_ACT_SOURCE_STALE',
    () => save(file, dir, original, candidate, testClock.now(), [], [], stale, () => {
      writeHookReached = true;
    }));
  expect(writeHookReached).toBe(false);
  expect(treeDigest(dir)).toEqual(before);
});

const progressAuditBefore = '2026-12-10T10:00:00.000Z';
const progressAuditAfter = '2026-12-10T10:01:00.000Z';

function progressAuditContext(project: JsonObject, steps: Ctx['steps'] = []): Ctx {
  const stage = String(project.stage ?? 'parts');
  return {
    dir: '.', project, steps, stage, effectiveStage: stage,
    collection: null, predatesPartsReview: null, items: [], signoffs: [], refusals: [], warnings: [],
  };
}

function progressAuditMove(from: string, to: string, at: string): JsonObject {
  return {
    from_stage: from, stage: to, at, order: PROJECT_STAGE_ORDER,
    post_not_passed: false, signoff: null, signoffs_before: [], steps_before: [],
  };
}

test('stage-progress audit refuses reordered, unlinked and unknown advance endpoints', () => {
  const first = progressAuditMove('parts', 'rigging', progressAuditBefore);
  const second = progressAuditMove('rigging', 'motion', progressAuditAfter);
  const audit = (advances: JsonObject[]) => {
    const ctx = progressAuditContext({ stage: 'motion', advances });
    checkAdvances(ctx);
    checkProgressLinkage(ctx);
    expect(ctx.warnings).toEqual([]);
    return ctx.refusals.map(({ code, path }) => [code, path]);
  };

  expect(audit([first, second])).toEqual([]);
  expect(audit([second, first])).toEqual([['STAGE_MOVE_UNLINKED', 'advances[1]']]);
  expect(audit([first, { ...second, from_stage: 'direction' }]))
    .toEqual([['STAGE_MOVE_UNLINKED', 'advances[1]']]);
  expect(audit([first, { ...second, stage: 'constructor' }]))
    .toEqual([['ADVANCE_MALFORMED', 'advances[1]']]);
  expect(audit([first, { ...second, stage: 'post-interview' }]))
    .toEqual([['ADVANCE_MALFORMED', 'advances[1]']]);
  expect(audit([first, { ...second, post_not_passed: 'false' }]))
    .toEqual([['ADVANCE_MALFORMED', 'advances[1]']]);
});

test('stage-progress audit requires an intact, timely and unique checkpoint receipt', () => {
  const path = 'plan.steps[assemble]';
  const signature = { stage: 'parts', checkpoint: 'assemble', at: progressAuditBefore, by: 'owner' };
  const sibling = { ...signature, checkpoint: 'seethrough' };
  const late = { ...signature, at: '2026-12-10T10:02:00.000Z' };
  const event = {
    from_status: 'at-checkpoint', status: 'done', checkpoint_required: true,
    signoff: signoffIdentity(signature), by: 'agent', at: progressAuditAfter,
  };
  const audit = (entry: JsonObject, signoffs: JsonObject[]) => {
    const ctx = progressAuditContext({ signoffs }, [{
      index: 0, id: 'assemble', phase: 'rig', path,
      record: { id: 'assemble', phase: 'rig', status_history: [entry] },
    }]);
    checkStepStatusHistory(ctx);
    return ctx.refusals.map(({ code, path }) => [code, path]);
  };

  expect(audit(event, [sibling, signature])).toEqual([]);
  for (const [entry, signoffs] of [
    [event, [sibling]],
    [event, [signature, { ...signature, by: 'delegate' }]],
    [{ ...event, signoff: signoffIdentity(sibling) }, [signature, sibling]],
    [{ ...event, signoff: signoffIdentity(late) }, [late]],
  ] as const) {
    expect(audit(entry, [...signoffs])).toEqual([['STEP_STATUS_SIGNOFF', `${path}.status_history[0]`]]);
  }
  expect(audit({ ...event, signoff: { ...event.signoff, at: 'invalid' } }, [signature]))
    .toEqual([['STEP_STATUS_TRANSITION', `${path}.status_history[0]`]]);
});

test('stage-progress audit refuses a done row when its journal ends in progress', () => {
  const path = 'plan.steps[assemble]';
  const pending = { id: 'assemble', phase: 'rig', status: 'pending' };
  const entry = stepStatusEntry(pending, 'in-progress', 'agent', Date.parse(progressAuditBefore));
  const audit = (status: string) => {
    const ctx = progressAuditContext({}, [{
      index: 0, id: 'assemble', phase: 'rig', path,
      record: { ...pending, status, status_history: [entry] },
    }]);
    checkStepStatusHistory(ctx);
    checkProgressLinkage(ctx);
    expect(ctx.warnings).toEqual([]);
    return ctx.refusals.map(({ code, path }) => [code, path]);
  };

  expect(audit('in-progress')).toEqual([]);
  expect(audit('done')).toEqual([['STEP_STATUS_UNLINKED', `${path}.status`]]);
});

test('stage-progress audit binds acceptance to the direction receipt and the recorded completion snapshot', () => {
  const project = {
    stage: 'accepted',
    current: { direction: {
      at: progressAuditBefore, adopted: {},
      files: [{ path: 'derived/direction/result.json', sha256: 'd'.repeat(64) }],
      built_from: [{ path: 'specs/direction/direction.json', sha256: 'a'.repeat(64) }],
    } },
  };
  const version = currentDirectionPublicationVersion(project);
  if (version === null) throw new Error('synthetic direction has no publication version');
  const staleVersion = (version.startsWith('0') ? '1' : '0') + version.slice(1);
  const receipt = {
    subject: 'current.direction', job_id: 'synthetic-job', publication_id: 'synthetic-publication',
    generation: 1, request_sha256: 'b'.repeat(64), record_sha256: 'c'.repeat(64), version_sha256: version,
  };
  const row = { id: 'composition', phase: 'post', status: 'done' };
  const move = { ...progressAuditMove('direction', 'accepted', progressAuditAfter), steps_before: [row] };
  const audit = (entry: JsonObject) => {
    const ctx = progressAuditContext(project, [{ index: 0, id: 'composition', phase: 'post',
      path: 'plan.steps[composition]', record: row }]);
    checkAcceptedAdvance(ctx, 'direction', entry, [], false);
    return {
      refusals: ctx.refusals.map(({ code, path }) => [code, path]),
      warnings: ctx.warnings.map(({ code, path }) => [code, path]),
    };
  };

  const unpublished = ['ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', 'current.direction'];
  expect(audit({ ...move, direction_publication: receipt })).toEqual({ refusals: [], warnings: [] });
  expect(audit(move)).toEqual({ refusals: [], warnings: [unpublished] });
  for (const corrupted of [
    { ...receipt, generation: '1' },
    { ...receipt, version_sha256: staleVersion },
  ]) {
    expect(audit({ ...move, direction_publication: corrupted })).toEqual({ refusals: [unpublished], warnings: [] });
  }
  expect(audit({ ...move, direction_publication: receipt, steps_before: [{ ...row, status: 'in-progress' }] }))
    .toEqual({ refusals: [['ADVANCE_ACCEPTED_INCOMPLETE', 'project.json.stage']], warnings: [] });
});

test('stage-progress audit leaves project bytes intact when step-status skips pending to done', () => {
  const root = mkdtempSync(join(tmpdir(), 'create-stage-progress-audit-'));
  try {
    const file = join(root, 'project.json');
    const project = {
      schema: 'rig-create/project@0', stage: 'parts',
      plan: { steps: [{ id: 'assemble', phase: 'rig', status: 'pending' }] },
    };
    const before = Buffer.from(`${JSON.stringify(project, null, 2)}\r\n`);
    writeFileSync(file, before);
    expect(() => stepStatusCommand(['assemble', 'done', root, '--by', 'agent'], Date.parse(progressAuditAfter)))
      .toThrow(expect.objectContaining({ code: 'STEP_STATUS_TRANSITION' }));
    expect(readFileSync(file)).toEqual(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
