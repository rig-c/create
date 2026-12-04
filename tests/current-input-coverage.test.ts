import { expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { asArray, isObject, type Finding } from '../src/check.ts';
import { currentFindings, currentRigConfigBinding, isCurrentInputCoverageWarning, outputSetHash, PARTS_REPLACEMENT_SPEC, RIG_BUILD_WRAPPER_PNGS_SINCE,
  sha256, treeFiles } from '../src/current.ts';
import type { JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';

const at = '2026-12-01T00:00:00.000Z';
const unrecorded = { recorded: false, note: 'Producer argv was not retained.' };
const partsPackage = { name: '@rig-c/parts', version: '2.71.0' };
const checkRunPath = 'outputs/rig/check/check-run.json';
const retainedParts = '../../../inputs/retained-parts';
const buildArgv = ['build', '--config', '../../specs/rig/config.json', '--source', '../../art/source.png',
  '--full', '../../art/full.psd', '--head', '../../art/head.psd', '--out', '.',
  '--alt', 'side=../../art/side.png:../../art/side-full.psd:../../art/side-head.psd'];

function write(dir: string, path: string, body: string) {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, body);
  return { path, sha256: sha256(body) };
}

function nodeFor(files: { path: string; sha256: string; bytes: number }[], builtFrom: JsonObject[] = []) {
  return { at, built_by: 'synthetic-builder', built_with: {}, files, files_sha256: outputSetHash(files), built_from: builtFrom };
}

function checkWarnings(dir: string, project: JsonObject): Finding[] {
  const warnings: Finding[] = [];
  expect(currentFindings(dir, project, warnings)).toEqual([]);
  return warnings;
}

const wrapperRoles = ['full', 'head', 'alt[0].full', 'alt[0].head'] as const;

function rigFixture(spec: 'rig-run/1' | 'rig-run/2' | 'rig-run/3', options: {
  retainCheck?: boolean; stamped?: boolean; recordBuild?: boolean; wrapper?: (typeof wrapperRoles)[number]; stampWrapperPng?: boolean;
} = {}) {
  const dir = tempDir();
  const config = write(dir, 'specs/rig/config.json', '{}');
  const report = write(dir, 'outputs/rig/check/check.json', '{"PASS":true}');
  const split = spec === 'rig-run/1';
  const inputRoles = ['source', 'full', 'head', 'alt[0].source', 'alt[0].full', 'alt[0].head'];
  const inputs = spec === 'rig-run/3' ? inputRoles.map(role => {
    const name = role.replace('alt[0].', 'alt-');
    const path = role === options.wrapper ? `art/${name}/layers.json` : `art/${name}.${role.endsWith('source') ? 'png' : 'psd'}`;
    return { role, ...write(dir, path, `synthetic ${role}`) };
  }) : [];
  const wrapper = options.stampWrapperPng ? inputs.find(input => input.role === options.wrapper) : undefined;
  const leafPath = 'parts/layer.png';
  const leaf = wrapper ? write(dir, `${dirname(wrapper.path)}/${leafPath}`, 'synthetic layer PNG bytes') : undefined;
  const check = options.retainCheck ? write(dir, checkRunPath, JSON.stringify({
    spec: 'rig-run/2', package: partsPackage, command: 'check', started_at: at, finished_at: at,
    parts_input: { path: retainedParts, sha256: sha256('check Parts') },
    outputs: [{ path: 'check.json', sha256: report.sha256 }],
    argv: ['check', '--rig', '..', '--parts', retainedParts, '--out', '.'],
  })) : undefined;
  const run = write(dir, `outputs/rig/${split ? 'run.json' : 'build-run.json'}`, JSON.stringify({
    spec, package: partsPackage, command: split ? 'rig' : 'build', started_at: at, finished_at: at,
    config: { path: '../../art/original-config.json', sha256: config.sha256 },
    ...(options.stamped ? { parts_input: { path: '../v4/out', sha256: sha256('adopted Parts') } } : {}),
    ...(spec === 'rig-run/3' ? { inputs: inputs.map(input => ({ ...input, path: `../../${input.path}` })) } : {}),
    ...(wrapper && leaf ? { wrapper_pngs: [{ role: wrapper.role, path: leafPath, sha256: leaf.sha256 }] } : {}),
    outputs: [{ path: 'check/check.json', sha256: report.sha256 }],
    ...(split ? {} : { argv: buildArgv }),
  }));
  const rebuild = check ? { recorded: true, runs: [{ ...check, spec: 'rig-run/2',
    argv: ['check', '--rig', '..', '--parts', retainedParts, '--out', '.'] }] }
    : options.recordBuild ? { recorded: true, runs: [{ ...run, spec, argv: buildArgv }] } : unrecorded;
  const builtFrom = [config, ...inputs.map(({ path, sha256 }) => ({ path, sha256 }))];
  if (leaf) builtFrom.push(leaf);
  const rig = { ...nodeFor(treeFiles(dir, 'outputs/rig'), builtFrom),
    run, report, rebuild };
  const current: Record<string, JsonObject> = { rig };
  const project: JsonObject = { current };
  const warnings = () => checkWarnings(dir, project).filter(isCurrentInputCoverageWarning);
  return { dir, config, rig, run, current, project, warnings };
}

test('split rig warning names a verified check argv path and survives loss of the check receipt', () => {
  const f = rigFixture('rig-run/1', { retainCheck: true });
  expect(f.warnings()).toEqual([expect.objectContaining({ code: 'RIG_PARTS_INPUT_UNSTAMPED', path: 'current.rig.run',
    message: expect.stringContaining(`Retained check argv in ${checkRunPath} names --parts "${retainedParts}"`) })]);
  rmSync(join(f.dir, checkRunPath));
  const [warning] = f.warnings();
  expect(warning?.code).toBe('RIG_PARTS_INPUT_UNSTAMPED');
  expect(warning?.message).toContain('outputs/parts/rig');
  expect(warning?.message).toContain('rig-create record rig');
  expect(warning?.message).toContain('rig-parts rig with input stamping and rig-parts check against the same recorded set');
  expect(warning?.message).toContain('check argv and a digest for the canonical Parts set, the exact rig config, and bound input arguments');
  expect(warning?.message).toContain('An external Parts path or missing Parts digest requires the operator');
  expect(warning?.message).not.toContain(retainedParts);
  write(f.dir, f.run.path, '{}');
  expect(f.warnings()).toEqual([]);
});

test('a split rig with a canonical Parts edge does not warn about a missing stamp', () => {
  const f = rigFixture('rig-run/1');
  const descendant = write(f.dir, 'outputs/parts/rig/parts.json', '{"parts":[]}');
  f.rig.built_from.push(descendant);
  expect(f.warnings().map(finding => finding.code)).toEqual(['RIG_PARTS_INPUT_UNSTAMPED']);
  f.rig.built_from.push({ path: 'outputs/parts', sha256: outputSetHash(treeFiles(f.dir, 'outputs/parts')) });
  expect(f.warnings()).toEqual([]);
});

function adopt(f: { dir: string; project: JsonObject }, version: number, kind: 'rig' | 'post', path: string) {
  const body = 'synthetic numbered output';
  const file = { ...write(f.dir, path, body), bytes: Buffer.byteLength(body) };
  const versions = asArray(f.project.versions);
  const existing = versions.filter(isObject).find(row => row.n === version);
  if (existing) existing.outputs = [...asArray(existing.outputs), file];
  else f.project.versions = [...versions, { n: version, kind, outputs: [file] }];
  return { ...nodeFor([file]), adopted: { version } };
}

test('a stamped split rig next to adopted Parts needs no canonical Parts edge', () => {
  const f = rigFixture('rig-run/1', { stamped: true });
  f.current.parts = adopt(f, 4, 'rig', 'outputs/v4/out/parts.json');
  expect(f.warnings().map(finding => finding.code)).toEqual(['ADOPTED_OUTPUT_INPUTS_UNBOUND']);
});

test.each([false, true])('legacy build argv names input paths with recorded rebuild fallback %s', fallback => {
  const f = rigFixture('rig-run/2', { recordBuild: fallback });
  if (fallback) rmSync(join(f.dir, f.run.path));
  const [warning] = f.warnings();
  expect(warning?.code).toBe('RIG_BUILD_INPUTS_UNATTESTED');
  expect(warning?.message).toContain(fallback ? 'current.rig.rebuild' : 'the bound receipt');
  for (const flag of ['--source', '--full', '--head', '--alt']) {
    const value = buildArgv[buildArgv.indexOf(flag) + 1];
    expect(warning?.message).toContain(`${flag} ${JSON.stringify(value)}`);
  }
  expect(warning?.message).toContain('rig-run/3');
  expect(warning?.message).toContain('rig-create record rig');
  expect(warning?.message).toContain('Historical payload equality after rebuilding is unverified');
  expect(warning?.message).toContain('optional build and record moves from the complete bound original receipt and literal current inputs');
});

test.each(wrapperRoles)('modern build warns for a wrapper manifest in the %s role', role => {
  const f = rigFixture('rig-run/3', { recordBuild: true, wrapper: role });
  expect(f.warnings()).toEqual([expect.objectContaining({ code: 'RIG_BUILD_WRAPPER_PNGS_UNBOUND',
    message: expect.stringContaining(`${role} ../../art/${role.replace('alt[0].', 'alt-')}/layers.json`) })]);
  const [warning] = f.warnings();
  expect(warning?.message).toContain('Rebuild with a rig-parts version that reports wrapper_pngs, then run rig-create record rig.');
  expect(warning?.message).toContain('optional replay with a complete rig-run/3 recipe, matching manifest bindings, and a Parts producer that stamps the leaf PNGs');
  expect(warning?.message).toContain('The old receipt cannot attest the historical leaf bytes');
  write(f.dir, f.run.path, '{}');
  expect(f.warnings()).toEqual([]);
});

test.each([
  [-1, false],
  [0, true],
  [1, true],
] as const)('check classifies an unstamped wrapper build %i ms from the cutoff', (offset, refused) => {
  const f = rigFixture('rig-run/3', { recordBuild: true, wrapper: 'full' });
  f.rig.at = new Date(Date.parse(RIG_BUILD_WRAPPER_PNGS_SINCE) + offset).toISOString();
  const warnings: Finding[] = [];
  const refusals = currentFindings(f.dir, f.project, warnings);
  const codes = ['RIG_BUILD_WRAPPER_PNGS_UNBOUND'];
  expect(refusals.map(finding => finding.code)).toEqual(refused ? codes : []);
  expect(warnings.filter(isCurrentInputCoverageWarning).map(finding => finding.code)).toEqual(refused ? [] : codes);
});

test.each(wrapperRoles)('modern build with a bound wrapper PNG in the %s role has no wrapper coverage warning', role => {
  const f = rigFixture('rig-run/3', { recordBuild: true, wrapper: role, stampWrapperPng: true });
  expect(currentRigConfigBinding(f.dir, f.project)).toEqual(f.config);
  expect(f.warnings().map(finding => finding.code)).not.toContain('RIG_BUILD_WRAPPER_PNGS_UNBOUND');
});

test('a modern build with PSD layers has no coverage warnings and keeps its unique config', () => {
  const f = rigFixture('rig-run/3', { recordBuild: true });
  expect(f.warnings()).toEqual([]);
  expect(currentRigConfigBinding(f.dir, f.project)).toEqual(f.config);
});

test('repeating a unique config binding warns and names both matching row indexes', () => {
  const f = rigFixture('rig-run/3', { recordBuild: true });
  expect(f.warnings()).toEqual([]);
  const duplicateIndex = f.rig.built_from.length;
  f.rig.built_from.push(f.config);
  expect(currentRigConfigBinding(f.dir, f.project)).toBeUndefined();
  expect(f.warnings()).toEqual([expect.objectContaining({ code: 'CURRENT_RIG_CONFIG_AMBIGUOUS',
    path: 'current.rig.built_from', message: expect.stringContaining(`rows [0] ${f.config.path}, [${duplicateIndex}] ${f.config.path}`) })]);
});

test('the bound rig config hash tie lists each path and explains the absent landmark seeds', () => {
  const f = rigFixture('rig-run/3', { recordBuild: true });
  const second = write(f.dir, 'art/alias.json', '{}');
  f.rig.built_from.push(second);
  expect(currentRigConfigBinding(f.dir, f.project)).toBeUndefined();
  expect(f.warnings()).toEqual([expect.objectContaining({ code: 'CURRENT_RIG_CONFIG_AMBIGUOUS', path: 'current.rig.built_from' })]);
  const [warning] = f.warnings();
  for (const detail of [f.config.path, second.path, 'without chest landmark seeds', 'rig-create record rig']) {
    expect(warning?.message).toContain(detail);
  }
  expect(warning?.message).toContain('uniquely identifiable producer config binding');
  expect(warning?.message).toContain('For a split rig, rig-create next can offer optional rig/check/record replay when the tied rows repeat the exact same path');
  expect(warning?.message).toContain('Distinct tied paths require the operator to identify the producer config');
  expect(warning?.message).toContain('After disambiguation, a separate OUTPUT_STALE finding can offer a replay command');
  rmSync(join(f.dir, f.run.path));
  expect(f.warnings()).toEqual([]);
});

test.each(['parts', 'accepted'])('motion input coverage stays a warning at %s, separately from missing argv', stage => {
  const dir = tempDir();
  const frames = write(dir, 'outputs/motion/frames.json', '{"spec":"rigc-frames/1","sets":[]}');
  const unstamped = { ...nodeFor(treeFiles(dir, 'outputs/motion')), rebuild: unrecorded };
  const warnings = checkWarnings(dir, { stage, current: { motion: unstamped } });
  expect(warnings.map(finding => finding.code)).toEqual(['MOTION_RENDER_INPUTS_UNATTESTED', 'REBUILD_ARGS_UNRECORDED']);
  expect(warnings.filter(isCurrentInputCoverageWarning)).toHaveLength(1);
  expect(warnings[0]?.message).toContain('rigc render');
  expect(warnings[0]?.message).toContain('rig-create record motion');
  expect(warnings[0]?.message).toContain('optional record move from an independently staged render and receipt that verify against the retained output and recorded rig');
  expect(warnings[0]?.message).toContain('Missing original render argv cannot be reconstructed');

  const argv = ['--skeleton', '../rig/check/build/skeleton.json', '--out', '.'];
  const skeleton = write(dir, 'outputs/rig/check/build/skeleton.json', '{}');
  const run = write(dir, 'outputs/motion/render-run.json', JSON.stringify({ spec: 'rigc-run/2',
    package: { name: '@rig-c/core', version: '3.12.0' }, command: 'render', argv, started_at: at, finished_at: at,
    inputs: [{ role: 'skeleton', path: argv[1], sha256: skeleton.sha256 }], outputs: [{ path: 'frames.json', sha256: frames.sha256 }],
  }));
  const motion = { ...nodeFor(treeFiles(dir, 'outputs/motion'), [skeleton]), run,
    rebuild: { recorded: true, runs: [{ ...run, spec: 'rigc-run/2', argv }] } };
  expect(checkWarnings(dir, { stage, current: { motion } })).toEqual([]);
});

test('direct adoption reports exactly one coverage warning per kind', () => {
  const f = { dir: tempDir(), project: {} as JsonObject };
  f.project.current = {
    parts: adopt(f, 4, 'rig', 'outputs/v4/out/parts.json'),
    rig: { ...adopt(f, 4, 'rig', 'outputs/v4/out/rig/skeleton.json'), rebuild: unrecorded },
    motion: { ...adopt(f, 4, 'rig', 'outputs/v4/idle/frames.json'), rebuild: unrecorded },
    direction: adopt(f, 7, 'post', 'outputs/v7/compose/frames.json'),
  };
  const warnings = checkWarnings(f.dir, f.project).filter(isCurrentInputCoverageWarning);
  expect(warnings).toEqual(
    ['parts', 'rig', 'motion', 'direction'].map(kind => expect.objectContaining({
      code: 'ADOPTED_OUTPUT_INPUTS_UNBOUND', path: `current.${kind}`, message: expect.stringContaining(`rig-create record ${kind}`),
    })),
  );
  for (const warning of warnings) {
    expect(warning.message).toContain('A producer rebuild is not guaranteed to be byte-identical');
    expect(warning.message).toContain(warning.path === 'current.parts' || warning.path === 'current.motion'
      ? 'optional record move from a verified producer stage that preserves the retained payload files'
      : 'Supply the producer recipe and verified inputs before rebuilding and recording');
    expect(warning.message.includes('Fresh Parts inventories can differ')).toBe(warning.path === 'current.parts');
  }
});

test('a canonical Parts replacement inherits one warning from an adopted root', () => {
  const f = { dir: tempDir(), project: {} as JsonObject };
  const root = adopt(f, 4, 'rig', 'outputs/v4/out/parts.json');
  const run = write(f.dir, 'outputs/parts/rig/replacement.json', '{}');
  const report = write(f.dir, 'outputs/parts/check/parts-check.json', '{}');
  const parts = { ...nodeFor(treeFiles(f.dir, 'outputs/parts')), run, report };
  const replacement = { spec: PARTS_REPLACEMENT_SPEC, source: root.files[0]!.path,
    source_sha256: root.files_sha256, result_sha256: parts.files_sha256, superseded: {} };
  f.project.current = { parts: { ...parts, replacement: { ...replacement, previous: root } } };
  const warnings = checkWarnings(f.dir, f.project).filter(isCurrentInputCoverageWarning);
  expect(warnings).toEqual([
    expect.objectContaining({ code: 'ADOPTED_OUTPUT_INPUTS_UNBOUND', path: 'current.parts',
      message: expect.stringContaining('the retained Parts replacement root is adopted from the numbered v4') }),
  ]);
  expect(warnings[0]?.message).toContain('rig-create record parts --from <dir>, then reapply any needed replacements in order');
  expect(warnings[0]?.message).toContain('Fresh Parts inventories can differ, as observed in adopted Parts reassembly and replacement replay');
  expect(warnings[0]?.message).toContain('Replay requires the replacement recipes and a verified new Parts basis');
  f.project.current = { parts: { ...parts, replacement: { ...replacement, previous: parts } } };
  expect(checkWarnings(f.dir, f.project).filter(isCurrentInputCoverageWarning)).toEqual([]);
});

test('input coverage predicate leaves existing warnings in their own categories', () => {
  for (const code of ['PARTS_WRAPPER_PNGS_UNBOUND', 'REBUILD_ARGS_UNRECORDED', 'OUTPUT_STALE', 'CURRENT_MALFORMED']) {
    expect(isCurrentInputCoverageWarning({ code, path: 'current', message: '' })).toBe(false);
  }
});
