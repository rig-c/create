import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { chmodSync, cpSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { checkProject } from '../src/check.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH } from '../src/current-direction.ts';
import { MOTION_SEAMS_REPORT } from '../src/direction-motion-seams.ts';
import { nextProject } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { testClock } from './clock.ts';
import { run } from './helpers.ts';
import { lazySuiteTempDir } from './lazy-suite-temp.ts';
import { directionFrom, raw, json, binding } from './record-motion-direction-fixture.ts';

afterEach(() => testClock.reset());

describe('#992 real compose from next in two folders', () => {
  const repo = join(import.meta.dir, '..');
  const templateDir = join(repo, 'templates/example-current');
  const cliAt = join(import.meta.dir, 'cli-at.ts');
  const now = EXAMPLE_ANCHOR + 60_000;
  const newSuiteDir = lazySuiteTempDir('rig-create-992-');
  let dirA = '';
  let dirB = '';
  let composeCmdA = '';
  let composeCmdB = '';

  function buildDirectionFromNext(targetDir: string, env: Record<string, string>): string {
    cpSync(templateDir, targetDir, { recursive: true });
    rmSync(join(targetDir, 'outputs/direction'), { recursive: true, force: true });
    const project = json(targetDir, 'project.json');
    project.stage = 'post';
    project.advances = (project.advances as JsonObject[]).filter(
      move => !['direction-review', 'accepted'].includes(String(move.stage)),
    );
    project.signoffs = (project.signoffs as JsonObject[]).filter(
      signoff => signoff.stage !== 'direction-review',
    );
    delete (project.current as JsonObject).direction;
    writeFileSync(join(targetDir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);

    expect(run(['git', 'init'], targetDir, env).code).toBe(0);
    expect(run(['git', 'add', '.'], targetDir, env).code).toBe(0);
    expect(run(['git', 'commit', '-m', 'seed synthetic project before compose'], targetDir, env).code).toBe(0);

    const beforeCompose = nextProject(targetDir, now);
    expect(beforeCompose.refusals).toEqual([]);
    const producerMove = beforeCompose.moves.find(
      move => move.role === 'producer' && move.field === 'current.direction',
    );
    expect(producerMove?.command).toBeDefined();
    const composeCommand = producerMove!.command!;
    const request = `${directionFrom}.motion-seams-request.json`;
    expect(composeCommand).toContain(` --motion-seams ${request}`);
    expect(composeCommand).toContain(`receipt=$(rig-parts compose --verify-motion-seams ${directionFrom} --motion-seams ${request} || {`);
    const composed = run(['sh', '-ec', composeCommand], repo, env);
    expect(composed.code, `${composed.stdout}\n${composed.stderr}`).toBe(0);
    const rawVerification = run(['rig-parts', 'compose', '--verify-motion-seams', directionFrom, '--motion-seams', request], targetDir, env);
    expect(rawVerification.code, `${rawVerification.stdout}\n${rawVerification.stderr}`).toBe(1);
    expect(rawVerification.stdout).toMatch(
      /^bound motion seams: SKIP — (?:NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}\n$/,
    );
    expect(composed.stdout).toEndWith(rawVerification.stdout);

    const afterCompose = nextProject(targetDir, now);
    expect(afterCompose.refusals).toEqual([]);
    const recordMove = afterCompose.moves.find(
      move => move.role === 'agent' && move.field === 'current.direction',
    );
    expect(recordMove?.command).toBeDefined();
    const recorded = run(['sh', '-c', recordMove!.command!], repo, env);
    expect(recorded.code, `${recorded.stdout}\n${recorded.stderr}`).toBe(0);

    const report = checkProject(targetDir, undefined, { now });
    expect(report.refusals.map(f => f.code)).toEqual([]);
    expect(report.warnings.map(f => f.code)).toEqual([]);
    return composeCommand;
  }

  beforeAll(() => {
    const suiteRoot = newSuiteDir();
    const binDir = join(suiteRoot, 'bin');
    mkdirSync(binDir, { recursive: true });
    const createBin = join(binDir, 'rig-create');
    writeFileSync(
      createBin,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(cliAt)} ${JSON.stringify(new Date(now).toISOString())} "$@"\n`,
    );
    chmodSync(createBin, 0o755);

    const gitConfig = join(suiteRoot, 'gitconfig');
    writeFileSync(
      gitConfig,
      '[init]\n\tdefaultBranch = main\n[user]\n\tname = Synthetic Runner\n\temail = synthetic@localhost\n',
    );
    const cleanEnv: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !key.startsWith('GIT_')) cleanEnv[key] = value;
    }
    const env: Record<string, string> = {
      ...cleanEnv,
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      PATH: [binDir, join(repo, 'node_modules/.bin'), cleanEnv.PATH ?? ''].filter(Boolean).join(delimiter),
    };

    dirA = join(suiteRoot, 'alpha', 'synthetic-project');
    dirB = join(suiteRoot, 'bravo-deeper', 'nested', 'synthetic-project');
    composeCmdA = buildDirectionFromNext(dirA, env);
    composeCmdB = buildDirectionFromNext(dirB, env);
  }, 120_000);

  test('produces byte-identical check/check.json and compose receipts across two folders', () => {
    expect(composeCmdA).toContain('rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next');
    expect(composeCmdB).toContain('rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next');

    const checkA = raw(dirA, `outputs/direction/${COMPOSE_CHECK_PATH}`);
    const checkB = raw(dirB, `outputs/direction/${COMPOSE_CHECK_PATH}`);
    expect(checkA.equals(checkB)).toBe(true);

    const parsed = JSON.parse(checkA.toString('utf8')) as JsonObject;
    expect(parsed.PASS).toBe(true);
    expect(parsed.gate_spine_html_green).toBe(true);
    const statuses = {
      TIP_OVER_ROOT: 'SKIP',
      BREATH_VISIBLE: 'PASS',
      RECOMPOSITE_HOLES: 'REPORTED',
      BLINK_NO_HOLE: 'SKIP',
      STILL_REGIONS_DARK: 'PASS',
    } as const;
    for (const [key, status] of Object.entries(statuses)) {
      const bar = parsed[key] as JsonObject | undefined;
      expect(bar?.status, key).toBe(status);
      if (status === 'SKIP') expect(typeof bar?.reason, key).toBe('string');
    }
    expect(parsed.skipped).toBeUndefined();

    expect(raw(dirA, `outputs/direction/${COMPOSE_RUN_PATH}`).equals(raw(dirB, `outputs/direction/${COMPOSE_RUN_PATH}`))).toBe(true);
    expect(raw(dirA, 'outputs/direction/scene.json').equals(raw(dirB, 'outputs/direction/scene.json'))).toBe(true);

    const directionA = (json(dirA, 'project.json').current as JsonObject).direction as JsonObject;
    const directionB = (json(dirB, 'project.json').current as JsonObject).direction as JsonObject;
    expect(directionA.files_sha256).toBe(directionB.files_sha256);
    expect(directionA.report).toEqual(directionB.report);
    expect(directionA.run).toEqual(directionB.run);
    const seamReport = 'outputs/direction/' + MOTION_SEAMS_REPORT;
    expect(directionA.motion_seams).toMatchObject({
      report: binding(dirA, seamReport),
      verdict: { status: 'SKIP' },
    });
    expect(directionB.motion_seams).toEqual(directionA.motion_seams);
  });

  test('leaves no absolute project path anywhere in the recorded compose tree', () => {
    for (const dir of [dirA, dirB]) {
      const composeTree = join(dir, 'outputs/direction');
      const candidates = [...new Set([dir, realpathSync(dir)])];
      for (const absPath of candidates) {
        const grepped = run(
          ['sh', '-c', 'command grep -rnF "$1" "$2"', 'grep-check', absPath, composeTree],
          repo,
          process.env as Record<string, string>,
        );
        expect(grepped.code, `unexpected match for ${absPath}:\n${grepped.stdout}\n${grepped.stderr}`).toBe(1);
        expect(grepped.stdout).toBe('');
      }
    }
  });
});
