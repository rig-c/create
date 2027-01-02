import { expect } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { treeFiles } from '../src/current.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import type { JsonObject } from '../src/templates.ts';
import { copyWithRunningCreatePin } from './copied-create-pin.ts';
import { arr, obj } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';


const IMPORTED_AT = '2026-11-01T00:00:00.000Z';
const BOUNCE_AT = '2026-11-01T00:05:00.000Z';
export const SAID_AT = new Date(EXAMPLE_ANCHOR + 110_000).toISOString();
export const NOW = EXAMPLE_ANCHOR + 120_000;

export function relayFlags(wordsFile: string, by = 'owner'): string[] {
  return ['--by', by, '--owner-chat', wordsFile, '--said-at', SAID_AT, '--relayed-by', 'synthetic-operator'];
}

/**
 * Build a clean 0-refusal current-path project at `direction-review` with retained numbered
 * verdicts on v7 (rig) and v8 (post) so every open / answered / non-open case is tested cleanly.
 */
export function seedCurrentDirectionProject(
  mutate?: (project: JsonObject, dir: string) => void,
  withGit = true,
): { dir: string; env: Record<string, string>; wordsFile: string } {
  const dir = join(tempDir('feedback-withdraw-'), 'project');
  copyWithRunningCreatePin(join(import.meta.dir, '../templates/example-current'), dir);
  const env = gitEnv({ name: 'Synthetic Operator', email: 'operator@example.test' });
  const recordFile = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(recordFile, 'utf8')) as JsonObject;
  project.stage = 'direction-review';
  project.signoffs = arr(project.signoffs).filter(s => String(obj(s).stage) !== 'direction-review');
  project.advances = arr(project.advances).filter(a => String(obj(a).stage) !== 'accepted');
  delete project.corrections_contract;

  const postOut = 'outputs/v8/compose';
  mkdirSync(join(dir, 'outputs/v8'), { recursive: true });
  cpSync(join(dir, 'outputs/direction'), join(dir, postOut), { recursive: true });
  const postFiles = treeFiles(dir, postOut);
  const preVerdict = (verdict: 'accepted' | 'bounced', by = 'owner', text = 'Note.') => ({
    verdict,
    by,
    at: BOUNCE_AT,
    verbatim: text,
    source: 'synthetic import',
  });
  project.versions = [
    {
      n: 7,
      kind: 'rig',
      pre_interview: true,
      original_n: 7,
      rig_version: null,
      at: IMPORTED_AT,
      built_by: 'agent',
      built_with: { ...PINNED_PACKAGES },
      review_origin: null,
      answers_feedback: [],
      changed: 'Initial imported rig.',
      outputs: [],
      outputs_lost: { note: 'Synthetic imported rig without surviving outputs.', source: 'synthetic import' },
      config_lost: { note: 'Synthetic imported rig without surviving config.', source: 'synthetic import' },
      evidence: [],
      provenance: { config: null, sections: {} },
      original_verdicts: [preVerdict('accepted', 'owner', 'Rig approved.'), preVerdict('bounced', 'owner', 'Adjust shoulder pivot.')],
      verdicts: [
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'rig-review',
          verdict: 'accepted',
          verbatim: 'Rig approved.',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('accepted', 'owner', 'Rig approved.'),
        },
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'rig-review',
          verdict: 'bounced',
          verbatim: 'Adjust shoulder pivot.',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('bounced', 'owner', 'Adjust shoulder pivot.'),
        },
      ],
    },
    {
      n: 8,
      kind: 'post',
      pre_interview: true,
      original_n: 8,
      rig_version: 7,
      at: '2026-11-01T00:02:00.000Z',
      built_by: 'agent',
      built_with: { ...PINNED_PACKAGES },
      review_origin: null,
      answers_feedback: [{ version: 7, verdict: 1 }],
      changed: 'Imported post take.',
      outputs: postFiles,
      config_lost: { note: 'Synthetic imported post without surviving config.', source: 'synthetic import' },
      evidence: [],
      provenance: { config: null, sections: {} },
      original_verdicts: [
        preVerdict('bounced', 'owner', 'Hold the camera frame longer before settling.\n'),
        preVerdict('bounced', 'agent', 'Agent note.'),
      ],
      verdicts: [
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'direction-review',
          verdict: 'bounced',
          verbatim: 'Hold the camera frame longer before settling.\n',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('bounced', 'owner', 'Hold the camera frame longer before settling.\n'),
        },
        {
          by: 'agent',
          at: BOUNCE_AT,
          review: 'direction-review',
          verdict: 'bounced',
          verbatim: 'Agent note.',
          source: 'synthetic import',
          on_items: [],
          as_recorded: preVerdict('bounced', 'agent', 'Agent note.'),
        },
        {
          by: 'owner',
          at: BOUNCE_AT,
          review: 'direction-review',
          verdict: 'provisional',
          verbatim: 'Checking loop.',
          source: 'synthetic review',
          on_items: [],
        },
      ],
    },
  ];
  mutate?.(project, dir);
  writeFileSync(recordFile, `${JSON.stringify(project, null, 2)}\n`);
  mkdirSync(join(dir, 'scratch'), { recursive: true });
  const wordsFile = join(dir, 'scratch/owner-withdraw.txt');
  writeFileSync(wordsFile, 'Ignore the earlier hold request; keep the current direction take as is.\n');
  if (withGit) {
    expect(run(['git', 'init', '-q'], dir, env).code).toBe(0);
    expect(run(['git', 'config', '--local', 'user.name', 'Synthetic Operator'], dir, env).code).toBe(0);
    expect(run(['git', 'config', '--local', 'user.email', 'operator@example.test'], dir, env).code).toBe(0);
    expect(run(['git', 'add', '--', '.'], dir, env).code).toBe(0);
    expect(run(['git', 'commit', '-qm', 'Seed synthetic direction project'], dir, env).code).toBe(0);
  }
  return { dir, env, wordsFile };
}

