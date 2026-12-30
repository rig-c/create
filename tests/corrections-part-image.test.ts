import { afterEach, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { correctionApprovalFindings, correctionHash } from '../src/corrections.ts';
import { seedPartsCliReceipt } from './parts-receipt-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, correctionCommand, derivedCommand, testClock } from './clock.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { retainedCorrectionCommand } from './retained-correction-writer.ts';
import { nextProject } from '../src/next.ts';
import { legacyViewSince, load, check, rejected, partImageFixture, cli, retainedCli, resetCorrections } from './corrections-fixture.ts';

afterEach(resetCorrections);

test('part-image positive control and round trip: masked repaint records, resolves via the new draft, and checks clean (0 refusals, 0 warnings)', () => {
  const { dir, pngs, writeDraft } = partImageFixture();
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const res = retainedCorrectionCommand([
    'record', dir, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso',
    '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png',
    '--tool', 'gemini-image-probe r5 + mask composite with tone match',
    '--json',
  ]);
  expect(res.exit).toBe(0);
  const recorded = JSON.parse(res.stdout) as JsonObject;
  expect(recorded).toMatchObject({
    schema: 'rig-create/correction@1',
    id: 'repaint-torso',
    path: 'made',
    by: 'agent',
    verbatim: null,
    stage: 'parts-review',
    artifact: {
      kind: 'part-image',
      draft: 'parent',
      part: 'torso',
      before: { path: 'derived/drafts/parent/input/parts/torso.png', sha256: correctionHash(pngs.before) },
      after: { path: 'evidence/repaint/after.png', sha256: correctionHash(pngs.after) },
      mask: { path: 'evidence/repaint/mask.png', sha256: correctionHash(pngs.mask) },
      tool: 'gemini-image-probe r5 + mask composite with tone match',
      added_alpha_texels: 0,
    },
  });
  // The writer binds no model; a record captured before that, binding the parent draft's own model, is still read.
  expect((recorded.on as JsonObject).model).toBeNull();
  const withModel = load(dir);
  delete ((withModel.corrections as JsonObject[])[0]!.artifact as JsonObject).added_alpha_texels;
  const parentModel = ((withModel.drafts as JsonObject[])[0]!.files as JsonObject[]).find(f => String(f.path).endsWith('/skeleton.model.json'))!;
  ((withModel.corrections as JsonObject[])[0]!.on as JsonObject).model = structuredClone(parentModel);
  expect(check(dir, withModel).refusals).toEqual([]);
  // Before the new draft is registered, the correction is open (WARN) and blocks approval of the parent draft.
  expect(checkProject(dir).refusals).toEqual([]);
  expect(checkProject(dir).warnings.map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'parent', at: '2026-11-06T02:45:00Z' }).map(f => f.code)).toEqual(['CORRECTION_PENDING']);
  // A later draft that does not bind the repainted after bytes refuses check as CORRECTION_PENDING.
  const beforeUnfixed = readFileSync(join(dir, 'project.json'));
  writeDraft('unfixed', '03', pngs.before);
  expect(checkProject(dir).refusals.map(f => f.code)).toContain('CORRECTION_PENDING');
  testClock.set(legacyViewSince);
  const unfixed = checkProject(dir);
  expect(unfixed.refusals.map(f => f.code)).toContain('CORRECTION_PENDING');
  expect(unfixed.warnings.filter(w => w.code === 'CORRECTION_LEGACY_PENDING')).toHaveLength(1);
  writeFileSync(join(dir, 'project.json'), beforeUnfixed);

  // Registering the new draft with the repainted part resolves the correction and makes check clean (0 refusals, 0 warnings).
  writeDraft('repainted', '03', pngs.after);
  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings).toEqual([]);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'parent', at: '2026-11-06T03:30:00Z' }).map(f => f.code)).toEqual(['CORRECTION_OUTCOME']);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'repainted', at: '2026-11-06T03:30:00Z' })).toEqual([]);
  testClock.set(legacyViewSince);
  expect(check(dir).warnings.some(w => w.code === 'CORRECTION_LEGACY_PENDING')).toBe(false);

  // The release writer resolves to the matching draft and refuses the parent.
  writeFileSync(join(dir, 'reasoning.txt'), 'Applied masked repaint to torso and rebuilt draft.');
  rejected(dir, 'CORRECTION_OUTCOME', () => correctionCommand(['resolve', 'repaint-torso', dir, '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]));
  rejected(dir, 'CORRECTION_OUTCOME', () => {
    testClock.set(new Date('2026-11-06T03:10:00Z'));
    retainedCorrectionCommand(['resolve', 'repaint-torso', dir, '--draft', 'parent', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]);
  });
  testClock.set(new Date('2026-11-06T03:10:00Z'));
  expect(retainedCorrectionCommand(['resolve', 'repaint-torso', dir, '--draft', 'repainted', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
});

test('a post-checkpoint part edit stays uncovered until a later verdict binds the same part bytes', () => {
  const { dir, pngs, writeDraft } = partImageFixture();
  const projectFile = join(dir, 'project.json');
  const recordVerdict = (id: string, updatedAt: string, status = 'approved') => {
    const draft = (load(dir).drafts as JsonObject[]).find(d => d.id === id)!;
    const parts = draft.parts as JsonObject;
    const files = (parts.files as JsonObject[]).map(file => ({ ...file, path: posix.relative('evidence', String(file.path)) }));
    const response: JsonObject = { schema: 'rig-review-parts-verdict/4', mode: 'parts', updatedAt, status,
      tool: { name: '@rig-c/review', version: '0.0.0-synthetic' }, source: { sha256: 'a'.repeat(64), files },
      issues: status === 'approved' ? [] : [{ id: 'edge', summary: 'Review the edge.', parts: [{ name: 'torso', imageHash: correctionHash(pngs.before) }] }] };
    const receipt = seedPartsCliReceipt(dir, id, testClock.now(), response, [String(parts.path), '--verdict', 'evidence/review.json']);
    return { exit: 0, stdout: JSON.stringify(receipt) };
  };
  testClock.set('2026-11-06T02:15:00Z');
  expect(recordVerdict('parent', testClock.iso(), 'changes-requested').exit).toBe(0);

  testClock.set('2026-11-06T02:30:00Z');
  const source = 'derived/drafts/parent/input/parts/torso.png';
  const output = 'evidence/repaint/after.png';
  expect(retainedCorrectionCommand(['record', dir, '--id', 'repaint-coverage', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', output, '--mask-file', 'evidence/repaint/mask.png', '--tool', 'synthetic repaint']).exit).toBe(0);
  expect(derivedCommand(['add', dir, '--source', source, '--file', output, '--operation', 'synthetic repaint']).exit).toBe(0);
  const uncovered = () => (checkProject(dir).holes ?? []).filter(finding => finding.code === 'PART_EDIT_UNCOVERED');
  const holes = uncovered();
  expect(holes).toEqual([expect.objectContaining({ path: 'derived[0]', message: expect.stringContaining('part torso') })]);
  expect(holes[0]?.message).toContain('rig-create record parts');
  const next = nextProject(dir, testClock.now());
  expect(next.refusals.map(finding => finding.code)).toContain('PART_EDIT_UNCOVERED');
  expect(next.moves.some(move => move.command?.includes('draft-rig'))).toBe(false);

  const legacy = load(dir);
  delete (legacy.derived as JsonObject[])[0]!.at;
  const { refusals, warnings } = checkProject(dir);
  expect(checkProject(dir, legacy)).toMatchObject({ refusals, warnings, ok: true });
  expect(checkProject(dir, legacy).holes).toBeUndefined();

  writeDraft('repainted', '03', pngs.after);
  expect(uncovered()).toEqual(holes);
  const prepared = nextProject(dir, testClock.now());
  expect(prepared.moves.some(move => move.command?.includes('structure-snapshot'))).toBe(true);

  testClock.set('2026-11-06T03:20:00Z');
  expect(recordVerdict('repainted', '2026-11-06T02:30:00Z').exit).toBe(0);
  expect(uncovered()).toEqual(holes); // A later CLI read of an equal-time verdict does not move its clock.
  const latest = recordVerdict('repainted', '2026-11-06T03:19:00Z');
  expect(latest.exit).toBe(0);
  expect(uncovered()).toEqual([]);
  expect(checkProject(dir)).toMatchObject({ ok: true, refusals: [], warnings: [] });

  const evidence = (JSON.parse(latest.stdout) as { evidence: { path: string } }).evidence;
  writeFileSync(join(dir, evidence.path), '{}');
  expect(uncovered()).toEqual(holes);
  expect(checkProject(dir).refusals.map(finding => finding.code)).toContain('PARTS_VERDICT_RECEIPT_INVALID');
  expect(readFileSync(projectFile, 'utf8')).toContain(testClock.iso());
});



test('a stored model-null part-image correction resolves on rebuild and still checks clean', () => {
  const { dir, pngs, stageDraft } = partImageFixture({ modelless: true });
  const parent = (load(dir).drafts as JsonObject[])[0]!;
  expect((parent.files as JsonObject[]).some(f => String(f.path).endsWith('/skeleton.model.json'))).toBe(false);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });

  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const recorded = retainedCli(['record', dir, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png', '--tool', 'hand pass', '--json']);
  expect(recorded.stderr).toBe('');
  expect(recorded.exit).toBe(0);
  const on = (JSON.parse(recorded.stdout) as JsonObject).on as JsonObject;
  expect(on).toMatchObject({ kind: 'draft', id: 'parent', model: null });
  expect(((on.parts as JsonObject).manifest as JsonObject).path).toBe('derived/drafts/parent/input/parts.json');
  expect(checkProject(dir).refusals).toEqual([]);
  expect(checkProject(dir).warnings.map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);

  // A described correction on the same model-less draft is refused as before: it binds the draft's compiled model.
  writeFileSync(join(dir, 'words.txt'), 'Smooth the torso edge.');
  rejected(dir, 'CORRECTION_SOURCE', () => retainedCorrectionCommand(['record', dir, '--id', 'described-torso', '--path', 'described', '--stage', 'parts-review', '--draft', 'parent', '--by', 'reviewer', '--verbatim-file', join(dir, 'words.txt')]));
  // A described record carrying that model-null identity is refused by check, which shares the writer's validator.
  const planted = load(dir);
  planted.corrections = [...(planted.corrections as JsonObject[]), { schema: 'rig-create/correction@1', id: 'described-planted', path: 'described', by: 'reviewer', at: '2026-11-06T02:30:00Z', verbatim: 'Smooth the torso edge.', stage: 'parts-review', on: structuredClone(on), artifact: { kind: 'description' }, outcome: null, resolves: null }];
  expect(check(dir, planted).refusals.map(f => f.code)).toEqual(['CORRECTION_MALFORMED']);

  // The rebuilt draft binds the after bytes and resolves the correction.
  const drafted = seedRetainedDraft(stageDraft('repainted', '03', pngs.after), testClock.now());
  expect(drafted.exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  const checked = cli(dir, ['interview', '--check', dir]);
  expect(checked.exit).toBe(0);
  expect(correctionApprovalFindings(load(dir), 'parts-review', { draft_id: 'repainted', at: '2026-11-06T03:30:00Z' })).toEqual([]);

  // An explicit resolve writes a model-null outcome; check still reads it as changed and stays 0/0.
  writeFileSync(join(dir, 'reasoning.txt'), 'Rebuilt draft binds the masked repaint.');
  testClock.set(new Date('2026-11-06T03:10:00Z'));
  rejected(dir, 'CORRECTION_OUTCOME', () => retainedCorrectionCommand(['resolve', 'repaint-torso', dir, '--draft', 'parent', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]));
  const resolved = retainedCli(['resolve', 'repaint-torso', dir, '--draft', 'repainted', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]);
  expect(resolved.stderr).toBe('');
  expect(resolved.exit).toBe(0);
  expect(((load(dir).corrections as JsonObject[])[0]!.outcome as JsonObject)).toMatchObject({ kind: 'draft', id: 'repainted', model: null });
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
});

for (const [file, mask, count] of [
  ['added-alpha.png', 'mask.png', 1],
  ['restored.png', 'restored-mask.png', 2],
] as const) test(`part-image accepts masked alpha restoration ${file}, retains and reports ${count} texels`, () => {
  const { dir, pngs, writeDraft } = partImageFixture({ modelless: true });
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const result = retainedCli(['record', dir, '--id', 'restore', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', `evidence/repaint/${file}`,
    '--before-file', 'derived/drafts/parent/input/parts/torso.png', '--mask-file', `evidence/repaint/${mask}`, '--tool', 'masked restoration', '--json']);
  expect(result.exit).toBe(0);
  const record = JSON.parse(result.stdout) as JsonObject;
  expect((record.artifact as JsonObject).added_alpha_texels).toBe(count);
  expect((load(dir).corrections as JsonObject[])[0]).toEqual(record);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [{ code: 'CORRECTION_OPEN' }, { code: 'CORRECTION_LEGACY_PENDING' }] });
  writeDraft('restored', '03', file === 'restored.png' ? pngs.restored : pngs.addedAlpha);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  writeFileSync(join(dir, 'reasoning.txt'), 'Restored masked alpha.');
  testClock.set(new Date('2026-11-06T03:10:00Z'));
  const resolved = retainedCli(['resolve', 'restore', dir, '--draft', 'restored', '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt')]);
  expect(resolved.exit).toBe(0);
  expect(resolved.stdout).toContain(`added-alpha texels: ${count}`);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  for (const invalid of [0, -1, 1.5, '2']) {
    const project = load(dir);
    (((project.corrections as JsonObject[])[0]!.artifact) as JsonObject).added_alpha_texels = invalid;
    expect(check(dir, project).refusals.map(f => f.code)).toEqual(['CORRECTION_PART_IMAGE_ALPHA_COUNT']);
  }
});

test('the released part-image writer reports the full outside alpha count and preserves project bytes', () => {
  const { dir } = partImageFixture();
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  const before = readFileSync(join(dir, 'project.json'));
  const result = retainedCli(['record', dir, '--id', 'outside-alpha', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso', '--part-image-file', 'evidence/repaint/outside-alpha.png',
    '--mask-file', 'evidence/repaint/mask.png', '--tool', 'synthetic outside alpha']);
  expect(result.exit).toBe(1);
  expect(result.stderr).toContain('CORRECTION_PART_IMAGE_ADDED_ALPHA');
  expect(result.stderr).toContain('2 texel(s) outside mask');
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

test('part-image plants: edit outside mask, outside alpha, wrong before, wrong mask size, and human --by refuse and preserve project.json', () => {
  const { dir } = partImageFixture();
  const baseArgs = ['record', dir, '--id', 'bad-repaint', '--path', 'made', '--stage', 'parts-review', '--draft', 'parent', '--part', 'torso', '--mask-file', 'evidence/repaint/mask.png', '--tool', 'hand pass'];
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  // Plant 1: edit outside the mask refuses
  rejected(dir, 'CORRECTION_PART_IMAGE_OUTSIDE_MASK', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/outside.png']));
  // Plant 2: outside-mask alpha refuses, even with a valid masked increase.
  rejected(dir, 'CORRECTION_PART_IMAGE_ADDED_ALPHA', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/outside-alpha.png']));
  // Plant 3: wrong before refuses (via --before-file, unknown part, or identical after)
  rejected(dir, 'CORRECTION_PART_IMAGE_BEFORE', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/after.png', '--before-file', 'evidence/repaint/wrong-before.png']));
  rejected(dir, 'CORRECTION_PART_IMAGE_BEFORE', () => retainedCorrectionCommand(['record', dir, '--id', 'bad-part', '--path', 'made', '--stage', 'parts-review', '--draft', 'parent', '--part', 'no_such_part', '--part-image-file', 'evidence/repaint/after.png', '--mask-file', 'evidence/repaint/mask.png', '--tool', 'hand pass']));
  rejected(dir, 'CORRECTION_PART_IMAGE_BEFORE', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'derived/drafts/parent/input/parts/torso.png']));
  // Mask size mismatch refuses
  rejected(dir, 'CORRECTION_PART_IMAGE_MASK_SIZE', () => retainedCorrectionCommand(['record', dir, '--id', 'bad-mask', '--path', 'made', '--stage', 'parts-review', '--draft', 'parent', '--part', 'torso', '--part-image-file', 'evidence/repaint/after.png', '--mask-file', 'evidence/repaint/wrong-size-mask.png', '--tool', 'hand pass']));
  // Routing a human act (--by user) through part-image refuses
  rejected(dir, 'CORRECTION_MALFORMED', () => retainedCorrectionCommand([...baseArgs, '--part-image-file', 'evidence/repaint/after.png', '--by', 'user']));
});
