import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, collectItems } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { COMPOSITION_ANSWER, PICK_CHRONOLOGY, compositionItem, iso } from './next-post-composition-fixture.ts';

export function registerRetainedComposition(test: typeof import('bun:test').test): void {
  test('#1305 a retained three-answer current project checks and stays accepted', () => {
    const dir = join(tempDir(), 'project');
    copyLegacyCurrentExample(dir);
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const now = Date.parse(String(obj(arr(project.advances).at(-1)).at)) + 1000;
    expect(collectItems(project, { collection: null }).filter(item => item.kind === 'post' && item.state.state === 'user')
      .map(item => item.id)).toEqual(['camera_depth', 'post_timing', 'post_composition']);
    expect(checkProject(dir, undefined, { now, readOnly: true })).toMatchObject({
      ok: true, stage: 'accepted', refusals: [],
      warnings: [
        { code: 'AGENT_GUIDE_STALE', path: 'AGENTS.md' },
        { code: 'QUESTION_SET_STALE', path: 'interview.question_set' },
        { code: 'PLANNED_SEETHROUGH_LAYERS_MISSING', path: 'plan.steps[seethrough]' },
        { code: 'PLANNED_RIG_PHYSICS_UNDECLARED', path: 'plan.steps[constraints].physics_required' },
        { code: 'ADVANCE_ACCEPTED_DIRECTION_UNPUBLISHED', path: 'current.direction' },
        { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.choice.registered_at` },
        { code: 'DIRECTION_MOTION_SEAMS_MISSING', path: 'current.direction.motion_seams' },
      ],
    });
    expect(nextProject(dir, now)).toMatchObject({
      accepted: true, awaits: [], moves: [{ field: 'current.rig' }], refusals: [],
    });
  });

  test('#1514 keys retained chronology findings on registration evidence', () => {
    const dir = join(tempDir(), 'project');
    copyLegacyCurrentExample(dir);
    const project = obj(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')));
    const original = obj(compositionItem(project).guide);
    const set = obj(JSON.parse(readFileSync(join(dir, String(obj(obj(original.choice).set).path)), 'utf8')));
    const cutoff = Date.parse('2026-12-04T12:00:00Z');
    const finding = { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.said_at` };
    const stampFinding = { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.choice.registered_at` };
    const historyStampFinding = { code: PICK_CHRONOLOGY, path: `${COMPOSITION_ANSWER}.history[0].choice.registered_at` };
    const chronologyWarnings = ({ warnings }: ReturnType<typeof checkProject>) => warnings
      .filter(({ code }) => code === PICK_CHRONOLOGY)
      .map(({ code, path }) => ({ code, path }));

    const replay = (at: number, registration?: string, earlyWords = true) => {
      const candidate = structuredClone(project);
      const item = compositionItem(candidate);
      // Keep the original pick available at the time of the recorded direction output.
      item.history = [original];
      const answer = obj(item.guide);
      answer.at = iso(at);
      expect(obj(answer.choice)).not.toHaveProperty('registered_at');
      if (registration !== undefined) {
        obj(answer.choice).registered_at = registration;
        answer.owner_words = answer.verbatim!;
      }
      if (earlyWords) {
        answer.said_at = set.drafted_at!;
        const background = arr(candidate.inputs).map(obj).find(input => input.path === 'inputs/background.png')!;
        background.at = iso(Date.parse(String(set.drafted_at)) + 1);
      }
      return checkProject(dir, candidate, { now: cutoff + 1, readOnly: true });
    };

    const unstampedLegacy = replay(cutoff - 1, undefined, false);
    expect(unstampedLegacy).toMatchObject({ ok: true, refusals: [] });
    expect(chronologyWarnings(unstampedLegacy)).toEqual([historyStampFinding, stampFinding]);

    const legacy = replay(cutoff - 1);
    expect(legacy).toMatchObject({ ok: true, refusals: [] });
    expect(chronologyWarnings(legacy)).toEqual([historyStampFinding, finding]);
    const current = replay(cutoff);
    expect(current).toMatchObject({ ok: true, refusals: [] });
    expect(chronologyWarnings(current)).toEqual([historyStampFinding, finding]);

    // Relays on an earlier writer's set warn even after the former cutoff.
    for (const at of [cutoff, cutoff + 60_000]) {
      const earlierWriter = replay(at, undefined, false);
      expect(earlierWriter).toMatchObject({ ok: true, refusals: [] });
      expect(chronologyWarnings(earlierWriter)).toEqual([historyStampFinding, stampFinding]);
    }
    const stampedInvalid = replay(cutoff - 1, 'invalid', false);
    expect(stampedInvalid.ok).toBe(false);
    expect(stampedInvalid.refusals.filter(({ code }) => code === PICK_CHRONOLOGY))
      .toEqual([expect.objectContaining(stampFinding)]);
    expect(chronologyWarnings(stampedInvalid)).toEqual([historyStampFinding]);
  });
}
