import { expect } from 'bun:test';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import { candidateBatchPaths, candidateOptionPaths, CANDIDATE_STORAGE_PATH } from '../src/candidate-storage.ts';
import { interviewOptionsCommand } from '../src/choice-writers.ts';
import { currentRigPhysicsConstraintCount } from '../src/current.ts';
import { SOURCE_CONDITION_FLAG } from '../src/job-writer.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { planCommand } from '../src/plan-writers.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { shellWord } from '../src/shell-word.ts';
import { CANDIDATE_NOW, CANDIDATE_QUESTION } from './candidate-fixture.ts';
import { arr, obj } from './fixtures.ts';
import { run } from './helpers.ts';
import { iso, motionProject } from './next-post-composition-fixture.ts';

function recordCandidateRigAndStageMotion(dir: string, at: number, physics: boolean): void {
  const specs = 'specs/rig';
  const config = obj(JSON.parse(readFileSync(join(dir, specs, 'config.json'), 'utf8')));
  const rigConfig = `${specs}/candidate-config.json`;
  // Keep the real compose and render quick with a one-second loop.
  const idle = obj(config.motion);
  idle.duration = 1;
  // The translated torso still has to clear Parts' visible-breath check.
  Object.assign(obj(arr(idle.tracks)[0]), { period: 1, amp: 2 });
  if (physics) {
    obj(arr(config.bones)[0]).tip = [64, 16];
    config.constraints = [{ type: 'physics', name: 'body_wind', bone: 'body', rotate: 1, inertia: 0, wind: 0.1 }];
  }
  writeFileSync(join(dir, rigConfig), JSON.stringify(config));

  const produce = (bin: string, args: string[]) => {
    const result = run([process.execPath, Bun.fileURLToPath(import.meta.resolve(bin)), ...args], dir, {
      ...process.env,
      PATH: [dirname(process.execPath), join(import.meta.dir, '../node_modules/.bin'), process.env.PATH].join(delimiter),
      SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH,
    });
    expect(result.code, `${args[0]}: ${result.stdout}\n${result.stderr}`).toBe(0);
  };
  const parts = '@rig-c/parts/bin/rig-parts.cjs';
  const staged = 'outputs/rig.next';
  produce(parts, ['rig', '--config', rigConfig, '--parts', 'outputs/parts/rig', '--out', staged]);
  produce(parts, ['check', '--rig', staged, '--parts', 'outputs/parts/rig', '--source', 'inputs/painting.png',
    '--requirements', `${specs}/interview-requirements.json`, '--out', `${staged}/check`,
    '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes']);
  expect(recordCommand(['rig', dir, '--from', staged, '--config', rigConfig], at).exit).toBe(0);
  produce('@rig-c/core/bin/rigc', ['render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '2', '--max', '32', '--poser', 'core', '--loop-seam-bar', '8,0', '--loop-seam-cap', '12']);
}

export function registerCandidatePreview(test: typeof import('bun:test').test): void {
  test.each(['nonphysics', 'physics'] as const)('#1573 %s scale-1 offset draft opens a real candidate preview', async variant => {
    const { dir: copy, read } = motionProject();
    const dir = realpathSync(copy);
    const now = CANDIDATE_NOW;
    const physics = variant === 'physics';
    recordCandidateRigAndStageMotion(dir, now - 5, physics);
    expect(currentRigPhysicsConstraintCount(dir, read())).toBe(physics ? 1 : 0);
    expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now - 4).exit).toBe(0);
    expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now - 3).exit).toBe(0);
    expect(advanceCommand(['direction', dir], now - 2).exit).toBe(0);
    const plan = 'plans/direction.md';
    writeFileSync(join(dir, plan), 'Keep the camera fixed and adjust the framing with an offset.\n');
    expect(planCommand(['propose', 'direction', dir, '--file', plan, '--by', 'agent'], now - 1).exit).toBe(0);

    const draft = nextProject(dir, now);
    const registration = draft.moves.find(move => move.command?.startsWith(`rig-create interview-options ${CANDIDATE_QUESTION} `));
    expect(registration?.act).toContain('Keep fragment.compose.character.scale at 1');
    expect(draft.post_option_context).toBeDefined();
    const set = obj(JSON.parse(readFileSync(join(dir, 'evidence/interview/post_composition.json'), 'utf8')));
    set.id = 'unit-scale-offset';
    set.drafted_at = iso(now);
    set.context = draft.post_option_context!;
    const options = arr(obj(arr(set.asks)[0]).options).map(obj);
    const keep = options.find(option => option.id === 'keep')!;
    const alternative = options.find(option => option.id === 'alternative')!;
    const offset = [8, 12];
    obj(obj(keep.fragment).compose).character = { scale: 1, offset };
    // Keep a second drafting choice without composing an unrelated second preview.
    alternative.fragment = { scene: { background: { path: 'inputs/background.png', rect: { x: -64, y: 0, width: 128, height: 128 } } } };
    const setPath = 'evidence/interview/unit-scale-offset.json';
    writeFileSync(join(dir, setPath), JSON.stringify(set));
    expect(JSON.parse(interviewOptionsCommand([CANDIDATE_QUESTION, dir, '--file', setPath], now))).toMatchObject({ path: setPath });

    const offered = (JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport).moves
      .find(move => move.command?.startsWith('rig-create candidate open '))?.command;
    if (!offered) throw Error('next did not print a candidate open command');
    const cli = [process.execPath, SOURCE_CONDITION_FLAG, join(import.meta.dir, 'cli-at.ts'), iso(now)].map(shellWord).join(' ');
    const command = offered.replace(/^rig-create /, `${cli} `).replace("'<reviewer>'", 'owner');

    const recordPath = join(dir, 'project.json');
    const before = readFileSync(recordPath);
    const storage = join(dir, CANDIDATE_STORAGE_PATH);
    const host = Bun.spawn(['/bin/sh', '-c', `exec ${command}`], {
      cwd: dir, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
    });
    const startup = setTimeout(() => host.kill(), 22_000);
    const hostStderr = new Response(host.stderr).text();
    const reader = host.stdout.getReader();
    const decoder = new TextDecoder();
    let links = '';
    try {
      while (!links.includes('\n')) {
        const chunk = await reader.read();
        if (chunk.done) throw Error(`initial candidate open exited ${await host.exited}: ${await hostStderr}`);
        links += decoder.decode(chunk.value, { stream: true });
      }
      // The first open prints while holding the batch lock, then stays alive as the preview host.
      while (existsSync(join(storage, '.lock'))) {
        if (host.exitCode !== null || host.signalCode !== null) throw Error(`candidate host stopped: ${await hostStderr}`);
        await Bun.sleep(10);
      }
      clearTimeout(startup);
      const url = new URL(links.trim().split(' ').at(-1)!);
      expect(url.origin).toMatch(/^http:\/\/127\.0\.0\.1:/);
      const response = await fetch(url, { signal: AbortSignal.timeout(1_000) });
      await response.body?.cancel();
      expect(response.status).toBe(200);

      const rows = candidateBatchPaths(storage).flatMap(candidateOptionPaths);
      expect(rows).toHaveLength(1);
      const row = rows[0]!;
      const scene = obj(JSON.parse(readFileSync(join(row, 'camera-free.scene.json'), 'utf8')));
      expect(arr(scene.characters)).toEqual([expect.objectContaining({ scale: 1, offset })]);
      const report = obj(JSON.parse(readFileSync(join(row, 'producer/scene.json'), 'utf8')));
      expect(arr(report.characters)).toEqual([expect.objectContaining({ offset })]);
      expect(obj(JSON.parse(readFileSync(join(row, 'producer/check.json'), 'utf8'))).PASS).toBe(true);

      host.kill();
      expect(await host.exited, await hostStderr).toBe(0);
      expect(readFileSync(recordPath)).toEqual(before);
    } finally {
      clearTimeout(startup);
      reader.releaseLock();
      if (host.exitCode === null && host.signalCode === null) host.kill();
      await Promise.all([host.exited, hostStderr]);
    }
  }, 30_000);
}
