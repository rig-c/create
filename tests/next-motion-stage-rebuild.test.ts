import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { currentRigPhysicsConstraintCount } from '../src/current.ts';
import { nextCommand } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { recordCommand } from '../src/record.ts';
import { shellWord } from '../src/shell-word.ts';
import { stepStatusEntry } from '../src/stage-progress.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { run, tempDir, treeDigest } from './helpers.ts';

const repository = join(import.meta.dir, '..');
const stage = 'outputs/motion.next';
const oldHint = 'Prepare outputs/motion.next before recording: render the motion from the recorded rig.';

function motionProject() {
  const scratch = realpathSync(tempDir());
  const dir = join(scratch, 'project copy');
  cpSync(join(repository, 'templates/example-current'), dir, { recursive: true });
  const recordPath = join(dir, 'project.json');
  const project = obj(JSON.parse(readFileSync(recordPath, 'utf8')));
  const advances = arr(project.advances).map(obj);
  const now = Date.parse(String(advances.at(-1)!.at)) + 120_000;
  const motionArrival = advances.findIndex(move => move.order === PROJECT_STAGE_ORDER && move.stage === 'motion');
  expect(motionArrival).toBeGreaterThanOrEqual(0);
  project.stage = 'motion';
  project.advances = advances.slice(0, motionArrival + 1);
  project.signoffs = arr(project.signoffs).filter(signature =>
    !['rig-review', 'post-interview', 'direction-review'].includes(String(obj(signature).stage)));
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  const interview = obj(project.interview);
  interview.step_plans = arr(interview.step_plans).filter(plan => obj(plan).step !== 'direction');
  const post = obj(interview.post);
  const composition = arr(post.items).map(obj).find(item => item.id === 'post_composition')!;
  const retired = ['camera_depth', 'post_timing'].map(id => ({ id, guide: null }));
  post.items = [{ ...composition, guide: null }, ...retired];
  const rigSteps = arr(obj(project.plan).steps).map(obj).filter(step => step.phase === 'rig');
  obj(project.plan).steps = rigSteps;
  // Rewind to the in-progress motion step before its render was recorded.
  const motion = rigSteps.find(step => step.id === 'motion')!;
  if (motion.status_history !== undefined) {
    const history = arr(motion.status_history);
    expect(history.at(-1)).toMatchObject({ from_status: 'in-progress', status: 'done' });
    motion.status_history = history.slice(0, -1);
  }
  if (motion.status_history === undefined) {
    // Exercise the retained explicit completion gate on the otherwise compact fixture.
    Object.assign(motion, { does: 'Render the motion.', produces: 'Verified motion frames.', status: 'pending' });
    motion.status_history = [stepStatusEntry(motion, 'in-progress', 'agent', now - 1)];
  }
  motion.status = 'in-progress';
  writeFileSync(recordPath, JSON.stringify(project));
  return { dir, now, scratch };
}

test.each([
  [false, true],
  [true, false],
])('#1572 runs the printed motion recovery with physics=%s and recorded motion=%s', (physics, recorded) => {
  const { dir, now, scratch } = motionProject();
  const at = now + 3;
  const bin = join(scratch, 'bin');
  mkdirSync(bin);
  const writer = [process.execPath, join(import.meta.dir, 'cli-at.ts'), new Date(at).toISOString()];
  writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${writer.map(shellWord).join(' ')} "$@"\n`, { mode: 0o700 });
  const node = Bun.which('node');
  const env = {
    PATH: [bin, dirname(process.execPath), join(repository, 'node_modules/.bin'),
      ...(node ? [dirname(node)] : []), '/usr/bin', '/bin'].join(delimiter),
    TMPDIR: scratch,
    SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
  };
  const shell = (command: string, exit = 0) => {
    const result = run(['/bin/sh', '-c', command], dir, env);
    expect(result.code, `${command}\n${result.stdout}\n${result.stderr}`).toBe(exit);
    return result;
  };
  const read = (path: string): JsonObject => obj(JSON.parse(readFileSync(join(dir, path), 'utf8')));
  const next = () => {
    const { stdout: text, stderr, exit } = nextCommand([dir], at);
    expect(exit, stderr).toBe(0);
    const command = /^  \[(?:agent|producer)\] \(current\.motion -> current\.motion\) (.+)$/m.exec(text)?.[1];
    if (!command) throw new Error(`No printed motion command:\n${text}`);
    return { command, text };
  };

  const oldRig = obj(obj(read('project.json').current).rig);
  const plan = 'plans/motion.md';
  writeFileSync(join(dir, plan), 'Render the recorded idle at 1 fps.\n');
  const propose = (typed = false) => {
    const result = planCommand(['propose', 'motion', dir, '--file', plan, '--by', 'agent', ...(typed ? ['--idle-fps', '1'] : [])], at);
    expect(result.exit, result.stderr).toBe(0);
  };
  const recordMotion = `rig-create record motion ${shellWord(dir)} --from ${stage}`;
  propose(true);
  const first = next();
  expect(first.command).toContain(`--out ${stage} --animation idle --fps 1 --loop-seam-bar 8,0 --loop-seam-cap 12`);
  shell(first.command);
  if (recorded) {
    shell(recordMotion);
    cpSync(join(dir, 'outputs/motion'), join(dir, stage), { recursive: true });
    propose();
  }
  const stagedTree = treeDigest(join(dir, stage));

  const config = 'specs/rig/config.json';
  const edited = read(config);
  if (physics) edited.constraints = [{ type: 'physics', name: 'body_sway', bone: 'body', y: 1, gravity: 1, inertia: 0 }];
  else obj(arr(obj(edited.motion).tracks)[0]).amp = 1.2;
  writeFileSync(join(dir, config), JSON.stringify(edited));
  shell(`rig-parts rig --config ${config} --parts outputs/parts/rig --out outputs/rig.next`);
  shell('rig-parts check --rig outputs/rig.next --parts outputs/parts/rig --source inputs/painting.png '
    + '--requirements specs/rig/interview-requirements.json --out outputs/rig.next/check --page-edges free --pack-shape polygon --no-extremes');
  const recordRig = recordCommand(['rig', dir, '--from', 'outputs/rig.next', '--config', config], at);
  expect(recordRig.exit, recordRig.stderr).toBe(0);
  const rebuilt = read('project.json');
  expect(obj(obj(rebuilt.current).rig).files_sha256).not.toBe(oldRig.files_sha256);
  expect(currentRigPhysicsConstraintCount(dir, rebuilt)).toBe(physics ? 1 : 0);

  const projectBeforeRefusal = readFileSync(join(dir, 'project.json'));
  expect(shell(recordMotion, 1).stderr).toContain('RECORD_MOTION_RIG_INVALID');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(projectBeforeRefusal);

  if (recorded) {
    const untyped = next();
    expect(untyped.command).toContain("--fps '<frames-per-second>'");
    expect(untyped.text).toContain(`Fill <frames-per-second> with the fps from the motion plan file ${plan} or the notes in proposal.json`);
    expect(untyped.command).not.toContain('rig-create record motion');
    propose(true);
  } else {
    const receipt = join(dir, stage, 'render-run.json');
    const held = join(scratch, 'legacy-render-run.json');
    renameSync(receipt, held);
    const legacy = next();
    expect(legacy.command).toBe(recordMotion);
    expect(legacy.text).toContain(oldHint);
    renameSync(held, receipt);
  }

  const stale = next();
  expect(stale.text).toContain(`${stage}/render-run.json binds different rig inputs.`);
  expect(stale.text).toContain(`Preserve ${stage} by moving the whole tree to an unused path, then run this render command.`);
  expect(stale.command).toContain(first.command.slice(first.command.indexOf('rigc render ')));
  expect(stale.command).not.toContain('rig-create record motion');
  shell(stale.command, 1);
  expect(treeDigest(join(dir, stage))).toEqual(stagedTree);

  const retained = join(dir, 'outputs/motion.prior');
  renameSync(join(dir, stage), retained);
  shell(stale.command);
  expect(treeDigest(retained)).toEqual(stagedTree);
  if (recorded) propose();

  const fresh = next();
  expect(fresh.command).toBe(recordMotion);
  expect(fresh.text).not.toContain(`Prepare ${stage}`);
  shell(fresh.command);
  expect(obj(obj(obj(read('project.json').current).motion).run).path).toBe('outputs/motion/render-run.json');
}, 30_000);
