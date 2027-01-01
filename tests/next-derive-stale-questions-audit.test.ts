import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectItems, type CheckReport } from '../src/check.ts';
import { ChoiceError, optionFile, sha256 } from '../src/choices.ts';
import { deriveContext, type StageWork } from '../src/next-derive-context.ts';
import { deriveLapses } from '../src/next-derive-lapses.ts';
import { interviewQuestionMoves, runnableNextMoves } from '../src/next-derive-questions.ts';
import { NEXT_SCHEMA } from '../src/next-report.ts';
import type { JsonObject } from '../src/templates.ts';

const roots: string[] = [];
const question = 'post_composition';
const pendingPath = 'pending.json';
const stage = 'post-interview';

function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'create-questions-audit-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function pendingProject(binding: JsonObject) {
  const project = {
    current: { rig: {}, motion: {} },
    interview: { post: { items: [{ id: question, pending_options: binding }] } },
  };
  return { project, items: collectItems(project, { collection: null }) };
}

function retainedSet(id: string): Buffer {
  return Buffer.from(JSON.stringify({
    id, stage,
    asks: [{ id: question, options: [{ id: 'fixed', kind: 'value', label: 'Fixed', effect: 'Keep framing', fragment: { compose: {} } }] }],
  }));
}

function prompt(dir: string, binding: JsonObject): string {
  const { items } = pendingProject({ path: pendingPath, ...binding });
  return interviewQuestionMoves(dir, items, stage)[0]!.act;
}

function optionFileRefusal(dir: string, binding: JsonObject): ChoiceError {
  try {
    optionFile(dir, { path: pendingPath, ...binding });
  } catch (error) {
    if (error instanceof ChoiceError) return error;
    throw error;
  }
  throw new Error('Expected a retained option file refusal');
}

test('#1739 RED changed bytes cannot supply the pending set ID', () => {
  const dir = root();
  const binding = { sha256: sha256(retainedSet('original')) };
  writeFileSync(join(dir, pendingPath), retainedSet('replacement'));

  const error = optionFileRefusal(dir, binding);
  expect([error.code, error.message]).toEqual([
    'INTERVIEW_OPTIONS_FILE', 'retained option bytes changed; restore the original retained option file',
  ]);
  expect(prompt(dir, binding)).toContain('(option set pending.json)');
});

test('#1739 RED duplicate escaped keys cannot supply the pending set ID', () => {
  const dir = root();
  const bytes = Buffer.from(String.raw`{"id":"first","\u0069d":"second"}`);
  writeFileSync(join(dir, pendingPath), bytes);
  const binding = { sha256: sha256(bytes) };

  const error = optionFileRefusal(dir, binding);
  expect([error.code, error.message]).toEqual([
    'INTERVIEW_OPTIONS_FILE', 'pending.json: retain one value per JSON key; restore the original retained option file',
  ]);
  expect(prompt(dir, binding)).toContain('(option set pending.json)');
});

test('#1739 RED escaped filesystem binding cannot supply the pending set ID', () => {
  const dir = root();
  const outside = root();
  const bytes = retainedSet('outside');
  writeFileSync(join(outside, pendingPath), bytes);
  symlinkSync(join(outside, pendingPath), join(dir, pendingPath));
  const binding = { sha256: sha256(bytes) };

  const error = optionFileRefusal(dir, binding);
  expect([error.code, error.message]).toEqual([
    'INTERVIEW_OPTIONS_FILE', 'symlinks and nonregular files are not supported; restore the original retained option file',
  ]);
  expect(prompt(dir, binding)).toContain('(option set pending.json)');
});

test('#1739 RED invalid UTF-8 cannot supply the pending set ID', () => {
  const dir = root();
  const bytes = Buffer.concat([Buffer.from('{"id":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  writeFileSync(join(dir, pendingPath), bytes);
  const binding = { sha256: sha256(bytes) };

  expect(optionFileRefusal(dir, binding).code).toBe('INTERVIEW_OPTIONS_FILE');
  expect(prompt(dir, binding)).toContain('(option set pending.json)');
});

test('#1739 RED preview uses the retained ID even when a binding carries a stale ID', () => {
  const dir = root();
  const bytes = retainedSet('retained-set');
  writeFileSync(join(dir, pendingPath), bytes);
  const { project, items } = pendingProject({ path: pendingPath, sha256: sha256(bytes), id: 'stale-set' });
  const moves = runnableNextMoves(dir, project, stage, interviewQuestionMoves(dir, items, stage));

  expect(moves.find(move => move.command?.includes('candidate open'))?.command).toContain('--set retained-set');
  expect(moves.find(move => move.role === 'human')?.act).toContain('(option set retained-set)');
});

test('a retained singleton ask supplies its ID and keeps owner chat and preview independent', () => {
  const dir = root();
  const bytes = retainedSet('retained-set');
  writeFileSync(join(dir, pendingPath), bytes);
  const { project, items } = pendingProject({ path: pendingPath, sha256: sha256(bytes) });
  const moves = runnableNextMoves(dir, project, stage, interviewQuestionMoves(dir, items, stage));
  expect(moves.map(move => move.command?.split(' ').slice(0, 3).join(' ') ?? null)).toEqual([
    'rig-create candidate open', null, 'rig-create interview-answer post_composition', 'rig-create job open',
  ]);
  expect(moves[1]?.act).toContain('(option set retained-set)');
  expect(moves[2]?.command).toContain('--pick');
});

test('a missing option file retains the named reader refusal and the path fallback', () => {
  const dir = root();
  const binding = { sha256: sha256(retainedSet('missing')) };
  expect(optionFileRefusal(dir, binding).code).toBe('INTERVIEW_OPTIONS_FILE');
  expect(prompt(dir, binding)).toContain('(option set pending.json)');
});

const signedAt = '2026-01-01T00:00:00.000Z';
const reopenedAt = '2026-01-02T00:00:00.000Z';
const signoff = { stage: 'rigging', checkpoint: 'bones', by: 'owner', at: signedAt, verbatim: 'Looks good' };
const reopen = { id: 'redo', stage: 'rigging', from_stage: 'rig-review', by: 'owner', at: reopenedAt,
  verbatim: 'Redo the rig', steps_before: [] };

function lapseMoves(project: JsonObject, amendments?: CheckReport['amendments']) {
  const dir = root();
  const report: CheckReport = {
    ok: true, project_dir: dir, stage: 'rigging', effective_stage: 'rigging',
    parts: null, derived: null, invariants: null, provenance: [], feedback: [], refusals: [], warnings: [], amendments,
  };
  const context = deriveContext(dir, project, report, Date.parse(reopenedAt), [], false, [], false, NEXT_SCHEMA, () => '');
  const work: StageWork = {
    moves: [], awaitsList: [], addAwait: target => work.awaitsList.push(target),
    allowPostOptions: false, hasStaleApprovalStep: () => false,
  };
  deriveLapses(context, work);
  return work;
}

test('#1739 RED reopen lapse preserves record indices across malformed rows', () => {
  const { moves, awaitsList } = lapseMoves({ stage: 'rigging', signoffs: [null, signoff], reopens: [null, reopen] });
  const message = `signoffs[1]: the rigging checkpoint bones sign-off was voided by the reopen to rigging at ${reopenedAt} (reopens[1]); retain the lapsed signature and use step-status to continue progress`;
  expect(awaitsList).toEqual(['signoffs[checkpoint=bones]']);
  expect(moves).toEqual([{
    role: 'human', field: 'reopens[1]', awaits: 'signoffs[checkpoint=bones]', command: null,
    act: `REOPEN_SIGNOFF_LAPSED: ${message}`,
    lapse: { code: 'REOPEN_SIGNOFF_LAPSED', source_field: 'reopens[1]', target_field: 'signoffs[1]', reopen_id: 'redo', message },
  }]);
});

test('a dense singleton reopen retains checkpoint guidance and its original metadata', () => {
  const { moves } = lapseMoves({ stage: 'rigging', signoffs: [signoff], reopens: [reopen] });
  expect(moves).toHaveLength(1);
  expect(moves[0]).toMatchObject({
    awaits: 'signoffs[checkpoint=bones]', command: null,
    lapse: { code: 'REOPEN_SIGNOFF_LAPSED', source_field: 'reopens[0]', target_field: 'signoffs[0]', reopen_id: 'redo' },
  });
});

test('#1739 RED an amended verdict uses its recorded version index even after a malformed sibling', () => {
  const historicalRig = { kind: 'rig', n: 1, at: signedAt,
    verdicts: [{ review: 'rig-review', by: 'owner', verdict: 'accepted', at: signedAt }] };
  const rebuiltAt = '2026-01-03T00:00:00.000Z';
  const replacementRig = { kind: 'rig', n: 2, at: rebuiltAt,
    verdicts: [{ review: 'rig-review', by: 'owner', verdict: 'accepted', at: rebuiltAt }] };
  const { moves } = lapseMoves({
    stage: 'rigging', reopens: [reopen], versions: [null, historicalRig, replacementRig],
  }, [{
    path: 'amendments[0]', target: { kind: 'config-field', id: 'rig', stage: 'rigging' },
    lapsed: [{ path: 'versions[1].verdicts[0]', stage: 'rig-review', reason: 'no binding proves independence' }],
    upstream: [], keep_by_binding: [],
  }]);
  expect(moves.filter(move => move.lapse?.code === 'AMENDED_STEP')).toEqual([]);
});

test('own prototype-like JSON keys do not shadow the retained set ID', () => {
  const dir = root();
  const bytes = Buffer.from('{"__proto__":{"id":"shadow"},"constructor":{},"id":"retained-set"}');
  writeFileSync(join(dir, pendingPath), bytes);
  expect(prompt(dir, { sha256: sha256(bytes) })).toContain('(option set retained-set)');
});

test('#1739 RED checkpoint text cannot replace the reopen cited by the warning', () => {
  const checkpoint = 'custom (reopens[0]); marker';
  const earlier = { ...reopen, id: 'unrelated', stage: 'post-interview',
    from_stage: 'post', at: '2026-01-01T12:00:00.000Z' };
  const { moves } = lapseMoves({
    stage: 'rigging', signoffs: [{ ...signoff, checkpoint }], reopens: [earlier, reopen],
  });
  expect(moves).toHaveLength(1);
  expect(moves[0]).toMatchObject({
    awaits: `signoffs[checkpoint=${checkpoint}]`,
    lapse: { code: 'REOPEN_SIGNOFF_LAPSED', source_field: 'reopens[1]', reopen_id: 'redo' },
  });
});

test('#1739 RED a lapsed post verdict retains its recorded review after a malformed sibling', () => {
  const { moves } = lapseMoves({
    stage: 'direction-review',
    reopens: [{ ...reopen, stage: 'direction-review', from_stage: 'accepted' }],
    versions: [{ kind: 'post', n: 2, at: signedAt, verdicts: [
      null,
      { review: 'direction-review', verdict: 'accepted', by: 'owner', at: signedAt },
      { review: 'rig-review', verdict: 'provisional', by: 'agent', at: signedAt },
    ] }],
  });
  expect(moves).toHaveLength(1);
  expect(moves[0]).toMatchObject({
    awaits: 'versions[n=2].verdicts[review=direction-review]',
    lapse: { code: 'REOPEN_VERDICT_LAPSED', target_field: 'versions[v2].verdicts[1]' },
  });
});

test('#1739 RED ambiguous or overflowing version numbers cannot route a post lapse to another verdict', () => {
  const post = { kind: 'post', n: 2, at: signedAt,
    verdicts: [{ review: 'direction-review', verdict: 'accepted', by: 'owner', at: signedAt }] };
  const rig = { kind: 'rig', n: 2, at: signedAt,
    verdicts: [{ review: 'rig-review', verdict: 'provisional', by: 'agent', at: signedAt }] };
  for (const versions of [[rig, post], [post, rig], [{ ...post, n: 1e100 }]]) {
    const { moves } = lapseMoves({ stage: 'direction-review', versions,
      reopens: [{ ...reopen, stage: 'direction-review', from_stage: 'accepted' }] });
    expect(moves.filter(move => move.lapse?.code === 'REOPEN_VERDICT_LAPSED')).toEqual([]);
  }
});

test('#1739 RED a sparse signoff array preserves the original checkpoint index', () => {
  const signoffs: JsonObject[] = [];
  signoffs[2] = signoff;
  const { moves } = lapseMoves({ stage: 'rigging', signoffs, reopens: [reopen] });
  expect(moves[0]).toMatchObject({
    awaits: 'signoffs[checkpoint=bones]',
    lapse: { code: 'REOPEN_SIGNOFF_LAPSED', target_field: 'signoffs[2]' },
  });
});
