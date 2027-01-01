import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { objects, validateDirectionCitations } from '../src/direction.ts';
import type { JsonObject } from '../src/templates.ts';
import { directionFixture } from './direction-fixture.ts';
import { setup, refuses, checked } from './direction-retained-fixture.ts';
import { tempDir } from './helpers.ts';

export function checkDelegatedCitation() {
  const f = setup();
  const p = f.load();
  const item = objects(((p.interview as JsonObject).post as JsonObject).items)[0]!;
  item.guide = { delegated: true, by: 'user', at: '2026-11-04T08:00:00Z', verbatim: 'You choose', asks: [{ id: 'camera_depth', state: 'delegated' }] };
  (f.doc.citations as JsonObject).camera = { guide: 'camera_depth', asks: ['camera_depth'], delegated: true };
  refuses('DIRECTION_CITATION', () => validateDirectionCitations(f.dir, p, f.doc, true));
  (item.guide as JsonObject).agent_decision = { by: 'agent', at: '2026-11-04T08:10:00Z', reasoning: 'Fixed frame', value: { camera: 'fixed' } };
  validateDirectionCitations(f.dir, p, f.doc, true);
}

export function skipInapplicablePost() {
  const f = setup();
  const p = f.load();
  for (const item of objects(((p.interview as JsonObject).post as JsonObject).items)) item.guide = { not_applicable: true, because: 'No take requested' };
  f.save(p);
  expect(checked(f.dir)).toEqual([]);
  refuses('DIRECTION_CITATION', () => validateDirectionCitations(f.dir, p, f.doc, true));
}

export function checkInheritedProvenance() {
  const root = tempDir();
  const dir = join(root, 'members/synthetic-member');
  const f = directionFixture(dir);
  const p = f.load();
  const items = objects(((p.interview as JsonObject).post as JsonObject).items);
  const camera = items[0]!;
  const original = camera.guide as JsonObject;
  writeFileSync(join(root, 'collection.json'), JSON.stringify({ schema: 'rig-create/collection@0', name: 'synthetic-collection', interview: { post: { items: [{ id: 'camera_depth', guide: { ...original, verbatim: 'A later request', value: { camera: 'fixed' } }, history: [original] }] } } }));
  camera.guide = { basis: 'inherited', from: { collection: 'synthetic-collection', question: 'camera_depth' } };
  validateDirectionCitations(dir, p, f.doc, false);
}

export function limitCameraException() {
  const f = setup();
  const p = f.load();
  const item = objects(((p.interview as JsonObject).post as JsonObject).items)[0]!;
  item.guide = { not_applicable: true, because: 'No camera move', verbatim: 'Keep the view fixed.' };
  (f.doc.citations as JsonObject).camera = { guide: 'camera_depth', asks: ['camera_depth'], quote: 'Keep the view fixed.' };
  const camera = f.doc.camera as JsonObject;
  camera.keys = [objects(camera.keys)[0]!];
  validateDirectionCitations(f.dir, p, f.doc, true);
  (camera.keys as JsonObject[]).push({ time: 4, box: { x: 0, y: 0, width: 10, height: 10 }, easing: 'hold' });
  refuses('DIRECTION_CITATION', () => validateDirectionCitations(f.dir, p, f.doc, true));
}

export function refuseBorrowedQuote() {
  const f = setup();
  const p = f.load();
  const item = objects(((p.interview as JsonObject).post as JsonObject).items)[0]!;
  item.history = [item.guide as JsonObject];
  item.guide = { delegated: false, by: 'user', at: '2026-11-04T08:00:00Z', verbatim: 'Something else', value: null, asks: [{ id: 'camera_depth', state: 'other-pending' }] };
  refuses('DIRECTION_CITATION', () => validateDirectionCitations(f.dir, p, f.doc, true));
}

export async function checkPerAskDecisions() {
  const { fixture } = await import('./fixtures.ts');
  const { collectItems } = await import('../src/check.ts');
  const { choiceVerbatim, selection } = await import('../src/choices.ts');
  for (const mode of ['other-pending', 'other-complete', 'auto-pending', 'auto-decided']) {
    const dir = fixture(() => {}, 'example-numbered/example-project.json');
    const p = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const item = collectItems(p, { collection: null }).find(i => i.id === 'camera_depth')!;
    const answer = item.raw as JsonObject;
    const choice = answer.choice as JsonObject;
    const setBinding = choice.set as JsonObject;
    const set = JSON.parse(readFileSync(join(dir, String(setBinding.path)), 'utf8')) as JsonObject;
    const option = objects(objects(set.asks)[0]!.options).find(o => o.id === (mode.startsWith('auto') ? 'auto' : 'other'))!;
    const pick: JsonObject = { ask: 'camera_depth', option_id: option.id as string, shown: { label: option.label as string, effect: option.effect as string } };
    if (mode.startsWith('other')) {
      pick.other_text = 'Keep a small fixed frame.';
      if (mode === 'other-complete') pick.other_fragment = { camera: 'fixed', depth: false };
    }
    choice.picks = [pick];
    const selected = selection(set, choice);
    answer.delegated = selected.delegated;
    answer.asks = selected.asks;
    answer.verbatim = choiceVerbatim([pick]);
    if (selected.value === undefined) delete answer.value; else answer.value = selected.value;
    if (mode === 'auto-decided') answer.agent_decision = { by: 'agent', at: answer.at as string, reasoning: 'Choose a fixed synthetic frame', covers: 'camera_depth', value: { camera: 'fixed', depth: false }, fragments: [{ ask: 'camera_depth', fragment: { camera: 'fixed', depth: false } }] };
    else delete answer.agent_decision;
    const base = setup();
    const doc = structuredClone(base.doc);
    (doc.citations as JsonObject).camera = mode.startsWith('auto') ? { guide: 'camera_depth', asks: ['camera_depth'], delegated: true } : { guide: 'camera_depth', asks: ['camera_depth'], quote: answer.verbatim as string };
    (doc.citations as JsonObject).timing = { guide: 'post_timing', asks: ['post_timing'], quote: 'Eight seconds, looping.' };
    if (mode.endsWith('pending')) refuses('DIRECTION_CITATION', () => validateDirectionCitations(dir, p, doc, true));
    else validateDirectionCitations(dir, p, doc, true);
  }
}

export function refuseLateDecision() {
  const f = setup();
  const p = f.load();
  const item = objects(((p.interview as JsonObject).post as JsonObject).items)[0]!;
  (item.guide as JsonObject).at = '2026-11-04T09:10:00Z';
  f.save(p);
  refuses('DIRECTION_CITATION', () => validateDirectionCitations(f.dir, p, f.doc, true));
}
