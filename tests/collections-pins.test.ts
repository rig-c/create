import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkCollection } from '../src/pins-check.ts';
import { cli, run } from './helpers.ts';
import { readJson, obj, arr, sha, answerAll, build, collectionOutput, collectionFixture } from './collections-fixture.ts';

const { ENV, fixtureCli, initCollection, editCollection } = collectionFixture();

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
