import { afterEach, beforeEach, expect, test } from 'bun:test';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PARTS_CHECK_SINCE } from '../src/parts-check.ts';
import { sha256 } from '../src/choices.ts';
import { Refusal } from '../src/refusal.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { arr, completeSeethroughAsEarlierRelease, fixture, obj, retimeFixture } from './fixtures.ts';
import { partsCheckBytes, PARTS_CHECK_ROOT, withPartsCheck } from './parts-check-fixture.ts';
import { advanceCommand, checkProject, stepStatusCommand, testClock } from './clock.ts';

const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
const save = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
const codes = (dir: string): string[] => checkProject(dir).refusals.map(f => f.code);
const report = (): JsonObject => JSON.parse(partsCheckBytes().toString('utf8')) as JsonObject;
const bytesOf = (value: JsonObject): string => `${JSON.stringify(value, null, 2)}\n`;
function advance(dir: string, flags: string[] = [], stage = 'rigging', json = false): string {
  return advanceCommand([stage, dir, ...flags, ...(json ? ['--json'] : [])]).stdout;
}
function refused(dir: string, code: string, action: () => unknown): void {
  const before = readFileSync(join(dir, 'project.json'));
  try { action(); throw new Error('expected planted refusal'); } catch (error) {
    expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code);
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}

/** A synthetic project at `parts` whose bar is met, ready to move to rigging. */
function partsDone(): string {
  const dir = fixture(p => {
    p.stage = 'parts'; p.versions = [];
    p.signoffs = arr(p.signoffs).slice(0, 2);
    retimeFixture(p, Date.parse('2026-11-16T00:00:00Z'));
    for (const raw of arr(obj(p.plan).steps)) obj(raw).status = 'pending';
  });
  stepStatusCommand(['seethrough', 'in-progress', dir, '--by', 'agent']);
  completeSeethroughAsEarlierRelease(dir, testClock.now());
  for (const status of ['in-progress', 'done']) stepStatusCommand(['assemble', status, dir, '--by', 'agent']);
  expect(codes(dir)).toEqual([]);
  return dir;
}

/** The planted variant keeps the producer's key order: only values change. */
function planted(edit: (report: JsonObject) => void): string {
  const value = report();
  edit(value);
  return bytesOf(value);
}

const plateCodes = ['PARTS_PLATE_GHOST', 'PARTS_PLATE_STRUCTURE', 'PARTS_PLATE_SMEAR', 'PARTS_PLATE_STEPS'];

function v2Report(dir: string, routeValue: string): JsonObject {
  const { stage, inputs, parts, refusals, reported, holes, exit_code } = report();
  const source = routeValue === 'unknown' ? null : 'run.json';
  if (source !== null) {
    const bytes = Buffer.from('{}\n');
    writeFileSync(join(dir, PARTS_CHECK_ROOT, source), bytes);
    (inputs as JsonObject[]).push({ path: source, status: 'read', sha256: sha256(bytes) });
  }
  const layered = routeValue === 'layered-file';
  const holeRows = arr(holes).map(obj);
  const isPlate = (row: JsonObject): boolean => plateCodes.includes(String(row.code));
  const reason = 'the route has no model-inpainted plate';
  return {
    spec: 'rig-parts-parts-check/2', stage: stage!, inputs: inputs!, parts: parts!,
    route: { value: routeValue, source }, refusals: refusals!, reported: reported!,
    holes: layered ? holeRows.filter(row => !isPlate(row)) : holeRows,
    not_applicable: layered ? plateCodes.map(code => ({ code, object: 'parts', reason, line: `${code}: NOT APPLICABLE (${reason})` })) : [],
    exit_code: exit_code!,
  };
}

function withV2Report(dir: string, route: string, edit?: (value: JsonObject) => void): { flags: string[]; value: JsonObject } {
  // The existing fixture installs the assembled inputs before adding the synthetic declaring run.
  const flags = withPartsCheck(dir);
  const value = v2Report(dir, route);
  edit?.(value);
  writeFileSync(join(dir, flags[1]!), bytesOf(value));
  return { flags, value };
}

beforeEach(() => testClock.set(new Date('2026-11-20T00:00:00Z')));
afterEach(() => testClock.reset());

test('a report with exit_code 1 and a refusal row refuses the move, bytes identical', () => {
  const dir = partsDone();
  const flags = withPartsCheck(dir, PARTS_CHECK_ROOT, 'evidence/refused-check.json', Buffer.from(planted(r => {
    r.refusals = [{ code: 'PARTS_FILE_PRESENT', object: 'parts/torso.png', found: null, required: null, detail: 'planted refusal' }];
    r.exit_code = 1;
  })));
  refused(dir, 'PARTS_CHECK_FAILED', () => advance(dir, flags));
  const exitOnly = withPartsCheck(dir, PARTS_CHECK_ROOT, 'evidence/exit-check.json', Buffer.from(planted(r => { r.exit_code = 1; })));
  refused(dir, 'PARTS_CHECK_FAILED', () => advance(dir, exitOnly));
});

test.each([
  ['a part PNG changed after the check', (dir: string) => appendFileSync(join(dir, PARTS_CHECK_ROOT, 'parts/torso.png'), Buffer.from([0]))],
  ['a part PNG is gone', (dir: string) => rmSync(join(dir, PARTS_CHECK_ROOT, 'parts/lantern.png'))],
  ['a file the report never read', (dir: string) => writeFileSync(join(dir, PARTS_CHECK_ROOT, 'parts/extra.png'), 'x')],
  ['an optional input that was absent now exists', (dir: string) => writeFileSync(join(dir, PARTS_CHECK_ROOT, 'source_cover.json'), '{}')],
] as const)('a stale report refuses the move: %s', (_name, change) => {
  const dir = partsDone();
  const flags = withPartsCheck(dir);
  change(dir);
  refused(dir, 'PARTS_CHECK_STALE', () => advance(dir, flags));
});

test('a stale report names a required row that was missing at the check', () => {
  const dir = partsDone();
  const flags = withPartsCheck(dir, PARTS_CHECK_ROOT, 'evidence/missing-row.json', Buffer.from(planted(r => {
    const inputs = r.inputs as JsonObject[];
    inputs.push({ path: 'parts/zz.png', status: 'missing', sha256: null });
  })));
  refused(dir, 'PARTS_CHECK_STALE', () => advance(dir, flags));
});

/** Plant only the producer's declaration and omission in a synthetic report. */
function withFigureMask(dir: string, declaration: JsonObject): string[] {
  const flags = withPartsCheck(dir);
  const manifestPath = join(dir, PARTS_CHECK_ROOT, 'parts.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as JsonObject;
  Object.assign(manifest, declaration);
  const manifestBytes = bytesOf(manifest);
  writeFileSync(manifestPath, manifestBytes);
  writeFileSync(join(dir, PARTS_CHECK_ROOT, 'figure_rig.png'), 'synthetic mask before check');
  const value = report();
  const manifestRow = (value.inputs as JsonObject[]).find(row => row.path === 'parts.json')!;
  manifestRow.sha256 = sha256(Buffer.from(manifestBytes));
  writeFileSync(join(dir, 'evidence/parts-check.json'), bytesOf(value));
  return flags;
}

test.each([
  ['primary scene', { scene: { figure_mask: 'figure_rig.png' } }],
  ['alternate scene', { alternates: [{ scene: { figure_mask: 'figure_rig.png' } }] }],
] satisfies [string, JsonObject][])('a producer-excluded mask in the %s does not make the report stale', (_name, declaration) => {
  const dir = partsDone();
  advance(dir, withFigureMask(dir, declaration));
  expect(read(dir).stage).toBe('rigging');
  expect(codes(dir)).toEqual([]);
});

test.each([
  ['no mask declaration', {}],
  ['another declared path', { scene: { figure_mask: 'parts/figure_rig.png' } }],
] satisfies [string, JsonObject][])('an unnamed root mask remains stale with %s', (_name, declaration) => {
  const dir = partsDone();
  const flags = withFigureMask(dir, declaration);
  refused(dir, 'PARTS_CHECK_STALE', () => advance(dir, flags));
});

test('another unnamed file remains stale beside a producer-excluded mask', () => {
  const dir = partsDone();
  const flags = withFigureMask(dir, { scene: { figure_mask: 'figure_rig.png' } });
  writeFileSync(join(dir, PARTS_CHECK_ROOT, 'stray.png'), 'synthetic stray');
  refused(dir, 'PARTS_CHECK_STALE', () => advance(dir, flags));
});

test('a changed producer-excluded mask remains unreported, preserving the known producer blind spot', () => {
  const dir = partsDone();
  const flags = withFigureMask(dir, { scene: { figure_mask: 'figure_rig.png' } });
  // Known blind spot: the producer never hashes this mask, so its drift is unmeasured.
  writeFileSync(join(dir, PARTS_CHECK_ROOT, 'figure_rig.png'), 'synthetic mask changed after check');
  advance(dir, flags);
  expect(read(dir).stage).toBe('rigging');
  expect(codes(dir)).toEqual([]);
});

test('a passing report with HOLE rows writes, prints every HOLE as a named line and stores them verbatim', () => {
  const dir = partsDone();
  const holes = arr(report().holes).map(obj);
  expect(holes.length).toBeGreaterThan(0);
  const stdout = advance(dir, withPartsCheck(dir));
  const project = read(dir);
  const index = arr(project.advances).length - 1;
  const entry = obj(arr(project.advances)[index]);
  expect(entry).toMatchObject({ from_stage: 'parts', stage: 'rigging', order: PROJECT_STAGE_ORDER });
  const check = obj(entry.parts_check);
  expect(Object.keys(check)).toEqual(['path', 'sha256', 'spec', 'parts', 'exit_code', 'holes', 'reported']);
  expect(check).toMatchObject({ path: 'evidence/parts-check.json', spec: 'rig-parts-parts-check/1', parts: PARTS_CHECK_ROOT, exit_code: 0 });
  expect(check.holes).toEqual(report().holes as Json);
  expect(check.reported).toEqual(report().reported as Json);
  const lines = stdout.split('\n');
  for (const [i, hole] of holes.entries()) {
    expect(lines).toContain(`  ${String(hole.line)} (advances[${index}].parts_check.holes[${i}])`);
    expect(String(hole.line).startsWith(`${String(hole.code)}: HOLE`)).toBe(true);
  }
  expect(codes(dir)).toEqual([]);
  expect(checkProject(dir).warnings.filter(f => f.code.startsWith('PARTS_CHECK'))).toEqual([]);
  // The move is judged against the disk once: parts change on purpose after it.
  appendFileSync(join(dir, PARTS_CHECK_ROOT, 'parts/torso.png'), Buffer.from([0]));
  expect(codes(dir)).toEqual([]);
});

test('--json prints the entry with its HOLE rows', () => {
  const dir = partsDone();
  const entry = JSON.parse(advance(dir, withPartsCheck(dir), 'rigging', true)) as JsonObject;
  expect(obj(entry.parts_check).holes).toEqual(report().holes as Json);
});

test.each(['layered-file', 'see-through', 'unknown'])('advancing retains a /2 %s report with its HOLE rows only', route => {
  const dir = partsDone();
  const { flags, value } = withV2Report(dir, route);
  const entry = JSON.parse(advance(dir, flags, 'rigging', true)) as JsonObject;
  const receipt = obj(entry.parts_check);
  expect(receipt).toEqual({
    path: flags[1], sha256: sha256(Buffer.from(bytesOf(value))), spec: value.spec, parts: flags[3],
    exit_code: 0, holes: value.holes, reported: value.reported,
  });
  expect(arr(receipt.holes)).toHaveLength(arr(report().holes).length - (route === 'layered-file' ? 4 : 0));
  expect(readFileSync(join(dir, flags[1]!), 'utf8')).toBe(bytesOf(value));
  expect(codes(dir)).toEqual([]);
});

test.each([
  ['a foreign row', 'layered-file', (r: JsonObject) => { obj(arr(r.not_applicable)[0]).code = 'PARTS_INVENTED_MATERIAL'; }],
  ['four exclusions on See-through', 'see-through', (r: JsonObject) => { r.not_applicable = arr(report().holes).slice(0, 4); }],
  ['an exclusion also in holes', 'layered-file', (r: JsonObject) => { arr(r.holes).push(arr(report().holes)[0]!); }],
  ['an unbound route source', 'layered-file', (r: JsonObject) => { obj(r.route).source = 'unbound.json'; }],
  ['an extra top-level key', 'unknown', (r: JsonObject) => { r.extra = null; }],
] as const)('a /2 report with %s refuses by code before writing', (_description, route, edit) => {
  const dir = partsDone();
  const { flags } = withV2Report(dir, route, edit);
  refused(dir, 'PARTS_CHECK_INVALID', () => advance(dir, flags));
});

test('a /2 producer route refusal remains PARTS_CHECK_FAILED', () => {
  const dir = partsDone();
  const { flags } = withV2Report(dir, 'unknown', r => {
    r.refusals = [{ code: 'PARTS_ROUTE_DECLARED', object: 'run.json', found: false, required: 'a declared route', detail: 'malformed' }];
    r.exit_code = 1;
  });
  refused(dir, 'PARTS_CHECK_FAILED', () => advance(dir, flags));
});

test('missing flags, a lone flag and flags on another move are refused, bytes identical', () => {
  const dir = partsDone();
  refused(dir, 'PARTS_CHECK_MISSING', () => advance(dir));
  const [, reportPath, , root] = withPartsCheck(dir);
  refused(dir, 'PROGRESS_OPTION_INVALID', () => advance(dir, ['--parts-check', reportPath!]));
  refused(dir, 'PROGRESS_OPTION_INVALID', () => advance(dir, ['--parts', root!]));
  const earlier = fixture(p => {
    p.stage = 'plan-approved'; p.versions = [];
    p.signoffs = arr(p.signoffs).slice(0, 2);
    retimeFixture(p, Date.parse('2026-11-16T00:00:00Z'));
    for (const raw of arr(obj(p.plan).steps)) obj(raw).status = 'pending';
  });
  refused(earlier, 'PROGRESS_OPTION_INVALID', () => advance(earlier, withPartsCheck(earlier), 'parts'));
});

test.each([
  ['an unreadable report', 'evidence/none.json', null, 'PARTS_CHECK_UNREAD'],
  ['a report that is not JSON', 'evidence/not-json.json', 'not json', 'PARTS_CHECK_UNREAD'],
  ['a report under an ignored root', 'derived/parts-check.json', null, 'PARTS_CHECK_UNREAD'],
  ['the wrong spec', 'evidence/spec.json', planted(r => { r.spec = 'rig-parts-parts-check/0'; }), 'PARTS_CHECK_INVALID'],
  ['the wrong stage', 'evidence/stage.json', planted(r => { r.stage = 'rig'; }), 'PARTS_CHECK_INVALID'],
  ['a malformed HOLE row', 'evidence/hole.json', planted(r => { (r.holes as JsonObject[])[0] = { code: 'PARTS_PLATE_GHOST' }; }), 'PARTS_CHECK_INVALID'],
] as const)('the writer refuses %s', (_name, path, bytes, code) => {
  const dir = partsDone();
  const flags = withPartsCheck(dir);
  if (path === 'derived/parts-check.json') writeFileSync(join(dir, path), partsCheckBytes());
  else if (bytes !== null) writeFileSync(join(dir, path), bytes);
  flags[1] = path;
  refused(dir, code, () => advance(dir, flags));
});

/** Report-only rows in the producer's key order (@rig-c/parts 2.53.0 src/partscheck.ts, src/parts.ts orderedSourceOverlap). */
const materialRow = (): JsonObject => ({
  code: 'PARTS_INVENTED_MATERIAL', set: null, part: 'torso', occluded_px: 12,
  undecided_px: { 'partial-top': 1, 'depth-tie': 0, 'mixed-source-states': 2 },
});
const overlapRow = (native: boolean): JsonObject => ({
  code: 'PARTS_DRAW_ORDER_INVERTED', set: native ? 'alt' : null, part: 'torso', front: 'lantern', source_layers: ['a', 'b'],
  overlap_px: 40, inverted_px: 3, agreeing_px: 30, unordered_px: 2,
  undecided_px: { 'partial-top': 1, 'depth-tie': 2, 'mixed-source-states': 2 }, unrecorded_px: 0,
  ...(native ? { native_samples: { overlap_px: 9, inverted_px: 1 } } : {}),
});
const coverRow = (): JsonObject => ({ code: 'PARTS_UNPLANNED_SOURCE_COVER', set: null, part: 'torso', source: 'layer-a', count: 4, spans: [] });

test('Parts 2.53.0 report-only rows are carried verbatim and print as named lines; the move is not gated', () => {
  const dir = partsDone();
  const rows = [coverRow(), materialRow(), overlapRow(false), overlapRow(true)];
  const flags = withPartsCheck(dir, PARTS_CHECK_ROOT, 'evidence/visibility-check.json', Buffer.from(planted(r => { r.reported = rows; })));
  const stdout = advance(dir, flags);
  const project = read(dir);
  const index = arr(project.advances).length - 1;
  expect(obj(obj(arr(project.advances)[index]).parts_check).reported).toEqual(rows as Json);
  expect(project.stage).toBe('rigging');
  expect(codes(dir)).toEqual([]);
  expect(checkProject(dir).warnings.filter(f => f.code.startsWith('PARTS_CHECK'))).toEqual([]);
  const at = `advances[${index}].parts_check.reported`;
  expect(stdout).toContain(`REPORTED PARTS_UNPLANNED_SOURCE_COVER: part torso, source layer-a, count 4 (${at}[0])`);
  expect(stdout).toContain(`REPORTED PARTS_INVENTED_MATERIAL: part torso, occluded_px 12 (${at}[1])`);
  expect(stdout).toContain(`REPORTED PARTS_DRAW_ORDER_INVERTED: part torso behind lantern, inverted_px 3 of overlap_px 40 (${at}[2])`);
  expect(stdout).toContain(`REPORTED PARTS_DRAW_ORDER_INVERTED: set alt, part torso behind lantern, inverted_px 3 of overlap_px 40, native_samples inverted_px 1 of overlap_px 9 (${at}[3])`);
});

test.each([
  ['a material row with an extra key', () => ({ ...materialRow(), visible_px: 3 })],
  ['a material row missing a key', () => { const row = materialRow(); delete row.occluded_px; return row; }],
  ['a material row with keys out of order', () => { const { code, set, part, occluded_px, undecided_px } = materialRow(); return { code, set, occluded_px, part, undecided_px }; }],
  ['a material row whose undecided_px adds a reason', () => ({ ...materialRow(), undecided_px: { 'partial-top': 1, 'depth-tie': 0, 'mixed-source-states': 2, other: 1 } })],
  ['an overlap row with an extra key', () => ({ ...overlapRow(false), visible_px: 3 })],
  ['an overlap row missing a key', () => { const row = overlapRow(true); delete row.unrecorded_px; return row; }],
  ['an overlap row with native_samples not last', () => { const { native_samples, ...rest } = overlapRow(true); const { code, ...tail } = rest; return { code, native_samples, ...tail }; }],
  ['an overlap row whose native_samples adds a key', () => ({ ...overlapRow(false), native_samples: { overlap_px: 9, inverted_px: 1, agreeing_px: 0 } })],
  ['a source-cover row with a material key', () => ({ ...coverRow(), occluded_px: 1 })],
  ['an unknown code with material keys', () => ({ ...materialRow(), code: 'PARTS_SOMETHING_NEW' })],
] as const)('the writer refuses %s as PARTS_CHECK_INVALID', (_name, row) => {
  const dir = partsDone();
  const flags = withPartsCheck(dir, PARTS_CHECK_ROOT, 'evidence/bad-row.json', Buffer.from(planted(r => { r.reported = [row() as Json]; })));
  refused(dir, 'PARTS_CHECK_INVALID', () => advance(dir, flags));
});

test('a later check refuses changed retained bytes and a hand-edited copy', () => {
  const dir = partsDone();
  advance(dir, withPartsCheck(dir));
  const index = arr(read(dir).advances).length - 1;
  const path = `advances[${index}].parts_check`;
  writeFileSync(join(dir, 'evidence/parts-check.json'), `${partsCheckBytes().toString('utf8')} `);
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['PARTS_CHECK_CHANGED', `${path}.sha256`]]);
  writeFileSync(join(dir, 'evidence/parts-check.json'), partsCheckBytes());
  const project = read(dir);
  obj(obj(arr(project.advances)[index]).parts_check).holes = [];
  save(dir, project);
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['PARTS_CHECK_INVALID', path]]);
  obj(obj(arr(project.advances)[index]).parts_check).holes = report().holes as Json;
  obj(obj(arr(project.advances)[index]).parts_check).extra = true;
  save(dir, project);
  expect(codes(dir)).toEqual(['PARTS_CHECK_INVALID']);
});

test('a pre-SINCE move without parts_check WARNs; from the date it refuses', () => {
  // The legacy synthetic cohort is dated before PARTS_CHECK_SINCE.
  const dir = fixture(p => { p.stage = 'parts-review'; p.versions = []; });
  const project = read(dir);
  const index = arr(project.advances).findIndex(raw => obj(raw).from_stage === 'parts' && obj(raw).stage === 'parts-review');
  const entry = obj(arr(project.advances)[index]);
  expect(Date.parse(String(entry.at))).toBeLessThan(Date.parse(PARTS_CHECK_SINCE));
  expect(entry.parts_check).toBeDefined();
  const before = checkProject(dir);
  delete entry.parts_check; save(dir, project);
  const after = checkProject(dir);
  expect(after.refusals).toEqual(before.refusals);
  const known = new Set(before.warnings.map(f => f.code));
  expect(after.warnings.filter(f => !known.has(f.code)).map(f => [f.code, f.path])).toEqual([['PARTS_CHECK_MISSING', `advances[${index}].parts_check`]]);
  expect(after.warnings).toHaveLength(before.warnings.length + 1);
  const bare = checkProject(dir, { ...project, advances: arr(project.advances).map((raw, i) => i === index ? { ...obj(raw), at: PARTS_CHECK_SINCE } : raw) });
  expect(bare.refusals.map(f => [f.code, f.path])).toContainEqual(['PARTS_CHECK_MISSING', `advances[${index}].parts_check`]);
});

test('parts_check on any other move is refused', () => {
  const dir = partsDone();
  advance(dir, withPartsCheck(dir));
  const project = read(dir);
  const moves = arr(project.advances).map(obj);
  const other = moves.findIndex(move => move.stage === 'parts');
  moves[other]!.parts_check = structuredClone(moves.at(-1)!.parts_check!);
  save(dir, project);
  expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['PARTS_CHECK_INVALID', `advances[${other}].parts_check`]]);
});
