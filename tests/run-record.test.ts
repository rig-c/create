import { afterEach, describe, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { testClock } from './clock.ts';
import { validateRunRecord } from '../src/run-record.ts';
import type { JsonObject } from '../src/templates.ts';
import {
  coreRenderRunRecord, coreRunRecord, partsBuildRunRecord, partsBuildRunV3, partsCheckRunRecord, partsRunRecord, row, stampedBuild,
} from './run-record-fixtures.ts';
import { registrationCases } from './run-record-registration.ts';

const roots: string[] = [];
const registration = registrationCases(roots);
afterEach(() => { testClock.reset(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('standalone assemble wrapper PNG run records', () => {
  const { outputs, ...base } = partsRunRecord({ command: 'assemble' });
  const inputs = [
    { role: 'source', path: '../../../inputs/painting.png', sha256: '1'.repeat(64) },
    { role: 'full', path: '../../../derived/full/layers.json', sha256: '2'.repeat(64) },
    { role: 'head', path: '../../../derived/head/layers.json', sha256: '3'.repeat(64) },
  ];
  const full = { role: 'full', path: 'detail/torso.png', sha256: '4'.repeat(64) };
  const head = { role: 'head', path: 'portraits/face crop.png', sha256: '5'.repeat(64) };
  const parse = (record: JsonObject) => validateRunRecord(
    Buffer.from(` \n${JSON.stringify(record)}\n `), 'run.json', { allowAssembleInputs: true },
  ).record;

  test('retains nested, role-relative paths including literal spaces and reads legacy absence', () => {
    const stamped = { ...base, inputs, wrapper_pngs: [full, head], outputs: outputs! };
    expect(parse(stamped)).toEqual(stamped);
    const legacy = { ...base, inputs, outputs: outputs! };
    expect(parse(legacy)).toEqual(legacy);
  });

  test.each([
    ['null inventory', null, 'run.json.wrapper_pngs'],
    ['manifest escape', [{ ...full, path: '../torso.png' }], 'run.json.wrapper_pngs[0]'],
    ['embedded traversal', [{ ...full, path: 'detail/../torso.png' }], 'run.json.wrapper_pngs[0]'],
    ['different role', [{ ...full, role: 'source' }], 'run.json.wrapper_pngs[0]'],
    ['duplicate row', [full, full], 'run.json.wrapper_pngs[1]'],
  ] as const)('refuses malformed wrapper PNG rows with %s', (_label, rows, path) => {
    expect(() => parse({ ...base, inputs, wrapper_pngs: rows === null ? null : [...rows], outputs: outputs! }))
      .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED', path }));
  });
});

describe('producer run records (rig-run/1 and rigc-run/1)', () => {
  test('binds repeatable --run-record files by sha256 and spec in the order given beside toolchain lock', registration.bindsRunsInOrder);

  test('accepts rig-run/1 assemble command and rigc-run/1 with only required rig and motion roles', () => {
    const assembleRun = partsRunRecord({ command: 'assemble' });
    const minimalCore = coreRunRecord({
      inputs: [
        { role: 'rig', path: '../rig/rig.json', sha256: '5'.repeat(64) },
        { role: 'motion', path: '../rig/motion.json', sha256: '4'.repeat(64) },
      ],
    });
    expect(validateRunRecord(Buffer.from(JSON.stringify(assembleRun)), 'runs[0]').spec).toBe('rig-run/1');
    expect(validateRunRecord(Buffer.from(JSON.stringify(minimalCore)), 'runs[1]').spec).toBe('rigc-run/1');
  });

  test('refuses a planted unknown spec in check', registration.rejectsUnknownSpec);

  test('refuses a byte mismatch on a bound run record in check', registration.rejectsHashMismatch);

  test.each([
    ['missing required rig role', [{ role: 'motion', path: '../rig/motion.json', sha256: '4'.repeat(64) }]],
    ['missing required motion role', [{ role: 'rig', path: '../rig/rig.json', sha256: '5'.repeat(64) }]],
    ['unknown input role', [
      { role: 'rig', path: '../rig/rig.json', sha256: '5'.repeat(64) },
      { role: 'motion', path: '../rig/motion.json', sha256: '4'.repeat(64) },
      { role: 'atlas', path: '../rig/atlas.json', sha256: '6'.repeat(64) },
    ]],
    ['roles out of canonical order', [
      { role: 'motion', path: '../rig/motion.json', sha256: '4'.repeat(64) },
      { role: 'rig', path: '../rig/rig.json', sha256: '5'.repeat(64) },
    ]],
  ])('refuses core rigc-run/1 with %s', (_label, inputs) => {
    expect(() => validateRunRecord(Buffer.from(JSON.stringify(coreRunRecord({ inputs }))), 'runs[0]'))
      .toThrow(expect.objectContaining({ code: 'RUN_RECORD_ROLE_INVALID' }));
  });

  test('check refuses a bound core record whose required input role was removed', registration.rejectsMissingCoreRole);

  test.each([
    ['swapped top-level keys in rig-run/1', {
      package: { name: '@rig-c/parts', version: '2.27.1' },
      spec: 'rig-run/1',
      command: 'rig',
      started_at: '2026-11-07T00:00:00.000Z',
      finished_at: '2026-11-07T00:00:01.000Z',
      config: { path: '../config.json', sha256: '1'.repeat(64) },
      outputs: [{ path: 'rig.json', sha256: '5'.repeat(64) }],
    }],
    ['swapped package keys', partsRunRecord({ package: { version: '2.27.1', name: '@rig-c/parts' } })],
    ['wrong package name for parts', partsRunRecord({ package: { name: 'rig-c', version: '2.27.1' } })],
    ['wrong package name for core', coreRunRecord({ package: { name: '@rig-c/parts', version: '3.5.0' } })],
    ['wrong command for parts', partsRunRecord({ command: 'build' })],
    ['wrong command for core', coreRunRecord({ command: 'rig' })],
    ['non-millisecond timestamp', partsRunRecord({ started_at: '2026-11-07T00:00:00Z' })],
    ['swapped config keys', partsRunRecord({ config: { sha256: '1'.repeat(64), path: '../config.json' } })],
    ['absolute config path', partsRunRecord({ config: { path: '/abs/config.json', sha256: '1'.repeat(64) } })],
    ['unsorted outputs', partsRunRecord({
      outputs: [
        { path: 'rig.json', sha256: '5'.repeat(64) },
        { path: 'motion.json', sha256: '4'.repeat(64) },
      ],
    })],
    ['swapped input keys in rigc-run/1', coreRunRecord({
      inputs: [
        { path: '../rig/rig.json', role: 'rig', sha256: '5'.repeat(64) },
        { role: 'motion', path: '../rig/motion.json', sha256: '4'.repeat(64) },
      ],
    })],
  ])('refuses malformed run record (%s)', (_label, record) => {
    expect(() => validateRunRecord(Buffer.from(JSON.stringify(record)), 'runs[0]'))
      .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED' }));
  });

  test('refuses duplicate runs for the same spec in check', registration.rejectsDuplicateRuns);

  test('lock-only frozen-rig/1 versions WARN before RUN_RECORD_SINCE and refuse from RUN_RECORD_SINCE onward under the same code', registration.enforcesRunRecordSince);
});

test.each(['@rig-c/core', 'rig-c'])('core producer run accepts its published package name %s', name => {
  const raw = Buffer.from(JSON.stringify(coreRunRecord({ package: { name, version: '3.6.0' } })));
  expect(validateRunRecord(raw, 'versions[v1].registration.runs[0]').spec).toBe('rigc-run/1');
});

describe('optional Parts run route', () => {
  const { outputs, ...assemble } = partsRunRecord({ command: 'assemble' });
  const build = partsBuildRunV3();
  const inputs = build.inputs;
  const wrapper_pngs = [{ role: 'full', path: 'detail/torso.png', sha256: '4'.repeat(64) }];
  const { outputs: buildOutputs, argv, ...buildInputs } = build;
  const cases: readonly (readonly [string, JsonObject])[] = [
    ['run.json', { ...assemble, outputs }],
    ['run.json', { ...assemble, inputs, wrapper_pngs, outputs }],
    ['build-run.json', build],
    ['build-run.json', { ...buildInputs, wrapper_pngs, outputs: buildOutputs, argv }],
  ];
  const read = (path: string, body: object) =>
    validateRunRecord(Buffer.from(JSON.stringify(body)), path, { allowAssembleInputs: true });

  for (const [index, [path, body]] of cases.entries()) {
    const { spec, package: pkg, command, ...rest } = body;
    test(`${path} shape ${index} keeps the old record and preserves both route declarations`, () => {
      expect<unknown>(read(path, body)).toEqual({ spec, record: body });
      for (const route of ['see-through', 'layered-file']) {
        const stamped = { spec, package: pkg, command, route, ...rest };
        expect<unknown>(read(path, stamped)).toEqual({ spec, record: stamped });
      }
    });
    test(`${path} shape ${index} refuses a misplaced or invalid route`, () => {
      expect(() => read(path, { ...body, route: 'layered-file' }))
        .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED', path }));
      for (const route of ['unknown', '', null, 42]) {
        expect(() => read(path, { spec, package: pkg, command, route, ...rest }))
          .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED', path: `${path}.route` }));
      }
    });
  }

  test('other supported run specs refuse route even in the expected Parts position', () => {
    const { spec, package: pkg, command, ...rest } = partsBuildRunRecord();
    expect(read('run-2.json', { spec, package: pkg, command, ...rest }).spec).toBe('rig-run/2');
    expect(() => read('run-2.json', { spec, package: pkg, command, route: 'see-through', ...rest }))
      .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED', path: 'run-2.json' }));
  });

  test('rig-run/1 parts_input does not separate route from command', () => {
    const { spec, package: pkg, command, ...rest } = partsRunRecord();
    const parts_input = { path: '../parts/parts.json', sha256: '6'.repeat(64) };
    const route = 'layered-file';
    expect(read('run.json', { spec, package: pkg, command, route, parts_input, ...rest }).record.route).toBe(route);
    expect(() => read('run.json', { spec, package: pkg, command, parts_input, route, ...rest }))
      .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED', path: 'run.json' }));
  });
});

describe('producer run records (rig-run/2 and rigc-run/2)', () => {
  test('accepts rig-run/2 check and build records and rigc-run/2 render records in published key order', () => {
    expect(validateRunRecord(Buffer.from(JSON.stringify(partsCheckRunRecord())), 'check-run.json').spec).toBe('rig-run/2');
    expect(validateRunRecord(Buffer.from(JSON.stringify(partsBuildRunRecord())), 'build-run.json').spec).toBe('rig-run/2');
    const fullRender = coreRenderRunRecord({
      package: { name: 'rig-c', version: '3.8.1' },
      inputs: [
        { role: 'skeleton', path: '../check/build/skeleton.json', sha256: '2'.repeat(64) },
        { role: 'atlas', path: '../check/build/skeleton.atlas', sha256: '1'.repeat(64) },
        { role: 'model', path: '../check/build/skeleton.model.json', sha256: '3'.repeat(64) },
        { role: 'environment', path: '../../specs/rig/wind.json', sha256: '4'.repeat(64) },
        { role: 'viewport', path: '../prev/frames.json', sha256: '5'.repeat(64) },
        { role: 'boundary', path: '../bound/frames.json', sha256: '6'.repeat(64) },
      ],
    });
    expect(validateRunRecord(Buffer.from(JSON.stringify(fullRender)), 'render-run.json').spec).toBe('rigc-run/2');
  });

  test.each([
    ['check record carrying config', {
      spec: 'rig-run/2',
      package: { name: '@rig-c/parts', version: '2.56.0' },
      command: 'check',
      started_at: '2026-11-25T00:00:00.000Z',
      finished_at: '2026-11-25T00:00:01.000Z',
      config: { path: '../config.json', sha256: 'a'.repeat(64) },
      outputs: [{ path: 'check.json', sha256: '4'.repeat(64) }],
      argv: ['check', '--rig', '..', '--out', '.'],
    }],
    ['build record omitting config', {
      spec: 'rig-run/2',
      package: { name: '@rig-c/parts', version: '2.56.0' },
      command: 'build',
      started_at: '2026-11-25T00:00:00.000Z',
      finished_at: '2026-11-25T00:00:01.000Z',
      outputs: [{ path: 'check/check.json', sha256: '4'.repeat(64) }],
      argv: ['build', '--config', '../config.json', '--out', '.'],
    }],
    ['invalid rig-run/2 command', partsCheckRunRecord({ command: 'rig', argv: ['rig', '--out', '.'] })],
    ['rig-run/2 argv[0] mismatch', partsCheckRunRecord({ argv: ['build', '--rig', '..', '--out', '.'] })],
    ['empty argv', partsCheckRunRecord({ argv: [] })],
    ['absolute path token in rig-run/2 argv', partsCheckRunRecord({ argv: ['check', '--rig', '/abs/rig', '--out', '.'] })],
    ['windows absolute path token in rigc-run/2 argv', coreRenderRunRecord({ argv: ['--candidate=C:\\abs\\build', '--out', '.'] })],
    ['rigc-run/2 argv placed at end instead of after command', {
      spec: 'rigc-run/2',
      package: { name: '@rig-c/core', version: '3.8.1' },
      command: 'render',
      started_at: '2026-11-25T00:00:02.000Z',
      finished_at: '2026-11-25T00:00:03.000Z',
      inputs: [{ role: 'skeleton', path: '../build/skeleton.json', sha256: '2'.repeat(64) }],
      outputs: [{ path: 'frames.json', sha256: 'e'.repeat(64) }],
      argv: ['--candidate', '../build', '--out', '.'],
    }],
    ['invalid rigc-run/2 command', coreRenderRunRecord({ command: 'build' })],
    ['run record listed inside /2 outputs', partsCheckRunRecord({
      outputs: [
        { path: 'build/run.json', sha256: '1'.repeat(64) },
        { path: 'check.json', sha256: '4'.repeat(64) },
      ],
    })],
    ['escaping output path in /2 outputs', coreRenderRunRecord({
      outputs: [{ path: '../frames.json', sha256: 'e'.repeat(64) }],
    })],
  ])('refuses malformed /2 run record (%s) with RUN_RECORD_MALFORMED', (_label, bad) => {
    expect(() => validateRunRecord(Buffer.from(JSON.stringify(bad)), 'run-2.json')).toThrow(/RUN_RECORD_MALFORMED|keys must be|invalid|argv|output/);
    try {
      validateRunRecord(Buffer.from(JSON.stringify(bad)), 'run-2.json');
      throw new Error('expected RunRecordError');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('RUN_RECORD_MALFORMED');
    }
  });

  test.each([
    ['missing skeleton role', [{ role: 'atlas', path: '../check/build/skeleton.atlas', sha256: '1'.repeat(64) }]],
    ['unknown role', [
      { role: 'skeleton', path: '../check/build/skeleton.json', sha256: '2'.repeat(64) },
      { role: 'rig', path: '../rig.json', sha256: '5'.repeat(64) },
    ]],
    ['misordered roles', [
      { role: 'atlas', path: '../check/build/skeleton.atlas', sha256: '1'.repeat(64) },
      { role: 'skeleton', path: '../check/build/skeleton.json', sha256: '2'.repeat(64) },
    ]],
    ['duplicate skeleton role', [
      { role: 'skeleton', path: '../check/build/skeleton.json', sha256: '2'.repeat(64) },
      { role: 'skeleton', path: '../other/skeleton.json', sha256: '7'.repeat(64) },
    ]],
  ])('refuses rigc-run/2 with %s under RUN_RECORD_ROLE_INVALID', (_label, inputs) => {
    try {
      validateRunRecord(Buffer.from(JSON.stringify(coreRenderRunRecord({ inputs }))), 'render-run.json');
      throw new Error('expected RunRecordError');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('RUN_RECORD_ROLE_INVALID');
    }
  });

  test('frozen-rig/1 registration.runs keeps rejecting valid /2 run records as RUN_RECORD_SPEC_UNKNOWN', registration.rejectsVersionTwo);
});

describe('Parts build run records (rig-run/3)', () => {
  const validate = (run: object) => validateRunRecord(Buffer.from(JSON.stringify(run)), 'build-run.json');

  test('accepts wrapper PNGs ordered by input role and UTF-16 path, and preserves legacy absence', () => {
    const stamped = stampedBuild();
    expect(validate(stamped)).toEqual({ spec: 'rig-run/3', record: stamped });
    const { wrapper_pngs: _pngs, ...legacy } = stamped;
    expect(validate(legacy)).toEqual({ spec: 'rig-run/3', record: legacy });
  });

  test('still refuses an unknown build key and wrapper_pngs outside its published position', () => {
    const { wrapper_pngs, outputs, argv, ...run } = stampedBuild();
    for (const invalid of [
      { ...run, wrapper_pngs, wrapper_extra: [], outputs, argv },
      { ...run, outputs, wrapper_pngs, argv },
    ]) {
      expect(() => validate(invalid)).toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED' }));
    }
  });

  test('refuses malformed and out-of-order wrapper PNG rows', () => {
    const stamped = stampedBuild();
    const [full, depth, alternate, head] = stamped.wrapper_pngs;
    for (const wrapper_pngs of [
      [alternate, full, depth, head],
      [depth, full, alternate, head],
      [full, full, alternate, head],
      [row('alt[1].full', 'missing.png')],
      [row('alt[0].source', 'painting.png')],
      [row('full', 'parts/../painting.png')],
      [{ ...full, sha256: 'F'.repeat(64) }],
    ]) {
      expect(() => validate({ ...stamped, wrapper_pngs }))
        .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED' }));
    }
    const psdHead = stamped.inputs.map(input => input.role === 'alt[0].head'
      ? { ...input, path: '../../layers/side-head.psd' } : input);
    expect(() => validate({ ...stamped, inputs: psdHead }))
      .toThrow(expect.objectContaining({ code: 'RUN_RECORD_MALFORMED', path: 'build-run.json.wrapper_pngs[3]' }));
  });

  test('accepts --out-relative inputs including a literal See-through manifest and optional head', () => {
    const run = partsBuildRunV3();
    expect(validate(run)).toEqual({ spec: 'rig-run/3', record: run });
    run.inputs.push(row('head', '../parts/sources/head/layers.json'));
    run.argv.splice(run.argv.indexOf('--out'), 0, '--head', '../parts/sources/head');
    expect(validate(run)).toEqual({ spec: 'rig-run/3', record: run });
  });

  test('accepts skipped optional roles and orders alternate tuples by CLI occurrence through index 10', () => {
    const run = partsBuildRunV3();
    const environment = '../../specs/rig/environment.json';
    run.inputs.push(row('environment', environment));
    for (let i = 0; i <= 10; i++) {
      const dir = `../parts/sources/side-${i}`;
      const source = `${dir}/painting.png`;
      const full = `${dir}/full.psd`;
      const head = `${dir}/head`;
      run.inputs.push(row(`alt[${i}].source`, source), row(`alt[${i}].full`, full));
      if (i === 0) run.inputs.push(row(`alt[${i}].head`, `${head}/layers.json`));
      run.argv.push('--alt', `side-${i}=${source}:${full}${i === 0 ? `:${head}` : ''}`);
    }
    run.argv.push('--environment', environment);
    expect(validate(run)).toEqual({ spec: 'rig-run/3', record: run });
  });

  const { inputs, ...withoutInputs } = partsBuildRunV3();
  const [source, full] = inputs;
  test.each([
    ['top-level input key at the end', { ...withoutInputs, inputs }, 'RUN_RECORD_MALFORMED'],
    ['input keys out of order', { ...partsBuildRunV3(), inputs: [{ path: source!.path, role: 'source', sha256: source!.sha256 }, full] }, 'RUN_RECORD_MALFORMED'],
    ['unknown role', { ...partsBuildRunV3(), inputs: [{ ...source, role: 'unknown' }, full] }, 'RUN_RECORD_ROLE_INVALID'],
    ['missing full role', { ...partsBuildRunV3(), inputs: [source] }, 'RUN_RECORD_ROLE_INVALID'],
    ['duplicate source role', { ...partsBuildRunV3(), inputs: [source, { ...source, path: '../../inputs/other.png' }, full] }, 'RUN_RECORD_ROLE_INVALID'],
    ['absolute path', { ...partsBuildRunV3(), inputs: [{ ...source, path: '/outside/painting.png' }, full] }, 'RUN_RECORD_MALFORMED'],
    ['invalid input hash', { ...partsBuildRunV3(), inputs: [{ ...source, sha256: 'abc' }, full] }, 'RUN_RECORD_MALFORMED'],
    ['/3 check command', { ...partsBuildRunV3(), command: 'check', argv: ['check', '--out', '.'] }, 'RUN_RECORD_MALFORMED'],
    ['/3 check argv', { ...partsBuildRunV3(), argv: ['check', '--out', '.'] }, 'RUN_RECORD_MALFORMED'],
    ['escaping output path', { ...partsBuildRunV3(), outputs: [{ path: '../outside.png', sha256: '4'.repeat(64) }] }, 'RUN_RECORD_MALFORMED'],
  ] as const)('refuses %s with the expected reader code', (_label, run, code) => {
    try {
      validate(run);
      throw new Error(`expected ${code}`);
    } catch (error) {
      expect((error as { code?: string }).code).toBe(code);
    }
  });

  test.each([
    ['main roles out of order', ['full', 'source']],
    ['missing main source', ['full']],
    ['auxiliary roles out of order', ['source', 'full', 'wind-band', 'requirements']],
    ['duplicate auxiliary role', ['source', 'full', 'environment', 'environment']],
    ['an auxiliary role after an alternate', ['source', 'full', 'alt[0].source', 'alt[0].full', 'environment']],
    ['an alternate starting at index one', ['source', 'full', 'alt[1].source', 'alt[1].full']],
    ['a skipped alternate index', ['source', 'full', 'alt[0].source', 'alt[0].full', 'alt[2].source', 'alt[2].full']],
    ['an alternate index with leading zeros', ['source', 'full', 'alt[00].source', 'alt[00].full']],
    ['a negative alternate index', ['source', 'full', 'alt[-1].source', 'alt[-1].full']],
    ['a fractional alternate index', ['source', 'full', 'alt[0.0].source', 'alt[0.0].full']],
    ['a misspelled alternate member', ['source', 'full', 'alt[0].source', 'alt[0].Full']],
    ['an alternate missing source', ['source', 'full', 'alt[0].full']],
    ['an alternate missing full', ['source', 'full', 'alt[0].source']],
    ['an alternate head before its full', ['source', 'full', 'alt[0].source', 'alt[0].head', 'alt[0].full']],
    ['a repeated alternate index', ['source', 'full', 'alt[0].source', 'alt[0].full', 'alt[0].source', 'alt[0].full']],
    ['a duplicate alternate member', ['source', 'full', 'alt[0].source', 'alt[0].full', 'alt[0].head', 'alt[0].head']],
  ] as const)('refuses %s with RUN_RECORD_ROLE_INVALID', (_label, roles) => {
    const run = { ...partsBuildRunV3(), inputs: roles.map((role, i) => row(role, `../../inputs/file-${i}`)) };
    try {
      validate(run);
      throw new Error('expected RUN_RECORD_ROLE_INVALID');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('RUN_RECORD_ROLE_INVALID');
    }
  });

  test('frozen rig registration check still refuses a valid /3 build', registration.rejectsVersionThree);
});
