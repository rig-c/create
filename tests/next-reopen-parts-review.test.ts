import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { testClock } from './clock.ts';
import { seedStoredVerdict } from './historical-review-fixture.ts';
import { plantLegacyReopen, arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDraft, seedRetainedRigVersion } from './numbered-seed.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHECKPOINTS_DIR, CHAIN_NOW, runMainCapture, expectRetiredVerdict } from './next-test-helpers.ts';
import { retainChainRigV1Approval } from './next-reopen-fixture.ts';

afterEach(() => testClock.reset());

test('#587 after a parts-review reopen, next reports the retired verdict gate on a retained draft', () => {
  const dir = join(realpathSync(tempDir()), 'reopen-parts-review-draft-verdict');
  cpSync(join(CHECKPOINTS_DIR, '3-rig-review'), dir, { recursive: true });
  const file = join(dir, 'project.json');
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Synthetic owner words.\n');

  // Record accepted rig v1, register rig v2, and bounce rig v2 so both REOPEN_VERDICT_LAPSED and FEEDBACK_OPEN are live warnings after reopen.
  const ownerWords = readFileSync(words, 'utf8');
  testClock.set(new Date(CHAIN_NOW));
  retainChainRigV1Approval(file);

  cpSync(join(REPO, 'tests/fixtures/rig-registration'), join(dir, 'rebuild-source'), { recursive: true });
  const putSource = (path: string, value: unknown): void =>
    writeFileSync(
      join(dir, 'rebuild-source', path),
      typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
    );
  putSource('config.json', { key: 'synthetic', requirements: 'requirements.json' });
  putSource('requirements.json', {
    spec: 'spine-parts-requirements/1',
    fps: 4,
    requirements: [],
    setup_painting: { required: true },
  });
  putSource('adapter.json', []);
  cpSync(join(dir, 'derived/drafts/chain/input'), join(dir, 'rebuild-source/parts'), { recursive: true });
  cpSync(join(dir, 'outputs/v1/out/check/build/skeleton.model.json'), join(dir, 'rebuild-source/build/skeleton.model.json'));
  const v2Iso = new Date(CHAIN_NOW + 1000).toISOString();
  putSource('at-source.json', { finished_at: v2Iso });
  putSource('run.json', {
    spec: 'rigc-run/1',
    package: { name: 'rig-c', version: '3.4.1' },
    command: 'build',
    started_at: v2Iso,
    finished_at: v2Iso,
    inputs: [
      { role: 'rig', path: '../rig/rig.json', sha256: '1'.repeat(64) },
      { role: 'motion', path: '../rig/motion.json', sha256: '2'.repeat(64) },
    ],
    outputs: [
      { path: '../compile-report.json', sha256: '3'.repeat(64) },
      { path: 'skeleton.model.json', sha256: '4'.repeat(64) },
    ],
  });
  expect(
    seedRetainedRigVersion(
      [
        '2',
        dir,
        '--parts',
        'rebuild-source/parts',
        '--rig',
        'rebuild-source/rig',
        '--build',
        'rebuild-source/build',
        '--idle',
        'rebuild-source/idle',
        '--config',
        'rebuild-source/config.json',
        '--path-adapter',
        'rebuild-source/adapter.json',
        '--compile-report',
        'rebuild-source/compile-report.json',
        '--toolchain-lock',
        'rebuild-source/package-lock.json',
        '--run-record',
        'rebuild-source/run.json',
        '--at-source',
        'rebuild-source/at-source.json',
        '--at-pointer',
        '/finished_at',
        '--by',
        'registrant',
      ],
      CHAIN_NOW + 1000,
    ).exit,
  ).toBe(0);

  testClock.set(new Date(CHAIN_NOW + 2000));
  seedStoredVerdict(dir, 2, {
    review: 'rig-review',
    verdict: 'bounced',
    by: 'user',
    at: CHAIN_NOW + 2000,
    verbatim: ownerWords,
    source: 'synthetic bounce',
    on_items: [{ id: 'rig_type', answer_was: 'user' }],
  });

  // Reopen parts-review, seed the retained draft, then record its structure and diff evidence.
  const reopenAt = CHAIN_NOW + 3000;
  testClock.set(new Date(reopenAt));
  plantLegacyReopen(dir, 'parts-review', { by: 'user', wordsFile: words });

  const draftId = 'chain-reopened';
  cpSync(join(dir, 'derived/drafts/chain'), join(dir, `derived/drafts/${draftId}`), { recursive: true });
  expect(
    seedRetainedDraft(
      [
        draftId,
        dir,
        '--config',
        `derived/drafts/${draftId}/config.json`,
        '--from',
        `derived/drafts/${draftId}/out`,
        '--parts',
        `derived/drafts/${draftId}/input`,
      ],
      reopenAt + 1000,
    ).exit,
  ).toBe(0);
  expect(
    runMainCapture(
      ['structure-snapshot', dir, '--draft', draftId, '--out', `evidence/structure-${draftId}.json`],
      reopenAt + 2000,
    ),
  ).toMatchObject({ code: 0, stderr: '' });
  const diffReport = JSON.parse(readFileSync(join(dir, 'evidence/diff-components.json'), 'utf8')) as {
    components: { id: string }[];
  };
  const triagePath = join(dir, 'evidence/diff-triage.json');
  writeFileSync(
    triagePath,
    `${JSON.stringify(
      {
        components: Object.fromEntries(
          diffReport.components.map(c => [c.id, { status: 'in-painting', why: 'synthetic component' }]),
        ),
      },
      null,
      2,
    )}\n`,
  );
  expect(
    runMainCapture(
      ['diff-classes', dir, '--diff-report', 'evidence/diff-components.json', '--triage-file', 'evidence/diff-triage.json', '--by', 'agent'],
      reopenAt + 3000,
    ),
  ).toMatchObject({ code: 0, stderr: '' });

  const checked = checkProject(dir, undefined, { now: reopenAt + 4000, readOnly: true });
  expect(checked.refusals).toEqual([]);
  expect(checked.warnings.map(w => w.code)).toContain('FEEDBACK_OPEN');
  expect(checked.warnings.map(w => w.code)).toContain('REOPEN_VERDICT_LAPSED');

  const beforeNext = readFileSync(file);
  for (const withFeedbackOpen of [true, false]) {
    if (!withFeedbackOpen) {
      const current = JSON.parse(beforeNext.toString('utf8')) as JsonObject;
      current.versions = arr(current.versions).filter(v => obj(v).n !== 2);
      writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
    }
    const snapshot = readFileSync(file);
    const report = nextProject(dir, reopenAt + 4000);
    expect(readFileSync(file)).toEqual(snapshot);
    expect(report.stage).toBe('parts');
    expect(report.effective_stage).toBe('parts');
    expect(report.refusals).toEqual([]);
    expect(report.awaits).toEqual([`review_acts[kind=parts-verdict,draft_id=${draftId}]`]);
    expect(report.moves.some(m => m.command?.includes('rig-version'))).toBe(false);
    expect(report.moves).toHaveLength(1);
    expectRetiredVerdict(report, `review_acts[kind=parts-verdict,draft_id=${draftId}]`);
  }
});
