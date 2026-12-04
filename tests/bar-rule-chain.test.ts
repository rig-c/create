import { expect, test } from 'bun:test';
import type { Finding } from '../src/check.ts';
import { activeOwnerRule, collectBarAmendments, effectiveBar, entryReference, readBarPolicy } from '../src/plan-bar-amendments.ts';
import { stepHash } from '../src/step-hash.ts';
import type { JsonObject } from '../src/templates.ts';
import { VISIBLE_SWAY_SPEC } from '../src/visible-sway.ts';
import { arr, obj } from './fixtures.ts';

const NOW = Date.parse('2026-11-20T00:00:00Z');
const rule = {
  spec: VISIBLE_SWAY_SPEC, metric: 'peak_to_peak_tip_minus_root_x', unit: 'output_px', comparator: 'gte',
  subject: { part: 'tip', slot: 'tip', attachment: 'tip' }, threshold_px: 2,
};

function project(): JsonObject {
  const geometry = { id: 'geometry', phase: 'rig', bar: 'The original numeric bar.', status: 'pending', checkpoint: null };
  const other = { id: 'other', phase: 'rig', bar: 'Another numeric bar.', status: 'pending', checkpoint: null };
  return { plan: { steps: [geometry, other], bar_amendments: [] } };
}
const current = (p: JsonObject, id = 'geometry'): JsonObject => arr(obj(p.plan).steps).map(obj).find(row => row.id === id)!;
const generation = (p: JsonObject, id = 'geometry'): number => arr(obj(p.plan).replaced ?? []).filter(row => obj(obj(row).step).id === id).length;

/** Append an entry in the key order plan bar-amend writes: supersedes follows rule. */
function amend(p: JsonObject, at: string, typed: { rule: JsonObject | null; supersedes?: JsonObject }, id = 'geometry'): JsonObject {
  const step = current(p, id);
  const entry: JsonObject = { schema: 'rig-create/bar-amendment@2', step: structuredClone(step), rule: typed.rule,
    ...(typed.supersedes ? { supersedes: typed.supersedes } : {}),
    sha256: stepHash(step), generation: generation(p, id), amended_bar: `Bar at ${at}.`, by: 'operator', at,
    reason: 'Relay the owner.', verbatim: `Owner words at ${at}.` };
  arr(obj(p.plan).bar_amendments).push(entry);
  return entry;
}

/** What plan revise writes for an unchanged definition: the retained step and, with an active rule, its carry. */
function revise(p: JsonObject, at: string, carried?: JsonObject): void {
  const plan = obj(p.plan);
  const step = current(p);
  plan.replaced = [...arr(plan.replaced ?? []), { step: structuredClone(step), sha256: stepHash(step), action: 'revised', at, by: 'operator' }];
  if (carried) {
    plan.bar_carries = [...arr(plan.bar_carries ?? []), { step: 'geometry', sha256: stepHash(step), generation: generation(p),
      carries: entryReference(carried) }];
  }
}

function codes(p: JsonObject): Finding[] {
  const findings: Finding[] = [];
  readBarPolicy(p, findings, NOW);
  return findings;
}

test('a replacing entry names the active owner rule and becomes the active rule', () => {
  const p = project();
  amend(p, '2026-11-18T00:00:00Z', { rule });
  const replacement = amend(p, '2026-11-19T00:00:00Z', { rule: { ...rule, threshold_px: 3 }, supersedes: { step: 'geometry', sha256: stepHash(current(p)), generation: 0, at: '2026-11-18T00:00:00Z' } });
  expect(codes(p)).toEqual([]);
  expect(activeOwnerRule(p, current(p), NOW)).toBe(replacement);
  expect(effectiveBar(p, current(p), NOW)).toBe('Bar at 2026-11-19T00:00:00Z.');
});

test('a withdrawal names the active owner rule and ends the chain', () => {
  const p = project();
  const first = amend(p, '2026-11-18T00:00:00Z', { rule });
  amend(p, '2026-11-19T00:00:00Z', { rule: null, supersedes: entryReference(first) });
  expect(codes(p)).toEqual([]);
  expect(activeOwnerRule(p, current(p), NOW)).toBeUndefined();
  expect(effectiveBar(p, current(p), NOW)).toBe('Bar at 2026-11-19T00:00:00Z.');
  expect(readBarPolicy(p, [], NOW).heads.size).toBe(0);
});

test('a carry binds the active rule to the revised generation; a typed rule left without one is a missing carry', () => {
  const p = project();
  const first = amend(p, '2026-11-18T00:00:00Z', { rule });
  revise(p, '2026-11-18T12:00:00Z');
  expect(codes(p)).toEqual([expect.objectContaining({ code: 'BAR_AMENDMENT_CARRY_MISSING', path: 'plan.bar_amendments[0]' })]);
  expect(activeOwnerRule(p, current(p), NOW)).toBeUndefined();
  expect(effectiveBar(p, current(p), NOW)).toBe('The original numeric bar.');
  obj(p.plan).bar_carries = [{ step: 'geometry', sha256: stepHash(current(p)), generation: 1, carries: entryReference(first) }];
  expect(codes(p)).toEqual([]);
  expect(activeOwnerRule(p, current(p), NOW)).toBe(first);
  revise(p, '2026-11-19T00:00:00Z', first);
  expect(codes(p)).toEqual([]);
  expect(activeOwnerRule(p, current(p), NOW)).toBe(first);
});

test.each([
  ['a non-existent entry', (_p: JsonObject) => ({ step: 'geometry', sha256: '0'.repeat(64), generation: 0, at: '2026-11-18T00:00:00Z' })],
  ['another step\'s entry', (p: JsonObject) => entryReference(amend(p, '2026-11-17T12:00:00Z', { rule }, 'other'))],
] as const)('supersedes naming %s is refused by name', (_name, target) => {
  const p = project();
  const reference = target(p);
  amend(p, '2026-11-18T00:00:00Z', { rule });
  amend(p, '2026-11-19T00:00:00Z', { rule: null, supersedes: reference });
  const index = arr(obj(p.plan).bar_amendments).length - 1;
  expect(codes(p)).toEqual([expect.objectContaining({ code: 'BAR_AMENDMENT_SUPERSEDES_INVALID', path: `plan.bar_amendments[${index}].supersedes` })]);
  expect(collectBarAmendments(p, [], NOW)).toEqual([]);
});

test('a second entry superseding an already superseded rule is refused', () => {
  const p = project();
  const first = amend(p, '2026-11-17T00:00:00Z', { rule });
  revise(p, '2026-11-17T12:00:00Z', first);
  amend(p, '2026-11-18T00:00:00Z', { rule: { ...rule, threshold_px: 3 }, supersedes: entryReference(first) });
  expect(codes(p)).toEqual([]);
  amend(p, '2026-11-19T00:00:00Z', { rule: null, supersedes: entryReference(first) });
  expect(codes(p)).toEqual([expect.objectContaining({ code: 'BAR_AMENDMENT_SUPERSEDES_INVALID', path: 'plan.bar_amendments[2].supersedes' })]);
});

test('owner words recorded no later than the superseded rule are a named finding at rest', () => {
  const p = project();
  const first = amend(p, '2026-11-18T00:00:00Z', { rule });
  // Within one generation the same time is the same entry (see the invalid entries below); a carried rule is not.
  revise(p, '2026-11-17T12:00:00Z', first);
  amend(p, '2026-11-18T00:00:00Z', { rule: null, supersedes: entryReference(first) });
  expect(codes(p)).toEqual([expect.objectContaining({ code: 'BAR_AMENDMENT_CHRONOLOGY', path: 'plan.bar_amendments[1].at' })]);
});

test('an unnamed second rule while one is active conflicts at rest', () => {
  const p = project();
  const first = amend(p, '2026-11-17T00:00:00Z', { rule });
  revise(p, '2026-11-17T12:00:00Z', first);
  amend(p, '2026-11-18T00:00:00Z', { rule: { ...rule, threshold_px: 3 } });
  expect(codes(p)).toEqual([expect.objectContaining({ code: 'BAR_AMENDMENT_CONFLICT', path: 'plan.bar_amendments[1]' })]);
});

test.each([
  ['a withdrawal without supersedes', (p: JsonObject) => { amend(p, '2026-11-18T00:00:00Z', { rule: null }); }, 'plan.bar_amendments[0].rule'],
  ['supersedes out of its key position', (p: JsonObject) => {
    const first = amend(p, '2026-11-17T00:00:00Z', { rule });
    const second = amend(p, '2026-11-18T00:00:00Z', { rule: null, supersedes: entryReference(first) });
    const { supersedes, ...rest } = second;
    arr(obj(p.plan).bar_amendments)[1] = { ...rest, supersedes };
  }, 'plan.bar_amendments[1]'],
  ['a supersedes reference without the entry\'s at', (p: JsonObject) => {
    const first = amend(p, '2026-11-17T00:00:00Z', { rule });
    const { at: _at, ...partial } = entryReference(first);
    amend(p, '2026-11-18T00:00:00Z', { rule: null, supersedes: partial });
  }, 'plan.bar_amendments[1].supersedes'],
  ['two entries sharing step, sha256, generation and at', (p: JsonObject) => {
    const first = amend(p, '2026-11-17T00:00:00Z', { rule });
    amend(p, '2026-11-17T00:00:00Z', { rule: { ...rule, threshold_px: 3 }, supersedes: entryReference(first) });
  }, 'plan.bar_amendments[1]'],
  ['a superseding typed entry that is version one', (p: JsonObject) => {
    const first = amend(p, '2026-11-17T00:00:00Z', { rule });
    const second = amend(p, '2026-11-18T00:00:00Z', { rule: null, supersedes: entryReference(first) });
    second.schema = 'rig-create/bar-amendment@1'; delete second.rule;
  }, 'plan.bar_amendments[1]'],
] as const)('%s is an invalid entry', (_name, plant, path) => {
  const p = project();
  plant(p);
  expect(codes(p)).toEqual([expect.objectContaining({ code: 'BAR_AMENDMENT_INVALID', path })]);
});

test.each([
  ['a missing rule', (p: JsonObject) => ({ step: 'geometry', sha256: stepHash(current(p)), generation: 1, carries: { step: 'geometry', sha256: '0'.repeat(64), generation: 0, at: '2026-11-17T00:00:00Z' } })],
  ['a rule superseded before the revise', (p: JsonObject) => {
    const first = obj(arr(obj(p.plan).bar_amendments)[0]);
    revise(p, '2026-11-17T12:00:00Z', first);
    amend(p, '2026-11-18T00:00:00Z', { rule: { ...rule, threshold_px: 3 }, supersedes: entryReference(first) });
    return { step: 'geometry', sha256: stepHash(current(p)), generation: 2, carries: entryReference(first) };
  }],
  ['keys out of order', (p: JsonObject) => {
    const first = obj(arr(obj(p.plan).bar_amendments)[0]);
    return { carries: entryReference(first), step: 'geometry', sha256: stepHash(current(p)), generation: 1 };
  }],
] as const)('a carry naming %s is refused by name', (_name, carry) => {
  const p = project();
  amend(p, '2026-11-17T00:00:00Z', { rule });
  const reference = carry(p);
  revise(p, '2026-11-19T00:00:00Z');
  obj(p.plan).bar_carries = [...arr(obj(p.plan).bar_carries ?? []), reference];
  expect(codes(p).map(finding => finding.code)).toContain('BAR_AMENDMENT_CARRY_INVALID');
  expect(activeOwnerRule(p, current(p), NOW)).toBeUndefined();
});

test('after a withdrawal a new rule without supersedes starts a new chain in the same generation; an unnamed rule while it is active is refused', () => {
  const p = project();
  const first = amend(p, '2026-11-17T00:00:00Z', { rule });
  amend(p, '2026-11-18T00:00:00Z', { rule: null, supersedes: entryReference(first) });
  const fresh = amend(p, '2026-11-19T00:00:00Z', { rule: { ...rule, threshold_px: 3 } });
  expect(codes(p)).toEqual([]);
  expect(activeOwnerRule(p, current(p), NOW)).toBe(fresh);
  amend(p, '2026-11-20T00:00:00Z', { rule: { ...rule, threshold_px: 4 } });
  expect(codes(p)).toEqual([expect.objectContaining({ code: 'BAR_AMENDMENT_INVALID', path: 'plan.bar_amendments[3]' })]);
});
