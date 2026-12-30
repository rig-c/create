import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { COLLECTION_STAGE_VALUES } from '../src/collection.ts';
import { checkProject as rawCheckProject } from '../src/check.ts';
import { readTemplate } from '../src/templates.ts';
import { cli, run, tempDir } from './helpers.ts';
import { checkProject, testClock } from './clock.ts';
import { readJson, obj, arr, byId, ANSWER, collectionFixture } from './collections-fixture.ts';

const { ENV, initCollection, editCollection, addMember } = collectionFixture();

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

test.each(['.hidden', 'nested/member'])('#1696 invalid member %s leaves the collection intact', name => {
  const dir = initCollection();
  const before = readFileSync(join(dir, 'collection.json'));
  const result = addMember(dir, name);
  expect(result.code).toBe(1);
  expect(result.stderr).toStartWith('rig-create: INIT_MEMBER_NAME_INVALID: ');
  expect(readFileSync(join(dir, 'collection.json'))).toEqual(before);
  expect(existsSync(join(dir, 'members', name.split('/')[0]!))).toBe(false);
});
