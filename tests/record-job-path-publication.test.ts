import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectItems } from '../src/check.ts';
import { JOB_COMMENTS_ACT_SCHEMA, parseCommentsAct } from '@rig-c/review/job-host';
import { enqueuePublication, failPublication, pendingPublications, jobHash, jobPrivateRoot, JOB_BINDING_FILE, readWriterBinding } from '../src/job-outbox.ts';
import { assertActSubjectDeclared, decodeReviewAct } from '../src/review-act.ts';
import { obj, arr } from './fixtures.ts';
import { seedStoredInterviewPicks } from './historical-review-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { bytes, cleanupJobs, WORDS, read, cli, open, publication, synthetic, checked, reviseAfterAnswer, unchanged, stampOptionSet, registerReask } from './record-job-path-fixture.ts';

afterEach(cleanupJobs);

test('draft, question, then draft publish through the same live owner URL', async () => {
  // Start on the accepted parts draft, before the rigging-interview signoff can be asked.
  const root = synthetic('parts-review');
  const draftId = 'example';
  const draftArgs = ['--draft', draftId];
  const draft = await open(root, draftArgs);
  const initial = await publication(root, draft.url, 0);
  expect(draft.lines).toContain(`job: draft ${draftId} published (publication ${initial.head.publicationId})`);
  expect(obj(initial.head.source).selector).toEqual({ kind: 'draft', id: draftId });
  const bindingFile = join(root, JOB_BINDING_FILE);
  const binding = readFileSync(bindingFile);
  const reopen = (flags: string[]) => cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', ...flags]);

  const advanced = await cli(root, ['advance', 'rigging', root, '--parts-check', 'evidence/parts-check.json', '--parts', 'derived/drafts/example/input']);
  expect(advanced.exit, advanced.stderr).toBe(0);
  const set = await registerReask(root, 'motion', 'switch-motion');
  const bonesSet = await registerReask(root, 'bones', 'switch-bones');
  const question = await reopen(['--question', 'motion']);
  expect(question.exit, question.stderr).toBe(0);
  expect(question.stdout.trim().split('\n')[0]).toBe(draft.url.href);
  const owner = await publication(root, draft.url, 0);
  expect(question.stdout.trimEnd().split('\n')).toEqual([
    draft.url.href,
    `job: option-set motion/switch-motion published (publication ${owner.head.publicationId})`,
  ]);
  expect(owner.asks).toEqual([]);

  // Option-set publications open no interview-picks asks, so switching to another set or back to the draft reuses the URL.
  const secondQuestion = await reopen(['--question', 'bones']);
  expect(secondQuestion.exit, secondQuestion.stderr).toBe(0);
  expect(secondQuestion.stdout.trim().split('\n')[0]).toBe(draft.url.href);
  const secondOwner = await publication(root, draft.url, 0);
  expect(secondOwner.asks).toEqual([]);

  const wordsFile = join(root, 'owner-picks.txt');
  writeFileSync(wordsFile, WORDS);
  for (const [questionId, currentSet] of [['motion', set], ['bones', bonesSet]] as const) {
    const setPath = `evidence/interview/${String(currentSet.id)}.json`;
    const picks = arr(currentSet.asks).flatMap(raw => {
      const ask = obj(raw);
      return ['--pick', `${String(ask.id)}=${String(obj(arr(ask.options)[0]).id)}`];
    });
    const answered = await cli(root, [
      'interview-answer', questionId, root,
      '--set', setPath,
      '--sha256', jobHash(readFileSync(join(root, setPath))),
      '--by', 'synthetic-owner',
      '--owner-chat', wordsFile,
      '--said-at', new Date(Date.now() - 1_000).toISOString(),
      '--relayed-by', 'synthetic-operator',
      ...picks,
    ]);
    expect(answered.exit, answered.stderr).toBe(0);
  }

  const back = await reopen(draftArgs);
  expect(back.exit, back.stderr).toBe(0);
  expect(back.stdout.trim().split('\n')[0]).toBe(draft.url.href);
  const restored = await publication(root, draft.url, 0);
  expect(back.stdout.trimEnd().split('\n')).toContain(`job: draft ${draftId} published (publication ${restored.head.publicationId})`);
  expect(restored.head.publicationId).not.toBe(secondOwner.head.publicationId);
  expect(obj(restored.head.source).selector).toEqual(obj(initial.head.source).selector);
  expect(restored.asks.map(ask => ask.subject)).toEqual([]);
  expect(readFileSync(bindingFile)).toEqual(binding);
}, 60_000);

interface StoredLegacyAsk {
  askId: string;
  publicationId: string;
  subject: { kind: string; questionId?: string; setId?: string };
  source: Record<string, unknown>;
  status: string;
}

interface StoredLegacyJobDoc {
  head: string | null;
  generation: number;
  reviewer: { id: string; role: string };
  publications: Record<string, { publication: JsonObject & { source: Record<string, unknown> }; retained: { subjects: unknown[]; source: Record<string, unknown> } }>;
  asks: Record<string, StoredLegacyAsk>;
  acts: Record<string, unknown>;
  events: Record<string, unknown>[];
}

function seedLegacyPicksPage(root: string) {
  const binding = readWriterBinding(root)!;
  const dbPath = join(binding.identity.stateDir, 'jobs.sqlite');
  const updateJob = <T>(fn: (data: StoredLegacyJobDoc) => T): T => {
    const db = new Database(dbPath);
    try {
      const row = db.query<{ revision: number; document: string }, [string]>(
        'SELECT revision, document FROM jobs WHERE job_id = ?',
      ).get(binding.jobId)!;
      const data = JSON.parse(row.document) as StoredLegacyJobDoc;
      const out = fn(data);
      db.query('UPDATE jobs SET revision = ?, document = ? WHERE job_id = ?')
        .run(row.revision + 1, JSON.stringify(data), binding.jobId);
      return out;
    } finally {
      db.close();
    }
  };
  const { head, asks } = updateJob(data => {
    const publicationId = String(data.head);
    const stored = data.publications[publicationId]!;
    const selection = stored.retained.source.selection as { questionId: string; setId: string; sets?: { questionId: string; setId: string }[] };
    const sets = selection.sets ?? [{ questionId: selection.questionId, setId: selection.setId }];
    const subjects = sets.map(set => ({ kind: 'interview-picks' as const, questionId: set.questionId, setId: set.setId }));
    const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
    for (const name of readdirSync(ackDir)) {
      const ackPath = join(ackDir, name);
      const ack = JSON.parse(readFileSync(ackPath, 'utf8')) as JsonObject;
      if (ack.publicationId === publicationId) {
        writeFileSync(ackPath, `${JSON.stringify({ ...ack, subjects }, null, 2)}\n`, { mode: 0o600 });
      }
    }
    const createdAsks: JsonObject[] = [];
    for (const subject of subjects) {
      data.generation++;
      const askId = randomUUID();
      const ask = { askId, publicationId, subject, source: structuredClone(stored.retained.source), status: 'pending' };
      data.asks[askId] = ask;
      data.events.push({ type: 'pending', ask: structuredClone(ask), cursor: randomUUID(), jobId: binding.jobId, generation: data.generation });
      createdAsks.push(ask as unknown as JsonObject);
    }
    return { head: stored.publication as JsonObject, asks: createdAsks };
  });
  return {
    head,
    asks,
    act: async (_subject: string, _kind: string, value: { questionId: string; selections: { itemId: unknown; optionId: unknown; otherText: string | null }[]; note: string }): Promise<JsonObject> => {
      return updateJob(data => {
        const publicationId = String(head.publicationId);
        const stored = data.publications[publicationId]!;
        const ask = Object.values(data.asks).find(
          entry => entry.publicationId === publicationId && entry.subject.kind === 'interview-picks' && entry.subject.questionId === value.questionId,
        )!;
        ask.status = 'answered';
        const actId = randomUUID();
        const act = parseCommentsAct({
          schema: JOB_COMMENTS_ACT_SCHEMA,
          actId,
          jobId: binding.jobId,
          askId: ask.askId,
          publicationId,
          authority: { actor: 'human', channel: 'review-ui', reviewer: { ...data.reviewer } },
          at: new Date().toISOString(),
          kind: 'interview-picks',
          source: structuredClone(stored.retained.source),
          value: {
            questionId: value.questionId,
            selections: value.selections.map(row => ({ itemId: String(row.itemId), optionId: String(row.optionId), otherText: row.otherText })),
            note: value.note,
            comments: [],
          },
        }) as unknown as JsonObject;
        data.generation++;
        data.acts[actId] = act;
        data.events.push({ type: 'act', act: structuredClone(act), cursor: randomUUID(), jobId: binding.jobId, generation: data.generation });
        return act;
      });
    },
  };
}

test('record question public path, API@2 fetch, retry, stale source and wrong subject', async () => {
  const root = synthetic('rigging-interview', false, 'ko');
  const set = await registerReask(root, 'motion', 'pending-motion', set => {
    const ask = obj(arr(set.asks)[0]);
    ask.prompt = 'Spine 움직임을 골라 주세요.';
    const option = obj(arr(ask.options)[0]);
    option.label = 'Spine';
    option.effect = '24';
  });
  const opened = await open(root, ['--question', 'motion']);
  const first = await publication(root, opened.url, 0);
  expect(opened.lines).toEqual([`job: option-set motion/pending-motion published (publication ${first.head.publicationId})`]);
  expect(first.asks).toEqual([]);
  const before = readFileSync(join(root, 'project.json'));
  const again = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--question', 'motion']);
  expect(again.exit, again.stderr).toBe(0);
  expect(again.stdout.startsWith(opened.url.href + '\n')).toBe(true);
  expect(again.stdout.trimEnd().split('\n')).toContain(`job: option-set motion/pending-motion already published (publication ${first.head.publicationId})`);
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  // Recover a lost consumer acknowledgement through the public reconcile command.
  const pending = enqueuePublication(root, readWriterBinding(root)!, { kind: 'option-set', questionId: 'motion', setId: 'pending-motion' });
  // This publication was the job's first operation: its stored request generation was 0.
  pending.generation = 0;
  pending.phase = 'pending';
  failPublication(root, pending, null);
  expect(pendingPublications(root)).toHaveLength(1);
  const reconciled = await cli(root, ['job', 'reconcile', root]);
  expect(reconciled.exit, reconciled.stderr).toBe(0);
  expect(pendingPublications(root)).toEqual([]);
  expect(bytes(root)).toEqual(before);
  const owner = seedLegacyPicksPage(root);
  const selections = (set.asks as JsonObject[]).map(ask => ({ itemId: ask.id, optionId: obj((ask.options as JsonObject[])[0]).id, otherText: null }));
  const otherWords = '  Exact Other words.\n끝  ';
  const otherSelections = selections.map((row, index) => index === 0 ? { ...row, optionId: 'other', otherText: otherWords } : row);
  const act = await owner.act('interview-picks', 'interview-picks', { questionId: 'motion', selections: otherSelections, note: WORDS });
  expect(act.schema).toBe(JOB_COMMENTS_ACT_SCHEMA);
  expect(() => decodeReviewAct(JSON.stringify({ ...act, value: {} }), 'interview-picks'))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));
  // Simulate a receipt that did not declare the returned subject; assertActSubjectDeclared refuses.
  const ackDir = join(jobPrivateRoot(root), 'acknowledged-publications');
  const ackPath = readdirSync(ackDir).map(name => join(ackDir, name)).find(path => JSON.parse(readFileSync(path, 'utf8')).publicationId === act.publicationId)!;
  const ackBytes = readFileSync(ackPath);
  writeFileSync(ackPath, JSON.stringify({ ...JSON.parse(ackBytes.toString()), subjects: [] }), { mode: 0o600 });
  expect(() => assertActSubjectDeclared(root, decodeReviewAct(JSON.stringify(act), 'interview-picks'), 'interview.waypoints[motion]'))
    .toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SUBJECT_UNDECLARED' }));
  writeFileSync(ackPath, ackBytes, { mode: 0o600 });
  await unchanged(root, ['interview-answer', 'motion', root, '--from-review', String(act.actId)], 'SIGNOFF_FROM_REVIEW_REMOVED');
  // Republish the same question on a noncanonical record while an earlier pick is still pending.
  writeFileSync(join(root, 'project.json'), Buffer.concat([before, Buffer.from(' ')]));
  const republished = await open(root, ['--question', 'motion']);
  expect(republished.url.href).toBe(opened.url.href);
  const latest = seedLegacyPicksPage(root);
  const kept = await latest.act('interview-picks', 'interview-picks', { questionId: 'motion', selections: otherSelections, note: WORDS });
  expect(kept.actId).not.toBe(act.actId);
  const words = join(root, 'withdraw-words.txt');
  writeFileSync(words, 'Withdraw my earlier pick.\n');
  const binding = readWriterBinding(root);
  const withdrew = await cli(root, ['job', 'withdraw-act', String(act.actId), root, '--by', 'synthetic-owner',
    '--owner-chat', words, '--said-at', new Date(Date.now() - 1000).toISOString(), '--relayed-by', 'synthetic-operator']);
  expect(withdrew.exit, withdrew.stderr).toBe(0);
  expect(readWriterBinding(root)).toEqual(binding);
  expect(arr(read(root).review_acts).at(-1)).toMatchObject({ kind: 'discarded', actId: act.actId });
  await unchanged(root, ['interview-answer', 'motion', root, '--from-review', String(kept.actId)], 'SIGNOFF_FROM_REVIEW_REMOVED');
  seedStoredInterviewPicks(root, kept);
  expect(read(root).stage).toBe('rigging-interview');
  const answer = collectItems(read(root), { collection: null }).find(item => item.id === 'motion')!.raw as JsonObject;
  expect((obj(answer.choice).picks as JsonObject[]).map(pick => pick.ask)).toEqual(otherSelections.map(row => row.itemId));
  expect(obj((obj(answer.choice).picks as JsonObject[])[0]).other_text).toBe(otherWords);
  expect(obj(answer.choice).note).toBe(WORDS);
  // Unresolved Other needs an explicit fresh pick. Register/refresh through the CLI and relay owner chat.
  set.id = 'resolved-motion';
  stampOptionSet(root, read(root), set);
  const resolved = 'evidence/interview/resolved-motion.json';
  writeFileSync(join(root, resolved), JSON.stringify(set, null, 2) + '\n');
  const refreshed = await cli(root, ['interview-options', 'motion', root, '--file', resolved]);
  expect(refreshed.exit, refreshed.stderr).toBe(0);
  const current = await open(root, ['--question', 'motion']);
  const resolvedShown = await publication(root, current.url, 0);
  expect(current.lines).toContain(`job: option-set motion/resolved-motion published (publication ${resolvedShown.head.publicationId})`);
  expect(resolvedShown.asks).toEqual([]);
  const resolvedWords = join(root, 'resolved-words.txt');
  writeFileSync(resolvedWords, WORDS);
  const resolvedPicks = selections.flatMap(row => ['--pick', `${String(row.itemId)}=${String(row.optionId)}`]);
  const ingested = await cli(root, [
    'interview-answer', 'motion', root,
    '--set', resolved,
    '--sha256', jobHash(readFileSync(join(root, resolved))),
    '--by', 'synthetic-owner',
    '--owner-chat', resolvedWords,
    '--said-at', new Date(Date.now() - 500).toISOString(),
    '--relayed-by', 'synthetic-operator',
    ...resolvedPicks,
  ]);
  expect(ingested.exit, ingested.stderr).toBe(0);
  const resolvedAnswer = collectItems(read(root), { collection: null }).find(item => item.id === 'motion')!.raw;
  const resolvedPick = obj(arr(obj(obj(resolvedAnswer).choice).picks)[0]);
  expect(resolvedPick.shown).toEqual({ label: 'Spine', effect: '24' });
  await reviseAfterAnswer(root, 'motion', '기록된 선택에 기존 모션 계획이 맞는지 확인했어요.');
  await checked(root);
}, 60_000);
