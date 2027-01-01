import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkCliJob } from './pins-cli-job.ts';
import { SOURCE_CONDITION, SOURCE_CONDITION_FLAG, jobRuntimeCommand, jobRuntimeExecArgv } from '../src/job-writer.ts';
import { CREATE_PACKAGE, PINNED_PACKAGES, initDependencies } from '../src/pins.ts';
import { readTemplate } from '../src/templates.ts';
import { linkSourcePackages, REPO, resolveInstalledPackageDir } from './pins-linked-workspace.ts';
import { createReviewFixture } from './pins-review-fixture.ts';
import { writeParentScripts, writeSyntheticPackages } from './pins-synthetic-packages.ts';

const EXACT = /^\d+\.\d+\.\d+$/;

test('every pin is an exact version, no range', () => {
  expect(Object.keys(PINNED_PACKAGES).sort()).toEqual(['@rig-c/core', '@rig-c/parts']);
  expect(Object.keys(initDependencies()).sort()).toEqual(['@rig-c/core', CREATE_PACKAGE, '@rig-c/parts']);
  for (const [pkg, version] of Object.entries(initDependencies())) {
    expect(`${pkg}@${version}`).toBe(`${pkg}@${version.match(EXACT)?.[0]}`);
  }
});

test("the template's waypoints were read from the pinned @rig-c/parts", () => {
  const interview = readTemplate('project.json').interview;
  if (interview === null || typeof interview !== 'object' || Array.isArray(interview)) {
    throw new Error('template has no interview object');
  }
  expect(interview.question_set).toContain(`@rig-c/parts ${PINNED_PACKAGES['@rig-c/parts']})`);
});

test('package.json, bun.lock, and tsconfig.json declare direct @rig-c/core and the @rig-c/source condition', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
    private?: unknown;
    version?: unknown;
    dependencies?: Record<string, string>;
  };
  expect(pkg.private).toBeUndefined();
  expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(pkg.dependencies?.['@rig-c/core']).toBe(PINNED_PACKAGES['@rig-c/core']);
  expect(pkg.dependencies?.['@rig-c/parts']).toBe(PINNED_PACKAGES['@rig-c/parts']);

  const lock = Bun.JSONC.parse(readFileSync(join(REPO, 'bun.lock'), 'utf8')) as {
    workspaces?: Record<string, { dependencies?: Record<string, string> }>;
    packages?: Record<string, unknown[]>;
  };
  expect(lock.workspaces?.['']?.dependencies).toEqual(pkg.dependencies);
  expect(lock.packages?.['@rig-c/core']?.[0]).toBe(`@rig-c/core@${PINNED_PACKAGES['@rig-c/core']}`);

  const tsconfig = Bun.JSONC.parse(readFileSync(join(REPO, 'tsconfig.json'), 'utf8')) as {
    compilerOptions?: { customConditions?: string[] };
  };
  expect(tsconfig.compilerOptions?.customConditions).toContain(SOURCE_CONDITION);
});

test('jobRuntimeExecArgv forwards only the explicit @rig-c/source condition and drops arbitrary execArgv flags', () => {
  expect(jobRuntimeExecArgv([])).toEqual([]);
  expect(jobRuntimeExecArgv(['--smol', '--conditions=other', '--conditions', 'other'])).toEqual([]);
  expect(jobRuntimeExecArgv(['-e', SOURCE_CONDITION_FLAG, '--eval', SOURCE_CONDITION_FLAG])).toEqual([]);
  expect(jobRuntimeExecArgv(['--', SOURCE_CONDITION_FLAG])).toEqual([]);
  expect(jobRuntimeExecArgv([SOURCE_CONDITION_FLAG])).toEqual([SOURCE_CONDITION_FLAG]);
  expect(jobRuntimeExecArgv(['--smol', '--conditions', SOURCE_CONDITION, '--conditions=other'])).toEqual([SOURCE_CONDITION_FLAG]);
  expect(jobRuntimeCommand('publish', '/tmp/runtime.ts', ['--smol', SOURCE_CONDITION_FLAG])).toEqual([
    process.execPath,
    SOURCE_CONDITION_FLAG,
    '/tmp/runtime.ts',
    'publish',
  ]);
});

test('Bun parent-to-child job runtime launch resolves a synthetic linked source/dist package in both source and default modes', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'create-source-cond-')));
  try {
    writeSyntheticPackages(dir);
    const tsc = Bun.spawnSync([process.execPath, join(REPO, 'node_modules/typescript/bin/tsc'), '--noEmit', '-p', join(dir, 'tsconfig.json')], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect({ exit: tsc.exitCode, stdout: tsc.stdout.toString('utf8'), stderr: tsc.stderr.toString('utf8') }).toEqual({
      exit: 0,
      stdout: '',
      stderr: '',
    });

    const linkedWs = linkSourcePackages(dir);
    const { sourceParentScript, distParentScript } = writeParentScripts(dir, linkedWs.jobWriterPath);

    for (const parentFlags of [[SOURCE_CONDITION_FLAG, '--smol', '--conditions=other'], ['--conditions', SOURCE_CONDITION, '--smol']]) {
      const linked = Bun.spawnSync([process.execPath, ...parentFlags, sourceParentScript], {
        cwd: dir,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect({ exit: linked.exitCode, stderr: linked.stderr.toString('utf8') }).toEqual({ exit: 0, stderr: '' });
      expect(JSON.parse(linked.stdout.toString('utf8'))).toEqual({
        parentMode: 'source',
        resolvedPlay: linkedWs.playSourceEntry,
        parentExecArgv: parentFlags,
        child: {
          mode: 'source',
          execArgv: [SOURCE_CONDITION_FLAG],
          action: 'publish',
        },
      });
    }

    const distDefault = Bun.spawnSync([process.execPath, '--smol', '--conditions=other', distParentScript], {
      cwd: dir,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect({ exit: distDefault.exitCode, stderr: distDefault.stderr.toString('utf8') }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(distDefault.stdout.toString('utf8'))).toEqual({
      parentMode: 'dist',
      resolvedPlay: realpathSync(join(resolveInstalledPackageDir('play'), 'dist/index.js')),
      parentExecArgv: ['--smol', '--conditions=other'],
      child: {
        mode: 'dist',
        execArgv: [],
        action: 'publish',
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('surviving review-act-runtime and review-cli child launchers propagate only @rig-c/source in source mode and preserve dist resolution in default mode', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'create-child-launchers-')));
  const linkedWs = linkSourcePackages(dir);
  const { actsDir, outerPreloadPath, obsPreloadPath, driverScript, server } = createReviewFixture(dir, linkedWs.createRoot);

  try {
    const cases = [
      {
        label: 'source-equals',
        parentFlags: [SOURCE_CONDITION_FLAG, '--smol', '--conditions=other'],
        expectedChildExecArgv: [SOURCE_CONDITION_FLAG],
        expectedPlay: linkedWs.playSourceEntry,
      },
      {
        label: 'source-space',
        parentFlags: ['--conditions', SOURCE_CONDITION, '--smol'],
        expectedChildExecArgv: [SOURCE_CONDITION_FLAG],
        expectedPlay: linkedWs.playSourceEntry,
      },
      {
        label: 'default-dist',
        parentFlags: ['--smol', '--conditions=other'],
        expectedChildExecArgv: [] as string[],
        expectedPlay: linkedWs.playDistEntry,
      },
    ] as const;

    for (const c of cases) {
      const runRoot = join(dir, `run-${c.label}`);
      const obsDir = join(dir, `obs-${c.label}`);
      const outerObsDir = join(dir, `outer-obs-${c.label}`);
      mkdirSync(runRoot, { recursive: true });
      mkdirSync(obsDir, { recursive: true });
      mkdirSync(outerObsDir, { recursive: true });

      const hasHostedCiObserver = Boolean(process.env.RIG_CREATE_CHILD_OBSERVER_PRELOAD);
      const existingBunOptions = process.env.BUN_OPTIONS?.trim();
      const bunOptionsWithOuter = hasHostedCiObserver
        ? existingBunOptions
          ? `${existingBunOptions} --preload=${obsPreloadPath}`
          : `--preload=${obsPreloadPath}`
        : [existingBunOptions, `--preload=${outerPreloadPath}`, `--preload=${obsPreloadPath}`].filter(Boolean).join(' ');

      const proc = Bun.spawn(
        [process.execPath, ...c.parentFlags, driverScript, `http://127.0.0.1:${server.port}`, runRoot, obsDir, actsDir, REPO],
        {
          cwd: dir,
          env: {
            ...process.env,
            BUN_OPTIONS: bunOptionsWithOuter,
            ...(hasHostedCiObserver
              ? {}
              : {
                  RIG_CREATE_CHILD_OBSERVER_PRELOAD: outerPreloadPath,
                  RIG_CREATE_CHILD_OBSERVER_DIR: outerObsDir,
                  RIG_CREATE_EXPECTED_FETCH_ENTRY: linkedWs.fetchRuntimeEntry,
                  RIG_CREATE_EXPECTED_REVIEW_CLI_ENTRY: linkedWs.reviewCliEntry,
                }),
            RIG_PINS_TEST_OBSERVER_PRELOAD: obsPreloadPath,
            RIG_PINS_TEST_OBSERVER_DIR: obsDir,
            RIG_PINS_TEST_EXPECTED_FETCH_ENTRY: linkedWs.fetchRuntimeEntry,
            RIG_PINS_TEST_EXPECTED_REVIEW_CLI_ENTRY: linkedWs.reviewCliEntry,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      const [stdout, stderr, exit] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      expect({ label: c.label, exit, stderr }).toEqual({ label: c.label, exit: 0, stderr: '' });
      if (!hasHostedCiObserver) {
        const outerFiles = readdirSync(outerObsDir).sort();
        expect(outerFiles).toHaveLength(2);
        expect(outerFiles.filter(name => name.endsWith('-error.json'))).toEqual([]);
        const outerObs = outerFiles.map(
          name =>
            JSON.parse(readFileSync(join(outerObsDir, name), 'utf8')) as {
              kind: 'review-act-fetch' | 'review-cli';
              resolvedPlay: string;
            },
        );
        expect(outerObs.filter(o => o.kind === 'review-act-fetch')).toHaveLength(1);
        expect(outerObs.filter(o => o.kind === 'review-cli')).toHaveLength(1);
        for (const o of outerObs) {
          expect(o.resolvedPlay).toBe(c.expectedPlay);
        }
      }
      const parsed = JSON.parse(stdout) as {
        parentExecArgv: string[];
        results: {
          launcher: string;
          child: {
            kind: 'review-act-fetch' | 'review-cli';
            entry: string;
            argv: string[];
            execArgv: string[];
            exitCode: number;
            resolvedReviewHost: string | null;
            resolvedPlay: string;
            loadedPlay: string | null;
          };
          outcome: Record<string, unknown>;
        }[];
      };
      expect(parsed.parentExecArgv).toEqual([...c.parentFlags]);
      expect(parsed.results.map(r => r.launcher)).toEqual([
        'comment-act',
        'review-cli',
      ]);

      for (const item of parsed.results) {
        expect(item.child.exitCode).toBe(0);
        expect(item.child.execArgv).toEqual([...c.expectedChildExecArgv]);
        expect(item.child.resolvedPlay).toBe(c.expectedPlay);
        expect(item.child.loadedPlay).toBe(c.expectedPlay);
        if (item.launcher === 'review-cli') {
          expect(item.child.kind).toBe('review-cli');
          expect(item.child.entry).toBe(linkedWs.reviewCliEntry);
          expect(item.child.resolvedReviewHost).toBeNull();
        } else {
          expect(item.child.kind).toBe('review-act-fetch');
          expect(item.child.entry).toBe(linkedWs.fetchRuntimeEntry);
          expect(item.child.resolvedReviewHost).toBe(linkedWs.reviewHostSourceEntry);
        }
      }

      if (process.env.RIG_CREATE_385_TRACE_STDOUT === '1') {
        const rel = (p: string | null) => (p ? p.slice(dir.length + 1) : null);
        console.log(
          `create-385-trace[${c.label}]: ${JSON.stringify({
            label: c.label,
            parentExecArgv: parsed.parentExecArgv,
            results: parsed.results.map(r => ({
              launcher: r.launcher,
              kind: r.child.kind,
              entry: rel(r.child.entry),
              execArgv: r.child.execArgv,
              exitCode: r.child.exitCode,
              resolvedReviewHost: rel(r.child.resolvedReviewHost),
              resolvedPlay: rel(r.child.resolvedPlay),
              loadedPlay: rel(r.child.loadedPlay),
              outcome: r.outcome,
            })),
          })}`,
        );
      }

      expect(parsed.results.map(r => ({ launcher: r.launcher, outcome: r.outcome }))).toEqual([
        { launcher: 'comment-act', outcome: { exit: 0, recordedActId: 'act-comment-1', comment: 'comments[0]' } },
        { launcher: 'review-cli', outcome: { route: 'cli', argv1: 'feedback' } },
      ]);
    }
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

for (const [label, execFlags] of [
  ['linked source condition', [SOURCE_CONDITION_FLAG]],
  ['default dist mode', []],
] as const) test(`CLI job open, draft republish, reconcile, and close succeed on a synthetic project in ${label}`, async () => {
  await checkCliJob(label, execFlags);
}, 60_000);
