import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, byId, fixture, obj } from './fixtures.ts';

const PARTS_ROOT = 'outputs/parts/rig';
const PAINTING = 'inputs/painting.png';
const CONFIG = 'specs/rig/config.json';
const REQUIREMENTS = 'specs/rig/interview-requirements.json';
const KEYPOINTS = 'specs/rig/keypoints.json';
const PROPOSAL = 'scratch/keypoints-proposal';
const RECEIPT = 'specs/rig/propose-write-config.json';
const STAGED = 'outputs/rig.next';

function beforeRig({ keepBust = false }: { keepBust?: boolean } = {}): string {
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
    if (keepBust) {
      const meshes = byId(arr(interview.waypoints), 'meshes');
      obj(obj(meshes.guide).agent_decision).value = {};
    }
    const post = obj(interview.post);
    post.held = false;
    post.date = null;
    for (const row of arr(post.items).map(obj)) {
      row.guide = null;
      row.history = [];
    }
  }, 'example-current/project.json');
  for (const kind of ['rig', 'motion', 'direction']) rmSync(join(dir, 'outputs', kind), { recursive: true, force: true });
  return realpathSync(dir);
}

test('#1536 next drafts the rig with an explicit bust choice and keeps the recorded Parts config', () => {
  const dir = beforeRig({ keepBust: true });
  const assembly = join(dir, 'specs/rig/assemble.json');
  const rigConfig = join(dir, CONFIG);
  const original = readFileSync(assembly);
  writeFileSync(rigConfig, original);
  const projectPath = join(dir, 'project.json');
  const before = readFileSync(projectPath);
  const json = JSON.parse(nextCommand([dir, '--json'], EXAMPLE_NOW).stdout) as NextReport;
  const text = nextCommand([dir], EXAMPLE_NOW).stdout;
  const move = json.moves.find(entry => entry.command?.includes('rig-parts rig --config '));
  expect(move?.command).toBe(`(cd ${shellWord(dir)} && rig-parts rig --config ${CONFIG} --parts ${PARTS_ROOT} --out ${STAGED})`);
  expect(text).toContain('include all four sections (bones, meshes, regions and motion) in a separate rig config');
  expect(text).not.toMatch(/bust-landmarks --from-act|temporary --no-bust/);
  expect(text).toContain('apex_r');
  expect(text).toContain('apex_l');
  const proposal = text.split('\n').map(line => line.trim()).find(line => line.startsWith('rig-parts propose '));
  if (!proposal) throw new Error(text);
  expect(proposal).not.toContain('--write-config');
  const env = { ...process.env, PATH: [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'),
    process.env.PATH ?? ''].join(delimiter), SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  const shell = (command: string) => Bun.spawnSync(['sh', '-c', command], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe', timeout: 20_000 });
  cpSync(join(import.meta.dir, 'fixtures/rig-keypoints-receipt/keypoints.json'), join(dir, KEYPOINTS));
  const draft = `${proposal.replace("'<new-proposal-folder>'", PROPOSAL)} --keypoints ${KEYPOINTS}`;
  const bare = shell(draft.replace(" --bust-landmarks '<file>'", ''));
  expect(bare.exitCode).toBe(1);
  expect(`${bare.stdout}\n${bare.stderr}`).toContain('PROPOSE_BUST_INPUT');
  expect(existsSync(join(dir, PROPOSAL, 'proposal.json'))).toBe(false);
  expect(readFileSync(projectPath)).toEqual(before);

  const landmarks = 'specs/rig/chest-landmarks.json';
  writeFileSync(join(dir, landmarks), JSON.stringify({ apex_r: [52, 76], apex_l: [76, 76], cleavage: [64, 76] }));
  const kept = shell(draft.replace("'<file>'", landmarks));
  expect(kept.exitCode, `${kept.stdout}\n${kept.stderr}`).toBe(0);
  const keptBones = obj(JSON.parse(readFileSync(join(dir, PROPOSAL, 'proposal.json'), 'utf8'))).bones;
  expect(arr(keptBones).map(bone => obj(bone).name)).toContain('boob_r');
  const omittedFolder = 'scratch/omitted-bust';
  const omitted = shell(draft.replace(PROPOSAL, omittedFolder)
    .replace("--bust-landmarks '<file>'", '--no-bust "Synthetic rigid torso"'));
  expect(omitted.exitCode, `${omitted.stdout}\n${omitted.stderr}`).toBe(0);
  const authored = JSON.parse(readFileSync(join(dir, omittedFolder, 'proposal.json'), 'utf8')) as JsonObject;
  expect(arr(authored.bones).map(bone => obj(bone).name)).not.toContain('boob_r');
  expect(readFileSync(assembly)).toEqual(original);
  expect(readFileSync(rigConfig)).toEqual(original);
  expect(readFileSync(projectPath)).toEqual(before);
  expect(existsSync(join(dir, omittedFolder, 'render/landmarks.png'))).toBe(true);

  const { bones, meshes, regions, motion } = authored;
  writeFileSync(rigConfig, JSON.stringify({ ...JSON.parse(original.toString('utf8')), bones, meshes, regions, motion }));
  expect(readFileSync(assembly)).toEqual(original);
  expect(checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true }).warnings)
    .not.toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.parts' }));
}, 75_000);

test('#1453 record rig binds the Parts proposal receipt and refuses a later config edit', () => {
  const dir = beforeRig();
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
