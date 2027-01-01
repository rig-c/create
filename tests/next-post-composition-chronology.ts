import { expect } from 'bun:test';
import { cpSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { interviewAnswerCommand, interviewOptionsCommand } from '../src/choice-writers.ts';
import { optionContext } from '../src/choices.ts';
import { sha256 } from '../src/current.ts';
import { inputCommand } from '../src/inputs.ts';
import { planCommand } from '../src/plan-writers.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { recordCommand } from '../src/record.ts';
import { arr, obj } from './fixtures.ts';
import { ownerChatArgs } from './helpers.ts';
import { COMPOSITION_ANSWER, PICK_CHRONOLOGY, compositionItem, iso, motionProject } from './next-post-composition-fixture.ts';

export function registerCompositionChronology(test: typeof import('bun:test').test): void {
  test('#1487 the relayed pick checks the latest direction plan and all named inputs before writing', () => {
    const { dir, now, read } = motionProject();
    renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
    expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
    expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
    expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);

    const propose = (path: string, words: string, at: number) => {
      writeFileSync(join(dir, path), words);
      expect(planCommand(['propose', 'direction', dir, '--file', path, '--by', 'agent'], at).exit).toBe(0);
    };
    propose('plans/direction.md', 'Keep the painted framing.\n', now + 3);

    const path = 'evidence/interview/post_composition.json';
    const set = obj(JSON.parse(readFileSync(join(dir, path), 'utf8')));
    set.drafted_at = iso(now + 4);
    set.context = optionContext(read(), 'post-interview', now + 4, dir);
    const alternative = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.id === 'alternative')!;
    const alternativePath = 'inputs/alternative-background.png';
    const otherPath = 'inputs/other-background.png';
    obj(arr(obj(obj(alternative.fragment).compose).plates)[0]).image = alternativePath;
    const setBytes = JSON.stringify(set);
    const setSha = sha256(setBytes);
    writeFileSync(join(dir, path), setBytes);
    expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4)))
      .toEqual({ path, sha256: setSha });

    const words = join(dir, 'owner.txt');
    writeFileSync(words, 'Keep the proposed framing.\n');
    const recordPath = join(dir, 'project.json');
    const pick = (id: string, saidAt: number, at: number, extra: string[] = []) => interviewAnswerCommand([
      'post_composition', dir, '--set', path, '--sha256', setSha, '--pick', `post_composition=${id}`,
      '--by', 'owner', ...ownerChatArgs(words, iso(saidAt)), ...extra,
    ], at);
    const expectEarlyPick = (detail: string, relay: () => string) => {
      const before = readFileSync(recordPath);
      expect(relay).toThrow(expect.objectContaining({
        code: PICK_CHRONOLOGY, message: expect.stringContaining(detail),
      }));
      expect(readFileSync(recordPath)).toEqual(before);
    };

    cpSync(join(dir, 'inputs/background.png'), join(dir, alternativePath));
    expect(inputCommand(['add', alternativePath, dir, '--origin', 'Synthetic alternative plate'], now + 6).exit).toBe(0);
    expectEarlyPick(alternativePath, () => pick('keep', now + 5, now + 6));

    cpSync(join(dir, 'inputs/background.png'), join(dir, otherPath));
    expect(derivedCommand(['add', dir, '--source', 'inputs/background.png', '--file', otherPath,
      '--operation', 'Prepare the synthetic Other plate'], now + 8).exit).toBe(0);
    const otherFragment = join(dir, 'other.json');
    writeFileSync(otherFragment, JSON.stringify({
      scene: { background: { path: otherPath, rect: { x: -64, y: 0, width: 128, height: 128 } } },
    }));
    writeFileSync(words, 'Use the prepared background instead.\n');
    expectEarlyPick(otherPath, () => pick('other', now + 7, now + 8, [
      '--other', `post_composition=${words}`, '--other-fragment', `post_composition=${otherFragment}`,
    ]));

    propose('plans/revised-direction.md', 'Keep the framing and use the idle loop.\n', now + 10);
    writeFileSync(words, 'Keep the proposed framing.\n');
    expectEarlyPick(iso(now + 10), () => pick('keep', now + 9, now + 11));
    expect(JSON.parse(pick('keep', now + 10, now + 11))).toMatchObject({ said_at: iso(now + 10) });

    propose('plans/later-direction.md', 'Retain the fixed camera.\n', now + 12);
    expect(checkProject(dir, undefined, { now: now + 13, readOnly: true })).toMatchObject({ ok: true, refusals: [], warnings: [] });
  }, 15_000);

  /**
   * A direction-stage project with the post_composition set registered at now + 4, offering `alternative` on a second
   * plate. The set is drafted at now + `drafted`; the direction plan is proposed at now + 3.
   */
  function registeredCompositionSet(drafted = 4) {
    const { dir, now, read } = motionProject();
    renameSync(join(dir, 'outputs/motion'), join(dir, 'outputs/motion.next'));
    expect(recordCommand(['motion', dir, '--from', 'outputs/motion.next'], now + 1).exit).toBe(0);
    expect(stepStatusCommand(['motion', 'done', dir, '--by', 'agent'], now + 2).exit).toBe(0);
    expect(advanceCommand(['direction', dir], now + 2).exit).toBe(0);
    writeFileSync(join(dir, 'plans/direction.md'), 'Keep the painted framing.\n');
    expect(planCommand(['propose', 'direction', dir, '--file', 'plans/direction.md', '--by', 'agent'], now + 3).exit).toBe(0);
    const path = 'evidence/interview/post_composition.json';
    const set = obj(JSON.parse(readFileSync(join(dir, path), 'utf8')));
    set.drafted_at = iso(now + drafted);
    set.context = optionContext(read(), 'post-interview', now + drafted, dir);
    const alternativePath = 'inputs/alternative-background.png';
    const alternative = arr(obj(arr(set.asks)[0]).options).map(obj).find(option => option.id === 'alternative')!;
    obj(arr(obj(obj(alternative.fragment).compose).plates)[0]).image = alternativePath;
    const bytes = JSON.stringify(set);
    writeFileSync(join(dir, path), bytes);
    expect(JSON.parse(interviewOptionsCommand(['post_composition', dir, '--file', path], now + 4))).toEqual({ path, sha256: sha256(bytes) });
    const recordPath = join(dir, 'project.json');
    const words = join(dir, 'owner.txt');
    writeFileSync(words, 'Keep the proposed framing.\n');
    const pick = (saidAt: number, at: number) => interviewAnswerCommand([
      'post_composition', dir, '--set', path, '--sha256', sha256(bytes), '--pick', 'post_composition=keep',
      '--by', 'owner', ...ownerChatArgs(words, iso(saidAt)),
    ], at);
    const addAlternative = (at: number) => {
      cpSync(join(dir, 'inputs/background.png'), join(dir, alternativePath));
      expect(inputCommand(['add', alternativePath, dir, '--origin', 'Synthetic alternative plate'], at).exit).toBe(0);
    };
    /** Store the set as an earlier release did: registered, with no registration time. */
    const unstamp = () => {
      const project = read();
      const item = compositionItem(project);
      expect(item.pending_options_registered_at).toBe(iso(now + 4));
      delete item.pending_options_registered_at;
      writeFileSync(recordPath, JSON.stringify(project));
    };
    const refusedPick = (code: string, detail: string, relay: () => string) => {
      const before = readFileSync(recordPath);
      expect(relay).toThrow(expect.objectContaining({ code, message: expect.stringContaining(detail) }));
      expect(readFileSync(recordPath)).toEqual(before);
    };
    return { dir, now, read, path, bytes, recordPath, pick, addAlternative, unstamp, refusedPick };
  }

  test('#1487 every option registration writer stamps the stored post_composition set', () => {
    // Only interview-options assigns pending_options; the destructuring in current-direction drops the set.
    const writers = readdirSync(join(import.meta.dir, '../src')).filter(name => name.endsWith('.ts')).sort().flatMap(name =>
      readFileSync(join(import.meta.dir, '../src', name), 'utf8').split('\n')
        .filter(line => /(?:\.pending_options\s*=(?!=)|[{,]\s*pending_options\s*:)/.test(line))
        .map(line => `${name}: ${line.trim()}`));
    expect(writers).toEqual([
      'choice-writers.ts: item.record.pending_options = binding;',
      'current-direction.ts: const { pending_options: _, ...rest } = entry;',
    ]);

    const f = registeredCompositionSet();
    const stamp = () => compositionItem(f.read()).pending_options_registered_at;
    const commands: [string, number, () => void][] = [
      ['interview-options registers a new set', f.now + 4, () => undefined],
      ['interview-options re-registers an unchanged set stored without a stamp', f.now + 5, () => {
        f.unstamp();
        expect(stamp()).toBeUndefined();
        expect(JSON.parse(interviewOptionsCommand(['post_composition', f.dir, '--file', f.path], f.now + 5)))
          .toEqual({ path: f.path, sha256: sha256(f.bytes) });
      }],
      ['interview-options replaces the pending set with a redraft', f.now + 6, () => {
        const redraft = obj(JSON.parse(f.bytes));
        redraft.id = 'post-composition-redraft';
        redraft.drafted_at = iso(f.now + 6);
        redraft.context = optionContext(f.read(), 'post-interview', f.now + 6, f.dir);
        const path = 'evidence/interview/post_composition-redraft.json';
        writeFileSync(join(f.dir, path), JSON.stringify(redraft));
        expect(JSON.parse(interviewOptionsCommand(['post_composition', f.dir, '--file', path], f.now + 6)).path).toBe(path);
      }],
    ];
    for (const [command, at, run] of commands) {
      run();
      expect({ command, stamp: stamp() }).toEqual({ command, stamp: iso(at) });
    }
  }, 15_000);

  test('#1487 a set registered by an earlier release takes a relayed pick with a WARN, and its other times still bind', () => {
    // Words after the set was drafted but before the selected plan's time refuse.
    const f = registeredCompositionSet(2);
    f.addAlternative(f.now + 4);
    f.unstamp();
    f.refusedPick(PICK_CHRONOLOGY, `the selected direction plan at ${iso(f.now + 3)}`, () => f.pick(f.now + 2, f.now + 6));

    // Words before a named input's record time refuse.
    const late = registeredCompositionSet();
    late.unstamp();
    late.addAlternative(late.now + 6);
    late.refusedPick(PICK_CHRONOLOGY, 'inputs/alternative-background.png', () => late.pick(late.now + 5, late.now + 7));

    // Honest words after both are written without a registration time, with the stored-record WARN.
    const answer = obj(JSON.parse(f.pick(f.now + 6, f.now + 7)));
    expect(answer.said_at).toBe(iso(f.now + 6));
    expect(obj(answer.choice).registered_at).toBeUndefined();
    const stored = compositionItem(f.read()).guide;
    expect(stored).toEqual(answer);
    const report = checkProject(f.dir, undefined, { now: f.now + 8, readOnly: true });
    expect(report.refusals).toEqual([]);
    const warning = report.warnings.find(finding => finding.code === PICK_CHRONOLOGY);
    expect(warning).toMatchObject({ path: `${COMPOSITION_ANSWER}.choice.registered_at`,
      message: `${COMPOSITION_ANSWER}.choice.registered_at: the option set was registered by an earlier release, which did not record its registration time. The pick stands; no action is needed.` });
  }, 15_000);

  test('#1487 an earlier release set whose bytes changed refuses the pick until it is re-registered with a stamp', () => {
    const f = registeredCompositionSet();
    f.addAlternative(f.now + 4);
    f.unstamp();
    const file = join(f.dir, f.path);
    writeFileSync(file, `${f.bytes} `);
    f.refusedPick('INTERVIEW_OPTIONS_FILE', 'changed after an earlier release registered it', () => f.pick(f.now + 5, f.now + 6));
    writeFileSync(file, f.bytes);
    expect(JSON.parse(interviewOptionsCommand(['post_composition', f.dir, '--file', f.path], f.now + 7)))
      .toEqual({ path: f.path, sha256: sha256(f.bytes) });
    expect(compositionItem(f.read()).pending_options_registered_at).toBe(iso(f.now + 7));
    // The stamp now binds the relay to the registration time.
    f.refusedPick(PICK_CHRONOLOGY, `option registration at ${iso(f.now + 7)}`, () => f.pick(f.now + 6, f.now + 8));
    const answer = obj(JSON.parse(f.pick(f.now + 7, f.now + 8)));
    expect(obj(answer.choice).registered_at).toBe(iso(f.now + 7));
    expect(checkProject(f.dir, undefined, { now: f.now + 9, readOnly: true }).warnings
      .filter(finding => finding.code === PICK_CHRONOLOGY)).toEqual([]);
  }, 15_000);
}
