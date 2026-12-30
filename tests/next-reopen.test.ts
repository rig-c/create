import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nextProject } from '../src/next.ts';
import { testClock } from './clock.ts';
import { plantLegacyReopen, arr, obj, fixture } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHECKPOINTS_DIR, CHAIN_NOW, expectRetiredVerdict } from './next-test-helpers.ts';
import { retainChainRigV1Approval } from './next-reopen-fixture.ts';

afterEach(() => testClock.reset());

test('#656 after a reopen to rigging-interview with a lapsed post-interview signoff, next shows post-interview as future work without job open --plan', () => {
  const dir = join(realpathSync(tempDir()), 'reopen-rigging-interview-lapsed-post');
  cpSync(join(CHECKPOINTS_DIR, '4-direction-post'), dir, { recursive: true });
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Reopen to rigging-interview.\n');
  const reopenAt = Date.parse('2026-11-06T02:00:00Z');
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'rigging-interview', { by: 'owner', wordsFile: words });

  const report = nextProject(dir, reopenAt);
  expect(report.stage).toBe('rigging');
  expect(report.effective_stage).toBe('rigging');
  expect(report.refusals).toEqual([]);

  const postMoves = report.moves.filter(m => m.awaits === 'signoffs[stage=post-interview]');
  expect(postMoves).toHaveLength(1);
  expect(postMoves[0]).toMatchObject({
    role: 'human',
    field: 'reopens[0]',
    awaits: 'signoffs[stage=post-interview]',
    command: null,
    lapse: expect.objectContaining({ code: 'REOPEN_SIGNOFF_LAPSED' }),
  });

  expect(postMoves[0]).not.toHaveProperty('review_act');
  const rigMoves = report.moves.filter(m => m.awaits === 'signoffs[stage=rigging-interview]');
  expect(rigMoves.some(m => m.command?.includes('--plan'))).toBe(false);
  expect(rigMoves.some(m => m.role === 'human' && m.command?.includes('signoff rigging-interview') && m.command.includes('--owner-chat'))).toBe(true);
});

test.each([
  { label: 'an unmet motion bar', motion: 'in-progress', advance: false },
  { label: 'every bar met', motion: 'done', advance: true },
])('#754 next at rigging with $label does not offer job open --rig', ({ motion, advance }) => {
  const dir = join(tempDir(), 'rigging-rig-open');
  cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  project.stage = 'rigging';
  project.advances = arr(project.advances).filter(entry => obj(entry).stage !== 'rig-review');
  arr(obj(project.plan).steps).map(obj).find(step => step.id === 'motion')!.status = motion;
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  const report = nextProject(dir, CHAIN_NOW);
  expect(report.effective_stage).toBe('rigging');
  expect(report.moves.some(move => (move.command ?? '').includes('job open') && (move.command ?? '').includes('--rig'))).toBe(false);
  expect(report.moves.some(move => move.command === `rig-create advance motion ${dir}`)).toBe(advance);
  // #681: motion has no checkpoint, so it goes from in-progress straight to done.
  if (!advance) expect(report.moves.map(move => move.command)).toContain(`rig-create step-status motion done ${dir} --by agent`);
});

test('#773 a reopened rigging reports retired draft review and registration without suggesting current writes', () => {
  const dir = join(tempDir(), 'reopen-draft');
  cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
  testClock.set(new Date(CHAIN_NOW));
  const file = join(dir, 'project.json');
  retainChainRigV1Approval(file);
  const reopenAt = CHAIN_NOW + 2000;
  const reopenWords = join(dir, 'reopen-words.txt');
  writeFileSync(reopenWords, 'Reopen rigging to rebuild the synthetic rig.\n');
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'rigging', { by: 'owner', wordsFile: reopenWords });
  // Finish the reopened rig steps so only the draft decides which registration moves show.
  const reopened = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  for (const step of arr(obj(reopened.plan).steps).map(obj)) if (step.phase === 'rig') step.status = 'done';
  writeFileSync(file, `${JSON.stringify(reopened, null, 2)}\n`);

  // A compiled draft built after the reopen, with no verdict yet.
  const draftId = 'reopened';
  const draft = `derived/drafts/${draftId}`;
  cpSync(join(dir, 'derived/drafts/chain/input'), join(dir, draft, 'out'), { recursive: true });
  for (const file of ['config.json', 'interview-requirements.json']) cpSync(join(dir, 'derived/drafts/chain', file), join(dir, draft, file));
  cpSync(join(REPO, 'tests/fixtures/rig-registration/rig'), join(dir, draft, 'out/rig'), { recursive: true });
  cpSync(join(REPO, 'tests/fixtures/rig-registration/build'), join(dir, draft, 'out/check/build'), { recursive: true });
  expect(seedRetainedDraft([draftId, dir, '--config', `${draft}/config.json`, '--from', `${draft}/out`,
    '--parts', `${draft}/out`], reopenAt + 500).exit).toBe(0);

  const report = nextProject(dir, reopenAt + 1000);
  expect(report.refusals).toEqual([]);
  expectRetiredVerdict(report, `drafts[${draftId}]`);
  expect(report.moves).toContainEqual(expect.objectContaining({
    role: 'agent', field: 'versions', awaits: 'versions', command: null,
    act: expect.stringContaining('Numbered rig registrations are read-only.'),
  }));
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  writeFileSync(file, JSON.stringify({ ...project, current: {} }));
  const withCurrent = nextProject(dir, reopenAt + 1000);
  expect(withCurrent.refusals).toEqual([]);
  expect(withCurrent.moves.some(move => move.review_act?.kind === 'review-verdict')).toBe(false);
  expect(withCurrent.awaits).not.toContain(`drafts[${draftId}]`);
  expect(withCurrent.moves).toContainEqual(expect.objectContaining({
    field: 'current.rig', role: 'producer', command: expect.stringContaining('rig-parts rig --config'),
    act: expect.stringContaining('Draft bones, meshes, regions, motion with rig-parts propose'),
  }));
  expect(withCurrent.moves.find(move => move.field === 'current.rig')?.act)
    .toContain('include all four sections (bones, meshes, regions and motion) in a separate rig config');
  expect(withCurrent.moves.some(move => move.command?.startsWith('rig-create rig-version '))).toBe(false);
});

test.each([
  ['accepted', 'REOPEN_STAGE_UNKNOWN'],
  ['rigging', 'REOPEN_NOT_PASSED'],
] as const)('#1702 next refuses a premature or invalid reopen to %s without rewriting history', (stage, code) => {
  const dir = fixture(project => {
    project.reopens = [{
      stage, from_stage: 'parts', by: 'owner', at: '2000-01-01T00:00:00Z',
      verbatim: 'Revisit the stage.', steps_before: [],
    }];
  });
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  expect(nextProject(dir, CHAIN_NOW).refusals).toContainEqual(expect.objectContaining({ code, field: 'reopens[0]' }));
  expect(readFileSync(file)).toEqual(before);
});
