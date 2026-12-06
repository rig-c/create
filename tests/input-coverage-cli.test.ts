import { expect, spyOn, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { generateExampleCurrentLive } from '../scripts/generate-example-current.ts';
import { checkProject, type CheckReport } from '../src/check.ts';
import { main } from '../src/cli.ts';
import type { NextReport } from '../src/next.ts';
import { gitEnv, run as runProcess, tempDir } from './helpers.ts';

function run(...args: string[]): { exit: number; stdout: string; stderr: string } {
  let stdout = '';
  let stderr = '';
  const out = spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
  const err = spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true; });
  try {
    const exit = main(args, EXAMPLE_NOW);
    return { exit, stdout, stderr };
  } finally {
    err.mockRestore();
    out.mockRestore();
  }
}

function copyExample(name: 'example-current' | 'example-chain'): string {
  const dir = tempDir('create-input-coverage-');
  cpSync(join(import.meta.dir, '../templates', name), dir, { recursive: true });
  return dir;
}

test('an accepted clone recovers its signed record by restoring the original bound files', () => {
  const source = copyExample('example-current');
  const clone = join(tempDir(), 'clone');
  const env = gitEnv({ name: 'Test User', email: 'test@example.com' });
  for (const args of [
    ['init', '-q'],
    ['add', '--', '.', ':(exclude)outputs'],
    ['commit', '-qm', 'Project without outputs'],
    ['clone', '-q', source, clone],
  ]) {
    const result = runProcess(['git', ...args], source, env);
    expect(result.code, result.stderr).toBe(0);
  }

  const checked = run('interview', '--check', clone);
  expect(checked.exit).toBe(1);
  const next = run('next', clone, '--json');
  expect(next.exit).toBe(0);
  const report = JSON.parse(next.stdout) as NextReport;
  expect(report.accepted).toBe(false);
  expect(report.refusals.map(finding => finding.code).sort()).toEqual([
    'CURRENT_RIG_FILES_CHANGED', 'DIRECTION_LOOP_SEAM_INVALID', 'DIRECTION_OUTPUT_INTEGRITY',
    'INTERVIEW_OPTIONS_STALE', 'MOTION_LOOP_SEAM_INVALID',
    'PLANNED_MOTION_RENDER_MISSING',
    'SIGNOFF_TARGET_STALE', 'SIGNOFF_TARGET_STALE', 'SIGNOFF_TARGET_STALE',
  ]);
  expect(report.refusals).toContainEqual(expect.objectContaining({
    code: 'PLANNED_MOTION_RENDER_MISSING', field: 'plan.steps[motion]',
    fix: expect.stringContaining('rig-create record motion --from <render-out>'),
  }));
  expect(report.warnings?.map(finding => finding.code)).toEqual(Array<string>(4).fill('OUTPUT_STALE'));
  for (const finding of report.refusals) {
    expect(finding.fix).toContain('Copy the original outputs/ and any missing bound inputs');
    expect(checked.stdout).toContain(finding.fix);
  }
  expect(report.refusals.find(finding => finding.field === 'signoffs[0].target')?.fix)
    .toContain('rig-create record parts');

  cpSync(join(source, 'outputs'), join(clone, 'outputs'), { recursive: true });
  cpSync(join(source, 'derived/layers'), join(clone, 'derived/layers'), { recursive: true });
  const restored = run('interview', '--check', clone);
  expect(restored.exit).toBe(0);
  expect(restored.stdout).toContain('clean: 0 warnings; the record is complete for stage accepted');
  expect(readFileSync(join(clone, 'project.json'))).toEqual(readFileSync(join(source, 'project.json')));
});

test('clean current next and handoff keep their output shapes', () => {
  const dir = copyExample('example-current');
  const notice = 'generated example: publications are seeded\n';
  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked).toMatchObject({ ok: true, refusals: [], warnings: [] });

  const json = run('next', dir, '--json');
  expect(json).toMatchObject({ exit: 0, stderr: notice });
  const next = JSON.parse(json.stdout) as NextReport;
  expect(next).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: true, refusals: [], awaits: [],
    post_option_context: { kind: 'current-rig' } });
  const act = 'Cycle complete. Use this read-only handoff at any time to list the accepted rig files and their SHA-256 hashes.';
  expect(next.moves).toEqual([
    { role: 'agent', field: 'current.rig', awaits: 'current.rig', command: `rig-create handoff ${dir} --json`, act },
  ]);
  expect(next).not.toHaveProperty('warnings');
  expect(run('next', dir)).toEqual({ exit: 0, stderr: notice, stdout: [
    'next: example-current — stage: accepted',
    'moves (1):',
    `  [agent] (current.rig -> current.rig) rig-create handoff ${dir} --json`,
    `    ${act}`,
    '',
  ].join('\n') });

  const { current: { rig }, advances } = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as {
    current: { rig: { at: string; files: { path: string; sha256: string }[] } };
    advances: { unmeasured?: unknown }[];
  };
  const files = rig.files.map(({ path, sha256 }) => ({ path, sha256 }));
  const result = run('handoff', dir, '--json');
  expect(result).toMatchObject({ exit: 0, stderr: notice });
  const { measured, ...handoff } = JSON.parse(result.stdout);
  expect(handoff).toEqual({ ok: true, project_dir: dir, record: 'current.rig', at: rig.at, files, unmeasured: advances.at(-1)!.unmeasured });
  expect(measured).toContainEqual({
    name: 'BREATH_VISIBLE', status: 'PASS', report: 'outputs/rig/check/check.json',
    report_sha256: files.find(file => file.path === 'outputs/rig/check/check.json')!.sha256, field: 'bar_outcomes.BREATH_VISIBLE',
  });
  expect(measured).toContainEqual(expect.objectContaining({
    name: 'BREATH_VISIBLE', status: 'PASS', report: 'outputs/direction/check/check.json', field: 'characters.actor.bar_outcomes.BREATH_VISIBLE',
  }));
  const text = run('handoff', dir);
  expect(text).toMatchObject({ exit: 0, stderr: notice });
  expect(text.stdout).toContain('BREATH_VISIBLE: PASS (outputs/rig/check/check.json#bar_outcomes.BREATH_VISIBLE)');
  expect(text.stdout).toContain('BLINK_NO_HOLE: SKIP');
  expect(text.stdout).toContain('PARTS_PLATE_GHOST: HOLE');

  appendFileSync(join(dir, 'outputs/direction/check/check.json'), '\n');
  const driftedCheck = run('interview', '--check', dir, '--json');
  expect(driftedCheck.exit).toBe(1);
  const { refusals } = JSON.parse(driftedCheck.stdout) as CheckReport;
  expect(refusals).toEqual([
    expect.objectContaining({ code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[2].target' }),
    expect.objectContaining({ code: 'DIRECTION_OUTPUT_INTEGRITY', path: 'current.direction.report' }),
    expect.objectContaining({ code: 'DIRECTION_LOOP_SEAM_INVALID', path: 'outputs/direction/check/check.json' }),
    expect.objectContaining({ code: 'DIRECTION_MOTION_SEAMS_BINDING', path: 'outputs/direction/check/check.json' }),
  ]);

  const driftedJson = run('handoff', dir, '--json');
  expect(driftedJson.exit).toBe(driftedCheck.exit);
  expect(JSON.parse(driftedJson.stdout)).toMatchObject({ ok: false, refusals });
  const driftedText = run('handoff', dir);
  expect(driftedText.exit).toBe(driftedCheck.exit);
  for (const { code, path, message } of refusals) {
    expect(driftedText.stderr).toContain(`rig-create: ${code}: ${message}\n  path: ${path}`);
  }
});

test('an accepted unsigned project reports the same stale rig in check and handoff after a part changes', async () => {
  const dir = await generateExampleCurrentLive(join(realpathSync(tempDir()), 'generated'), { withSignoffs: false });
  const record = readFileSync(join(dir, 'project.json'));
  expect(JSON.parse(record.toString())).toMatchObject({ stage: 'accepted', signoffs: [] });
  expect(run('interview', '--check', dir).stdout).toContain('clean: 0 warnings; the record is complete for stage accepted');
  expect(run('handoff', dir, '--json').exit).toBe(0);

  const part = join(dir, 'outputs/parts/rig/parts/eye_l.png');
  const original = readFileSync(part);
  const changed = Buffer.from(original);
  changed[changed.length - 1] = original[original.length - 1]! ^ 1;
  writeFileSync(part, changed);
  try {
    const checked = run('interview', '--check', dir, '--json');
    expect(checked.exit).toBe(0);
    const report = JSON.parse(checked.stdout) as CheckReport;
    const finding = report.warnings.find(({ code, path }) => code === 'OUTPUT_STALE' && path === 'current.rig');
    expect(finding).toMatchObject({ code: 'OUTPUT_STALE', path: 'current.rig' });
    const human = run('interview', '--check', dir);
    expect(human.exit).toBe(0);
    expect(human.stdout).toContain(`warning OUTPUT_STALE: ${finding!.message}`);
    expect(human.stdout).toContain('stale outputs: 3 warnings; recorded stage accepted');
    expect(human.stdout).not.toContain('the record is complete');

    const refused = run('handoff', dir, '--json');
    expect(refused.exit).toBe(1);
    expect(refused.stderr.trim()).toBe(`rig-create: OUTPUT_STALE: ${finding!.message}`);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(record);
  } finally {
    writeFileSync(part, original);
  }
}, 120_000);

test('an adopted rig with no run shows its coverage warning once and keeps the accepted-stage moves', () => {
  const dir = copyExample('example-chain');
  const numbered = run('handoff', dir, '--rig', 'v1', '--json');
  expect(numbered).toMatchObject({ exit: 0, stderr: '' });
  const numberedReport: unknown = JSON.parse(numbered.stdout);
  expect(numberedReport).toMatchObject({ ok: true, rig_version: 1 });
  expect(numberedReport).not.toHaveProperty('warnings');

  const adoption = run('record', 'rig', dir, '--adopt', '--json');
  expect(adoption.exit, adoption.stderr).toBe(0);
  const rig = JSON.parse(adoption.stdout) as { at: string; files: { path: string; sha256: string }[] };
  expect(rig).toMatchObject({ adopted: { version: 1 } });
  expect(rig).not.toHaveProperty('run');

  const checked = checkProject(dir, undefined, { now: EXAMPLE_NOW, readOnly: true });
  expect(checked).toMatchObject({ ok: true, refusals: [] });
  expect(checked.warnings).toContainEqual(expect.objectContaining({ code: 'REBUILD_ARGS_UNRECORDED' }));
  const code = 'ADOPTED_OUTPUT_INPUTS_UNBOUND';
  const warnings = checked.warnings.filter(finding => finding.code === code);
  expect(warnings).toEqual([expect.objectContaining({ code, path: expect.stringMatching(/^current\.rig(?:\.|$)/) })]);
  const blockedMessage = `${warnings[0]!.message} REBUILD_ARGS_UNRECORDED: current.rig needs a producer-backed Parts basis`;

  const text = run('next', dir);
  expect(text).toMatchObject({ exit: 0, stderr: '' });
  expect(text.stdout.split('\n').filter(line => line.includes(code)))
    .toEqual([expect.stringContaining(`  WARN [${code}]: ${blockedMessage}`)]);

  const json = run('next', dir, '--json');
  expect(json).toMatchObject({ exit: 0, stderr: '' });
  const next = JSON.parse(json.stdout) as NextReport;
  expect(next).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: true, refusals: [],
    awaits: ['current.parts', 'current.motion', 'current.direction'] });
  expect((next.warnings ?? []).filter(finding => finding.code === code))
    .toEqual([{ ...warnings[0], message: expect.stringContaining(blockedMessage) }]);
  expect(next.moves.map(move => move.field)).toEqual(['current.parts', 'current.motion', 'current.direction', 'current.rig']);
  expect(next.moves.at(-1)?.command).toBe(`rig-create handoff ${dir} --json`);

  const files = rig.files.map(({ path, sha256 }) => ({ path, sha256 }));
  const handoff = { ok: true, project_dir: dir, record: 'current.rig', at: rig.at, files, warnings };
  expect(run('handoff', dir, '--json')).toEqual({ exit: 0, stderr: '', stdout: `${JSON.stringify(handoff, null, 2)}\n` });
  expect(run('handoff', dir)).toEqual({ exit: 0, stderr: '', stdout: [
    `handoff: post work is on current.rig recorded at ${rig.at}`,
    `  recorded files: ${files.length} (use --json for paths and SHA-256 hashes)`,
    '',
  ].join('\n') });
  const wrongRig = run('handoff', dir, '--rig', 'v1', '--json');
  expect(wrongRig).toMatchObject({ exit: 2, stdout: '' });
  expect(wrongRig.stderr).toContain('HANDOFF_RIG_INVALID');
});
