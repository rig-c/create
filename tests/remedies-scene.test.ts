import { afterEach, expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { collectItems } from '../src/check.ts';
import { optionContext, OPTIONS_SPEC, sha256 } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { COMPOSE_VALUE_INVALID, ComposeValueError, composeFail } from '../src/compose-value.ts';
import { requireRecordDirectionTarget } from '../src/record-direction-target.ts';
import { Refusal } from '../src/refusal.ts';
import { reviewActTransport } from '../src/review-act.ts';
import { pngDimensions } from '../src/scene.ts';
import { sceneCommand } from '../src/scene-writers.ts';
import type { JsonObject } from '../src/templates.ts';
import { root, cleanup, expectNoRetiredReview5Control } from './remedies-fixture.ts';

afterEach(cleanup);

test('#1157 scene, compose, and discarded/record-target remedies name current CLI routes and succeed with exit 0', () => {
  const dir = realpathSync(root());
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const now = EXAMPLE_ANCHOR + 180_000;
  const load = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const save = (p: JsonObject): void => writeFileSync(join(dir, 'project.json'), `${JSON.stringify(p, null, 2)}\n`);

  const bgPath = 'inputs/painting.png';
  const fgPath = 'inputs/fg.png';
  const pngBytes = readFileSync(join(dir, bgPath));
  const dims = pngDimensions(pngBytes, bgPath);
  const stageRect = { x: 0, y: 0, width: dims.width, height: dims.height };
  writeFileSync(join(dir, fgPath), Buffer.concat([pngBytes, Buffer.from('\n')]));
  expect(main(['input', 'add', fgPath, dir, '--origin', 'Synthetic foreground'], now)).toBe(0);

  // 1. SCENE_AUTHOR_TYPED -> omit --by and run scene write (exit 0).
  let typedErr: Error | undefined;
  try {
    sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json', '--by', 'owner']);
  } catch (error) {
    typedErr = error as Error;
  }
  expect((typedErr as { code?: string })?.code).toBe('SCENE_AUTHOR_TYPED');
  expect(typedErr?.message).toContain('omit --by and cite the current recorded post_composition choice');
  expectNoRetiredReview5Control(typedErr!.message);
  expect(sceneCommand(['write', dir, '--compose-scene', 'specs/direction/compose-scene.json']).exit).toBe(0);

  // 2. SCENE_CHOICE_MISMATCH -> match cited post_composition choice and run scene write (exit 0).
  const pBefore = load();
  pBefore.stage = 'post-interview';
  save(pBefore);
  const singleSetRel = 'evidence/interview/post-single.json';
  const singleSetBytes = `${JSON.stringify({
    schema: OPTIONS_SPEC, id: 'post-single', question: 'post_composition', stage: 'post-interview',
    drafted_by: 'agent', drafted_at: new Date(now + 1000).toISOString(),
    context: optionContext(load(), 'post-interview', now + 1000, dir),
    assembly: { rule: 'single' },
    asks: [{ id: 'post_composition', prompt: 'Choose scene plates.', options: [
      { id: 'bg-only', kind: 'value', label: 'Background only', effect: 'Use background only.',
        fragment: { scene: { background: { path: bgPath, rect: stageRect } } }, recommended: true, reason: 'Clean.' },
      { id: 'with-fg', kind: 'value', label: 'Background and foreground', effect: 'Include foreground.',
        fragment: { scene: { background: { path: bgPath, rect: stageRect }, foreground: { path: fgPath, rect: stageRect } } }, recommended: false },
      { id: 'other', kind: 'other', label: 'Other', effect: 'Custom.', recommended: false },
      { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent.', recommended: false },
    ] }],
  }, null, 2)}\n`;
  writeFileSync(join(dir, singleSetRel), singleSetBytes);
  const wordsPath = join(dir, 'scene-words.txt');
  writeFileSync(wordsPath, 'Background only first.\n');
  expect(main(['interview-options', 'post_composition', dir, '--file', singleSetRel], now + 1000)).toBe(0);
  expect(main([
    'interview-answer', 'post_composition', dir, '--set', singleSetRel, '--sha256', sha256(Buffer.from(singleSetBytes)),
    '--pick', 'post_composition=bg-only', '--by', 'owner', '--owner-chat', wordsPath,
    '--said-at', new Date(now + 2000).toISOString(), '--relayed-by', 'example-agent',
  ], now + 2000)).toBe(0);
  const ansQuote = String((collectItems(load(), { collection: null }).find(i => i.id === 'post_composition')!.raw as JsonObject).verbatim);
  const citeFile = 'evidence/mismatch-citations.json';
  writeFileSync(join(dir, citeFile), JSON.stringify({
    background: { guide: 'post_composition', asks: ['post_composition'], quote: ansQuote },
    foreground: { guide: 'post_composition', asks: ['post_composition'], quote: ansQuote },
  }));
  let mismatchErr: Error | undefined;
  try {
    sceneCommand(['write', dir, '--background', bgPath, '--foreground', fgPath, '--citations-file', citeFile]);
  } catch (error) {
    mismatchErr = error as Error;
  }
  expect((mismatchErr as { code?: string })?.code).toBe('SCENE_CHOICE_MISMATCH');
  expect(mismatchErr?.message).toContain('rig-create interview-answer post_composition --owner-chat');
  expectNoRetiredReview5Control(mismatchErr!.message);

  // Follow the remedy: match the cited choice (background only) and run scene write -> exit 0.
  writeFileSync(join(dir, 'evidence/matched-citation.json'), JSON.stringify({
    background: { guide: 'post_composition', asks: ['post_composition'], quote: ansQuote },
  }));
  expect(main(['scene', 'write', dir, '--background', bgPath, '--citations-file', 'evidence/matched-citation.json'], now + 3000)).toBe(0);

  // 3. SCENE_INPUT_RECEIPT_MISSING -> input add + interview-options + interview-answer --owner-chat + scene write -> exit 0.
  const legacyPlate = 'inputs/legacy-bg.png';
  const legacyBytes = Buffer.concat([pngBytes, Buffer.from('legacy')]);
  writeFileSync(join(dir, legacyPlate), legacyBytes);
  const pLegacy = load();
  // A relayed pick needs each named input's record time (#1487). The entry predates INPUT_WRITER_SINCE and still lacks
  // the writer's bytes and origin, so it stays a historical record.
  (pLegacy.inputs as JsonObject[]).push({ path: legacyPlate, sha256: sha256(legacyBytes), at: '2026-11-01T00:00:00.000Z' });
  save(pLegacy);
  const legacySetRel = 'evidence/interview/post-legacy.json';
  const legacySetBytes = `${JSON.stringify({
    schema: OPTIONS_SPEC, id: 'post-legacy', question: 'post_composition', stage: 'post-interview',
    drafted_by: 'agent', drafted_at: new Date(now + 4000).toISOString(),
    context: optionContext(load(), 'post-interview', now + 4000, dir),
    assembly: { rule: 'single' },
    asks: [{ id: 'post_composition', prompt: 'Choose legacy bg.', options: [
      { id: 'legacy', kind: 'value', label: 'Legacy plate', effect: 'Use legacy.',
        fragment: { scene: { background: { path: legacyPlate, rect: stageRect } } }, recommended: true, reason: 'Test.' },
      { id: 'std', kind: 'value', label: 'Standard plate', effect: 'Use standard.',
        fragment: { scene: { background: { path: bgPath, rect: stageRect } } }, recommended: false },
      { id: 'other', kind: 'other', label: 'Other', effect: 'Custom.', recommended: false },
      { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent.', recommended: false },
    ] }],
  }, null, 2)}\n`;
  writeFileSync(join(dir, legacySetRel), legacySetBytes);
  expect(main(['interview-options', 'post_composition', dir, '--file', legacySetRel], now + 4000)).toBe(0);
  expect(main([
    'interview-answer', 'post_composition', dir, '--set', legacySetRel, '--sha256', sha256(Buffer.from(legacySetBytes)),
    '--pick', 'post_composition=legacy', '--by', 'owner', '--owner-chat', wordsPath,
    '--said-at', new Date(now + 5000).toISOString(), '--relayed-by', 'example-agent',
  ], now + 5000)).toBe(0);
  const legacyQuote = String((collectItems(load(), { collection: null }).find(i => i.id === 'post_composition')!.raw as JsonObject).verbatim);
  writeFileSync(join(dir, 'evidence/legacy-cite.json'), JSON.stringify({ background: { guide: 'post_composition', asks: ['post_composition'], quote: legacyQuote } }));
  let receiptErr: Error | undefined;
  try {
    sceneCommand(['write', dir, '--background', legacyPlate, '--citations-file', 'evidence/legacy-cite.json']);
  } catch (error) {
    receiptErr = error as Error;
  }
  expect((receiptErr as { code?: string })?.code).toBe('SCENE_INPUT_RECEIPT_MISSING');
  expect(receiptErr?.message).toContain('rig-create input add <path> --origin');
  expect(receiptErr?.message).toContain('rig-create interview-answer post_composition --owner-chat');
  expectNoRetiredReview5Control(receiptErr!.message);

  // Register a fresh plate via input add, relay new choice via interview-answer --owner-chat, and run scene write -> exit 0.
  // The legacy entry stays: the stored relay that named the legacy plate is bound to its record time (#1487).
  const distinctRel = 'inputs/distinct-bg.png';
  writeFileSync(join(dir, distinctRel), Buffer.concat([pngBytes, Buffer.from('distinct')]));
  expect(main(['input', 'add', distinctRel, dir, '--origin', 'Synthetic fresh background'], now + 6000)).toBe(0);
  const freshSetRel = 'evidence/interview/post-fresh.json';
  const freshSetBytes = `${JSON.stringify({
    schema: OPTIONS_SPEC, id: 'post-fresh', question: 'post_composition', stage: 'post-interview',
    drafted_by: 'agent', drafted_at: new Date(now + 7000).toISOString(),
    context: optionContext(load(), 'post-interview', now + 7000, dir),
    assembly: { rule: 'single' },
    asks: [{ id: 'post_composition', prompt: 'Choose fresh bg.', options: [
      { id: 'fresh', kind: 'value', label: 'Fresh plate', effect: 'Use fresh.',
        fragment: { scene: { background: { path: 'inputs/distinct-bg.png', rect: stageRect } } }, recommended: true, reason: 'Receipted.' },
      { id: 'std', kind: 'value', label: 'Standard plate', effect: 'Use standard.',
        fragment: { scene: { background: { path: bgPath, rect: stageRect } } }, recommended: false },
      { id: 'other', kind: 'other', label: 'Other', effect: 'Custom.', recommended: false },
      { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent.', recommended: false },
    ] }],
  }, null, 2)}\n`;
  writeFileSync(join(dir, freshSetRel), freshSetBytes);
  expect(main(['interview-options', 'post_composition', dir, '--file', freshSetRel], now + 7000)).toBe(0);
  expect(main([
    'interview-answer', 'post_composition', dir, '--set', freshSetRel, '--sha256', sha256(Buffer.from(freshSetBytes)),
    '--pick', 'post_composition=fresh', '--by', 'owner', '--owner-chat', wordsPath,
    '--said-at', new Date(now + 8000).toISOString(), '--relayed-by', 'example-agent',
  ], now + 8000)).toBe(0);
  const freshQuote = String((collectItems(load(), { collection: null }).find(i => i.id === 'post_composition')!.raw as JsonObject).verbatim);
  writeFileSync(join(dir, 'evidence/fresh-cite.json'), JSON.stringify({ background: { guide: 'post_composition', asks: ['post_composition'], quote: freshQuote } }));
  expect(main(['scene', 'write', dir, '--background', 'inputs/distinct-bg.png', '--citations-file', 'evidence/fresh-cite.json'], now + 9000)).toBe(0);

  // 4. COMPOSE_VALUE_INVALID, REVIEW_ACT_RECORD_TARGET_INVALID, and REVIEW_ACT_DISCARDED remedies carry no retired Review 5.x control text.
  let composeErr: ComposeValueError | undefined;
  try { composeFail('interview.post.items[post_composition].value.compose', 'invalid canvas'); }
  catch (error) { composeErr = error as ComposeValueError; }
  expect(composeErr?.code).toBe(COMPOSE_VALUE_INVALID);
  expect(composeErr?.message).toContain('rig-create interview-answer post_composition --owner-chat');
  expectNoRetiredReview5Control(composeErr!.message);

  let recordTargetErr: Refusal | undefined;
  try { requireRecordDirectionTarget({ versions: [] }); }
  catch (error) { recordTargetErr = error as Refusal; }
  expect(recordTargetErr?.code).toBe('REVIEW_ACT_RECORD_TARGET_INVALID');
  expect(recordTargetErr?.message).toContain('numbered direction sign-offs are historical');
  expectNoRetiredReview5Control(recordTargetErr!.message);

  const discardDir = root();
  writeFileSync(join(discardDir, 'project.json'), JSON.stringify({
    review_acts: [{ schema: 'rig-create/review-act@1', kind: 'discarded', jobId: 'j1', actId: 'discarded-1', at: '2026-11-20T00:00:00Z', by: 'agent', reason: 'stale' }],
  }));
  let discardErr: Refusal | undefined;
  try { reviewActTransport(discardDir, 'discarded-1'); }
  catch (error) { discardErr = error as Refusal; }
  expect(discardErr?.code).toBe('REVIEW_ACT_DISCARDED');
  expect(discardErr?.message).toContain('submit a fresh comment in Review');
  expectNoRetiredReview5Control(discardErr!.message);
});
