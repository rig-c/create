import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectionAnswerCommand } from '../src/collection-answer.ts';
import { checkCollection } from '../src/pins-check.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

const CURRENT_STAGES = ['parts', 'reference', 'members', 'motion', 'direction', 'accepted', 'paused'];
const HISTORICAL_STAGES = ['interview', 'plan-approved', 'reference', 'members', 'post-interview', 'post', 'direction-review', 'accepted', 'paused'];
const AT = '2026-11-29T01:00:00.000Z';
const ANSWER_PATH = 'interview.questions[composition].answer';
const POST_PATH = 'interview.post.items[post_timing].guide';

function signoff(stage: string): JsonObject {
  return { stage, checkpoint: null, by: 'owner', at: AT, verbatim: 'Synthetic signoff.' };
}

function deferred(until_stage: string): JsonObject {
  return { deferred: { by: 'owner', at: AT, reason: 'Synthetic deferral.', until_stage } };
}

function root(stage: string, stage_values: string[], answer: JsonObject | null = null): JsonObject {
  return {
    schema: 'rig-create/collection@0',
    stage,
    stage_values,
    signoffs: [],
    members: [],
    versions: [],
    interview: {
      questions: [{ id: 'composition', scope: 'collection', answer, history: [] }],
      post: { items: [{ id: 'post_timing', guide: null }] },
    },
  };
}

function fixture() {
  const dir = tempDir();
  const file = join(dir, 'collection.json');
  const write = (record: JsonObject) => writeFileSync(file, JSON.stringify(record));
  const defer = (stage: string) => collectionAnswerCommand(
    ['composition', dir, '--by', 'owner', '--defer-until', stage, '--reason-file', 'reason.txt'], Date.parse(AT),
  );
  writeFileSync(join(dir, 'reason.txt'), 'Synthetic deferral.');
  return { dir, file, write, defer };
}

test('the root init template has canonical cursor values and check reads either exact stage list', () => {
  const { dir, write } = fixture();
  const template = readTemplate('collection.json');
  expect(template.stage).toBe('parts');
  expect(template.stage_values).toEqual(CURRENT_STAGES);
  for (const stage_values of [CURRENT_STAGES, HISTORICAL_STAGES, ['parts', 'members', 'reference', ...CURRENT_STAGES.slice(3)]]) {
    write(root('reference', stage_values, deferred('motion')));
    const report = checkCollection(dir);
    expect(report.stage).toBe('reference');
    expect(report.effective_stage).toBe('reference');
    expect(report.ok).toBe(true);
    expect(report.warnings.filter(f => f.path === 'stage_values').map(f => f.code)).toEqual(
      stage_values === CURRENT_STAGES || stage_values === HISTORICAL_STAGES ? [] : ['STAGE_VALUES_STALE'],
    );
  }

  write(root('rigging', CURRENT_STAGES));
  expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['STAGE_UNKNOWN']);
});

test.each([
  ['interview', 'parts', ANSWER_PATH, 'INTERVIEW_INCOMPLETE'],
  ['plan-approved', 'parts', ANSWER_PATH, 'COLLECTION_ITEM_SILENT'],
  ['post-interview', 'motion', POST_PATH, 'INTERVIEW_INCOMPLETE'],
  ['post', 'motion', POST_PATH, 'COLLECTION_ITEM_SILENT'],
  ['direction-review', 'direction', POST_PATH, 'COLLECTION_ITEM_SILENT'],
] as const)('reports %s as %s and checks its historical gate', (raw, stage, path, code) => {
  const { dir, file, write } = fixture();
  write(root(raw, HISTORICAL_STAGES, path === POST_PATH ? deferred('accepted') : null));
  const bytes = readFileSync(file, 'utf8');
  const report = checkCollection(dir);
  expect(report).toMatchObject({ stage, effective_stage: stage });
  expect(report.refusals).toEqual([expect.objectContaining({ path, code })]);
  expect(readFileSync(file, 'utf8')).toBe(bytes);
});

test.each(['post-interview', 'post'])('an answered historical %s root passes at motion without new signoffs', raw => {
  const { dir, write } = fixture();
  const collection = root(raw, HISTORICAL_STAGES, deferred('accepted'));
  const post = (collection.interview as JsonObject).post as JsonObject;
  post.items = [{ id: 'post_timing', guide: { by: 'owner', at: AT, delegated: false, verbatim: 'Each member chooses.', value: 'per-member' } }];
  write(collection);
  expect(checkCollection(dir)).toMatchObject({ stage: 'motion', effective_stage: 'motion', ok: true, refusals: [] });
});

test('paused reports retain historical signoff identity and use the origin on a canonical root', () => {
  const { dir, file, write } = fixture();
  const pause = {
    from_stage: 'post', stage: 'paused', by: 'owner', at: AT, verbatim: 'Synthetic pause.',
    signoff: { stage: 'paused', checkpoint: null, at: AT },
  };
  write({
    ...root('paused', HISTORICAL_STAGES, deferred('post')),
    signoffs: ['interview', 'plan-approved', 'reference', 'paused'].map(signoff),
    pauses: [pause],
  });
  const historicalBytes = readFileSync(file, 'utf8');
  const historical = checkCollection(dir);
  expect(historical).toMatchObject({ stage: 'paused', effective_stage: 'motion' });
  expect(historical.refusals).toEqual([expect.objectContaining({ path: POST_PATH, code: 'INTERVIEW_INCOMPLETE' })]);
  expect(historical.warnings).toEqual([expect.objectContaining({ path: ANSWER_PATH, code: 'COLLECTION_ANSWER_DEFERRED' })]);
  expect(readFileSync(file, 'utf8')).toBe(historicalBytes);

  write({ ...root('paused', CURRENT_STAGES, deferred('motion')), pauses: [{ ...pause, from_stage: 'members', signoff: null }] });
  const current = checkCollection(dir);
  expect(current).toMatchObject({ stage: 'paused', effective_stage: 'members', refusals: [] });
  expect(current.warnings).toEqual([expect.objectContaining({ path: ANSWER_PATH, code: 'COLLECTION_ANSWER_DEFERRED' })]);
});

test.each([
  ['post-interview', 'post', 'COLLECTION_ANSWER_DEFERRED'],
  ['post', 'post', 'INTERVIEW_INCOMPLETE'],
  ['post', 'post-interview', 'COLLECTION_ITEM_SILENT'],
  ['motion', 'post', 'INTERVIEW_INCOMPLETE'],
  ['post', 'motion', 'INTERVIEW_INCOMPLETE'],
  ['motion', 'direction-review', 'COLLECTION_ANSWER_DEFERRED'],
] as const)('checks cursor %s against deadline %s', (stage, deadline, code) => {
  const { dir, write } = fixture();
  write(root(stage, CURRENT_STAGES.includes(stage) ? CURRENT_STAGES : HISTORICAL_STAGES, deferred(deadline)));
  const report = checkCollection(dir);
  expect(report.stage).toBe('motion');
  expect([...report.refusals, ...report.warnings].filter(f => f.path === ANSWER_PATH).map(f => f.code)).toEqual([code]);
});

test('new deferral writes canonicalize the target and preserve the root cursor and old history values', () => {
  const { dir, file, write, defer } = fixture();
  const prior = deferred('post');
  write(root('interview', HISTORICAL_STAGES, prior));
  const before = readFileSync(file, 'utf8');
  expect(defer('post-interview').exit).toBe(0);
  expect(readFileSync(file, 'utf8')).toBe(before
    .replace(`"answer":${JSON.stringify(prior)}`, `"answer":${JSON.stringify(deferred('motion'))}`)
    .replace('"history":[]', `"history":[${JSON.stringify(prior)}]`));
  expect(checkCollection(dir)).toMatchObject({ stage: 'parts', effective_stage: 'parts', ok: true });

  write(root('members', CURRENT_STAGES, null));
  expect(defer('post').exit).toBe(0);
  expect(readFileSync(file, 'utf8')).toContain(`"answer":${JSON.stringify(deferred('motion'))}`);
  expect(checkCollection(dir)).toMatchObject({ stage: 'members', effective_stage: 'members', ok: true });

  for (const stage of ['post-interview', 'motion']) {
    write(root(stage, stage === 'motion' ? CURRENT_STAGES : HISTORICAL_STAGES));
    const bytes = readFileSync(file, 'utf8');
    expect(() => defer('post')).toThrow(expect.objectContaining({ code: 'ANSWER_MALFORMED' }));
    expect(readFileSync(file, 'utf8')).toBe(bytes);
  }
});
