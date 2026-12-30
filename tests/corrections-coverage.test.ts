import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkUnrecordedPartRepaints, correctionHash } from '../src/corrections.ts';
import { plantLegacyReopen } from './fixtures.ts';
import { recordPartsReceipt } from './parts-receipt-fixture.ts';
import { seedStoredPartsSignoff } from './historical-review-fixture.ts';
import { hasStageOrder } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkProject, diffClassesCommand, signoffCommand, testClock } from './clock.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { retainedCorrectionCommand } from './retained-correction-writer.ts';
import { roots, load, rejected, partImageFixture, resetCorrections } from './corrections-fixture.ts';

afterEach(resetCorrections);

test('part-image unrecorded changes WARN; known withdrawn/superseded/post-dated repaint bytes still refuse', () => {
  // The producer explicitly declares the edit, even though no correction was recorded.
  const { dir, pngs, writeDraft } = partImageFixture({ edited: true });
  expect(writeDraft('rebuilt-by-parts', '03', pngs.after).exit).toBe(0);
  const unrecorded = checkProject(dir);
  expect(unrecorded.refusals).toEqual([]);
  expect(unrecorded.warnings.map(f => [f.code, f.path])).toEqual([['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[1].parts.files']]);
  expect(unrecorded.warnings[0]!.message).toContain(correctionHash(pngs.before));
  expect(unrecorded.warnings[0]!.message).toContain(correctionHash(pngs.after));
  expect(unrecorded.warnings[0]!.message).toContain('parent');
  expect(unrecorded.warnings[0]!.message).toContain('warning remains the record of the historical gap');
  expect(unrecorded.warnings[0]!.message).toContain('postdated correction records refuse');
  expect(unrecorded.warnings[0]!.message).toContain('through assemble.edited_parts with rig-create record parts');

  // Plant: a draft binding the after bytes of a withdrawn, superseded, or post-dated part-image correction -> refuses DRAFT_PART_REPAINT_UNRECORDED.
  const { dir: dir2, pngs: pngs2, writeDraft: writeDraft2 } = partImageFixture();
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  expect(retainedCorrectionCommand([
    'record', dir2, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso',
    '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png',
    '--tool', 'hand pass',
  ]).exit).toBe(0);
  const withdrawnProject = load(dir2);
  ((withdrawnProject.corrections as JsonObject[])[0] as JsonObject).verdict = 'withdrawn';
  writeFileSync(join(dir2, 'project.json'), `${JSON.stringify(withdrawnProject, null, 2)}\n`);
  // Check refuses a draft that still binds the withdrawn correction's after bytes.
  const beforeWithdrawnAfter = readFileSync(join(dir2, 'project.json'));
  writeDraft2('uses-withdrawn-after', '03', pngs2.after);
  expect(checkProject(dir2).refusals.map(f => f.code)).toContain('DRAFT_PART_REPAINT_UNRECORDED');
  writeFileSync(join(dir2, 'project.json'), beforeWithdrawnAfter);

  // And if a draft was recorded before the correction was withdrawn or before the correction timestamp, checkProject refuses by name.
  const restoredProject = load(dir2);
  delete ((restoredProject.corrections as JsonObject[])[0] as JsonObject).verdict;
  writeFileSync(join(dir2, 'project.json'), `${JSON.stringify(restoredProject, null, 2)}\n`);
  expect(writeDraft2('repainted', '03', pngs2.after).exit).toBe(0);
  expect(checkProject(dir2).refusals).toEqual([]);

  // Reopening parts-review after a repaint is resolved does not retroactively uncover the resolving draft or refuse the reopen.
  writeFileSync(join(dir2, 'reopen-words.txt'), 'Revisit parts-review after repaint.\n');
  testClock.set(new Date('2026-11-06T04:00:00Z'));
  plantLegacyReopen(dir2, 'parts-review', { by: 'reviewer', wordsFile: join(dir2, 'reopen-words.txt') });
  expect(checkProject(dir2).refusals).toEqual([]);

  // And if a correction was withdrawn, checkProject still refuses by name.
  const postWithdrawn = load(dir2);
  ((postWithdrawn.corrections as JsonObject[])[0] as JsonObject).verdict = 'withdrawn';
  writeFileSync(join(dir2, 'project.json'), `${JSON.stringify(postWithdrawn, null, 2)}\n`);
  expect(checkProject(dir2).refusals.map(f => [f.code, f.path])).toEqual([['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[1].parts.files']]);
});

test('fresh producer split with changed named colour parts and no edited_part declaration does not WARN', () => {
  const { dir, pngs, writeDraft } = partImageFixture();
  expect(writeDraft('fresh-split', '03', pngs.after).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
});

test('changed auxiliary depth maps never become parts, including on a producer-declared edited draft', () => {
  const { dir, pngs, writeDraft, stageDraft } = partImageFixture({ edited: true, depth: true });
  const args = stageDraft('depth-only', '03', pngs.before);
  writeFileSync(join(dir, 'derived/drafts/depth-only/input/parts/torso_depth.png'), pngs.after);
  expect(seedRetainedDraft(args, testClock.now()).exit).toBe(0);
  expect(checkProject(dir)).toMatchObject({ refusals: [], warnings: [] });
  expect(writeDraft('edited-colour-and-depth', '04', pngs.after).exit).toBe(0);
  const report = checkProject(dir);
  expect(report.refusals).toEqual([]);
  expect(report.warnings.map(f => [f.code, f.path])).toEqual([['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[2].parts.files']]);
  expect(report.warnings[0]!.message).toContain('part torso ');
  expect(report.warnings[0]!.message).not.toContain('torso_depth');
});

test('unrecorded comparison uses exact immediate-parent A/B coverage, not a matching after hash from another pair', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'declared-repaint-')));
  roots.push(dir);
  const hash = (letter: string) => letter.repeat(64);
  const draft = (id: string, hour: string, letter: string): JsonObject => {
    const root = `derived/drafts/${id}/input`;
    const manifest = JSON.stringify({ parts: [{ name: 'torso', provenance: { edited_part: { receipt: { file: 'torso.png', sha256: hash(letter) } } } }] });
    mkdirSync(join(dir, root), { recursive: true });
    writeFileSync(join(dir, root, 'parts.json'), manifest);
    return {
      id, at: `2026-11-06T${hour}:00:00Z`,
      parts: { path: root, files: [{ path: `${root}/parts/torso.png`, sha256: hash(letter) }, { path: `${root}/parts.json`, sha256: correctionHash(Buffer.from(manifest)) }] },
    };
  };
  const parent = draft('parent', '02', 'a');
  const child = draft('child', '03', 'b');
  const correction: JsonObject = {
    id: 'pair', path: 'made', stage: 'parts-review', at: '2026-11-06T02:30:00Z',
    artifact: { kind: 'part-image', draft: 'parent', part: 'torso', before: structuredClone(((parent.parts as JsonObject).files as JsonObject[])[0]!), after: { path: 'evidence/after.png', sha256: hash('b') } },
  };
  const findings = (drafts: JsonObject[], corrections?: JsonObject[]) => {
    const project: JsonObject = { drafts };
    if (corrections !== undefined) project.corrections = corrections;
    const refusals: { code: string; path: string; message: string }[] = [];
    const warnings: typeof refusals = [];
    checkUnrecordedPartRepaints(dir, project, refusals, warnings);
    return { refusals, warnings };
  };
  expect(findings([parent])).toEqual({ refusals: [], warnings: [] });
  expect(findings([parent, draft('unchanged', '03', 'a')])).toEqual({ refusals: [], warnings: [] });
  expect(findings([parent, child], [correction])).toEqual({ refusals: [], warnings: [] });
  for (const records of [undefined, []]) {
    const result = findings([parent, child], records);
    expect(result.refusals).toEqual([]);
    expect(result.warnings.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
  }
  const middle = draft('middle', '02', 'c');
  middle.at = '2026-11-06T02:45:00Z';
  const wrongPair = findings([parent, middle, child], [correction]);
  expect(wrongPair.refusals).toEqual([]);
  expect(wrongPair.warnings.map(f => [f.code, f.path])).toEqual([
    ['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[1].parts.files'],
    ['DRAFT_PART_REPAINT_UNRECORDED', 'drafts[2].parts.files'],
  ]);
  expect(wrongPair.warnings[1]!.message).toContain(hash('c'));
  expect(wrongPair.warnings[1]!.message).toContain(hash('b'));
  // Matching after alone cannot cover another part, source draft, before hash or time.
  for (const mutate of [
    (c: JsonObject) => { (c.artifact as JsonObject).part = 'other'; },
    (c: JsonObject) => { (c.artifact as JsonObject).draft = 'absent'; },
    (c: JsonObject) => { ((c.artifact as JsonObject).before as JsonObject).sha256 = hash('c'); },
    (c: JsonObject) => { c.at = '2026-11-06T04:00:00Z'; },
    (c: JsonObject) => { c.verdict = 'withdrawn'; },
  ]) {
    const record = structuredClone(correction);
    mutate(record);
    const result = findings([parent, child], [record]);
    expect(result.refusals.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
    expect(result.warnings).toEqual([]);
  }
  const replacement = structuredClone(correction);
  replacement.id = 'replacement';
  replacement.resolves = 'pair';
  replacement.at = '2026-11-06T02:40:00Z';
  (replacement.artifact as JsonObject).after = { path: 'evidence/other.png', sha256: hash('c') };
  expect(findings([parent, child], [correction, replacement]).refusals.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
  // An unrelated withdrawn correction must not hide a no-record transition.
  const unrelated = structuredClone(replacement);
  unrelated.verdict = 'withdrawn';
  const result = findings([parent, child], [unrelated]);
  expect(result.refusals).toEqual([]);
  expect(result.warnings.map(f => f.code)).toEqual(['DRAFT_PART_REPAINT_UNRECORDED']);
  writeFileSync(join(dir, 'derived/drafts/child/input/parts.json'), JSON.stringify({ parts: [{ name: 'torso', provenance: { edited_part: {} } }] }));
  expect(findings([parent, child])).toEqual({ refusals: [], warnings: [] });
});

test('legacy-order project with a resolved part-image correction on a model-less draft signs parts-review with --draft alone and passes check', () => {
  const { dir, pngs, stageDraft } = partImageFixture({ modelless: true, legacyOrder: true });
  expect(hasStageOrder(load(dir))).toBe(false);
  testClock.set(new Date('2026-11-06T02:30:00Z'));
  expect(retainedCorrectionCommand([
    'record', dir, '--id', 'repaint-torso', '--path', 'made', '--stage', 'parts-review',
    '--draft', 'parent', '--part', 'torso',
    '--part-image-file', 'evidence/repaint/after.png',
    '--mask-file', 'evidence/repaint/mask.png',
    '--tool', 'hand pass',
  ]).exit).toBe(0);
  expect(seedRetainedDraft(stageDraft('repainted', '03', pngs.after), testClock.now()).exit).toBe(0);
  recordPartsReceipt(dir, 'parent', Date.parse('2026-11-06T02:15:00Z'));
  recordPartsReceipt(dir, 'repainted', Date.parse('2026-11-06T03:15:00Z'));
  writeFileSync(join(dir, 'words.txt'), 'Approve the repainted parts.\n');
  testClock.set(new Date('2026-11-06T03:30:00Z'));
  diffClassesCommand([dir, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']);
  // Plant: signing the unfixed parent draft without --structure-file refuses CORRECTION_OUTCOME and preserves project.json.
  rejected(dir, 'NUMBERED_WRITER_REMOVED', () => signoffCommand([
    'parts-review', dir, '--by', 'user', '--draft', 'parent',
    '--verbatim-file', join(dir, 'words.txt'),
  ]));
  rejected(dir, 'CORRECTION_OUTCOME', () => seedStoredPartsSignoff(dir, 'parent', {
    by: 'user',
    at: testClock.now(),
    verbatim: readFileSync(join(dir, 'words.txt'), 'utf8'),
    explicitStructure: true,
  }));
  // Signing the resolving draft without --structure-file records draft_id and passes check.
  const record = seedStoredPartsSignoff(dir, 'repainted', {
    by: 'user',
    at: testClock.now(),
    verbatim: readFileSync(join(dir, 'words.txt'), 'utf8'),
    explicitStructure: true,
  });
  expect(record.draft_id).toBe('repainted');
  expect(record.structure).toBeUndefined();
  expect(checkProject(dir).refusals).toEqual([]);
});
