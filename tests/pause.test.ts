import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { checkProject as checkCandidate } from '../src/check.ts';
import { isCurrentProject } from '../src/current.ts';
import { nextProject, type NextReport } from '../src/next.ts';
import { Refusal } from '../src/refusal.ts';
import { selectSignoffTarget } from '../src/signoff-target.ts';
import { CURRENT_PAUSE_SINCE, signoffIdentity } from '../src/stage-progress.ts';
import { PROJECT_STAGE_ORDER, STAGE_VALUES } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { plantLegacyReopen, arr, obj } from './fixtures.ts';
import { cli, clockedCli, ownerChatArgs, run, tempDir } from './helpers.ts';
import { copyWithRunningPins } from './copied-create-pin.ts';
import { advanceCommand, amendCommand, checkProject, pauseCommand, resumeCommand, signoffCommand, testClock } from './clock.ts';

const CHECKPOINTS = join(import.meta.dir, '../templates/example-chain/checkpoints');
const EXAMPLE_CURRENT = join(import.meta.dir, '../templates/example-current');
const read = (dir: string): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
const save = (dir: string, project: JsonObject): void => writeFileSync(join(dir, 'project.json'), JSON.stringify(project, null, 2) + '\n');
function words(dir: string): string { const path = join(dir, 'words.txt'); writeFileSync(path, 'Hold the synthetic project.\n'); return path; }
/** A writer-built prefix of the example chain: check passes with no refusals and no warnings. */
function chain(checkpoint: string): string {
  const dir = join(tempDir(), 'project');
  copyWithRunningPins(join(CHECKPOINTS, checkpoint), dir);
  return dir;
}
let minute = 0;
/** Each writer call runs one minute after the last, so every new record is ordered in time. */
function tick(): void { testClock.set(Date.parse('2026-11-20T00:00:00Z') + 60_000 * minute++); }
function signPaused(dir: string): void { tick(); signoffCommand(['paused', dir, '--by', 'owner', '--verbatim-file', words(dir)]); }
function signStage(dir: string, stage: string): void {
  tick(); signoffCommand([stage, dir, '--by', 'owner', ...ownerChatArgs(words(dir))]);
}
function pause(dir: string): void { tick(); pauseCommand([dir, '--by', 'owner', '--verbatim-file', words(dir)]); }
function resume(dir: string, stage: string): void { tick(); resumeCommand([stage, dir, '--by', 'owner', '--verbatim-file', words(dir)]); }
function clean(dir: string): void {
  const report = checkProject(dir);
  expect(report.refusals.map(f => f.code)).toEqual([]);
  expect(report.warnings.map(f => f.code)).toEqual([]);
}
function refused(dir: string, code: string, action: () => unknown): void {
  const before = readFileSync(join(dir, 'project.json'));
  try { action(); throw new Error(`expected ${code}`); } catch (error) {
    expect(error).toBeInstanceOf(Refusal); expect((error as Refusal).code).toBe(code);
  }
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
}

beforeEach(() => { minute = 0; tick(); });
afterEach(() => testClock.reset());

describe('pause and resume round trip through the writers', () => {
  test.each([['1-parts-verdict', 'parts', 'parts'], ['3-rig-review', 'rig-review', 'rigging'], ['4-direction-post', 'post', 'motion']])('%s: %s -> paused -> back', (checkpoint, stage, cursor) => {
    const dir = chain(checkpoint);
    const before = read(dir);
    expect(before.stage).toBe(stage);
    clean(dir);
    signPaused(dir); clean(dir);
    pause(dir);
    const paused = read(dir);
    expect(paused.stage).toBe('paused');
    expect(arr(paused.pauses).map(raw => [obj(raw).from_stage, obj(raw).stage, obj(raw).by, obj(raw).order])).toEqual([[cursor, 'paused', 'owner', PROJECT_STAGE_ORDER]]);
    expect(obj(obj(arr(paused.pauses)[0]).signoff).stage).toBe('paused');
    clean(dir);
    resume(dir, cursor);
    const resumed = read(dir);
    expect(resumed.stage).toBe(cursor);
    expect(resumed.stage_values).toEqual([...STAGE_VALUES]);
    expect(arr(resumed.pauses).map(raw => [obj(raw).from_stage, obj(raw).stage, obj(raw).order])).toEqual([[cursor, 'paused', PROJECT_STAGE_ORDER], ['paused', cursor, PROJECT_STAGE_ORDER]]);
    // Only the sign-off and the pause history were added; the move history is untouched.
    expect(resumed.advances).toEqual(before.advances);
    const rest = (project: JsonObject): JsonObject => { const copy = structuredClone(project); delete copy.signoffs; delete copy.pauses; return copy; };
    expect(rest(resumed)).toEqual(rest({ ...before, stage: cursor, stage_values: [...STAGE_VALUES] }));
    expect(arr(resumed.signoffs).slice(0, -1)).toEqual(arr(before.signoffs));
    clean(dir);
    expect([...checkProject(dir).refusals, ...checkProject(dir).warnings].map(f => f.code)).not.toContain('STAGE_MOVE_UNLINKED');
  });

  test('a second pause needs a new paused sign-off after the resume', () => {
    const dir = chain('3-rig-review');
    signPaused(dir); pause(dir); resume(dir, 'rigging');
    refused(dir, 'PAUSED_UNSIGNED', () => pause(dir));
    signPaused(dir); pause(dir); clean(dir);
    resume(dir, 'rigging'); clean(dir);
    expect(arr(read(dir).pauses)).toHaveLength(4);
  });

  test.each([['1-parts-verdict', 'parts', 'parts'], ['4-direction-post', 'post', 'motion']])('%s: a signature at a bar stage while paused adds no lag', (checkpoint, stage, cursor) => {
    const dir = chain(checkpoint);
    signPaused(dir); pause(dir); signStage(dir, stage); clean(dir);
    resume(dir, cursor); clean(dir);
  });

  test('paused rig-review still requires a live accepted verdict for closing approval', () => {
    const dir = chain('3-rig-review');
    signPaused(dir); pause(dir);
    refused(dir, 'NUMBERED_WRITER_REMOVED', () => signStage(dir, 'rig-review'));
    refused(dir, 'NUMBERED_WRITER_REMOVED', () => {
      tick(); signoffCommand(['rig-review', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
    });
    refused(dir, 'SIGNOFF_TARGET_STALE', () => selectSignoffTarget(dir, read(dir), 'rig-review'));
    clean(dir);
    resume(dir, 'rigging'); clean(dir);
  });

  test('the CLI process records the round trip at the injected instant', () => {
    const dir = chain('1-parts-verdict');
    const at = (args: string[]): { code: number; stderr: string } => { tick(); return run([process.execPath, ...clockedCli(), ...args], dir, process.env as Record<string, string>); };
    const file = words(dir);
    expect(at(['signoff', 'paused', '--by', 'owner', '--verbatim-file', file]).code).toBe(0);
    const paused = at(['pause', '--by', 'owner', '--verbatim-file', file]);
    expect(paused.code).toBe(0);
    expect(read(dir).stage).toBe('paused');
    expect(obj(arr(read(dir).pauses)[0]).at).toBe(testClock.iso());
    const wrong = at(['resume', 'rigging', '--by', 'owner', '--verbatim-file', file]);
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain('RESUME_STAGE_MISMATCH');
    expect(at(['resume', 'parts', '--by', 'owner', '--verbatim-file', file]).code).toBe(0);
    expect(read(dir).stage).toBe('parts');
    clean(dir);
  });
});

describe('pause and resume refusals leave the bytes unchanged', () => {
  test('resuming to any stage other than the one paused from', () => {
    const dir = chain('3-rig-review');
    signPaused(dir); pause(dir);
    for (const stage of ['rig-review', 'motion', 'post-interview', 'interview', 'accepted', 'paused', 'unknown']) refused(dir, 'RESUME_STAGE_MISMATCH', () => resume(dir, stage));
    resume(dir, 'rigging'); clean(dir);
  });

  test('pausing a paused project, and resuming one that is not paused', () => {
    const dir = chain('1-parts-verdict');
    refused(dir, 'RESUME_NOT_PAUSED', () => resume(dir, 'parts'));
    signPaused(dir); pause(dir);
    signPaused(dir);
    refused(dir, 'PAUSE_ALREADY_PAUSED', () => pause(dir));
  });

  test('pause needs a human paused sign-off, a human mover and a stage in the order before accepted', () => {
    const dir = chain('1-parts-verdict');
    refused(dir, 'PAUSED_UNSIGNED', () => pause(dir));
    signPaused(dir);
    refused(dir, 'SIGNOFF_NOT_HUMAN', () => { tick(); pauseCommand([dir, '--by', 'Agent', '--verbatim-file', words(dir)]); });
    refused(dir, 'PROGRESS_OPTION_INVALID', () => { tick(); pauseCommand([dir, '--verbatim-file', words(dir)]); });
    refused(dir, 'UNKNOWN_OPTION', () => { tick(); pauseCommand([dir, '--by', 'owner', '--to', 'parts']); });
    const done = chain('../');
    signPaused(done);
    refused(done, 'PAUSE_STAGE_INVALID', () => pause(done));
  });

  test('resume refuses an agent mover', () => {
    const dir = chain('1-parts-verdict');
    signPaused(dir); pause(dir);
    refused(dir, 'SIGNOFF_NOT_HUMAN', () => { tick(); resumeCommand(['parts', dir, '--by', 'agent', '--verbatim-file', words(dir)]); });
  });

  test('the resume exit still refuses unrelated history errors while its own advance is pending', () => {
    const dir = chain('0b-plan-pending');
    signPaused(dir);
    const beforePause = testClock.now();
    pause(dir); signStage(dir, 'plan-approved'); clean(dir);
    refused(dir, 'PAUSE_MALFORMED', () => {
      testClock.set(beforePause);
      resumeCommand(['parts', dir, '--by', 'owner', '--verbatim-file', words(dir)]);
    });
    refused(dir, 'RESUME_STAGE_MISMATCH', () => resume(dir, 'plan-approved'));
    refused(dir, 'PROGRESS_OPTION_INVALID', () => { tick(); advanceCommand(['parts', dir]); });
    resume(dir, 'parts');
    // #981: a resumed stage behind its signatures no longer lags.
    expect(checkProject(dir).refusals).toEqual([]);
  });

});

describe('leaving a pause another way', () => {
  test('a project paused by hand resumes, through the writer, at the stage its latest recorded move reached', () => {
    const dir = chain('3-rig-review');
    signPaused(dir);
    const p = read(dir); p.stage = 'paused'; save(dir, p);
    clean(dir);
    refused(dir, 'RESUME_STAGE_MISMATCH', () => resume(dir, 'rig-review'));
    resume(dir, 'rigging'); clean(dir);
    expect(arr(read(dir).pauses).map(raw => [obj(raw).from_stage, obj(raw).stage])).toEqual([['paused', 'rigging']]);
  });

  test('a reopen out of a pause leaves the project unpaused, so resume refuses', () => {
    const dir = chain('3-rig-review');
    signPaused(dir); pause(dir);
    tick(); plantLegacyReopen(dir, 'rigging', { by: 'owner', wordsFile: words(dir) });
    expect(read(dir).stage).toBe('rigging');
    clean(dir);
    refused(dir, 'RESUME_NOT_PAUSED', () => resume(dir, 'rigging'));
  });
});

describe('check reads pauses[]', () => {
  const planted = (mutate: (entries: JsonObject[]) => void): string[] => {
    const dir = chain('3-rig-review');
    signPaused(dir);
    const p = read(dir);
    const signoff = signoffIdentity(obj(arr(p.signoffs).at(-1)));
    const verbatim = readFileSync(words(dir), 'utf8');
    tick();
    const paused = { from_stage: 'rig-review', stage: 'paused', by: 'owner', at: testClock.iso(), verbatim, signoff };
    tick();
    const resumed = { from_stage: 'paused', stage: 'rig-review', by: 'owner', at: testClock.iso(), verbatim };
    const entries = [paused, resumed];
    mutate(entries); p.pauses = entries; save(dir, p);
    return checkProject(dir).refusals.filter(f => f.code === 'PAUSE_MALFORMED').map(f => f.path);
  };
  test('a well-formed history has no finding', () => expect(planted(() => {})).toEqual([]));
  test.each([
    ['an agent mover', (e: JsonObject[]) => { e[1]!.by = 'agent'; }, ['pauses[1]']],
    ['a missing verbatim', (e: JsonObject[]) => { delete e[0]!.verbatim; }, ['pauses[0]']],
    ['an unreadable date', (e: JsonObject[]) => { e[1]!.at = 'later'; }, ['pauses[1]']],
    ['a pause from accepted', (e: JsonObject[]) => { e[0]!.from_stage = 'accepted'; }, ['pauses[0]']],
    ['a move that neither enters nor leaves paused', (e: JsonObject[]) => { e[1]!.from_stage = 'rigging'; }, ['pauses[1]']],
    ['a pause with no paused sign-off', (e: JsonObject[]) => { obj(e[0]!.signoff).at = '2026-11-01T00:00:00Z'; }, ['pauses[0]']],
    ['an entry dated before the one before it', (e: JsonObject[]) => { e[1]!.at = '2026-11-19T00:00:00Z'; }, ['pauses[1]']],
  ])('%s is PAUSE_MALFORMED', (_, mutate, paths) => expect(planted(mutate)).toEqual(paths));
  test('pauses must be a list', () => {
    const dir = chain('1-parts-verdict');
    const p = read(dir); p.pauses = {}; save(dir, p);
    expect(checkProject(dir).refusals.map(f => [f.code, f.path])).toEqual([['PAUSE_MALFORMED', 'pauses']]);
  });
});

function parseShellWords(command: string): string[] {
  const words: string[] = [];
  let word = '', quote = '', started = false;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = '';
      else word += ch;
      started = true;
    } else if (ch === "'" || ch === '"') { quote = ch; started = true; }
    else if (ch === '\\') { word += command[++i]!; started = true; }
    else if (/\s/.test(ch)) { if (started) { words.push(word); word = ''; started = false; } }
    else { word += ch; started = true; }
  }
  expect(quote).toBe('');
  if (started) words.push(word);
  return words;
}

describe('next --json on a paused project', () => {
  test('emits the runnable resume command with no review_act for numbered and current projects', () => {
    const numbered = join(tempDir(), 'numbered paused');
    copyWithRunningPins(join(CHECKPOINTS, '3-rig-review'), numbered);
    expect(isCurrentProject(read(numbered))).toBe(false);
    testClock.set(EXAMPLE_ANCHOR + 5 * 60_000);
    signPaused(numbered);
    pause(numbered);

    const current = join(tempDir(), 'current paused');
    cpSync(EXAMPLE_CURRENT, current, { recursive: true });
    expect(isCurrentProject(read(current))).toBe(true);
    let now = EXAMPLE_ANCHOR + 5 * 60_000;
    mkdirSync(join(current, 'evidence'), { recursive: true });
    writeFileSync(join(current, 'evidence/change.json'), '{"amended":"rig-review"}\n');
    const amendWords = join(current, 'amend-words.txt');
    writeFileSync(amendWords, 'Adjust motion before continuing.\n');
    testClock.set(now += 1000);
    expect(amendCommand([
      'rig-review', current,
      '--kind', 'config-field',
      '--target', 'motion',
      '--change', 'evidence/change.json',
      '--by', 'owner',
      '--owner-chat', amendWords,
      '--said-at', new Date(now - 500).toISOString(),
      '--relayed-by', 'synthetic-operator',
    ]).exit).toBe(0);
    testClock.set(now += 1000);
    expect(advanceCommand(['motion', current]).exit).toBe(0);
    const currentPauseWords = words(current);
    const signoffs = read(current).signoffs;
    const next = nextProject(current, now);
    expect(next.moves.some(move => move.command?.startsWith('rig-create pause '))).toBe(false);
    expect(next.awaits).not.toContain('pauses');
    testClock.set(now += 1000);
    expect(pauseCommand([current, '--by', 'owner', '--verbatim-file', currentPauseWords]).exit).toBe(0);
    const paused = read(current);
    expect(paused.signoffs).toEqual(signoffs!);
    const entry = obj(arr(paused.pauses)[0]);
    expect(entry.signoff).toBeNull();
    entry.at = new Date(Date.parse(CURRENT_PAUSE_SINCE) - 1000).toISOString();
    expect(checkCandidate(current, paused, { now, readOnly: true }).refusals.map(f => f.code)).toContain('PAUSE_MALFORMED');
    entry.at = new Date(now).toISOString();
    delete entry.signoff;
    expect(checkCandidate(current, paused, { now, readOnly: true }).refusals.map(f => f.code)).toContain('PAUSE_MALFORMED');

    for (const [kind, srcDir, resumeTarget] of [
      ['numbered', numbered, 'rigging'],
      ['current', current, 'motion'],
    ] as const) {
      const clone = join(tempDir(), `${kind} clone`);
      cpSync(srcDir, clone, { recursive: true });
      testClock.set(now += 1000);
      const nextOut = cli(['next', clone, '--json'], clone, process.env as Record<string, string>);
      expect(nextOut.stderr).toBe(kind === 'current' ? 'generated example: publications are seeded\n' : '');
      expect(nextOut.code).toBe(0);
      const report = JSON.parse(nextOut.stdout) as NextReport;
      expect(report.stage).toBe('paused');
      expect(report.accepted).toBe(false);
      expect(report.refusals).toEqual([]);
      expect(report.awaits).toContain('project.stage');

      const move = report.moves.find(m => m.field === 'pauses');
      expect(move).toBeDefined();
      expect(move).toMatchObject({
        role: 'human',
        field: 'pauses',
        awaits: 'project.stage',
        command: `rig-create resume ${resumeTarget} --by '<who>' --verbatim-file '<file>' '${clone}'`,
        act: `resume paused project to ${resumeTarget}. For --verbatim-file <file>, save the exact words from the person asking to resume in a UTF-8 file and pass its path (relative to where you run the command, or absolute).`,
      });
      expect('review_act' in move!).toBe(false);
      expect(move!.review_act).toBeUndefined();

      const resumeWords = join(clone, 'resume-words.txt');
      writeFileSync(resumeWords, 'Resume synthetic project.\n');
      const argv = parseShellWords(move!.command!).map(arg =>
        arg === '<who>' ? 'owner' : arg === '<file>' ? resumeWords : arg);
      expect(argv[0]).toBe('rig-create');

      testClock.set(now += 1000);
      const resumed = cli(argv.slice(1), clone, process.env as Record<string, string>);
      expect({ kind, code: resumed.code, stderr: resumed.stderr }).toEqual({ kind, code: 0, stderr: '' });
      expect(read(clone).stage).toBe(resumeTarget);
      const checked = checkCandidate(clone, undefined, { now, readOnly: true });
      expect(checked.refusals).toEqual([]);
      expect(checked.warnings).toEqual([]);
    }
  });
});
