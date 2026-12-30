import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { shellWord } from '../src/shell-word.ts';
import { asArray, isObject } from '../src/check.ts';
import { jobHash, readWriterBinding } from '../src/job-outbox.ts';
import { prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { nextCommand, nextProject } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { withPublishedCurrentDirection } from './current-direction-publication-fixture.ts';
import { run } from './helpers.ts';
import {
  CLI,
  NOW,
  cleanCurrentJobs,
  cloneExampleCurrent,
  isolatedGitEnv,
  openBackground,
  openOwnerPage,
  opened,
  readJson,
  roots,
  runCli,
} from './job-open-current-fixture.ts';

afterEach(cleanCurrentJobs);

test('next offers optional Parts and rig publications but requires a direction publication before acceptance, and leaves numbered projects unchanged', async () => {
  const root = cloneExampleCurrent();
  const recordPath = join(root, 'project.json');
  const full = JSON.parse(readFileSync(recordPath, 'utf8')) as JsonObject;

  const history = asArray(full.advances).filter(isObject);
  const stepped = history.some(move => move.order === 'steps');
  const through = (target: string) => history.slice(0, history.findIndex(move => move.stage === target) + 1);
  const signatures = (...stages: string[]) => asArray(full.signoffs).filter(isObject).filter(signoff => stages.includes(String(signoff.stage)));
  const stageAndOpen = (kind: string, report: ReturnType<typeof nextProject>) =>
    report.moves.filter(move => move.field === 'stage' || move.command?.includes(`--current ${kind} `));

  // Parts to rigging offers an optional look at the checked parts.
  const atParts = structuredClone(full);
  atParts.stage = 'parts';
  atParts.signoffs = signatures('interview', 'plan-approved', 'parts-review');
  atParts.advances = stepped ? [] : through('parts');
  delete (atParts.current as JsonObject).rig;
  delete (atParts.current as JsonObject).motion;
  delete (atParts.current as JsonObject).direction;
  (atParts.plan as JsonObject).steps = asArray((atParts.plan as JsonObject).steps).filter(
    step => isObject(step) && (step.id === 'seethrough' || step.id === 'assemble'),
  );
  delete (atParts.interview as JsonObject).rigging_context;
  for (const item of asArray(((atParts.interview as JsonObject).post as JsonObject).items).filter(isObject)) item.guide = null;
  writeFileSync(recordPath, `${JSON.stringify(atParts, null, 2)}\n`);

  const partsReport = nextProject(root, NOW);
  expect(partsReport.refusals).toEqual([]);
  expect(partsReport.awaits).toEqual(['project.stage']);
  const partsMoves = stageAndOpen('parts', partsReport);
  expect(partsMoves).toHaveLength(2);
  expect(partsMoves[0]).toMatchObject({
    role: 'agent', field: 'stage', awaits: 'project.stage',
    command: expect.stringContaining(`rig-create advance rigging ${root} --parts-check `),
  });
  expect(partsMoves[1]).toEqual({
    role: 'agent',
    field: 'current.parts',
    awaits: 'current.parts',
    command: `rig-create job open ${root} --current parts --reviewer '<reviewer>' --role owner`,
    act: expect.stringMatching(/^optional: publish the recorded parts output to Review to look together and comment; run the first open in the background/),
  });
  expect(nextCommand([root], NOW).stdout).toContain(`${partsMoves[1]!.command}\n    ${partsMoves[1]!.act}`);

  // Offer the optional rig link handoff before direction entry with recorded motion.
  const atMotion = structuredClone(full);
  atMotion.stage = 'motion';
  atMotion.signoffs = signatures('interview', 'plan-approved', 'parts-review', 'rigging-interview', 'rig-review');
  atMotion.advances = through(stepped ? 'motion' : 'post-interview');
  delete (atMotion.current as JsonObject).direction;
  (atMotion.plan as JsonObject).steps = asArray((atMotion.plan as JsonObject).steps).filter(
    step => isObject(step) && step.phase === 'rig',
  );
  for (const item of asArray(((atMotion.interview as JsonObject).post as JsonObject).items).filter(isObject)) item.guide = null;
  const motionRecord = `${JSON.stringify(atMotion, null, 2)}\n`;
  writeFileSync(recordPath, motionRecord);

  const motionReport = nextProject(root, NOW);
  expect(motionReport.refusals).toEqual([]);
  expect(motionReport.awaits).toEqual(['project.stage']);
  const motionMoves = stageAndOpen('rig', motionReport);
  expect(motionMoves).toHaveLength(2);
  expect(motionMoves[0]).toEqual({
    role: 'agent',
    field: 'current.rig',
    awaits: 'current.rig',
    command: `rig-create job open ${root} --current rig --reviewer '<reviewer>' --role owner`,
    act: expect.stringMatching(/^optional: publish the recorded rig output to Review to look together and comment; run the first open in the background/),
  });
  const rigOpenAct = motionMoves[0]!.act.replaceAll('\n', '\n    ');
  expect(nextCommand([root], NOW).stdout).toContain(`${motionMoves[0]!.command}\n    ${rigOpenAct}`);
  expect(motionMoves[0]?.act).toContain('send it once if it has not already been shared. Continue without waiting for a reply.');
  expect(motionMoves[1]).toMatchObject({
    role: 'agent',
    field: 'stage',
    awaits: 'project.stage',
    command: `rig-create advance direction ${root}`,
  });
  expect(readFileSync(recordPath, 'utf8')).toBe(motionRecord);

  // A completed direction offers the look at the take before acceptance.
  const atDirection = structuredClone(full);
  atDirection.stage = stepped ? 'direction' : 'direction-review';
  atDirection.advances = through(String(atDirection.stage));
  writeFileSync(recordPath, `${JSON.stringify(atDirection, null, 2)}\n`);

  const directionReport = nextProject(root, NOW);
  expect(directionReport.refusals).toEqual([]);
  expect(directionReport.awaits).toContain('current.direction');
  expect(directionReport.awaits).not.toContain('project.stage');
  expect(stageAndOpen('direction', directionReport)).toEqual([{
    role: 'agent',
    field: 'current.direction',
    awaits: 'current.direction',
    command: `rig-create job open ${root} --current direction --reviewer '<reviewer>' --role owner`,
    act: expect.stringMatching(/^Publish the recorded direction to Review before advancing to accepted/),
  }]);
  await withPublishedCurrentDirection(root, NOW, () => {
    const published = nextProject(root, NOW);
    expect(published.refusals).toEqual([]);
    expect(published.awaits).toContain('project.stage');
    expect(stageAndOpen('direction', published)).toContainEqual(expect.objectContaining({
      role: 'agent', field: 'stage', command: `rig-create advance accepted ${root}`,
    }));
  });

  // 4. Numbered project offers zero `--current` moves.
  const numberedContainer = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-current-numbered-')));
  roots.push(numberedContainer);
  const numberedRoot = join(numberedContainer, 'numbered-check');
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), numberedRoot, { recursive: true });
  const numberedReport = nextProject(numberedRoot, NOW);
  expect(numberedReport.moves.some(move => move.command?.includes('--current'))).toBe(false);
}, 70_000);

test('numbered direction publication stays byte-unchanged', async () => {
  const container = realpathSync(mkdtempSync(join(tmpdir(), 'create-numbered-post-invariance-')));
  roots.push(container);
  const numberedRoot = join(container, 'post-project');
  cpSync(join(import.meta.dir, '../templates/example-remesh'), numberedRoot, { recursive: true });

  const recordBytes = readFileSync(join(numberedRoot, 'project.json'));
  const recordHash = jobHash(recordBytes);
  const project = JSON.parse(recordBytes.toString('utf8')) as JsonObject;
  const postEntry = asArray(project.versions).filter(isObject).find(v => v.kind === 'post' && v.n === 5)!;
  const rigN = Number(postEntry.rig_version);

  const manifestRel = prepareLiveManifest(numberedRoot, project, 5);
  expect(manifestRel).toBe('review-live-v5.json');
  const manifestBytes = readFileSync(join(numberedRoot, manifestRel));

  const painting = asArray(project.inputs).filter(isObject)[0]!;
  const scene = asArray(project.scenes).filter(isObject)[0]!;
  const expectedManifest = `${JSON.stringify({
    schema: 'rig-review/1',
    id: 'create-v5',
    revision: 'v5',
    title: `post v5 (rig v${rigN})`,
    model: `derived/review/v${rigN}/out/check/build/skeleton.model.json`,
    direction: 'evidence/direction/v5.json',
    references: [
      {
        id: 'original-painting',
        label: 'Original painting',
        type: 'image',
        path: String(painting.path),
        width: 128,
        height: 128,
      },
    ],
    animations: [],
    checkpoints: [],
    authoring: [],
    scene: String(scene.path),
  }, null, 2)}\n`;
  expect(manifestBytes.toString('utf8')).toBe(expectedManifest);

  const postContext = await readPublished({
    root: numberedRoot,
    record: { path: 'project.json', sha256: recordHash },
    result: { path: manifestRel, selector: { kind: 'post', version: 5, rigVersion: rigN } },
  });
  expect(postContext.selector).toEqual({ kind: 'post', version: 5, rigVersion: rigN });
  expect(postContext.plan).not.toBeNull();
});

test('#1370 job acts and next show the pending comment and next drops it after ingestion', async () => {
  const root = cloneExampleCurrent({ git: true });
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-copy-')));
  try {
    const bin = join(root, 'node_modules/.bin');
    mkdirSync(bin, { recursive: true });
    const cli = [process.execPath, ...jobRuntimeExecArgv(), CLI].map(shellWord).join(' ');
    writeFileSync(join(bin, 'rig-create'), `#!/bin/sh\nexec ${cli} "$@"\n`, { mode: 0o700 });
    const opened = await openBackground(root, ['--current', 'parts']);
    const page = await openOwnerPage(root, opened.url);
    const submitted = await page.submitComment('Check the synthetic layering.');
    expect(submitted).toMatchObject({ ok: true, value: { kind: 'comments' } });
    const actId = String((submitted.value as JsonObject).actId);
    const [json, text] = await Promise.all([
      runCli(root, ['job', 'acts', root, '--json']),
      runCli(root, ['job', 'acts', root]),
    ]);
    expect(json.exit, json.stderr).toBe(0);
    expect(text.exit, text.stderr).toBe(0);
    const comment = ['rig-create', 'comment', root, '--from-review', actId].map(shellWord).join(' ');
    const expected = `(cd ${shellWord(root)} && bun x --no-install rig-create comment --from-review ${shellWord(actId)} ${shellWord(root)})`;
    const listed = JSON.parse(json.stdout).acts[0];
    expect(listed).toMatchObject({
      args: ['comment', root, '--from-review', actId],
      command: comment,
      runnable_command: expected,
    });
    const printed = text.stdout.split('\n').map(line => line.trim()).find(line => line === expected);
    expect(printed).toBe(expected);
    const [nextJson, nextText] = await Promise.all([
      runCli(root, ['next', root, '--json']),
      runCli(root, ['next', root]),
    ]);
    expect(nextJson.exit, nextJson.stderr).toBe(0);
    expect(nextText.exit, nextText.stderr).toBe(0);
    const observed = {
      jobActs: listed.actId === actId,
      nextJson: nextJson.stdout.includes(actId),
      nextText: nextText.stdout.includes(actId),
    };
    expect(observed).toEqual({ jobActs: true, nextJson: true, nextText: true });
    const field = `review_comments[${actId}]`;
    const read = `rig-create job acts ${shellWord(root)} --json --omit-images`;
    const nextReport = JSON.parse(nextJson.stdout);
    expect(nextReport.awaits).toContain(field);
    const nextMoves = nextReport.moves.filter((move: { field: string }) => move.field === field);
    const runnableRead = `(cd ${shellWord(root)} && bun x --no-install ${read})`;
    expect(nextMoves).toEqual([
      expect.objectContaining({ command: read, runnable_command: runnableRead, awaits: field }),
      expect.objectContaining({ command: comment, runnable_command: expected, awaits: field }),
    ]);
    expect(nextText.stdout).toContain(`bun x --no-install ${read}`);
    expect(nextText.stdout).toContain(expected);
    const env = {
      ...isolatedGitEnv(),
      PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
      BUN_INSTALL_CACHE_DIR: join(outside, 'cache'),
    };
    for (const command of [nextMoves[0].runnable_command, nextMoves[1].runnable_command, printed!, listed.runnable_command]) {
      const copied = run(['/bin/sh', '-c', command], outside, env);
      expect(copied.code, copied.stdout + copied.stderr).toBe(0);
    }
    expect(readJson(root, 'project.json').comments).toHaveLength(1);
    for (const args of [[], ['--json']]) {
      const next = await runCli(root, ['next', root, ...args]);
      expect(next.exit, next.stderr).toBe(0);
      expect(next.stdout).not.toContain(field);
    }
  } finally {
    rmSync(outside, { recursive: true, force: true });
  }
}, 30_000);

test('#1370 next warns, offers the resolving moves and withholds handoff when the Review host for an accepted project is unreachable', async () => {
  const root = cloneExampleCurrent({ git: true });
  await openBackground(root, ['--current', 'parts']);
  writeFileSync(join(root, 'package.json'), '\n', { flag: 'a' });
  const live = await runCli(root, ['next', root, '--json']);
  expect(live.exit, live.stderr).toBe(0);
  const liveReport = JSON.parse(live.stdout);
  const isHandoff = (move: { command: string | null }) => move.command?.startsWith('rig-create handoff ');
  expect(liveReport).toMatchObject({ stage: 'accepted', accepted: true });
  expect(liveReport.moves.some(isHandoff)).toBe(true);
  expect(liveReport.moves).toContainEqual(expect.objectContaining({ field: 'git.baseline' }));
  const { proc } = opened.find(entry => entry.root === root)!;
  proc.kill('SIGTERM');
  await proc.exited;
  expect(readWriterBinding(root)).not.toBeNull();

  const [json, text] = await Promise.all([
    runCli(root, ['next', root, '--json']),
    runCli(root, ['next', root]),
  ]);
  expect(json.exit, json.stderr).toBe(0);
  expect(text.exit, text.stderr).toBe(0);
  const report = JSON.parse(json.stdout);
  expect(report).toMatchObject({ stage: 'accepted', accepted: false });
  expect(report.warnings).toContainEqual(expect.objectContaining({
    code: 'JOB_ACTS_READ_REFUSED', path: 'project.json',
  }));
  expect(text.stdout).toContain('WARN [JOB_ACTS_READ_REFUSED]');
  // The binding was created after the cutoff, so the read refuses: next first offers the resolving moves and withholds handoff.
  const binding = readWriterBinding(root)!;
  const resolving = [
    `rig-create job open ${shellWord(root)} --reviewer ${shellWord(binding.identity.reviewer.id)} --role ${binding.identity.reviewer.role}`,
    `rig-create job close ${shellWord(root)}`,
  ];
  expect(report.moves.slice(0, 2).map((move: { command: string | null }) => move.command)).toEqual(resolving);
  // The reachable host offered its own job close before handoff; the resolving close replaces it.
  const keptOpen = { role: 'agent', field: 'review_job', awaits: 'review_job', command: `rig-create job close ${shellWord(root)}`,
    act: "Close the Review job: it ends the review job, and the acceptance's direction publication citation stays valid without it." };
  const liveHandoff = liveReport.moves.findIndex(isHandoff);
  expect(liveReport.moves[liveHandoff - 1]).toEqual(keptOpen);
  expect(liveReport.awaits.at(-1)).toBe('review_job');
  expect(report.moves.slice(2)).toEqual(liveReport.moves.filter((move: { command: string | null }, index: number) =>
    !isHandoff(move) && index !== liveHandoff - 1));
  expect(report.awaits).toEqual([...liveReport.awaits.slice(0, -1), 'review_comments']);
  expect(text.stdout).toContain(`job close ${shellWord(root)}`);
}, 15_000);
