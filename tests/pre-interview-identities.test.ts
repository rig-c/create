import { describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { collectItems, isCurrentPathProject } from '../src/check.ts';
import { hasNumberedOutputs } from '../src/current.ts';
import { freshProjectRecord } from '../src/init.ts';
import { nextProject } from '../src/next.ts';
import { PRE_INTERVIEW_VERDICTS } from '../src/pre-interview.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { checkProject, testClock } from './clock.ts';
import { arr, codes, fixture, framing, obj, version, type Mutate } from './fixtures.ts';
import { cli, tempDir } from './helpers.ts';
import { env, historical, migrated, original, verdict } from './pre-interview-fixture.ts';

describe('migration identities and lost outputs (#117)', () => {
  test('original_n is copied while invalid n ordering is refused', () => {
    const dir = migrated((p) => {
      version(p, 1).original_n = null;
      version(p, 2).original_n = '5b';
      version(p, 1).n = null;
    });
    expect(codes(checkProject(dir))).toContain('PRE_INTERVIEW_ORDER');
    const p = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    obj(arr(p.versions)[0]).n = 1;
    writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
    expect(checkProject(dir).refusals).toEqual([]);
  });

  test('missing and duplicated source identities are named refusals', () => {
    expect(codes(checkProject(migrated((p) => { delete version(p, 1).original_n; })))).toContain('PRE_INTERVIEW_ORIGINAL_N_MISSING');
    expect(codes(checkProject(migrated((p) => {
      version(p, 1).original_n = '5b';
      version(p, 2).original_n = '5b';
    })))).toContain('PRE_INTERVIEW_ORIGINAL_N_DUPLICATE');
    expect(checkProject(migrated((p) => {
      version(p, 1).original_n = 1;
      version(p, 2).original_n = '1';
    })).refusals).toEqual([]);
    expect(checkProject(migrated((p) => {
      version(p, 1).original_n = null;
      version(p, 2).original_n = null;
    })).refusals).toEqual([]);
  });

  test('a declared loss passes history validation and is printed by handoff', () => {
    const dir = migrated((p) => {
      version(p, 1).outputs = [];
      version(p, 1).outputs_lost = { note: 'The first frozen rig was lost.', source: 'archive log, entry 1' };
    });
    expect(checkProject(dir).refusals).toEqual([]);
    const result = cli(['handoff', dir], dir, env);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('The first frozen rig was lost.');
    expect(result.stdout).toContain('archive log, entry 1');
  });

  test('a lost accepted output never authorizes post work', () => {
    const dir = migrated((p) => {
      version(p, 2).outputs = [];
      version(p, 2).outputs_lost = { note: 'The accepted rig was lost.', source: 'archive log, entry 2' };
    });
    expect(cli(['handoff', dir], dir, env).stderr).toContain('PRE_INTERVIEW_OUTPUTS_LOST');
  });

  test('malformed losses and losses beside surviving outputs are refused', () => {
    const losses: Json[] = [null, {}, { note: ' ', source: 'log' }, { note: 'lost', source: '' }, 'lost'];
    for (const loss of losses) {
      expect(codes(checkProject(migrated((p) => {
        version(p, 1).outputs = [];
        version(p, 1).outputs_lost = loss;
      })))).toContain('PRE_INTERVIEW_OUTPUTS_LOST_MALFORMED');
    }
    expect(codes(checkProject(migrated((p) => {
      version(p, 1).outputs_lost = { note: 'lost', source: 'log' };
    })))).toContain('PRE_INTERVIEW_OUTPUTS_LOST_MALFORMED');
  });

  test('the four ruled legacy strings have their exact mappings', () => {
    for (const [value, mapped] of [
      ['accepted (HQ-provisional, sent to owner)', 'provisional'],
      ['accepted-provisional', 'provisional'],
      ['ok for now, polish wanted', 'accepted'],
      ['close, polish wanted', 'provisional'],
    ]) {
      expect(PRE_INTERVIEW_VERDICTS[value!]).toBe(mapped);
      const dir = migrated((p) => {
        original(p, 1).verdict = value!;
        obj(verdict(p, 1).as_recorded).verdict = value!;
        verdict(p, 1).verdict = mapped!;
        version(p, 1).evidence = structuredClone(version(p, 2).evidence);
      });
      expect(checkProject(dir).refusals).toEqual([]);
    }
  });
});

describe('lost pre-interview configs (#133)', () => {
  const loss = { note: 'The historical build config did not survive.', source: 'archive log, config inventory' };
  const scene: Mutate = (p) => {
    obj(framing(p, 'rig_type').answer).value = 'fullscreen.minimal';
    p.versions = structuredClone(historical.versions);
    for (const v of arr(p.versions)) {
      obj(v).provenance = null;
      delete obj(v).built_with;
    }
  };

  test('unknown producers with no config retain the main refusal', () => {
    const report = checkProject(migrated(scene));
    expect(report.refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING', 'SIGNOFF_ANSWERS_STALE', 'SIGNOFF_ANSWERS_STALE', 'CG_GATES_UNREAD', 'CG_GATES_UNREAD']);
    expect(report.ok).toBe(false);
  });

  test('declared losses replace unread-config refusals while missing post targets remain', () => {
    const baseline = checkProject(migrated(scene));
    const dir = migrated(p => {
      scene(p);
      for (const v of arr(p.versions)) obj(v).config_lost = loss;
    });
    const report = checkProject(dir);
    expect(report.refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING', 'SIGNOFF_ANSWERS_STALE', 'SIGNOFF_ANSWERS_STALE']);
    expect(report.ok).toBe(false);
    expect(report.warnings).toHaveLength(baseline.warnings.length + 2);
    for (const warning of baseline.warnings) expect(report.warnings).toContainEqual(warning);
    expect(report.warnings.filter(f => f.code === 'CG_GATES_CONFIG_LOST').map(f => f.path)).toEqual(['versions[v1].config_lost', 'versions[v2].config_lost']);
    expect(cli(['interview', '--check', '--json', dir], dir, env).code).toBe(1);
  });

  test('loss does not hide unrelated refusals', () => {
    const dir = migrated(p => {
      scene(p);
      version(p, 2).config_lost = loss;
    });
    const report = checkProject(dir);
    expect(report.ok).toBe(false);
    expect(report.refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING', 'SIGNOFF_ANSWERS_STALE', 'SIGNOFF_ANSWERS_STALE', 'CG_GATES_UNREAD']);
    expect(report.warnings.some(f => f.code === 'CG_GATES_CONFIG_LOST')).toBe(true);
    expect(cli(['interview', '--check', '--json', dir], dir, env).code).toBe(1);
  });

  test('a known old producer and config loss each keep their warning', () => {
    const report = checkProject(migrated(p => {
      scene(p);
      for (const v of arr(p.versions)) {
        obj(v).config_lost = loss;
        obj(v).built_with = { '@rig-c/parts': '2.3.0' };
      }
    }));
    expect(report.refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING', 'SIGNOFF_ANSWERS_STALE', 'SIGNOFF_ANSWERS_STALE']);
    expect(report.warnings.filter(f => f.code.startsWith('CG_')).map(f => f.code)).toEqual([
      'CG_GATES_CONFIG_LOST', 'CG_GATES_PREDATE', 'CG_GATES_CONFIG_LOST', 'CG_GATES_PREDATE',
    ]);
  });

  test('bad shapes, surviving configs and create-built declarations are refused', () => {
    const malformed: Json[] = [null, {}, [], 'lost', { note: ' ', source: 'log' }, { note: 'lost', source: '' }, { note: 1, source: 'log' }];
    for (const bad of malformed) {
      expect(codes(checkProject(migrated(p => { version(p, 1).config_lost = bad; })))).toContain('PRE_INTERVIEW_CONFIG_LOST_MALFORMED');
    }
    const configs: JsonObject[] = [{ path: 'missing.json', sha256: 'a'.repeat(64) }, {}];
    for (const config of configs) {
      expect(codes(checkProject(migrated(p => {
        version(p, 1).config_lost = loss;
        version(p, 1).provenance = { config };
      })))).toContain('PRE_INTERVIEW_CONFIG_LOST_MALFORMED');
    }
    expect(codes(checkProject(fixture(p => { version(p, 1).config_lost = loss; })))).toContain('PRE_INTERVIEW_CONFIG_LOST_MALFORMED');
  });

  test('an accepted rig with lost config never authorizes handoff', () => {
    const dir = migrated(p => { version(p, 2).config_lost = loss; });
    const result = cli(['handoff', dir], dir, env);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('PRE_INTERVIEW_CONFIG_LOST');
  });

  test('an earlier lost config leaves a later accepted rig handoff usable', () => {
    const dir = migrated(p => { version(p, 1).config_lost = loss; });
    expect(checkProject(dir).refusals).toEqual([]);
    expect(cli(['handoff', dir], dir, env).code).toBe(0);
  });
});

describe('pre-interview classification (#1075)', () => {
  function partsCheckpoint(mutate: Mutate): { dir: string; project: JsonObject } {
    const dir = join(tempDir(), 'parts-pre-interview');
    cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), dir, { recursive: true });
    for (const [rel, content] of Object.entries(historical.files)) {
      mkdirSync(dirname(join(dir, rel)), { recursive: true });
      writeFileSync(join(dir, rel), content);
    }
    const file = join(dir, 'project.json');
    const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
    mutate(project);
    writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
    return { dir, project };
  }

  test('a project with only pre_interview: true rows is not numbered and gets current-path moves at parts', () => {
    const { dir, project } = partsCheckpoint((p) => {
      delete p.drafts;
      p.versions = structuredClone(historical.versions);
    });
    expect(hasNumberedOutputs(project)).toBe(false);
    expect(checkProject(dir).refusals).toEqual([]);
    const report = nextProject(dir, testClock.now());
    expect(report.refusals).toEqual([]);
    expect(report.awaits).toContain('current.parts');
    expect(report.moves).toContainEqual(expect.objectContaining({
      role: 'producer',
      field: 'current.parts',
      awaits: 'current.parts',
      command: expect.stringContaining('rig-parts assemble '),
    }));
    expect(report.moves.some(move => move.field === 'drafts' || /draft-rig/.test(`${move.command} ${move.act}`))).toBe(false);

    // A fresh interview record with only pre-interview history also classifies on the current path.
    const freshWithHistory = freshProjectRecord('synthetic-migrated', testClock.now());
    freshWithHistory.versions = structuredClone(historical.versions);
    expect(isCurrentPathProject(freshWithHistory, collectItems(freshWithHistory, { collection: null }))).toBe(true);

    // Pre-interview output integrity still runs when the project is not classified numbered.
    writeFileSync(join(dir, 'outputs/v1/rig.json'), 'tampered\n');
    expect(codes(checkProject(dir))).toContain('PRE_INTERVIEW_OUTPUT_CHANGED');
  });

  test('a project with a pre-interview row plus a real numbered row, draft or scene stays numbered', () => {
    const withRealVersionDir = migrated((p) => {
      p.stage = 'direction-review';
      version(p, 4).verdicts = [];
      p.signoffs = arr(p.signoffs).filter(s => obj(s).stage !== 'direction-review');
      p.advances = arr(p.advances).filter(a => obj(a).stage !== 'accepted');
    });
    const withRealVersion = JSON.parse(readFileSync(join(withRealVersionDir, 'project.json'), 'utf8')) as JsonObject;
    expect(withRealVersion.drafts).toBeUndefined();
    expect(withRealVersion.scenes).toBeUndefined();
    expect(hasNumberedOutputs(withRealVersion)).toBe(true);
    expect(isCurrentPathProject(withRealVersion, collectItems(withRealVersion, { collection: null }))).toBe(false);
    expect(checkProject(withRealVersionDir).refusals).toEqual([]);
    const nextWithVersion = nextProject(withRealVersionDir, testClock.now());
    expect(nextWithVersion.refusals).toEqual([]);
    expect(nextWithVersion.awaits).toContain('versions');
    expect(nextWithVersion.moves).toContainEqual(expect.objectContaining({
      field: 'versions', command: null, act: expect.stringContaining('Numbered scenes and posts are read-only.'),
    }));
    expect(nextWithVersion.moves.some(move => move.field.startsWith('current.'))).toBe(false);
    expect(nextWithVersion.moves.some(move => move.field === 'stage' && move.command?.includes('advance accepted'))).toBe(false);

    const withDraft = partsCheckpoint((p) => {
      p.versions = structuredClone(historical.versions);
    });
    expect(hasNumberedOutputs(withDraft.project)).toBe(true);
    expect(checkProject(withDraft.dir).refusals).toEqual([]);
    const nextWithDraft = nextProject(withDraft.dir, testClock.now());
    expect(nextWithDraft.moves.some(move => move.field === 'drafts[chain]')).toBe(true);
    expect(nextWithDraft.moves.some(move => move.field === 'current.parts')).toBe(false);

    expect(hasNumberedOutputs({
      versions: structuredClone(historical.versions),
      scenes: [{ n: 1 }],
    })).toBe(true);
  });
});
