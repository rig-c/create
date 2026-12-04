import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, readFileSync, rmSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { recordCommand } from '../src/record.ts';
import { arr, fixture, obj } from './fixtures.ts';

const PARTS_ROOT = 'outputs/parts/rig';
const PAINTING = 'inputs/painting.png';
const CONFIG = 'specs/rig/config.json';
const REQUIREMENTS = 'specs/rig/interview-requirements.json';
const KEYPOINTS = 'specs/rig/keypoints.json';
const PROPOSAL = 'scratch/keypoints-proposal';
const RECEIPT = 'specs/rig/propose-write-config.json';
const STAGED = 'outputs/rig.next';

test('#1453 record rig binds the Parts proposal receipt and refuses a later config edit', () => {
  // Start at the worked example's motion boundary, before a rig or any downstream output was recorded.
  const dir = fixture(project => {
    project.stage = 'motion';
    project.current = { parts: obj(project.current).parts };
    project.advances = arr(project.advances).filter(row => ['rigging', 'motion'].includes(String(obj(row).stage)))
      .map(row => ({ ...obj(row), signoffs_before: [], signoff: null }));
    project.signoffs = [];
    const plan = obj(project.plan);
    plan.steps = arr(plan.steps).filter(row => obj(row).phase === 'rig');
    const interview = obj(project.interview);
    interview.step_plans = arr(interview.step_plans).filter(row => obj(row).step !== 'direction');
    const post = obj(interview.post);
    post.held = false;
    post.date = null;
    for (const row of arr(post.items).map(obj)) {
      row.guide = null;
      row.history = [];
    }
  }, 'example-current/project.json');
  for (const kind of ['rig', 'motion', 'direction']) rmSync(join(dir, 'outputs', kind), { recursive: true, force: true });
  cpSync(join(import.meta.dir, 'fixtures/rig-keypoints-receipt/keypoints.json'), join(dir, KEYPOINTS));

  const partsCli = Bun.fileURLToPath(import.meta.resolve('@rig-c/parts/bin/rig-parts.cjs'));
  const parts = (...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, partsCli, ...args], {
      cwd: dir,
      env: {
        ...process.env,
        PATH: [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH ?? ''].join(delimiter),
        SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
      },
      stdout: 'pipe', stderr: 'pipe', timeout: 20_000,
    });
    expect(result.exitCode, `Parts ${args[0]}\n${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const digest = (path: string) => createHash('sha256').update(readFileSync(join(dir, path))).digest('hex');

  // The fixture already attaches every part. Keep those authored attachments while Parts verifies the config bytes.
  parts('propose', '--parts', PARTS_ROOT, '--source', PAINTING, '--out', PROPOSAL,
    '--keypoints', KEYPOINTS, '--write-config', CONFIG, '--only-missing',
    '--no-bust', 'The synthetic keypoints fixture has no bust landmarks.');
  const produced = join(dir, PROPOSAL, basename(RECEIPT));
  const receipt = readFileSync(produced);
  expect(JSON.parse(receipt.toString('utf8'))).toMatchObject({
    spec: 'rig-parts-propose-write-config/1',
    operation: 'propose --write-config',
    keypoints: { file: basename(KEYPOINTS), sha256: digest(KEYPOINTS) },
    config: { file: basename(CONFIG), sha256: digest(CONFIG) },
  });
  cpSync(produced, join(dir, RECEIPT));

  parts('rig', '--config', CONFIG, '--parts', PARTS_ROOT, '--out', STAGED);
  parts('check', '--rig', STAGED, '--parts', PARTS_ROOT, '--source', PAINTING, '--requirements', REQUIREMENTS,
    '--out', `${STAGED}/check`, '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');

  const record = recordCommand(['rig', dir, '--from', STAGED, '--config', CONFIG,
    '--keypoints-receipt', RECEIPT, '--keypoints', KEYPOINTS, '--json'], EXAMPLE_NOW);
  expect(record.exit, record.stderr || record.stdout).toBe(0);
  expect(JSON.parse(record.stdout)).toMatchObject({
    keypoints_receipt_required: true,
    keypoints_receipt: {
      receipt: { path: RECEIPT, sha256: createHash('sha256').update(receipt).digest('hex') },
      keypoints: { path: KEYPOINTS, sha256: digest(KEYPOINTS) },
    },
  });
  const check = () => checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(check()).toMatchObject({ ok: true, refusals: [], warnings: [] });

  appendFileSync(join(dir, CONFIG), '\n');
  const changed = check();
  expect(changed.ok).toBe(false);
  expect(changed.refusals).toContainEqual(expect.objectContaining({
    code: 'RIG_KEYPOINTS_RECEIPT_DIGEST_MISMATCH',
    path: 'current.rig.keypoints_receipt.config',
  }));
}, 75_000);
