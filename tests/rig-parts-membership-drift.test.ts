import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import type { NextReport } from '../src/next.ts';
import { type JsonObject } from '../src/templates.ts';
import { AT, OBSERVED_AT, CODE, PARTS_RUN, RIG_MANIFEST, PARTS_STAGE, ASSEMBLE_CONFIG, BASE_NAMES, ADDED, read, write, invokeAt, invoke, membership, manifest, stageParts, recordParts, seed, expectMembershipRefusal } from './rig-parts-membership-fixture.ts';

test('both CLI readers warn once on 23 → 28 and next offers usable state-dependent remedies', () => {
  const dir = seed();
  const checked = invoke<{ refusals: Finding[]; warnings: Finding[] }>(dir, 'interview', '--check');
  const next = invoke<NextReport>(dir, 'next');
  expect(checked.refusals).toEqual([]);
  expect(membership(checked)).toEqual([{ code: CODE, path: 'current.rig', message: expect.stringContaining(
    '23 parts and the combined rig build declares 28 parts. Added (5): ["cut_a","cut_b","cut_c","cut_d","cut_e"]. Removed (0): [].',
  ) }]);
  expect(membership(next)).toEqual(membership(checked));
  expect(membership(next)[0]?.message).toContain('Changed pixels: unavailable because the bound part image inventories cannot be compared.');
  // No Parts publication exists, so the remedy is the agent's alone: no publication and no owner relay.
  expect(membership(checked)[0]?.message).toContain('No Parts publication exists, so the agent repairs this without owner words');
  expect(membership(checked)[0]?.message).not.toContain('--parts-publication');
  expect(next.moves.some(move => move.field === 'signoffs.parts-review.parts_publication')).toBe(false);
  expect(next.moves.some(move => move.command?.includes('--current parts') || move.command?.includes('--parts-publication'))).toBe(false);
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain("rig-parts rig --config '<rig-config.json>'");
  expect(next.moves.find(move => move.field === 'current.rig')?.command).toContain('--parts outputs/parts/rig --out outputs/rig.next');
  const parts = next.moves.find(move => move.field === 'current.parts');
  expect(parts?.command).toBeNull();
  expect(parts?.act).toContain('No Parts publication exists, so no owner words are needed.');
  expect(parts?.act).toContain('record it with rig-create record parts using the assemble config');
  expect(parts?.act).not.toContain('--current parts');
  expect(parts?.act).not.toContain('relay');
  // The fixture registers replacement Parts after the retained rig, so motion must wait for the rig rebuild.
  expect(next.moves.some(move => move.field === 'current.motion')).toBe(false);
});

test('with no Parts publication a 23 → 28 rig refuses advance and next prints only the agent repair, which clears it', () => {
  // Create 3.0.0 shape: the rig carries no parts_publication_required stamp, and no Parts publication exists.
  const dir = seed(undefined, undefined, undefined, 'rigging');
  const projectPath = join(dir, 'project.json');
  expect(Object.hasOwn((read(dir, 'project.json').current as JsonObject).rig as JsonObject, 'parts_publication_required')).toBe(false);
  const before = readFileSync(projectPath);
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  expect(readFileSync(projectPath)).toEqual(before);

  stageParts(dir, [...BASE_NAMES, ...ADDED]);
  const next = invoke<NextReport>(dir, 'next');
  expect(membership(next)).toHaveLength(1);
  expect(next.moves.some(move => move.field === 'signoffs.parts-review.parts_publication')).toBe(false);
  expect(next.moves.some(move => move.command?.includes('--current parts') || move.command?.includes('--parts-publication'))).toBe(false);
  expect(next.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);
  const repair = next.moves.find(move => move.field === 'current.parts');
  expect(repair?.command).toBe(`rig-create record parts ${dir} --from ${PARTS_STAGE} --config ${ASSEMBLE_CONFIG}`);
  expect(repair?.act).not.toContain('relay');

  // Follow the printed command as written; no owner act is recorded.
  const signoffs = read(dir, 'project.json').signoffs;
  const [, ...argv] = repair!.command!.split(' ');
  const followed = Bun.spawnSync([process.execPath, join(import.meta.dir, 'cli-at.ts'), AT, ...argv],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
  expect(followed.exitCode, followed.stderr.toString()).toBe(0);
  expect(read(dir, 'project.json').signoffs).toEqual(signoffs);
  expect(membership(invoke<{ warnings: Finding[] }>(dir, 'interview', '--check'))).toEqual([]);
  expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  const advanced = invokeAt(dir, AT, 'advance', 'motion');
  expect(advanced.exitCode, advanced.stderr.toString()).toBe(0);
});

test('a clone without the job folder keeps the owner-saw remedy when a signoff names a Parts publication', () => {
  const dir = seed();
  expect(existsSync(join(dir, '.rig-create-review'))).toBe(false);
  const project = read(dir, 'project.json');
  // The owner's relayed words on a Parts publication are kept in project.json; the private job folder is not cloned.
  const signoff = (project.signoffs as JsonObject[]).find(row => row.stage === 'parts-review')!;
  signoff.parts_publication = { job_id: 'synthetic-parts-review', publication_id: 'part-display-1', source_sha256: sha256('part-display-1'),
    observed_at: OBSERVED_AT };
  write(dir, 'project.json', project);
  const result = invokeAt(dir, AT, 'next');
  const next = JSON.parse(result.stdout.toString()) as NextReport;
  const [finding] = membership(next);
  expect(finding?.message).not.toContain('No Parts publication exists');
  expect(finding?.message).toContain('rig-create signoff parts-review --parts-publication');
  expect(next.moves.map(move => move.field)).toContain('signoffs.parts-review.parts_publication');
  expect(next.moves.find(move => move.field === 'current.parts')?.act).not.toContain('No Parts publication exists');
});

test('equal membership with different bytes is silent, and same-count substitutions identify removals', () => {
  expect(membership(invoke<NextReport>(seed([...BASE_NAMES].reverse()), 'next'))).toEqual([]);
  const changed = membership(invoke<NextReport>(seed([...BASE_NAMES.slice(1), 'replacement']), 'next'));
  expect(changed).toHaveLength(1);
  expect(changed[0]?.message).toContain('23 parts and the combined rig build declares 23 parts. Added (1): ["replacement"]. Removed (1): ["part_1"].');
});

test('missing, malformed, changed or unstamped evidence cannot establish membership drift', () => {
  const missing = seed();
  rmSync(join(missing, PARTS_RUN));
  const changed = seed();
  write(changed, RIG_MANIFEST, manifest([...BASE_NAMES.slice(1), ...ADDED]));
  for (const dir of [missing, changed, seed(undefined, 'rig-run/2'), seed(undefined, undefined, { parts: ADDED })]) {
    expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  }
});

test('record parts moves the warning baseline and preserves the historical advance and report', () => {
  const dir = seed();
  const before = read(dir, 'project.json').advances as JsonObject[];
  const report = String((before[0]!.parts_check as JsonObject).path);
  const bytes = readFileSync(join(dir, report));
  stageParts(dir, [...BASE_NAMES, ...ADDED].reverse());
  const next = invoke<NextReport>(dir, 'next');
  expect(membership(next)).toHaveLength(1);
  expect(next.moves.find(move => move.field === 'current.parts')?.command)
    .toBe(`rig-create record parts ${dir} --from ${PARTS_STAGE} --config ${ASSEMBLE_CONFIG}`);
  recordParts(dir);
  expect(membership(invoke<NextReport>(dir, 'next'))).toEqual([]);
  expect(membership(invoke<{ warnings: Finding[] }>(dir, 'interview', '--check'))).toEqual([]);
  expect(read(dir, 'project.json').advances).toEqual(before);
  expect(readFileSync(join(dir, report))).toEqual(bytes);
});

test.each([
  ['missing name', BASE_NAMES.slice(1)],
  ['same count substitution', [...BASE_NAMES.slice(1), 'new_part']],
] as const)('#1692 %s blocks advance without changing the record', (_case, names) => {
  const dir = seed([...names], undefined, undefined, 'rigging');
  const path = join(dir, 'project.json');
  const before = readFileSync(path);
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  expect(readFileSync(path)).toEqual(before);
});
