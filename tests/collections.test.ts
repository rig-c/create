import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { COLLECTION_STAGES, COLLECTION_STAGE_VALUES, LEGACY_COLLECTION_STAGE_VALUES } from '../src/collection.ts';
import { checkProject as rawCheckProject } from '../src/check.ts';
import { outputSetHash } from '../src/current.ts';
import { checkCollection } from '../src/pins-check.ts';
import { CURRENT_PAUSE_SINCE } from '../src/stage-progress.ts';
import { readTemplate, type Json, type JsonObject } from '../src/templates.ts';
import { cli, gitEnv, run, tempDir, type TempDirScope } from './helpers.ts';
import { checkProject, testClock } from './clock.ts';
import { dispatchCli } from './dispatch-cli.ts';

const ENV = gitEnv({ name: 'Test User', email: 'test@example.com' }, { scope: 'suite' });

function readJson(file: string): JsonObject {
  return JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
}
function writeJson(file: string, value: JsonObject): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
function obj(v: Json | undefined): JsonObject {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected an object');
  return v;
}
function arr(v: Json | undefined): Json[] {
  if (!Array.isArray(v)) throw new Error('expected an array');
  return v;
}
function byId(list: Json | undefined, id: string): JsonObject {
  const found = arr(list).find((x) => obj(x).id === id);
  if (found === undefined) throw new Error(`no item ${id}`);
  return obj(found);
}
const sha = (bytes: string): string => createHash('sha256').update(bytes).digest('hex');

const ANSWER = (verbatim: string): JsonObject => ({ delegated: false, by: 'user', at: '2026-11-11T15:00:00Z', verbatim, value: verbatim, source: 'interview, chat' });

function fixtureCli(args: string[], dir: string) {
  return dispatchCli(args, dir, testClock.now(), ENV);
}

function initCollection(options?: { scope?: TempDirScope; throughCli?: boolean }): string {
  const dir = join(tempDir('rig-create-test-', options), 'harbour');
  const args = ['init', '--collection', dir, '--no-install'];
  const made = options?.throughCli ? cli(args, dirname(dir), ENV) : fixtureCli(args, dirname(dir));
  expect(made.stderr).toBe('');
  expect(made.code).toBe(0);
  return dir;
}

/** Edits collection.json and commits it, as a person would before adding a member. */
function editCollection(dir: string, edit: (c: JsonObject) => void): void {
  const file = join(dir, 'collection.json');
  const c = readJson(file);
  edit(c);
  writeJson(file, c);
  expect(run(['git', 'commit', '-q', '-m', 'answers', '--', 'collection.json'], dir, ENV).code).toBe(0);
}

/** Every collection question, framing answer and waypoint guide answered: the collection interview is complete. */
function answerAll(c: JsonObject): void {
  const interview = obj(c.interview);
  for (const q of arr(interview.questions)) obj(q).answer = ANSWER(`question ${String(obj(q).id)}`);
  for (const q of arr(interview.framing)) obj(q).answer = ANSWER(`framing ${String(obj(q).id)}`);
  for (const w of arr(interview.waypoints)) obj(w).guide = ANSWER(`guide ${String(obj(w).id)}`);
}

function addMember(dir: string, name: string) {
  return cli(['init', '--member', dir, name], dir, ENV);
}

/** A member rig build: outputs/v<n>/ files and derived/v<n>/config.json on disk, recorded as versions[] entry n. */
function build(collectionDir: string, member: string, n: number, flavour: string): void {
  const dir = join(collectionDir, 'members', member);
  const files: Record<string, string> = {
    [`outputs/v${n}/skeleton.json`]: `{"skeleton":"${member} ${flavour}"}`,
    [`outputs/v${n}/atlas.atlas`]: `atlas ${member} ${flavour}`,
    [`outputs/v${n}/atlas.png`]: `png ${member} ${flavour}`,
    [`outputs/v${n}/take.mp4`]: `take ${member} ${flavour}`,
    [`derived/v${n}/config.json`]: `{"config":"${member} ${flavour}"}`,
  };
  for (const [path, bytes] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
  }
  const project = readJson(join(dir, 'project.json'));
  const outputs = Object.entries(files)
    .filter(([p]) => p.startsWith('outputs/'))
    .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes: bytes.length }));
  const configPath = `derived/v${n}/config.json`;
  project.versions = [
    ...arr(project.versions ?? []),
    {
      n,
      kind: 'rig',
      rig_version: null,
      at: '2026-11-12T18:00:00Z',
      built_by: 'agent',
      outputs,
      provenance: { config: { path: configPath, sha256: sha(files[configPath] as string) }, sections: {} },
      verdicts: [],
    },
  ];
  writeJson(join(dir, 'project.json'), project);
}

function collectionOutput(dir: string, n: number): void {
  mkdirSync(join(dir, 'outputs', `v${n}`), { recursive: true });
  writeFileSync(join(dir, 'outputs', `v${n}`, 'lineup.png'), `lineup v${n}`);
}

describe('init --collection', () => {
  const dir = initCollection({ scope: 'suite', throughCli: true });

  test('writes the collection layout and commits exactly what it wrote', () => {
    const tracked = run(['git', 'ls-files'], dir, ENV).stdout.trim().split('\n').sort();
    expect(tracked).toEqual([
      '.gitignore',
      'AGENTS.md',
      'CLAUDE.md',
      'collection.json',
      'evidence/.gitkeep',
      'inputs/references/.gitkeep',
      'members/.gitkeep',
      'package.json',
      'shared/conventions.json',
    ]);
    for (const ignored of ['derived', 'outputs', 'scratch']) expect(existsSync(join(dir, ignored))).toBe(true);
    expect(run(['git', 'status', '--porcelain'], dir, ENV).stdout).toBe('');
  });

  test('names the collection and its conventions after the folder', () => {
    const c = readJson(join(dir, 'collection.json'));
    expect(c.schema).toBe('rig-create/collection@0');
    expect(c.name).toBe('harbour');
    expect(readJson(join(dir, 'shared', 'conventions.json')).collection).toBe('harbour');
    expect(readJson(join(dir, 'package.json')).dependencies).toBeDefined();
  });

  test('the template stage_values are the collection stages the check uses', () => {
    expect(readTemplate('collection.json').stage_values).toEqual([...COLLECTION_STAGE_VALUES]);
  });

  test('the agent guide is the collection guide, with no unfilled marker', () => {
    const guide = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    expect(guide).toContain('rig collection');
    expect(guide).toContain('rig-create collection --check');
    expect(guide).toContain('docs/INTERVIEW.md#derived-answers');
    expect(guide).toContain('No stage waits on a recorded approval gate');
    expect(guide).not.toContain('interviews are signed');
    expect(guide).not.toContain("Only a person's `signoffs[]`");
    expect(guide).not.toContain('{{');
    const order = arr(obj(readTemplate('collection.json').plan).order).map(obj);
    expect(order.map(phase => phase.ends_with)).toEqual([
      "the reference member's current.rig is recorded and checked as the shared baseline",
      "every member's current.rig is recorded and checked and every cross bar is met",
    ]);
  });
});

describe('init --member', () => {
  test('inherits the answers the collection gave, by reference, and leaves the rest to the member', () => {
    const dir = initCollection();
    editCollection(dir, (c) => {
      const interview = obj(c.interview);
      byId(interview.framing, 'rig_type').answer = { ...ANSWER('A character, standing idle.'), value: 'character.idle' };
      byId(interview.waypoints, 'bones').guide = {
        ...ANSWER('A chain down every scarf. Place its bones along the scarf for its full length.'),
        asks: [{ id: 'chains', state: 'user' }, { id: 'placement', state: 'user' }, { id: 'length', state: 'user' }],
      };
      byId(interview.waypoints, 'motion').guide = { ...ANSWER('per-member'), value: 'per-member' };
    });
    const made = addMember(dir, 'keeper');
    expect(made.stderr).toBe('');
    expect(made.code).toBe(0);

    const member = join(dir, 'members', 'keeper');
    const project = readJson(join(member, 'project.json'));
    const interview = obj(project.interview);
    expect(obj(byId(interview.framing, 'rig_type').answer)).toMatchObject({ basis: 'inherited', from: { collection: 'harbour', question: 'rig_type' } });
    expect(obj(byId(interview.waypoints, 'bones').guide)).toMatchObject({ basis: 'inherited', from: { collection: 'harbour', question: 'bones' } });
    // Not copied: the member holds a reference, never the collection's words.
    expect(JSON.stringify(project)).not.toContain('A chain down every scarf.');
    expect(byId(interview.waypoints, 'motion').guide).toBeNull();
    expect(byId(interview.waypoints, 'meshes').guide).toBeNull();

    // Registered, and committed in the collection's repository with nothing else.
    const members = arr(readJson(join(dir, 'collection.json')).members).map(obj);
    expect(members).toEqual([{ name: 'keeper', project: 'members/keeper/project.json', input: null, note: null }]);
    expect(existsSync(join(member, '.git'))).toBe(false);
    expect(existsSync(join(member, 'package.json'))).toBe(false);
    expect(run(['git', 'status', '--porcelain'], dir, ENV).stdout).toBe('');
    expect(run(['git', 'log', '-1', '--format=%s'], dir, ENV).stdout.trim()).toBe('Add member keeper to collection harbour');

    // Bar 2: the inherited answers resolve through the collection; its null and per-member answers are silence, not missing.
    const report = checkProject(member);
    expect(report).toMatchObject({ stage: 'parts', effective_stage: 'parts' });
    expect(rawCheckProject(member, undefined, { now: testClock.now(), rawStageReport: true }).effective_stage).toBe('interview');
    const incomplete = report.refusals.filter((f) => f.code === 'INTERVIEW_INCOMPLETE').map((f) => f.path);
    expect(incomplete).not.toContain('interview.framing[rig_type].answer');
    expect(incomplete).not.toContain('interview.waypoints[bones].guide');
    expect(incomplete).not.toContain('interview.waypoints[motion].guide');
    const later = checkProject(member, { ...project, stage: 'rigging' }).refusals.filter(f => f.code === 'INTERVIEW_INCOMPLETE').map(f => f.path);
    expect(later).toContain('interview.waypoints[motion].guide');
    expect(later).toContain('interview.waypoints[meshes].guide');
    expect(incomplete).not.toContain('interview.waypoints[meshes].guide');
    expect(incomplete).toContain('interview.framing[reference].answer');
    expect(new Set(report.refusals.map((f) => f.code))).toEqual(new Set(['INTERVIEW_INCOMPLETE']));
    expect(report.parts).not.toBeNull();

    // A later change to the collection reaches the member: its answer withdrawn is the member's silence, with the reason.
    editCollection(dir, (c) => {
      byId(obj(c.interview).waypoints, 'bones').guide = null;
    });
    const after = checkProject(member, { ...readJson(join(member, 'project.json')), stage: 'rigging' }).refusals.filter((f) => f.path === 'interview.waypoints[bones].guide');
    expect(after.map((f) => f.code)).toEqual(['INTERVIEW_INCOMPLETE']);
    expect(after[0]?.message).toContain("collection 'harbour' answer 'bones' is null");
  });

  test('a folder that is not a collection is refused by name, and nothing is written', () => {
    const root = tempDir();
    const project = join(root, 'single');
    expect(cli(['init', project, '--no-install'], root, ENV).code).toBe(0);
    const before = readdirSync(project).sort();
    const r = cli(['init', '--member', project, 'keeper'], root, ENV);
    expect(r.code).toBe(1);
    expect(r.stderr).toStartWith('rig-create: INIT_NOT_A_COLLECTION: ');
    expect(r.stderr).toContain(project);
    expect(readdirSync(project).sort()).toEqual(before);

    const missing = cli(['init', '--member', join(root, 'nowhere'), 'keeper'], root, ENV);
    expect(missing.stderr).toStartWith('rig-create: INIT_NOT_A_COLLECTION: ');
    expect(existsSync(join(root, 'nowhere'))).toBe(false);
  });

  test('a duplicate member name is refused by name', () => {
    const dir = initCollection();
    expect(addMember(dir, 'keeper').code).toBe(0);
    const again = addMember(dir, 'keeper');
    expect(again.code).toBe(1);
    expect(again.stderr).toStartWith("rig-create: INIT_MEMBER_EXISTS: collection 'harbour' already has a member 'keeper'");
    // A folder already there under members/ is refused too, though not registered.
    mkdirSync(join(dir, 'members', 'drifter'));
    expect(addMember(dir, 'drifter').stderr).toStartWith('rig-create: INIT_MEMBER_EXISTS: ');
    expect(arr(readJson(join(dir, 'collection.json')).members)).toHaveLength(1);
  });

  test('a name that is not one folder name, and an uncommitted collection.json, are refused by name', () => {
    const dir = initCollection();
    expect(addMember(dir, '../escape').stderr).toStartWith('rig-create: INIT_MEMBER_NAME_INVALID: ');
    writeFileSync(join(dir, 'collection.json'), `${readFileSync(join(dir, 'collection.json'), 'utf8')} `);
    expect(addMember(dir, 'keeper').stderr).toStartWith('rig-create: INIT_COLLECTION_DIRTY: ');
    expect(existsSync(join(dir, 'members', 'keeper'))).toBe(false);
  });

  test('usage errors exit 2', () => {
    const dir = initCollection();
    expect(cli(['init', '--member', dir], dir, ENV).code).toBe(2);
    expect(cli(['init', '--collection', '--member', dir, 'x'], dir, ENV).code).toBe(2);
  });
});

describe('pins', () => {
  function collectionWithBuilds(): string {
    const dir = initCollection();
    editCollection(dir, answerAll);
    expect(fixtureCli(['init', '--member', dir, 'keeper'], dir).code).toBe(0);
    expect(fixtureCli(['init', '--member', dir, 'lamplighter'], dir).code).toBe(0);
    build(dir, 'keeper', 1, 'first');
    build(dir, 'lamplighter', 1, 'first');
    collectionOutput(dir, 1);
    const pinned = cli(['collection', 'pin', dir, '--changed', 'first lineup'], dir, ENV);
    expect(pinned.stdout).toContain('collection v1: keeper v1, lamplighter v1');
    expect(pinned.code).toBe(0);
    expect(run(['git', 'commit', '-q', '-m', 'collection v1', '--', 'collection.json'], dir, ENV).code).toBe(0);
    return dir;
  }

  test('pin records each member version and the hash of every rig file, per variant', () => {
    const dir = collectionWithBuilds();
    const v1 = obj(arr(readJson(join(dir, 'collection.json')).versions)[0]);
    expect(v1.n).toBe(1);
    expect(v1.changed).toBe('first lineup');
    expect(arr(v1.outputs).map((o) => obj(o).path)).toEqual(['outputs/v1/lineup.png']);
    const keeper = obj(arr(v1.pins).map(obj).find((p) => p.member === 'keeper'));
    expect(keeper.version).toBe(1);
    const rig = obj(arr(keeper.rigs)[0]);
    expect(rig.variant).toBe('default');
    // The take is not a rig file; model, both atlas files and the config are.
    expect(arr(rig.files).map((f) => `${String(obj(f).role)} ${String(obj(f).path)}`)).toEqual([
      'model outputs/v1/skeleton.json',
      'atlas outputs/v1/atlas.atlas',
      'atlas outputs/v1/atlas.png',
      'config derived/v1/config.json',
    ]);
    expect(obj(arr(rig.files)[0]).sha256).toBe(sha('{"skeleton":"keeper first"}'));

    const report = checkCollection(dir);
    expect(report.refusals).toEqual([]);
    expect(report.pins_checked).toBe(1);
    expect(cli(['collection', '--check', dir], dir, ENV).code).toBe(0);
  });

  test('bar 1: a member rebuilt without new pins fails by member name; re-pinning clears it', () => {
    const dir = collectionWithBuilds();

    // keeper gets a new version; lamplighter is rebuilt in place with no new version.
    build(dir, 'keeper', 2, 'second');
    writeFileSync(join(dir, 'members', 'lamplighter', 'outputs', 'v1', 'skeleton.json'), '{"skeleton":"lamplighter rebuilt"}');

    const check = cli(['collection', '--check', dir], dir, ENV);
    expect(check.code).toBe(1);
    expect(check.stdout).toContain('REFUSED PIN_STALE: members[keeper]: rig version 2 is not pinned; pin v1 names version 1');
    expect(check.stdout).toContain('REFUSED PIN_STALE: members[lamplighter]: model sha256 differs from pin v1 (outputs/v1/skeleton.json');
    const stale = checkCollection(dir).refusals.filter((f) => f.code === 'PIN_STALE').map((f) => f.path);
    expect(stale).toEqual(['members[keeper]', 'members[lamplighter]']);

    // interview --check on the collection runs the same check, never SCHEMA_UNKNOWN.
    for (const target of [dir, join(dir, 'collection.json')]) {
      const viaInterview = cli(['interview', '--check', target], dir, ENV);
      expect(viaInterview.code).toBe(1);
      expect(viaInterview.stdout).toContain('PIN_STALE: members[keeper]');
      expect(viaInterview.stdout).not.toContain('SCHEMA_UNKNOWN');
    }

    // A pin over a file rebuilt in place is refused: the pin would name a build no version records.
    const refused = cli(['collection', 'pin', dir], dir, ENV);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain('REFUSED PIN_SOURCE_DRIFT: members[lamplighter]: model outputs/v1/skeleton.json');
    expect(arr(readJson(join(dir, 'collection.json')).versions)).toHaveLength(1);

    // Record the rebuild as a version, make the new output, and pin it.
    build(dir, 'lamplighter', 2, 'second');
    collectionOutput(dir, 2);
    const repin = cli(['collection', 'pin', dir], dir, ENV);
    expect(repin.stdout).toContain('collection v2: keeper v2, lamplighter v2');
    expect(repin.code).toBe(0);
    const clean = cli(['collection', '--check', dir], dir, ENV);
    expect(clean.stdout).toContain('checked against collection v2');
    expect(clean.code).toBe(0);
  });

  test('a member added after the pins, and a pin for a member that is gone, are refused by name', () => {
    const dir = collectionWithBuilds();
    expect(fixtureCli(['init', '--member', dir, 'ferryman'], dir).code).toBe(0);
    editCollection(dir, (c) => {
      c.members = arr(c.members).filter((m) => obj(m).name !== 'lamplighter');
    });
    const report = checkCollection(dir);
    expect(report.refusals.map((f) => `${f.code} ${f.path}`)).toEqual(['PIN_MISSING members[ferryman]', 'PIN_UNKNOWN_MEMBER members[lamplighter]']);
    expect(report.warnings.map((w) => `${w.code} ${w.path}`)).toEqual(['MEMBER_UNREGISTERED members/lamplighter']);
  });

  test('a pin with no member builds is refused by member name', () => {
    const dir = initCollection();
    expect(fixtureCli(['init', '--member', dir, 'keeper'], dir).code).toBe(0);
    const r = cli(['collection', 'pin', dir], dir, ENV);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('REFUSED PIN_NO_BUILD: members[keeper]: has no rig version');
  });

  test('a pin made before a member had versions[] checks the hashes alone', () => {
    const dir = initCollection();
    editCollection(dir, answerAll);
    expect(fixtureCli(['init', '--member', dir, 'keeper'], dir).code).toBe(0);
    const model = join(dir, 'members', 'keeper', 'legacy', 'keeper.json');
    mkdirSync(dirname(model), { recursive: true });
    writeFileSync(model, 'legacy build');
    editCollection(dir, (c) => {
      c.versions = [{
        n: 1,
        pins: [{ member: 'keeper', version: null, note: 'predates versions[]', rigs: [{ variant: 'default', files: [{ role: 'model', path: 'legacy/keeper.json', sha256: sha('legacy build') }] }] }],
        outputs: [{ path: 'outputs/v1/lineup.png', sha256: sha('lineup v1'), bytes: 9 }],
      }];
    });
    expect(checkCollection(dir).refusals).toEqual([]);
    writeFileSync(model, 'legacy build, touched');
    expect(checkCollection(dir).refusals.map((f) => `${f.code} ${f.path}`)).toEqual(['PIN_STALE members[keeper]']);
  });

  test('a pin whose file hashes cannot be read is malformed, not a pass', () => {
    const dir = initCollection();
    editCollection(dir, answerAll);
    expect(fixtureCli(['init', '--member', dir, 'keeper'], dir).code).toBe(0);
    editCollection(dir, (c) => {
      c.versions = [{
        n: 1,
        pins: [{ member: 'keeper', version: null, rigs: [{ variant: 'default', model_sha256: sha('old shape') }] }],
        outputs: [{ path: 'outputs/v1/lineup.png', sha256: sha('lineup v1'), bytes: 9 }],
      }];
    });
    expect(checkCollection(dir).refusals.map((f) => f.code)).toContain('PIN_MALFORMED');
  });
});

describe('collection --check on the record', () => {
  test('a collection past parts with an unanswered question is refused by name', () => {
    const dir = initCollection();
    editCollection(dir, (c) => {
      c.stage = 'reference';
    });
    const report = checkCollection(dir);
    expect(report.refusals.some((f) => f.code === 'COLLECTION_ITEM_SILENT' && f.path === 'interview.questions[reference_member].answer')).toBe(true);
  });

  test('an unknown stage is refused before anything else', () => {
    const dir = initCollection();
    editCollection(dir, (c) => {
      c.stage = 'rigging';
    });
    expect(checkCollection(dir).refusals.map((f) => f.code)).toEqual(['STAGE_UNKNOWN']);
  });
});


test('a human reference signoff remains valid when a collection reaches members', () => {
  const dir = tempDir();
  const collection = readTemplate('collection.json');
  collection.stage = 'members';
  collection.signoffs = ['interview', 'plan-approved', 'reference'].map(stage => ({
    stage, checkpoint: null, by: 'owner', at: '2026-11-11T00:00:00Z', verbatim: 'yes',
  }));
  const interview = obj(collection.interview);
  for (const [group, field] of [[interview.questions, 'answer'], [interview.framing, 'answer'], [interview.waypoints, 'guide']] as const) {
    for (const raw of arr(group)) obj(raw)[field] = ANSWER('synthetic collection direction');
  }
  writeJson(join(dir, 'collection.json'), collection);
  const report = checkCollection(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toEqual([]);
});

describe('collection answer deferrals', () => {
  function ready(): string {
    const dir = initCollection();
    editCollection(dir, answerAll);
    writeFileSync(join(dir, 'reason.txt'), 'Decide the lineup after member review.\n');
    return dir;
  }
  function defer(dir: string, stage = 'motion') {
    return cli(['collection', 'answer', 'composition', dir, '--by', 'delegate', '--defer-until', stage, '--reason-file', 'reason.txt'], dir, ENV);
  }
  function composition(dir: string): JsonObject {
    return byId(obj(readJson(join(dir, 'collection.json')).interview).questions, 'composition');
  }
  function advance(dir: string, stage: string): void {
    const c = readJson(join(dir, 'collection.json'));
    c.stage = stage;
    c.signoffs = ['interview', 'plan-approved', 'reference', 'post-interview'].map(stage => ({ stage, checkpoint: null, by: 'user', at: '2026-11-06T00:00:00Z', verbatim: 'approved' }));
    for (const item of arr(obj(obj(c.interview).post).items)) obj(item).guide = ANSWER('post direction');
    writeJson(join(dir, 'collection.json'), c);
  }

  test('real writer warns before the deadline, refuses at and after it, and resolves through an ordinary answer', () => {
    const dir = ready();
    const before = readFileSync(join(dir, 'collection.json'), 'utf8');
    expect(defer(dir).code).toBe(0);
    const recorded = obj(composition(dir).answer);
    expect(recorded).toEqual({ deferred: { by: 'delegate', at: obj(recorded.deferred).at, reason: 'Decide the lineup after member review.\n', until_stage: 'motion' } });
    expect(Number.isFinite(Date.parse(String(obj(recorded.deferred).at)))).toBe(true);
    expect(arr(composition(dir).history)).toEqual([ANSWER('question composition')]);
    const report = checkCollection(dir);
    expect(report.refusals).toEqual([]);
    expect(report.warnings.map(w => w.code)).toEqual(['COLLECTION_ANSWER_DEFERRED']);
    expect(cli(['interview', '--check', dir], dir, ENV).code).toBe(0);
    // Only the selected answer and history values change, including in unusual formatting.
    const after = readFileSync(join(dir, 'collection.json'), 'utf8');
    const expected = before.replace(JSON.stringify(ANSWER('question composition'), null, 2).split('\n').join('\n        '), JSON.stringify(recorded));
    // Verify every surrounding byte through the actual value locations.
    const oldValue = JSON.stringify(ANSWER('question composition'), null, 2).replace(/\n/g, '\n        ');
    expect(before).toContain(oldValue);
    const originalQuestion = before.indexOf('"id": "composition"');
    const historyPosition = expected.indexOf('"history": []', originalQuestion);
    expect(after).toBe(expected.slice(0, historyPosition) + expected.slice(historyPosition).replace('"history": []', `"history": ${JSON.stringify([ANSWER('question composition')])}`));
    advance(dir, 'motion');
    expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['INTERVIEW_INCOMPLETE']);
    expect(checkCollection(dir).warnings).toEqual([]);
    advance(dir, 'direction');
    expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['COLLECTION_ITEM_SILENT']);
    writeFileSync(join(dir, 'answer.json'), JSON.stringify(ANSWER('A row with room between members.')));
    const resolved = cli(['collection', 'answer', 'composition', dir, '--by', 'user', '--value-file', 'answer.json'], dir, ENV);
    expect(resolved.stderr).toBe('');
    expect(resolved.code).toBe(0);
    expect(arr(composition(dir).history)).toEqual([ANSWER('question composition'), recorded]);
    expect(checkCollection(dir).refusals).toEqual([]);
    expect(checkCollection(dir).warnings).toEqual([]);
  });

  test('missing by, at, reason, invalid dates and unknown or paused deadlines refuse by name', () => {
    const dir = ready();
    const valid: JsonObject = { by: 'user', at: '2026-11-06T00:00:00Z', reason: 'Later', until_stage: 'post' };
    const invalid = ['by', 'at', 'reason'].map(key => { const value = { ...valid }; delete value[key]; return value; });
    invalid.push({ ...valid, at: 'invalid' }, { ...valid, until_stage: 'unknown' }, { ...valid, until_stage: 'paused' }, { ...valid, reason: ' ' }, { ...valid, until_stage: ['post'] });
    for (const deferred of invalid) {
      const c = readJson(join(dir, 'collection.json'));
      byId(obj(c.interview).questions, 'composition').answer = { deferred };
      writeJson(join(dir, 'collection.json'), c);
      expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['ANSWER_MALFORMED']);
    }
  });

  test('invalid writer inputs leave bytes unchanged, including an already expired deferral', () => {
    const dir = ready();
    const file = join(dir, 'collection.json');
    const before = readFileSync(file, 'utf8');
    for (const stage of ['interview', 'unknown', 'paused']) {
      const result = defer(dir, stage);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('ANSWER_MALFORMED');
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
    writeFileSync(join(dir, 'reason.txt'), ' ');
    expect(defer(dir).stderr).toContain('ANSWER_MALFORMED');
    expect(readFileSync(file, 'utf8')).toBe(before);
    writeFileSync(join(dir, 'answer.json'), JSON.stringify({ delegated: false, verbatim: 'Missing value' }));
    expect(cli(['collection', 'answer', 'composition', dir, '--by', 'user', '--value-file', 'answer.json'], dir, ENV).stderr).toContain('ANSWER_MALFORMED');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  test('invalid CLI combinations refuse without writing', () => {
    const dir = ready();
    const file = join(dir, 'collection.json');
    const before = readFileSync(file, 'utf8');
    const invalid = [
      ['composition', dir, '--defer-until', 'post', '--reason-file', 'reason.txt'],
      ['composition', dir, '--by', 'user', '--defer-until', 'post'],
      ['composition', dir, '--by', 'user', '--value-file', 'answer.json', '--reason-file', 'reason.txt'],
      ['composition', dir, '--by', 'user', '--value-file', 'answer.json', '--defer-until', 'post', '--reason-file', 'reason.txt'],
    ];
    for (const args of invalid) {
      const result = cli(['collection', 'answer', ...args], dir, ENV);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('COLLECTION_USAGE');
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
    expect(cli(['collection', 'answer', 'composition', dir, '--by', 'user', '--value-file', 'absent.json'], dir, ENV).stderr).toContain('ANSWER_MALFORMED');
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  test('paused collections use their effective stage and history is optional', () => {
    const dir = ready();
    const c = readJson(join(dir, 'collection.json'));
    c.stage = 'paused';
    c.signoffs = [{ stage: 'paused', checkpoint: null, by: 'user', at: '2026-11-06T00:00:00Z', verbatim: 'pause' }];
    delete byId(obj(c.interview).questions, 'composition').history;
    // Compact JSON and unrelated escaped bytes survive writing unchanged.
    writeFileSync(join(dir, 'collection.json'), JSON.stringify(c).replace('"title":null', '"title" : "\\u0041"'));
    expect(defer(dir).code).toBe(0);
    expect(composition(dir).history).toBeUndefined();
    expect(readFileSync(join(dir, 'collection.json'), 'utf8')).toContain('"title" : "\\u0041"');
    expect(checkCollection(dir).effective_stage).toBe('parts');
    expect(checkCollection(dir).refusals).toEqual([]);
    expect(checkCollection(dir).warnings.map(w => w.code)).toEqual(['COLLECTION_ANSWER_DEFERRED']);
  });

  test('shared deferrals never become inherited values and local deferrals refuse', () => {
    const dir = ready();
    const c = readJson(join(dir, 'collection.json'));
    byId(obj(c.interview).framing, 'reference').answer = { deferred: { by: 'user', at: '2026-11-06T00:00:00Z', reason: 'Later', until_stage: 'post' } };
    writeJson(join(dir, 'collection.json'), c);
    expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['ANSWER_MALFORMED']);
    expect(run(['git', 'commit', '-q', '-m', 'synthetic deferral', '--', 'collection.json'], dir, ENV).code).toBe(0);
    expect(fixtureCli(['init', '--member', dir, 'keeper'], dir).code).toBe(0);
    const member = join(dir, 'members', 'keeper');
    const p = readJson(join(member, 'project.json'));
    const reference = byId(obj(p.interview).framing, 'reference');
    expect(reference.answer).toBeNull();
    reference.answer = { basis: 'inherited', from: { collection: 'harbour', question: 'reference' } };
    expect(checkProject(member, p).refusals.filter(f => f.path === 'interview.framing[reference].answer').map(f => f.code)).toEqual(['INTERVIEW_INCOMPLETE']);
    reference.answer = { deferred: { by: 'user', at: '2026-11-06T00:00:00Z', reason: 'Later', until_stage: 'post' }, delegated: false, value: 'invalid', verbatim: 'invalid' };
    expect(checkProject(member, p).refusals.filter(f => f.path === 'interview.framing[reference].answer').map(f => f.code)).toEqual(['ANSWER_MALFORMED']);
    expect(cli(['collection', 'answer', 'reference', dir, '--by', 'user', '--defer-until', 'post', '--reason-file', 'reason.txt'], dir, ENV).stderr).toContain('ANSWER_MALFORMED');
  });
});

describe('collection pause checks (#1202)', () => {
  const AFTER_SINCE = '2026-11-29T00:00:00Z';
  const BEFORE_SINCE = new Date(Date.parse(CURRENT_PAUSE_SINCE) - 1).toISOString();

  function currentRigNode(label: string): JsonObject {
    const run = { path: 'outputs/rig/build-run.json', sha256: sha(`run ${label}`), bytes: 8 };
    const report = { path: 'outputs/rig/report.json', sha256: sha(`report ${label}`), bytes: 8 };
    const model = { path: 'outputs/rig/skeleton.json', sha256: sha(`model ${label}`), bytes: 8 };
    const files = [run, report, model];
    return {
      at: '2026-11-28T01:00:00.000Z',
      built_by: 'agent',
      built_with: { '@rig-c/parts': '2.69.0' },
      files,
      files_sha256: outputSetHash(files),
      built_from: [],
      run: { path: run.path, sha256: run.sha256 },
      report: { path: report.path, sha256: report.sha256 },
      rebuild: { recorded: false, note: 'Synthetic fixture has no replay.' },
    };
  }

  function currentCollection(pinned = false): string {
    const dir = initCollection();
    editCollection(dir, answerAll);
    expect(fixtureCli(['init', '--member', dir, 'keeper'], dir).code).toBe(0);
    if (pinned) {
      const memberFile = join(dir, 'members', 'keeper', 'project.json');
      const member = readJson(memberFile);
      member.current = { rig: currentRigNode('keeper') };
      writeJson(memberFile, member);
      expect(run(['git', 'commit', '-q', '-m', 'member current rig', '--', 'members/keeper/project.json'], dir, ENV).code).toBe(0);
      collectionOutput(dir, 1);
      expect(cli(['collection', 'pin', dir, '--changed', 'current lineup'], dir, ENV).code).toBe(0);
    }
    return dir;
  }

  test.each([false, true])('admits an unsigned current-path collection pause from CURRENT_PAUSE_SINCE (pinned=%s)', (pinned) => {
    const dir = currentCollection(pinned);
    const file = join(dir, 'collection.json');
    const c = readJson(file);
    c.stage = 'paused';
    c.signoffs = [];
    c.pauses = [{
      from_stage: 'members',
      stage: 'paused',
      by: 'owner',
      at: CURRENT_PAUSE_SINCE,
      verbatim: 'Hold the synthetic collection.\n',
      signoff: null,
    }];
    writeJson(file, c);

    const report = checkCollection(dir);
    expect(report.refusals.map(f => f.code)).toEqual([]);
    expect(report.warnings.map(f => f.code)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.stage).toBe('paused');
    expect(report.effective_stage).toBe('members');
    expect(cli(['collection', '--check', dir], dir, ENV).code).toBe(0);
    expect(cli(['interview', '--check', dir], dir, ENV).code).toBe(0);
    const nextRes = cli(['next', dir, '--json'], dir, ENV);
    expect(nextRes.code).toBe(0);
    expect(JSON.parse(nextRes.stdout).refusals).toEqual([]);

    // collection answer also validates cleanly while the current-path collection is paused unsigned.
    writeFileSync(join(dir, 'answer.json'), JSON.stringify(ANSWER('Updated lineup while paused.')));
    const answered = cli(['collection', 'answer', 'composition', dir, '--by', 'owner', '--value-file', 'answer.json'], dir, ENV);
    expect(answered.stderr).toBe('');
    expect(answered.code).toBe(0);
    expect(checkCollection(dir).refusals).toEqual([]);
  });

  test('refuses unsigned collection pauses before CURRENT_PAUSE_SINCE, without pause history, on numbered collections, or with malformed entries', () => {
    const dir = currentCollection(true);
    const file = join(dir, 'collection.json');
    const base = (): JsonObject => {
      const c = readJson(file);
      c.stage = 'paused';
      c.signoffs = [];
      c.pauses = [{
        from_stage: 'members',
        stage: 'paused',
        by: 'owner',
        at: AFTER_SINCE,
        verbatim: 'Hold the synthetic collection.\n',
        signoff: null,
      }];
      return c;
    };

    const preCutoff = base();
    obj(arr(preCutoff.pauses)[0]).at = BEFORE_SINCE;
    writeJson(file, preCutoff);
    expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED', 'PAUSE_MALFORMED']);

    const noHistory = base();
    delete noHistory.pauses;
    writeJson(file, noHistory);
    expect(checkCollection(dir).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED']);

    for (const mutate of [
      (entry: JsonObject) => { entry.by = 'agent'; },
      (entry: JsonObject) => { entry.from_stage = 'accepted'; },
      (entry: JsonObject) => { entry.from_stage = 'rigging'; },
      (entry: JsonObject) => { delete entry.verbatim; },
      (entry: JsonObject) => { delete entry.signoff; },
    ]) {
      const candidate = base();
      mutate(obj(arr(candidate.pauses)[0]));
      writeJson(file, candidate);
      expect(checkCollection(dir).refusals.map(f => f.code)).toContain('PAUSE_MALFORMED');
    }

    // A numbered collection still requires a human paused sign-off even after CURRENT_PAUSE_SINCE.
    const numbered = initCollection();
    editCollection(numbered, answerAll);
    expect(fixtureCli(['init', '--member', numbered, 'keeper'], numbered).code).toBe(0);
    build(numbered, 'keeper', 1, 'first');
    const unpinnedNumbered = readJson(join(numbered, 'collection.json'));
    unpinnedNumbered.stage = 'paused';
    unpinnedNumbered.pauses = [{
      from_stage: 'members',
      stage: 'paused',
      by: 'owner',
      at: AFTER_SINCE,
      verbatim: 'Hold the numbered collection.\n',
      signoff: null,
    }];
    writeJson(join(numbered, 'collection.json'), unpinnedNumbered);
    expect(checkCollection(numbered).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED', 'PAUSE_MALFORMED']);

    unpinnedNumbered.stage = 'post';
    delete unpinnedNumbered.pauses;
    for (const item of arr(obj(obj(unpinnedNumbered.interview).post).items)) obj(item).guide = ANSWER('post direction');
    writeJson(join(numbered, 'collection.json'), unpinnedNumbered);
    collectionOutput(numbered, 1);
    expect(cli(['collection', 'pin', numbered, '--changed', 'numbered v1'], numbered, ENV).code).toBe(0);
    const pinnedNumbered = readJson(join(numbered, 'collection.json'));
    pinnedNumbered.stage = 'paused';
    pinnedNumbered.pauses = [{
      from_stage: 'post',
      stage: 'paused',
      by: 'owner',
      at: AFTER_SINCE,
      verbatim: 'Hold the pinned numbered collection.\n',
      signoff: null,
    }];
    writeJson(join(numbered, 'collection.json'), pinnedNumbered);
    expect(checkCollection(numbered).refusals.map(f => f.code)).toEqual(['PAUSED_UNSIGNED', 'PAUSE_MALFORMED']);
  });

  test('validates stored signed collection pauses and refuses tampering', () => {
    const dir = currentCollection(true);
    const file = join(dir, 'collection.json');
    const signedAt = '2026-11-29T01:00:00.000Z';
    const validSigned = (): JsonObject => {
      const c = readJson(file);
      c.stage = 'paused';
      c.signoffs = [{
        stage: 'paused',
        checkpoint: null,
        by: 'owner',
        at: signedAt,
        verbatim: 'Park the collection here.\n',
        source: 'owner chat, relayed',
        said_at: '2026-11-29T00:59:00.000Z',
        relayed_by: 'synthetic-operator',
      }];
      c.pauses = [{
        from_stage: 'members',
        stage: 'paused',
        by: 'owner',
        at: '2026-11-29T01:01:00.000Z',
        verbatim: 'Park the collection here.\n',
        signoff: { stage: 'paused', checkpoint: null, at: signedAt },
      }];
      return c;
    };

    writeJson(file, validSigned());
    expect(checkCollection(dir)).toMatchObject({ ok: true, refusals: [], warnings: [] });

    for (const [label, tamper, expectedCode] of [
      ['mismatched pause signoff identity timestamp', (c: JsonObject) => {
        obj(obj(arr(c.pauses)[0]).signoff).at = '2026-11-29T00:00:00.000Z';
      }, 'PAUSE_MALFORMED'],
      ['removed paused signoff behind a signed pause entry', (c: JsonObject) => {
        c.signoffs = [];
      }, 'PAUSED_UNSIGNED'],
      ['agent signer on the paused signoff', (c: JsonObject) => {
        obj(arr(c.signoffs)[0]).by = 'agent';
      }, 'SIGNOFF_NOT_HUMAN'],
      ['non-null checkpoint on a paused signoff', (c: JsonObject) => {
        delete c.pauses;
        obj(arr(c.signoffs)[0]).checkpoint = 'lineup';
      }, 'SIGNOFF_UNKNOWN_CHECKPOINT'],
      ['unreadable timestamp on a signoff-only pause', (c: JsonObject) => {
        delete c.pauses;
        delete obj(arr(c.signoffs)[0]).source;
        delete obj(arr(c.signoffs)[0]).said_at;
        delete obj(arr(c.signoffs)[0]).relayed_by;
        obj(arr(c.signoffs)[0]).at = 'not-a-date';
      }, 'PAUSED_UNSIGNED'],
      ['tampered relayed owner chat on a paused signoff', (c: JsonObject) => {
        delete c.pauses;
        obj(arr(c.signoffs)[0]).said_at = '2026-11-29T02:00:00.000Z';
      }, 'OWNER_CHAT_INVALID'],
    ] as const) {
      const candidate = validSigned();
      tamper(candidate);
      writeJson(file, candidate);
      const report = checkCollection(dir);
      expect(report.ok, label).toBe(false);
      expect(report.refusals.map(f => f.code), label).toContain(expectedCode);
    }
  });

  test('COLLECTION_STAGES carries stage ids only and paused effective_stage matches every historical signoff prefix', () => {
    expect(COLLECTION_STAGES).toEqual(['parts', 'reference', 'members', 'motion', 'direction', 'accepted']);
    expect(COLLECTION_STAGE_VALUES).toEqual([...COLLECTION_STAGES, 'paused']);

    const dir = currentCollection(true);
    const file = join(dir, 'collection.json');
    const c = readJson(file);
    for (const item of arr(obj(obj(c.interview).post).items)) obj(item).guide = ANSWER('post direction');
    c.stage = 'paused';
    c.pauses = [{
      from_stage: 'direction',
      stage: 'paused',
      by: 'owner',
      at: CURRENT_PAUSE_SINCE,
      verbatim: 'Hold the synthetic collection.\n',
      signoff: null,
    }];

    const mkSignoff = (stage: string, checkpoint: string | null = null): JsonObject => ({
      stage,
      checkpoint,
      by: 'owner',
      at: '2026-11-11T00:00:00Z',
      verbatim: 'approved',
    });

    const cases: readonly [readonly JsonObject[], string][] = [
      [[], 'interview'],
      [[mkSignoff('interview', 'step-1'), mkSignoff('members'), mkSignoff('post')], 'interview'],
      [[mkSignoff('interview')], 'plan-approved'],
      [[mkSignoff('interview'), mkSignoff('plan-approved')], 'reference'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference')], 'post-interview'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('members')], 'post-interview'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('post-interview')], 'direction-review'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('post-interview'), mkSignoff('post')], 'direction-review'],
      [[mkSignoff('interview'), mkSignoff('plan-approved'), mkSignoff('reference'), mkSignoff('post-interview'), mkSignoff('direction-review')], 'accepted'],
    ];

    for (const [signoffs, expected] of cases) {
      c.signoffs = [...signoffs];
      writeJson(file, c);
      const report = checkCollection(dir);
      expect(report.ok, expected).toBe(true);
      expect(report.refusals, expected).toEqual([]);
      expect(report.effective_stage, expected).toBe('direction');
    }

    // A signed pause with the historical order follows the retained signoff progression.
    const numbered = initCollection();
    editCollection(numbered, answerAll);
    expect(fixtureCli(['init', '--member', numbered, 'keeper'], numbered).code).toBe(0);
    build(numbered, 'keeper', 1, 'first');
    const nc = readJson(join(numbered, 'collection.json'));
    for (const item of arr(obj(obj(nc.interview).post).items)) obj(item).guide = ANSWER('post direction');
    nc.stage = 'paused';
    nc.stage_values = [...LEGACY_COLLECTION_STAGE_VALUES];
    const publicStage: Record<string, string> = {
      interview: 'parts',
      'plan-approved': 'parts',
      reference: 'reference',
      'post-interview': 'motion',
      'direction-review': 'direction',
      accepted: 'accepted',
    };
    const firstQuestion = obj(arr(obj(nc.interview).questions)[0]);
    const answer = firstQuestion.answer!;
    for (const [signoffs, expected] of cases) {
      nc.signoffs = [...signoffs, mkSignoff('paused')];
      writeJson(join(numbered, 'collection.json'), nc);
      const report = checkCollection(numbered);
      expect(report.ok, `numbered ${expected}`).toBe(true);
      expect(report.effective_stage, `numbered ${expected}`).toBe(publicStage[expected]);
      // The read reports a canonical stage while the historical prefix still controls its gate.
      firstQuestion.answer = null;
      writeJson(join(numbered, 'collection.json'), nc);
      expect(checkCollection(numbered).refusals.map(f => f.code)).toContain(
        expected === 'interview' ? 'INTERVIEW_INCOMPLETE' : 'COLLECTION_ITEM_SILENT',
      );
      firstQuestion.answer = answer;
    }
  });
});
