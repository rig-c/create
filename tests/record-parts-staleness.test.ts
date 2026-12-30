import { expect, test } from 'bun:test';
import { assemblyConfigReading } from '@rig-c/parts/assembly-reading';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject as checkProjectRaw } from '../src/check.ts';
import { treeFiles } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { type JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { fixture } from './fixtures.ts';
import { cli, gitEnv, run } from './helpers.ts';
import { stageDraftRigOut } from './rig-producer-fixture.ts';
import { RIG_PRODUCER, NEXT, RIG_NEXT, PAINTING, CONFIG, sha, read, parts, rig, codes, write, usePartsTemplate, project, args, record } from './record-parts-fixture.ts';

usePartsTemplate();

/** Record current.rig bound to outputs/parts/rig/parts.json so downstream staleness goes through real record writers. */
function recordDownstreamRig(dir: string, rigConfigPath = 'specs/rig/rig-only.json'): void {
  write(dir, 'specs/rig/interview-requirements.json', readFileSync(join(RIG_PRODUCER, 'interview-requirements.json')));
  if (rigConfigPath === 'specs/rig/rig-only.json') {
    write(dir, rigConfigPath, readFileSync(join(RIG_PRODUCER, 'config.json')));
  }
  const rigCfgBytes = readFileSync(join(dir, rigConfigPath));
  stageDraftRigOut(join(dir, RIG_NEXT), join(dir, rigConfigPath));
  const run = JSON.parse(readFileSync(join(dir, RIG_NEXT, 'run.json'), 'utf8')) as { config: { path: string; sha256: string } };
  run.config.sha256 = sha(rigCfgBytes);
  write(dir, `${RIG_NEXT}/run.json`, JSON.stringify(run));
  const buildRunPath = `${RIG_NEXT}/check/build/run.json`;
  const buildRun = JSON.parse(readFileSync(join(dir, buildRunPath), 'utf8')) as { inputs: { role: string; path: string; sha256: string }[] };
  const manifestSha = sha(readFileSync(join(dir, 'outputs/parts/rig/parts.json')));
  buildRun.inputs = [
    ...buildRun.inputs.filter(i => i.role !== 'manifest'),
    { role: 'manifest', path: '../../../parts/rig/parts.json', sha256: manifestSha },
  ];
  write(dir, buildRunPath, JSON.stringify(buildRun));
  const model = sha(readFileSync(join(dir, RIG_NEXT, 'check/build/skeleton.model.json')));
  write(dir, `${RIG_NEXT}/check/check.json`, `${JSON.stringify({ spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: model }, PASS: true }, null, 1)}\n`);
  expect(recordCommand(['rig', dir, '--from', RIG_NEXT, '--config', rigConfigPath], testClock.now()).exit).toBe(0);
}

test('#1029 parts then rig commit exact scoped paths and preserve unrelated staged bytes', () => {
  const dir = project({ withLedger: false });
  const env = gitEnv();
  const git = (...args: string[]): string => {
    const result = run(['git', ...args], dir, env);
    if (result.code !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  const old = '/derived/\r\n/outputs/\r\n/outputs/parts/excluded.bin\n# /outputs/\r\n # custom ';
  const original = Buffer.concat([Buffer.from(old), Buffer.from([0xff])]);
  const migrated = Buffer.concat([Buffer.from(old.replace('/outputs/\r\n', '/outputs/*\r\n!/outputs/parts/\r\n')), Buffer.from([0xff])]);
  const deleted = 'outputs/parts/obsolete.bin';
  const excluded = 'outputs/parts/excluded.bin';
  write(dir, '.gitignore', original);
  write(dir, 'unrelated.txt', 'original');
  write(dir, deleted, 'remove with the old tree');
  write(dir, `${NEXT}/excluded.bin`, 'stays in the record inventory only');
  git('init', '-q');
  git('config', 'user.name', 'Synthetic Test');
  git('config', 'user.email', 'synthetic@example.com');
  git('config', 'core.autocrlf', 'false');
  git('add', '--', '.');
  git('add', '--force', '--', deleted);
  git('commit', '-qm', 'Seed synthetic project');
  write(dir, 'unrelated.txt', 'staged');
  git('add', '--', 'unrelated.txt');
  const index = git('ls-files', '--stage', '--', 'unrelated.txt');
  const baseline = checkProject(dir).refusals;

  const result = cli(['record', ...args(dir), '--json'], dir, env);
  const migration = 'gitignore: /outputs/ -> /outputs/* !/outputs/parts/';
  if (result.code !== 0) console.error(result.stderr);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe(`${migration}\n`);
  expect(JSON.parse(result.stdout)).toEqual(parts(dir));
  expect(readFileSync(join(dir, '.gitignore'))).toEqual(migrated);
  const committedIgnore = Bun.spawnSync(['git', 'show', 'HEAD:.gitignore'], { cwd: dir, env });
  expect(committedIgnore.exitCode).toBe(0);
  expect(committedIgnore.stdout).toEqual(migrated);
  expect(checkProject(dir).refusals).toEqual(baseline);

  const inventory = (parts(dir).files as { path: string; sha256: string }[]).map(file => file.path);
  expect(inventory).toContain(excluded);
  const added = inventory.filter(path => path !== excluded);
  const partPaths = ['.gitignore', ...added, deleted, 'project.json'].sort();
  const changes = (paths: string[]) => paths.map(path =>
    `changed: ${path} ${path === deleted ? 'removed' : sha(readFileSync(join(dir, path))).slice(0, 12)}`);
  const version = JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8')) as { name: string; version: string };
  const trailer = ['stale: none', `create: ${version.name} ${version.version}`];
  const partMessage = [
    'parts: add background, eye_l, eye_r, face, lantern, torso', '', `writer: rig-create record parts --from ${NEXT} --config ${CONFIG}`,
    'command: record parts',
    ...changes(partPaths), migration, ...trailer,
  ].join('\n');
  expect(git('log', '-2', '--format=%B')).toBe(`${partMessage}\n\nSeed synthetic project\n\n`);
  expect(git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim().split('\n')).toEqual(partPaths);
  expect(git('ls-files', '--', 'outputs/parts').trim().split('\n')).toEqual(added);
  expect(git('status', '--porcelain')).toBe('M  unrelated.txt\n');
  expect(git('ls-files', '--stage', '--', 'unrelated.txt')).toBe(index);

  recordDownstreamRig(dir, CONFIG);
  const partsManifestSha = sha(readFileSync(join(dir, 'outputs/parts/rig/parts.json'))).slice(0, 8);
  const configSha = sha(readFileSync(join(dir, CONFIG))).slice(0, 8);
  const rigMessage = [
    `rig: build from parts ${partsManifestSha}, config.json ${configSha} (+1)`, '', `writer: rig-create record rig --from ${RIG_NEXT} --config ${CONFIG}`,
    'command: record rig',
    ...changes(['project.json', 'specs/rig/interview-requirements.json']), ...trailer,
  ].join('\n');
  expect(git('log', '-2', '--format=%B')).toBe(`${rigMessage}\n\n${partMessage}\n\n`);
  expect(git('ls-files', '--', 'outputs/rig')).toBe('');
  expect(git('status', '--porcelain')).toBe('M  unrelated.txt\n');
  expect(git('ls-files', '--stage', '--', 'unrelated.txt')).toBe(index);
  expect(checkProject(dir).refusals).toEqual(baseline);
});

test('planted: one byte changed in the painting marks parts stale and, transitively, a rig built from outputs/parts', () => {
  const dir = project();
  expect(record(dir).exit).toBe(0);
  recordDownstreamRig(dir);
  expect((rig(dir).built_from as JsonObject[]).some(b => b.path === 'outputs/parts/rig/parts.json')).toBe(true);
  expect(codes(checkProject(dir).warnings, 'OUTPUT_STALE')).toBe(0);

  // Timestamp-only edit in outputs/parts/run.json marks nothing stale.
  const runPath = join(dir, 'outputs/parts/run.json');
  const originalRun = readFileSync(runPath, 'utf8');
  const firstStamp = (JSON.parse(originalRun) as { started_at: string }).started_at;
  const bumpedRun = originalRun.replaceAll(firstStamp, '2026-11-25T09:30:00.000Z');
  expect(bumpedRun).toContain('2026-11-25T09:30:00.000Z');
  writeFileSync(runPath, bumpedRun);
  expect(codes(checkProject(dir).warnings, 'OUTPUT_STALE')).toBe(0);
  expect(codes(checkProject(dir).refusals, 'CURRENT_MALFORMED')).toBe(0);

  // Flip one byte in the painting: parts is directly stale, and rig (whose built_from names outputs/parts/rig/parts.json) is transitively stale.
  const paintingBytes = Buffer.from(readFileSync(join(dir, PAINTING)));
  paintingBytes[paintingBytes.length - 1]! ^= 1;
  writeFileSync(join(dir, PAINTING), paintingBytes);
  const report = checkProject(dir);
  expect(codes(report.refusals, 'CURRENT_MALFORMED')).toBe(0);
  const stale = report.warnings.filter(f => f.code === 'OUTPUT_STALE');
  expect(stale.map(f => f.path)).toEqual(['current.parts', 'current.rig']);
  expect(stale[0]!.message).toContain(PAINTING);
  expect(stale[1]!.message).toContain('upstream parts is stale');
});

test('check validates current.parts shape under CURRENT_MALFORMED and leaves projects without current.parts untouched', () => {
  const legacy = fixture();
  const legacyReport = checkProject(legacy);
  expect(codes([...legacyReport.refusals, ...legacyReport.warnings], 'CURRENT_MALFORMED')).toBe(0);
  expect(codes([...legacyReport.refusals, ...legacyReport.warnings], 'OUTPUT_STALE')).toBe(0);

  const dir = project();
  expect(record(dir).exit).toBe(0);
  const p = read(dir);
  const currentParts = (p.current as JsonObject).parts as JsonObject;
  currentParts.rebuild = { recorded: false, note: 'not on parts' };
  // Extra keys on parts are harmless, whereas a built_from naming outputs/parts itself or a broken files_sha256 refuses CURRENT_MALFORMED.
  delete currentParts.rebuild;
  const bindings = currentParts.built_from as JsonObject[];
  const index = bindings.push({ path: 'outputs/parts/rig/parts.json', sha256: 'a'.repeat(64) }) - 1;
  const bad = checkProject(dir, p);
  expect(bad.refusals.filter(f => f.code === 'CURRENT_MALFORMED').map(f => f.path)).toEqual([`current.parts.built_from[${index}]`]);
  // TreeFiles helper still matches outputs/parts on disk.
  expect(treeFiles(dir, 'outputs/parts').length).toBeGreaterThan(0);
});

/** Rewrite NEXT/rig/parts.json (updating run.json and parts-check.json bindings) before calling record parts. */
function rewriteProducerPartsManifest(
  dir: string,
  mutate: (manifest: JsonObject) => void,
): void {
  const manifestRel = 'rig/parts.json';
  const manifest = JSON.parse(readFileSync(join(dir, NEXT, manifestRel), 'utf8')) as JsonObject;
  mutate(manifest);
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  const digest = sha(text);
  write(dir, `${NEXT}/${manifestRel}`, text);
  const run = JSON.parse(readFileSync(join(dir, NEXT, 'run.json'), 'utf8')) as { outputs: { path: string; sha256: string }[] };
  run.outputs.find(o => o.path === manifestRel)!.sha256 = digest;
  write(dir, `${NEXT}/run.json`, JSON.stringify(run));
  const report = JSON.parse(readFileSync(join(dir, NEXT, 'check/parts-check.json'), 'utf8')) as { inputs: { path: string; sha256: string | null }[] };
  report.inputs.find(i => i.path === 'parts.json')!.sha256 = digest;
  write(dir, `${NEXT}/check/parts-check.json`, JSON.stringify(report));
}

test('a rig-only config edit leaves current.parts and downstream current.rig current when assembly_config is present', () => {
  const dir = project();
  rewriteProducerPartsManifest(dir, manifest => {
    delete manifest.assembly_config;
    manifest.assembly_config = assemblyConfigReading(
      join(dir, CONFIG),
      manifest as unknown as Parameters<typeof assemblyConfigReading>[1],
    ) as unknown as JsonObject;
  });
  expect(record(dir).exit).toBe(0);

  // Edit rig-only fields that assemble does not read (bones, meshes, motion), then record the rebuilt rig on that config.
  const cfg = JSON.parse(readFileSync(join(dir, CONFIG), 'utf8')) as JsonObject;
  cfg.bones = [
    ...(cfg.bones as JsonObject[]),
    { name: 'head', parent: 'body', at: [64, 28] },
  ];
  cfg.meshes = { face: { grid: 16 } };
  (cfg.motion as JsonObject).duration = 6;
  write(dir, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
  expect(sha(readFileSync(join(dir, CONFIG)))).not.toBe(
    ((parts(dir).built_from as JsonObject[]).find(b => b.path === CONFIG) as JsonObject).sha256,
  );
  recordDownstreamRig(dir, CONFIG);

  const afterRigOnly = checkProjectRaw(dir, undefined, { now: testClock.now(), readOnly: true, recordReads: true });
  expect(codes(afterRigOnly.refusals, 'CURRENT_MALFORMED')).toBe(0);
  expect(afterRigOnly.warnings.filter(f => f.code === 'OUTPUT_STALE')).toEqual([]);
});

test('editing an assembly-read config field (or making the config unreadable or missing) marks parts stale and transitively rig stale', () => {
  const dir = project();
  rewriteProducerPartsManifest(dir, manifest => {
    delete manifest.assembly_config;
    manifest.assembly_config = assemblyConfigReading(
      join(dir, CONFIG),
      manifest as unknown as Parameters<typeof assemblyConfigReading>[1],
    ) as unknown as JsonObject;
  });
  expect(record(dir).exit).toBe(0);

  // Edit fields assemble reads (assemble.rig_scale and assemble.seam): parts is stale naming those fields, and rig is transitively stale.
  const cfg = JSON.parse(readFileSync(join(dir, CONFIG), 'utf8')) as JsonObject;
  (cfg.assemble as JsonObject).rig_scale = 0.5;
  (cfg.assemble as JsonObject).seam = 'silhouette';
  write(dir, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
  recordDownstreamRig(dir, CONFIG);

  const stale = checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE');
  expect(stale.map(f => f.path)).toEqual(['current.parts', 'current.rig']);
  expect(stale[0]!.message).toContain(CONFIG);
  expect(stale[0]!.message).toContain('assemble.rig_scale');
  expect(stale[0]!.message).toContain('assemble.seam');
  expect(stale[1]!.message).toContain('upstream parts is stale');

  // Unreadable config throws inside assemblyConfigChanges: check never throws, marks parts stale, and includes the error text.
  write(dir, CONFIG, '{invalid json\n');
  const unreadable = checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE');
  expect(unreadable.map(f => f.path)).toEqual(['current.parts', 'current.rig']);
  expect(unreadable[0]!.message).toContain(CONFIG);
  expect(unreadable[0]!.message).toContain('CONFIG_IS_JSON');

  // Missing config stays stale with "is missing" as before.
  rmSync(join(dir, CONFIG));
  const missing = checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE');
  expect(missing.map(f => f.path)).toEqual(['current.parts', 'current.rig']);
  expect(missing[0]!.message).toContain(`${CONFIG} is missing`);
});

test('a parts.json replaced after record does not vouch for the config: the whole-file hash decides', () => {
  const dir = project();
  rewriteProducerPartsManifest(dir, manifest => {
    delete manifest.assembly_config;
    manifest.assembly_config = assemblyConfigReading(
      join(dir, CONFIG),
      manifest as unknown as Parameters<typeof assemblyConfigReading>[1],
    ) as unknown as JsonObject;
  });
  expect(record(dir).exit).toBe(0);

  // Edit an assembly-read field, then overwrite the recorded parts.json with a reading of the edited config (a newer assemble, not recorded).
  const cfg = JSON.parse(readFileSync(join(dir, CONFIG), 'utf8')) as JsonObject;
  (cfg.assemble as JsonObject).rig_scale = 0.5;
  write(dir, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
  const manifestPath = 'outputs/parts/rig/parts.json';
  const manifest = JSON.parse(readFileSync(join(dir, manifestPath), 'utf8')) as JsonObject;
  manifest.assembly_config = assemblyConfigReading(
    join(dir, CONFIG),
    manifest as unknown as Parameters<typeof assemblyConfigReading>[1],
  ) as unknown as JsonObject;
  write(dir, manifestPath, JSON.stringify(manifest));

  const stale = checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE' && f.path === 'current.parts');
  expect(stale).toHaveLength(1);
  expect(stale[0]!.message).toContain(`${CONFIG} now hashes`);
});

test('legacy parts.json without assembly_config falls back to whole-file sha256 comparison', () => {
  const dir = project();
  rewriteProducerPartsManifest(dir, manifest => {
    delete manifest.assembly_config;
  });
  expect(record(dir).exit).toBe(0);
  recordDownstreamRig(dir, CONFIG);
  expect(codes(checkProject(dir).warnings, 'OUTPUT_STALE')).toBe(0);

  // Even a rig-only edit changes the whole-file sha256, so the legacy fallback marks parts (and transitively rig) stale.
  const cfg = JSON.parse(readFileSync(join(dir, CONFIG), 'utf8')) as JsonObject;
  cfg.bones = [
    ...(cfg.bones as JsonObject[]),
    { name: 'head', parent: 'body', at: [64, 28] },
  ];
  write(dir, CONFIG, `${JSON.stringify(cfg, null, 2)}\n`);
  recordDownstreamRig(dir, CONFIG);

  const stale = checkProject(dir).warnings.filter(f => f.code === 'OUTPUT_STALE');
  expect(stale.map(f => f.path)).toEqual(['current.parts', 'current.rig']);
  expect(stale[0]!.message).toContain(`${CONFIG} now hashes`);
  expect(stale[1]!.message).toContain('upstream parts is stale');
});
