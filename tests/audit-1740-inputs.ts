import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { checkDrafts, draftVersionFindings } from '../src/drafts.ts';
import { checkPreparedInputs, derivedCommand, hashRunFolder } from '../src/prepared-inputs.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

const digest = (bytes: string): string => createHash('sha256').update(bytes).digest('hex');

function prepared(dir: string, project: JsonObject) {
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  const state = checkPreparedInputs({ dir, project, refusals, warnings }, true, undefined, true);
  return { refusals, warnings, state };
}

test('#1740 inputs absent draft version paths stay reserved through a project alias', () => {
  const root = tempDir();
  const dir = join(root, 'project');
  const alias = join(root, 'alias');
  mkdirSync(dir);
  symlinkSync(dir, alias);
  expect(draftVersionFindings(alias, { versions: [{ path: 'output/independent.json' }] })).toEqual([]);
  const refused = {
    code: 'DRAFT_RIG_AS_VERSION', path: 'versions[0]',
    message: 'versions[0]: a draft cannot be reviewed, packaged or handed off as a production version; build a separately authorised production rig',
  };
  expect(draftVersionFindings(realpathSync(dir), { versions: [{ path: 'derived/drafts/sample/rig.json' }] })).toEqual([refused]);
  expect(draftVersionFindings(alias, { versions: [{ path: 'derived/drafts/sample/rig.json' }] })).toEqual([refused]);
});

test('#1740 inputs a matching digest does not resolve duplicate draft manifest keys', () => {
  const dir = tempDir();
  const folder = 'derived/drafts/sample/out';
  const manifestPath = `${folder}/parts.json`;
  const artifact = (path: string, text: string) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return { path, sha256: digest(text) };
  };
  const partsImage = artifact(`${folder}/parts/part.png`, 'part data');
  const rigFiles = ['rig', 'motion', 'mesh_report'].map(name => artifact(`${folder}/rig/${name}.json`, '{}'));
  function check(text: string): Finding[] {
    const manifest = artifact(manifestPath, text);
    const refusals: Finding[] = [];
    checkDrafts(dir, { drafts: [{
      id: 'sample', kind: 'draft-rig', at: '2026-11-19T00:00:00Z', producer: { name: '@rig-c/parts', version: '1.0.0' },
      config: { path: 'derived/drafts/sample/config.json', sha256: digest('{}') },
      parts: { path: folder, files: [manifest, partsImage] },
      files: [manifest, partsImage, ...rigFiles],
    }] }, refusals);
    return refusals;
  }
  expect(check('{"parts":[]}')).toEqual([]);
  expect(check('{"parts":[{"name":"part"}],"par\\u0074s":[]}')).toEqual([{
    code: 'DRAFT_RIG_FILE', path: 'drafts[0]',
    message: `drafts[0]: ${manifestPath}: expected one value per JSON key; retain a labelled draft with its original config, parts and files`,
  }]);
});

test('#1740 inputs prepared sources cannot bind bytes outside the project through a symlink', () => {
  const root = tempDir();
  const dir = join(root, 'project');
  mkdirSync(dir);
  writeFileSync(join(root, 'source.png'), 'source');
  writeFileSync(join(dir, 'source.png'), 'source');
  writeFileSync(join(dir, 'result.png'), 'result');
  const project = { derived: [{
    kind: 'prepared-input', operation: 'scale', source: { path: 'source.png', sha256: digest('source') },
    path: 'result.png', sha256: digest('result'),
  }] };
  expect(prepared(dir, project).refusals).toEqual([]);
  const file = join(dir, 'source.png');
  rmSync(file);
  symlinkSync(join(root, 'source.png'), file);
  expect(prepared(dir, project).refusals).toEqual([{
    code: 'DERIVED_FILE_UNREADABLE', path: 'derived[0].source.path',
    message: "derived[0].source: cannot read 'source.png'; restore the recorded file",
  }]);
});

test('#1740 inputs derived add refuses an escaped result without writing the project', () => {
  const root = tempDir();
  const dir = join(root, 'project');
  mkdirSync(dir);
  writeFileSync(join(dir, 'source.png'), 'source');
  writeFileSync(join(root, 'result.png'), 'result');
  symlinkSync(join(root, 'result.png'), join(dir, 'result.png'));
  const file = join(dir, 'project.json');
  const original = Buffer.from('{"schema":"rig-create/project@0"}\n');
  writeFileSync(file, original);
  const args = ['add', dir, '--source', 'source.png', '--file', 'result.png', '--operation', 'scale'];
  const now = Date.parse('2026-12-01T12:00:00Z');
  expect(() => derivedCommand(args, now)).toThrow(expect.objectContaining({
    code: 'DERIVED_FILE_UNREADABLE', message: "cannot read 'result.png'; no record written",
  }));
  expect(readFileSync(file)).toEqual(original);
  expect(readFileSync(join(root, 'result.png'), 'utf8')).toBe('result');

  rmSync(join(dir, 'result.png'));
  writeFileSync(join(dir, 'result.png'), 'result');
  expect(derivedCommand(args, now).exit).toBe(0);
  const saved = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  expect(prepared(dir, saved).refusals).toEqual([]);
});

test('#1740 inputs a run cannot bind through an escaped ancestor directory', () => {
  const root = tempDir();
  const dir = join(root, 'project');
  const outside = join(root, 'outside');
  mkdirSync(dir);
  mkdirSync(join(outside, 'run'), { recursive: true });
  writeFileSync(join(dir, 'source.png'), 'source');
  writeFileSync(join(outside, 'run/layers.json'), '{}');
  const run = hashRunFolder(outside, 'run');
  const project = { derived: [{
    kind: 'run', path: 'output/run', source: { path: 'source.png', sha256: digest('source') }, ...run,
  }] };
  const missing = prepared(dir, project);
  expect(missing.refusals).toEqual([]);
  expect(missing.warnings).toEqual([{
    code: 'DERIVED_RESULT_MISSING', path: 'derived[0].path',
    message: "derived[0]: 'output/run' is absent; regenerate the recorded run",
  }]);

  symlinkSync(outside, join(dir, 'output'));
  const escaped = prepared(dir, project);
  expect(escaped.warnings).toEqual([]);
  expect(escaped.refusals).toEqual([{
    code: 'DERIVED_FILE_UNREADABLE', path: 'derived[0].path',
    message: "derived[0]: cannot read 'output/run'; restore the recorded run folder",
  }]);
});

const validLayers = '{"width":4,"height":4,"layers":[{"name":"part","filename":"part.png"}]}';
const painting = { path: 'source.png', sha256: digest('source') };

function layersReport(dir: string, report: string | Buffer) {
  const folder = 'inputs/layers';
  mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, 'source.png'), 'source');
  writeFileSync(join(dir, folder, 'part.png'), 'part data');
  writeFileSync(join(dir, folder, 'layers.json'), report);
  return prepared(dir, {
    painting: painting.path, inputs: [painting],
    derived: [{ kind: 'run', path: folder, source: painting, ...hashRunFolder(dir, folder) }],
  });
}

test('#1740 inputs escaped duplicate report keys cannot prove Layers readiness', () => {
  const dir = tempDir();
  const valid = layersReport(dir, validLayers);
  expect(valid.refusals).toEqual([]);
  expect(valid.state.boundLayers).toBe('inputs/layers');
  expect(valid.state.layerInputPaths).toEqual(['inputs/layers/layers.json', 'inputs/layers/part.png']);
  const ownKeys = `{"__proto__":{"width":0},"constructor":{"width":0},${validLayers.slice(1)}`;
  expect(layersReport(dir, ownKeys).state.boundLayers).toBe('inputs/layers');
  for (const width of ['1e309', '9007199254740993', '4.5']) {
    expect(layersReport(dir, validLayers.replace('"width":4', `"width":${width}`)).state.boundLayers).toBeUndefined();
  }

  const duplicate = layersReport(dir, validLayers.replace('"width":4', '"width":0,"wid\\u0074h":4'));
  expect(duplicate.refusals).toEqual([]);
  expect(duplicate.state.boundLayers).toBeUndefined();
  expect(duplicate.state.layerInputPaths).toBeUndefined();
});

test('#1740 inputs invalid UTF-8 in a hashed report cannot prove Layers readiness', () => {
  const dir = tempDir();
  const invalid = Buffer.concat([Buffer.from('{"note":"'), Buffer.from([0xc3, 0x28]), Buffer.from(`",${validLayers.slice(1)}`)]);
  const check = layersReport(dir, invalid);
  expect(check.refusals).toEqual([]);
  expect(check.state.boundLayers).toBeUndefined();
  expect(layersReport(dir, validLayers).state.boundLayers).toBe('inputs/layers');
});

test('#1740 inputs an invalid report filename cannot fall back to a real member', () => {
  const dir = tempDir();
  function check(filename: string) {
    mkdirSync(join(dir, 'inputs/layers/parts'), { recursive: true });
    writeFileSync(join(dir, 'inputs/layers/parts/part.png'), 'part');
    return layersReport(dir, validLayers.replace('"part.png"', JSON.stringify(filename)));
  }
  expect(check('part.png').state.boundLayers).toBe('inputs/layers');
  for (const path of ['part\0.png', 'part\ud800.png']) {
    const checked = check(path);
    expect(checked.refusals).toEqual([]);
    expect(checked.state.boundLayers).toBeUndefined();
  }
});

test('#1740 inputs sparse run candidates refuse like explicit malformed members', () => {
  const dir = tempDir();
  mkdirSync(join(dir, 'run'));
  writeFileSync(join(dir, 'source.png'), 'source');
  writeFileSync(join(dir, 'run/layers.json'), '{}');
  const run = hashRunFolder(dir, 'run');
  const entry = { kind: 'run', path: 'run', source: painting, ...run };
  expect(prepared(dir, { derived: [entry] }).refusals).toEqual([]);

  const members = new Array<Json>(2);
  members[1] = run.members[0]!;
  const refusal = {
    code: 'DERIVED_MALFORMED', path: 'derived[0]',
    message: 'derived[0]: run needs source or sources { path, sha256 }, sorted members [{ path, sha256 }], and run folder path and sha256; paths are distinct project-relative paths other than project.json',
  };
  expect(prepared(dir, { derived: [{ ...entry, members: [null, run.members[0]!] }] }).refusals).toEqual([refusal]);
  expect(prepared(dir, { derived: [{ ...entry, members }] }).refusals).toEqual([refusal]);
});
