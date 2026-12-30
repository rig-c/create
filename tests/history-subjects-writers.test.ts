import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { freshProjectRecord, GITIGNORE } from '../src/init.ts';
import { jobHash } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { HISTORICAL_STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { TEST_NOW } from './clock.ts';
import { checkpointWorkspace } from './checkpoint-evidence-fixture.ts';
import { fixture } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import { CLOCKED_CLI, SENTINEL, type Repo, type HistoryEntry, git, put } from './history-subjects-fixture.ts';

test('#1177 remaining converted writers (input painting, interview-decision, intake-report, diff-classes, checkpoint-evidence, derived add, amend, collection-binding, record/direction adopt, restart) carry distinct field-specific subjects', () => {
  const env = gitEnv({ name: 'Walk Runner', email: 'walk@example.test' });
  let clock = TEST_NOW;
  const nextIso = () => new Date((clock += 1_000)).toISOString();

  const runCli = (repo: Repo, ...args: string[]): string => {
    const r = run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), ...args], repo.dir, repo.env);
    expect({ cmd: args.slice(0, 2).join(' '), code: r.code, stderr: r.code === 0 ? '' : r.stderr })
      .toEqual({ cmd: args.slice(0, 2).join(' '), code: 0, stderr: '' });
    return r.stdout;
  };

  const historySubjects = (repo: Repo): string[] =>
    (JSON.parse(runCli(repo, 'history', repo.dir, '--json')) as HistoryEntry[]).map(entry => entry.subject);

  // 1. Fresh init: input add, input painting, plan propose, interview-decision (step plan & auto)
  const initDir = join(tempDir(), 'subjects-init');
  expect(run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'init', initDir, '--no-install'], tempDir(), env).code).toBe(0);
  const initRepo: Repo = { dir: initDir, env };
  git(initRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(initRepo, 'config', '--local', 'user.email', 'walk@example.test');

  put(initDir, 'inputs/painting.png', readFileSync(join(import.meta.dir, '../templates/example-current/inputs/painting.png')));
  runCli(initRepo, 'input', 'add', 'inputs/painting.png', initDir, '--origin', `${SENTINEL} source`);
  runCli(initRepo, 'input', 'painting', 'inputs/painting.png', initDir);

  const partsPlanRel = put(initDir, 'plans/parts.md', 'Use core projection.\n');
  const partsPlanSha8 = sha256(readFileSync(join(initDir, partsPlanRel))).slice(0, 8);
  runCli(initRepo, 'plan', 'propose', 'parts', initDir, '--file', partsPlanRel, '--by', 'agent');
  const reasonRel = put(initDir, 'scratch/reason.txt', `${SENTINEL} follow plan.\n`);
  const valRel = put(initDir, 'scratch/assemble.json', '{"project":"core"}\n');
  const quoteRel = put(initDir, 'scratch/quote.txt', 'Use core projection.');
  runCli(initRepo, 'interview-decision', 'assemble', initDir, '--by', 'agent', '--reasoning-file', reasonRel, '--value-file', valRel, '--plan-quote-file', quoteRel);

  const projNow = JSON.parse(readFileSync(join(initDir, 'project.json'), 'utf8')) as JsonObject;
  const autoSet = {
    schema: OPTIONS_SPEC,
    id: 'set-rig-type-auto',
    question: 'rig_type',
    stage: 'interview',
    drafted_by: 'agent',
    drafted_at: nextIso(),
    context: optionContext(projNow, 'interview', clock, initDir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'rig_type',
      prompt: `${SENTINEL} Choose rig type.`,
      options: [
        { id: 'idle', kind: 'value', label: 'Idle', effect: 'Idle.', fragment: 'character.idle', recommended: true, reason: 'Default.' },
        { id: 'bust', kind: 'value', label: 'Bust', effect: 'Bust.', fragment: 'character.bust', recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Other.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Auto.', recommended: false },
      ],
    }],
  };
  const autoSetBytes = `${JSON.stringify(autoSet, null, 2)}\n`;
  const autoSetRel = put(initDir, 'evidence/interview/rig_type.json', autoSetBytes);
  runCli(initRepo, 'interview-options', 'rig_type', initDir, '--file', autoSetRel);
  const wordsRel = put(initDir, 'scratch/words.txt', `${SENTINEL} delegate.\n`);
  runCli(initRepo, 'interview-answer', 'rig_type', initDir, '--set', autoSetRel, '--sha256', sha256(Buffer.from(autoSetBytes)), '--pick', 'rig_type=auto', '--by', 'owner', '--owner-chat', wordsRel, '--said-at', nextIso(), '--relayed-by', 'agent');
  const fragRel = put(initDir, 'scratch/frag.json', '"character.idle"\n');
  runCli(initRepo, 'interview-decision', 'rig_type', initDir, '--by', 'agent', '--reasoning-file', reasonRel, '--fragment', `rig_type=${fragRel}`);

  const initSubjects = historySubjects(initRepo);
  expect(new Set(initSubjects).size).toBe(initSubjects.length);
  expect(initSubjects).toEqual([
    'interview-decision: rig_type (auto)',
    'interview-answer: rig_type = auto (relayed)',
    'interview-options: rig_type (set-rig-type-auto)',
    `interview-decision: assemble (parts plan ${partsPlanSha8})`,
    `plan propose: parts (${partsPlanRel} ${partsPlanSha8})`,
    'input painting: inputs/painting.png',
    'input add: inputs/painting.png',
  ]);
  for (const s of initSubjects) expect(s).not.toContain(SENTINEL);

  // 2. Numbered/parts-stage fixture: intake-report, diff-classes, derived add (into gitignored derived/), amend, record --adopt, direction --adopt, restart
  const numDir = realpathSync(fixture(p => {
    p.stage = 'parts';
    delete p.diff_map;
    delete p.direction_contract;
    const stamp = new Date(TEST_NOW).toISOString();
    for (const raw of (p.inputs as JsonObject[])) raw.at = stamp;
  }, 'example-numbered/example-project.json'));
  const numRepo: Repo = { dir: numDir, env };
  put(numDir, '.gitignore', GITIGNORE);
  git(numRepo, 'init', '-q');
  git(numRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(numRepo, 'config', '--local', 'user.email', 'walk@example.test');
  git(numRepo, 'add', '--', '.');
  git(numRepo, 'commit', '-qm', 'Seed numbered project');

  const preflight = readFileSync(join(import.meta.dir, 'fixtures/intake/preflight.json'));
  put(numDir, 'evidence/preflight.json', preflight);
  runCli(numRepo, 'intake-report', numDir, '--id', 'pf-1', '--report', 'evidence/preflight.json', '--sha256', sha256(preflight), '--parts-version', '2.16.0', '--by', 'agent');

  const diffRel = 'evidence/diff-check.json';
  cpSync(join(import.meta.dir, '../templates/example-numbered/evidence/diff-components.json'), join(numDir, diffRel));
  const classes = JSON.parse(runCli(numRepo, 'diff-classes', numDir, '--diff-report', diffRel)) as {
    id: string; key: { coverage_band: string; border_parts: string[] };
  }[];
  const triage = Object.fromEntries(classes.map(c => [
    c.id,
    { status: 'in-painting', why: `${SENTINEL} ${c.key.coverage_band} border ${c.key.border_parts[0] ?? 'covered'}.` },
  ]));
  const triageRel = put(numDir, 'scratch/triage.json', `${JSON.stringify({ classes: triage })}\n`);
  runCli(numRepo, 'diff-classes', numDir, '--diff-report', diffRel, '--triage-file', triageRel, '--by', 'agent');

  // Derived output inside gitignored derived/ commits only project.json, yet names source -> output!
  put(numDir, 'derived/matte.png', 'synthetic matte bytes');
  runCli(numRepo, 'derived', 'add', numDir, '--source', 'inputs/painting.png', '--file', 'derived/matte.png', '--operation', `${SENTINEL} matte`);

  put(numDir, 'inputs/amend-panel.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
  const amendWords = put(numDir, 'scratch/amend.txt', `${SENTINEL} amend panel.\n`);
  runCli(numRepo, 'amend', 'parts', numDir, '--kind', 'part', '--target', 'panel', '--change', 'inputs/amend-panel.svg', '--by', 'owner', '--owner-chat', amendWords, '--said-at', nextIso(), '--relayed-by', 'agent');

  runCli(numRepo, 'direction', '--adopt', numDir);

  const preRestartSha8 = sha256(readFileSync(join(numDir, 'project.json'))).slice(0, 8);
  runCli(numRepo, 'restart', numDir, '--by', 'owner', '--owner-chat', amendWords, '--said-at', nextIso(), '--relayed-by', 'agent');

  const numSubjects = historySubjects(numRepo);
  expect(new Set(numSubjects).size).toBe(numSubjects.length);
  expect(numSubjects).toContain('intake-report: pf-1 (hit)');
  expect(numSubjects.some(s => /^diff-classes: evidence\/diff-check\.json \(\d+ components?\)$/.test(s))).toBe(true);
  expect(numSubjects).toContain('derived add: inputs/painting.png -> derived/matte.png');
  expect(numSubjects).toContain('amend: parts part panel (relayed)');
  expect(numSubjects).toContain('direction adopt: rig-create/direction-contract@1 (posts v3, v4)');
  expect(numSubjects).toContain(`restart: from ${preRestartSha8} (relayed)`);
  for (const s of numSubjects) {
    expect(s).not.toContain('update project.json');
    expect(s).not.toContain(SENTINEL);
  }

  // 2b. Legacy versions: record parts|rig|motion|direction --adopt
  const adoptDir = join(tempDir(), 'subjects-adopt');
  mkdirSync(adoptDir, { recursive: true });
  const adoptRepo: Repo = { dir: adoptDir, env };
  put(adoptDir, '.gitignore', GITIGNORE);
  const writeLegacy = (path: string, body: string) => {
    put(adoptDir, path, body);
    return { path, sha256: sha256(Buffer.from(body)), bytes: Buffer.byteLength(body) };
  };
  const adoptRecord: JsonObject = {
    ...freshProjectRecord('subjects-adopt', TEST_NOW),
    stage: 'parts',
    stage_values: [...HISTORICAL_STAGE_VALUES],
  };
  adoptRecord.versions = [
    {
      n: 4,
      kind: 'rig',
      at: '2026-10-01T00:00:00.000Z',
      built_by: 'synthetic-builder',
      built_with: { '@rig-c/parts': '2.57.0', '@rig-c/core': '3.8.1' },
      registration: {
        config_source: writeLegacy('evidence/v4/registration/config-source.json', '{}'),
        check_report: { ...writeLegacy('evidence/v4/registration/check.json', '{"spec":"rig-parts-check/1"}'), spec: 'rig-parts-check/1' },
      },
      outputs: [
        writeLegacy('outputs/v4/out/parts.json', '{}'),
        writeLegacy('outputs/v4/out/parts/body.png', 'synthetic part'),
        writeLegacy('outputs/v4/out/rig/run.json', '{"spec":"rig-run/1","command":"rig"}'),
        writeLegacy('outputs/v4/out/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}'),
        writeLegacy('outputs/v4/out/check/build/run.json', '{"spec":"rigc-run/1","command":"build"}'),
        writeLegacy('outputs/v4/idle/frames.json', '{"spec":"rigc-frames/1","sets":[{"animation":"idle"}]}'),
      ],
    },
    {
      n: 7,
      kind: 'post',
      rig_version: 4,
      at: '2026-10-01T00:00:00.000Z',
      built_by: 'synthetic-builder',
      built_with: { '@rig-c/parts': '2.57.0', '@rig-c/core': '3.8.1' },
      outputs: [
        writeLegacy('outputs/v7/compose/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}'),
      ],
    },
  ];
  put(adoptDir, 'project.json', `${JSON.stringify(adoptRecord, null, 2)}\n`);
  git(adoptRepo, 'init', '-q');
  git(adoptRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(adoptRepo, 'config', '--local', 'user.email', 'walk@example.test');
  git(adoptRepo, 'add', '--', '.');
  git(adoptRepo, 'commit', '-qm', 'Seed legacy adopt project');
  for (const kind of ['parts', 'rig', 'motion', 'direction'] as const) {
    runCli(adoptRepo, 'record', kind, adoptDir, '--adopt');
  }
  expect(historySubjects(adoptRepo)).toEqual([
    'record direction adopt: v7',
    'record motion adopt: v4',
    'record rig adopt: v4',
    'record parts adopt: v4',
  ]);

  // 3. Clear retained checkpoint evidence and record collection binding.
  const cw = checkpointWorkspace();
  const cpRepo: Repo = { dir: cw.root, env };
  put(cw.root, '.gitignore', GITIGNORE);
  git(cpRepo, 'init', '-q');
  git(cpRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(cpRepo, 'config', '--local', 'user.email', 'walk@example.test');
  git(cpRepo, 'add', '--', '.');
  git(cpRepo, 'commit', '-qm', 'Seed checkpoint workspace');
  cw.attach();
  git(cpRepo, 'add', '--', 'project.json');
  git(cpRepo, 'commit', '-qm', `checkpoint-evidence: ${cw.packet.checkpointId}`, '-m',
    `writer: rig-create checkpoint-evidence --file evidence/checkpoint/packets.json\ncommand: checkpoint-evidence\nchanged: project.json ${jobHash(readFileSync(join(cw.root, 'project.json'))).slice(0, 12)}\nstale: none\ncreate: @rig-c/create 2.8.0`);
  runCli(cpRepo, 'checkpoint-evidence', cw.root, '--clear');
  const cpSubjects = historySubjects(cpRepo);
  expect(cpSubjects).toEqual([
    'checkpoint-evidence: clear',
    `checkpoint-evidence: ${cw.packet.checkpointId}`,
  ]);

  const colRoot = join(tempDir(), 'subjects-col');
  expect(run([process.execPath, ...jobRuntimeExecArgv(), CLOCKED_CLI, nextIso(), 'init', '--collection', colRoot, '--no-install'], tempDir(), env).code).toBe(0);
  const colRepo: Repo = { dir: colRoot, env };
  git(colRepo, 'config', '--local', 'user.name', 'Walk Runner');
  git(colRepo, 'config', '--local', 'user.email', 'walk@example.test');
  const memberDir = join(colRoot, 'members/alpha');
  cpSync(join(import.meta.dir, '../templates/example-current'), memberDir, { recursive: true });
  const mRec = JSON.parse(readFileSync(join(memberDir, 'project.json'), 'utf8')) as JsonObject;
  mRec.name = 'alpha';
  delete mRec.collection;
  writeFileSync(join(memberDir, 'project.json'), `${JSON.stringify(mRec, null, 2)}\n`);
  const cRec = JSON.parse(readFileSync(join(colRoot, 'collection.json'), 'utf8')) as JsonObject;
  cRec.members = [{ name: 'alpha', project: 'members/alpha/project.json', input: null, note: null }];
  writeFileSync(join(colRoot, 'collection.json'), `${JSON.stringify(cRec, null, 2)}\n`);
  git(colRepo, 'add', '--', '.');
  git(colRepo, 'commit', '-qm', 'Seed collection member');
  const memberRepo: Repo = { dir: memberDir, env, repoRoot: colRoot };
  runCli(memberRepo, 'collection-binding', memberDir);
  const memberSubjects = historySubjects(memberRepo);
  expect(memberSubjects).toHaveLength(1);
  expect(memberSubjects[0]).toMatch(/^collection-binding: subjects-col\/alpha \([0-9a-f]{8}\)$/);
}, 60_000);
