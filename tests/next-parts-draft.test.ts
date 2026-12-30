import { afterEach, expect, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { type ActV3 } from '@rig-c/review/job-host';
import { partsStructureSnapshot, pendingJobActs } from '../src/job-acts.ts';
import { nextProject } from '../src/next.ts';
import { testClock } from './clock.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { recordPartsReceipt } from './parts-receipt-fixture.ts';
import { latestPartsVerdictStatus } from '../src/parts-verdict-record.ts';
import type { JsonObject } from '../src/templates.ts';
import { CHAIN_DIR, CHECKPOINTS_DIR, CHAIN_NOW, historicalAdvance, runMainCapture, printedArgs, expectRetiredVerdict } from './next-test-helpers.ts';

afterEach(() => testClock.reset());

test('#557 fresh parts prepares check, structure and diff before advance and the single human verdict', () => {
  const dir = join(tempDir(), 'parts-report');
  cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
  rmSync(join(dir, 'evidence/parts-check.json'));
  const expected = ['rig-parts check-parts', 'rig-create structure-snapshot', 'rig-parts diff-components',
    'rig-create diff-classes', 'rig-create advance rigging'];
  const require = createRequire(import.meta.url);
  const bin = join(require.resolve('@rig-c/parts/package.json'), '..', 'cli.ts');
  for (const prefix of expected) {
    const report = nextProject(dir, CHAIN_NOW);
    expect(report.refusals).toEqual([]);
    expect(report.moves.some(move => move.review_act?.kind === 'parts-verdict')).toBe(false);
    expect(report.moves.some(move => move.review_act?.kind === 'signoff')).toBe(false);
    const move = report.moves.find(move => move.command !== null)!;
    expect(move.command).toStartWith(prefix);
    if (prefix.startsWith('rig-parts ')) {
      expect(move.role).toBe('producer');
      const run = Bun.spawnSync([process.execPath, bin, ...printedArgs(move.command!).slice(1)], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
      expect({ exit: run.exitCode, stderr: run.stderr.toString() }).toEqual({ exit: 0, stderr: '' });
    } else {
      expect(move.role).toBe('agent');
      if (prefix === 'rig-create advance rigging') {
        const legacy = join(tempDir(), 'parts-report-legacy');
        cpSync(dir, legacy, { recursive: true });
        historicalAdvance(legacy, 'parts-review', CHAIN_NOW);
        expectRetiredVerdict(nextProject(legacy, CHAIN_NOW), 'review_acts[kind=parts-verdict,draft_id=chain]');
      }
      expect(runMainCapture(printedArgs(move.command!).slice(1), CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
    }
  }
  const ready = nextProject(dir, CHAIN_NOW);
  expect(ready).toMatchObject({ stage: 'rigging', effective_stage: 'rigging' });
  expect(ready.awaits).toContain('interview.step_plans[step=rigging]');
  expect(ready.awaits).not.toContain('review_acts[kind=parts-verdict,draft_id=chain]');
  expect(ready.moves.some(move => move.review_act?.kind === 'signoff')).toBe(false);
  expect(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).stage).toBe('rigging');
});

test.each(['generic', 'per-draft'])('#490 legacy approved %s snapshot for another draft is retained and next selects a fresh path', slot => {
  const dir = join(tempDir(), 'snapshot-selection');
  cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
  recordPartsReceipt(dir, 'chain', CHAIN_NOW);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const path = slot === 'generic' ? 'evidence/structure.json' : 'evidence/structure-chain.json';
  const wrong = JSON.stringify({ schema: 'rig-create/structure-decisions@0', draft_id: 'other-draft', config: obj(arr(project.drafts)[0]).config, entries: [] });
  writeFileSync(join(dir, path), wrong);
  const before = readFileSync(join(dir, 'project.json'));
  const selected = partsStructureSnapshot(dir, project, 'chain');
  expect(selected).toEqual({ path: slot === 'generic' ? 'evidence/structure-chain.json' : 'evidence/structure-chain-1.json', valid: false });
  const next = nextProject(dir, CHAIN_NOW);
  const snapshot = next.moves.find(move => move.command?.startsWith('rig-create structure-snapshot'))!;
  const act = { jobId: 'synthetic', actId: 'parts-sign', kind: 'signoff', at: new Date(CHAIN_NOW).toISOString(),
    source: { selector: { kind: 'draft', id: 'chain' } }, value: { stage: 'parts-review' } } as unknown as ActV3;
  const row = pendingJobActs(project, [act], dir)[0]!;
  expect(snapshot.command).toContain('--draft chain');
  expect(row).toMatchObject({ actId: 'parts-sign', args: null, command: null, unavailable: { code: 'NUMBERED_ACT_RETIRED' } });
  expectRetiredVerdict(next, 'signoffs[stage=parts-review]');
  expect(snapshot.awaits).toBe(selected.path);
  expect(runMainCapture(printedArgs(snapshot.command!).slice(1), CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  expect(partsStructureSnapshot(dir, project, 'chain')).toEqual({ ...selected, valid: true });
  expect(readFileSync(join(dir, path), 'utf8')).toBe(wrong);
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});

function bouncedPartsFixture(): string {
  const dir = join(tempDir(), 'parts-retouch-loop');
  cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
  cpSync(join(CHAIN_DIR, 'evidence/diff-components.json'), join(dir, 'evidence/diff-components.json'));
  expect(runMainCapture(['structure-snapshot', dir, '--draft', 'chain', '--out', 'evidence/structure-chain.json'], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  expect(runMainCapture(['diff-classes', dir, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], CHAIN_NOW)).toMatchObject({ code: 0, stderr: '' });
  historicalAdvance(dir, 'parts-review', CHAIN_NOW);
  recordPartsReceipt(dir, 'chain', CHAIN_NOW, 'changes-requested');
  return dir;
}

test('#557 bounced parts verdict preserves the rejected draft and its feedback without authoring a new draft', () => {
  const dir = bouncedPartsFixture();
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const project = JSON.parse(before.toString()) as JsonObject;
  expect(latestPartsVerdictStatus(project, 'chain')).toBe('changes-requested');
  const next = nextProject(dir, CHAIN_NOW);
  expect(next.refusals).toEqual([]);
  expect(next.stage).toBe('parts');
  expect(next.effective_stage).toBe('parts');
  expect(next.moves).toEqual([expect.objectContaining({
    role: 'agent', field: 'drafts[chain]', awaits: 'drafts[chain]', command: null,
    act: expect.stringContaining('preserve the draft and its evidence'),
  })]);
  expect(readFileSync(file)).toEqual(before);
});

test('#1030 a current parts-review project keeps rejected draft feedback without offering a replacement draft', () => {
  const dir = bouncedPartsFixture();
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  writeFileSync(file, JSON.stringify({ ...project, current: {} }));
  const next = nextProject(dir, CHAIN_NOW);
  expect(next.refusals).toEqual([]);
  expect(next.effective_stage).toBe('parts');
  expect(next.moves).toContainEqual(expect.objectContaining({ field: 'drafts[chain]', command: null,
    act: expect.stringContaining("Read the owner's comments in Review") }));
  expect(next.moves).toContainEqual(expect.objectContaining({ command: expect.stringContaining('rig-create record parts ') }));
  expect(next.moves.some(move => /draft-rig|chain-retouch-|rig-create advance /.test(move.command ?? move.act))).toBe(false);
});

test('#557 a retained replacement draft discovers fresh evidence and reports the retired verdict gate', () => {
  const dir = bouncedPartsFixture();
  const retained = ['evidence/parts-check.json', 'evidence/diff-components.json', 'evidence/structure-chain.json'];
  const bytes = retained.map(path => readFileSync(join(dir, path)));
  const id = 'chain-retouch-1';
  cpSync(join(dir, 'derived/drafts/chain'), join(dir, `derived/drafts/${id}`), { recursive: true });
  const registration = [id, dir, '--config', `derived/drafts/${id}/config.json`, '--from', `derived/drafts/${id}/out`, '--parts', `derived/drafts/${id}/input`];
  expect(seedRetainedDraft(registration, CHAIN_NOW + 1000).exit).toBe(0);
  const current = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  expect(current.stage).toBe('parts-review');
  expect(latestPartsVerdictStatus(current, id)).toBeUndefined();
  const initial = nextProject(dir, CHAIN_NOW + 1000);
  expect(initial.refusals).toEqual([]);
  expect(initial.moves[0]!.command).toStartWith('rig-parts check-parts');
  expect(initial.moves[0]!.command).toContain(`evidence/parts-${id}`);
  expect(initial.moves.some(move => move.role === 'human')).toBe(false);
  const load = createRequire(import.meta.url);
  const bin = join(load.resolve('@rig-c/parts/package.json'), '..', 'cli.ts');
  for (const prefix of ['rig-parts check-parts', 'rig-create structure-snapshot', 'rig-parts diff-components', 'rig-create diff-classes']) {
    const next = nextProject(dir, CHAIN_NOW + 1000);
    expect(next.refusals).toEqual([]);
    expect(next.moves.some(move => move.role === 'human')).toBe(false);
    const move = next.moves.find(move => move.command !== null)!;
    expect(move.command).toStartWith(prefix);
    const args = printedArgs(move.command!);
    if (args[0] === 'rig-parts') {
      const run = Bun.spawnSync([process.execPath, bin, ...args.slice(1)], { cwd: dir, stdout: 'pipe', stderr: 'pipe' });
      expect({ command: move.command, exit: run.exitCode, stderr: run.stderr.toString() }).toMatchObject({ exit: 0, stderr: '' });
    } else expect(runMainCapture(args.slice(1), CHAIN_NOW + 1000)).toMatchObject({ code: 0, stderr: '' });
  }
  const ready = nextProject(dir, CHAIN_NOW + 1000);
  expect(ready.refusals).toEqual([]);
  expect(ready.stage).toBe('parts');
  expectRetiredVerdict(ready, `review_acts[kind=parts-verdict,draft_id=${id}]`);
  expect(ready.moves.some(move => move.command?.includes('advance ') || move.command?.includes('reopen '))).toBe(false);
  for (const [index, path] of retained.entries()) expect(readFileSync(join(dir, path))).toEqual(bytes[index]);
  expect(JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')).stage).toBe('parts-review');
});

test('#557 initial parts-review with many historical drafts reuses global evidence when the current parts root matches stage entry', () => {
  const dir = join(tempDir(), 'initial-parts-many-drafts');
  cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
  cpSync(join(CHAIN_DIR, 'evidence/diff-components.json'), join(dir, 'evidence/diff-components.json'));
  const file = join(dir, 'project.json');
  const ids = ['historical-one', 'historical-two', 'initial-current'];
  for (const [index, id] of ids.entries()) {
    cpSync(join(dir, 'derived/drafts/chain'), join(dir, `derived/drafts/${id}`), { recursive: true });
    expect(seedRetainedDraft([id, dir, '--config', `derived/drafts/${id}/config.json`,
      '--from', `derived/drafts/${id}/out`, '--parts', `derived/drafts/${id}/input`], CHAIN_NOW + index * 1000).exit).toBe(0);
  }
  const id = ids.at(-1)!;
  const beforeAdvance = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  expect(beforeAdvance.stage).toBe('parts');
  expect(arr(beforeAdvance.drafts)).toHaveLength(4);
  expect(arr(beforeAdvance.review_acts ?? [])).toEqual([]);
  expect(arr(beforeAdvance.advances).map(obj).filter(move => move.from_stage === 'parts' && move.stage === 'parts-review')).toEqual([]);
  expect(runMainCapture(['structure-snapshot', dir, '--draft', id, '--out', `evidence/structure-${id}.json`], CHAIN_NOW + 4000)).toMatchObject({ code: 0, stderr: '' });
  expect(runMainCapture(['diff-classes', dir, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'], CHAIN_NOW + 4000)).toMatchObject({ code: 0, stderr: '' });
  historicalAdvance(dir, 'parts-review', CHAIN_NOW + 4000, `derived/drafts/${id}/input`);
  const before = readFileSync(file);
  const project = JSON.parse(before.toString()) as JsonObject;
  const arrival = arr(project.advances).map(obj).filter(move => move.from_stage === 'parts' && move.stage === 'parts-review').at(-1)!;
  expect(obj(arr(project.drafts).at(-1)).parts).toMatchObject({ path: obj(arrival.parts_check).parts });
  expect(obj(arrival.parts_check).path).toBe('evidence/parts-check.json');
  expect(obj(obj(project.diff_map).report).path).toBe('evidence/diff-components.json');
  const paths = ['evidence/parts-check.json', 'evidence/diff-components.json', `evidence/structure-${id}.json`];
  const retained = paths.map(path => readFileSync(join(dir, path)));
  const next = nextProject(dir, CHAIN_NOW + 5000);
  expect(next.refusals).toEqual([]);
  expect(next.stage).toBe('parts');
  expect(next.effective_stage).toBe('parts');
  const verdictAwait = `review_acts[kind=parts-verdict,draft_id=${id}]`;
  expect(next.awaits).toContain(verdictAwait);
  expect(next.moves).toContainEqual(expect.objectContaining({
    role: 'human', awaits: verdictAwait, command: null, act: expect.stringContaining('NUMBERED_ACT_RETIRED'),
  }));
  expect(next.moves.some(move => move.role === 'producer')).toBe(false);
  expect(next.moves.some(move => move.command?.startsWith('rig-create structure-snapshot') || move.command?.startsWith('rig-create diff-classes'))).toBe(false);
  expect(next.awaits.some(path => path.includes(`evidence/parts-${id}`))).toBe(false);
  expect(next.moves.some(move => move.command?.includes(`evidence/parts-${id}`))).toBe(false);
  expect(existsSync(join(dir, `evidence/parts-${id}`))).toBe(false);
  expect(readFileSync(file)).toEqual(before);
  for (const [index, path] of paths.entries()) expect(readFileSync(join(dir, path))).toEqual(retained[index]);
});
