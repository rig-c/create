import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, join } from 'node:path';
import type { NextReport } from '../src/next.ts';
import { shellWord } from '../src/shell-word.ts';
import { TEMPLATES_DIR } from '../src/templates.ts';
import { TEST_NOW, testClock } from './clock.ts';
import { cli, clockedCli, gitEnv, run, tempDir, type Run } from './helpers.ts';

const example = join(TEMPLATES_DIR, 'example-current');
const layersField = 'plan.steps[seethrough]';
const planSentence = 'Build a standing character with an idle loop.';
const replace = (command: string, placeholder: string, value: string): string => {
  expect(command).toContain(shellWord(placeholder));
  return command.replace(shellWord(placeholder), shellWord(value));
};

afterEach(() => testClock.reset());

function project() {
  const root = realpathSync(tempDir());
  const dir = join(root, "synthetic actor's rig");
  const env = gitEnv({ name: 'Synthetic editor', email: 'editor@example.invalid' });
  env.PATH = [join(import.meta.dir, '../node_modules/.bin'), env.PATH].join(delimiter);
  const clean = ({ code, stdout, stderr }: Run): string => {
    expect(code, `${stdout}\n${stderr}`).toBe(0);
    return stdout;
  };
  const create = (...args: string[]) => {
    testClock.set(testClock.now() + 1000);
    return clean(cli(args, dir, env));
  };
  const runShown = (command: string) => {
    testClock.set(testClock.now() + 1000);
    const entry = [process.execPath, ...clockedCli()].map(shellWord).join(' ');
    return run(['/bin/sh', '-c', command.replace(/^rig-create(?= )/, () => entry)], dir, env);
  };
  const read = (path: string) => JSON.parse(readFileSync(join(dir, path), 'utf8'));
  const next = () => {
    const path = join(dir, 'project.json');
    const before = readFileSync(path);
    const report: NextReport = JSON.parse(create('next', '--json'));
    const plain = create('next');
    expect(readFileSync(path)).toEqual(before);
    return { report, plain };
  };
  const painting = "inputs/actor's painting.png";
  const retainPainting = () => cpSync(join(example, 'inputs/painting.png'), join(dir, painting));
  const propose = () => {
    writeFileSync(join(dir, 'parts.md'), `${planSentence}\nUse core projection.\n`);
    create('plan', 'propose', 'parts', '--file', 'parts.md', '--by', 'agent');
  };
  testClock.set(TEST_NOW);
  clean(cli(['init', dir, '--no-install', '--owner-language', 'en'], root, env));
  return { dir, create, shown: (command: string) => clean(runShown(command)), runShown, read, next, painting, retainPainting, propose };
}

test('#1638 the binding command printed before layer preparation names the completed run folders on refusal', () => {
  const { dir, create, runShown, next, painting, retainPainting, propose } = project();
  retainPainting();
  create('input', 'add', painting, '--painting', '--origin', 'Synthetic PNG');
  propose();
  create('plan', 'add', 'seethrough', '--by', 'agent');

  const { plain } = next();
  const bind = plain.split('\n').map(line => line.trim())
    .find(line => line.startsWith('rig-create derived add '));
  expect(bind).toEndWith('--file inputs/layers');
  for (const child of ['full', 'head', 'extra/nested']) {
    cpSync(join(example, 'inputs/layers'), join(dir, 'inputs/layers', child), { recursive: true });
  }
  const record = join(dir, 'project.json');
  const before = readFileSync(record);
  const refused = runShown(bind!);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain('DERIVED_RUN_MISSING_LAYERS');
  expect(refused.stderr).toContain('Found run folders: "inputs/layers/full", "inputs/layers/head".');
  expect(refused.stderr).not.toContain('extra/nested');
  expect(readFileSync(record)).toEqual(before);
});

test('#1550 export names one unused folder for export and binding, and the actual PSD origin', () => {
  const { dir, create, shown, read, next, painting, retainPainting, propose } = project();
  retainPainting();
  create('input', 'add', painting, '--painting', '--origin', 'Synthetic PNG');
  propose();
  create('plan', 'add', 'seethrough', '--by', 'agent');

  const occupied = 'inputs/layers';
  mkdirSync(join(dir, occupied));
  const sentinel = join(dir, occupied, 'keep.txt');
  writeFileSync(sentinel, 'Keep the occupied directory.\n');
  const art = "inputs/author's art.psd";
  const { writePsd } = createRequire(new URL(import.meta.resolve('@rig-c/parts/package.json')))('ag-psd');
  const data = new Uint8ClampedArray(16 * 16 * 4).fill(255);
  writeFileSync(join(dir, art), new Uint8Array(writePsd({ width: 128, height: 128,
    children: [{ name: 'topwear', left: 48, top: 48, imageData: { width: 16, height: 16, data } }],
  }, { noBackground: true })));

  const { report, plain } = next();
  const move = report.moves.find(m => m.field === layersField && m.role === 'producer');
  expect(move).toMatchObject({ awaits: layersField,
    command: `(cd ${shellWord(dir)} && rig-parts layers --export '<new-layer-folder>' '<layered-input>')` });
  const destination = 'Use derived/layers if it is unused. Use the same path for export and --file in the binding command.';
  const boundary = 'Assembly checks inputs/layers first, then derived/layers. If both paths already exist or are bound, this move has no unused destination that assembly can discover.';
  const source = 'For --origin, describe where the authored PSD actually came from, such as the owner handoff or source asset.';
  for (const hint of [destination, boundary, source]) {
    expect(move!.act).toContain(hint);
    expect(plain).toContain(hint);
  }
  const register = move!.act.split('\n').find(line => line.startsWith('rig-create input add '))!;
  const bind = move!.act.split('\n').find(line => line.startsWith('rig-create derived add '))!;
  const origin = 'Synthetic owner handoff';
  shown(replace(replace(register, 'inputs/<authored-file.psd>', art), '<origin>', origin));
  // The PSD is already registered. The source confirmation and the shared folder
  // are the only substitutions needed for these two existing commands.
  const folder = 'derived/layers';
  shown(replace(replace(move!.command!, '<new-layer-folder>', folder), '<layered-input>', art));
  shown(replace(replace(bind, '<new-layer-folder>', folder), '<actual-layer-source>', art));
  expect(readFileSync(sentinel, 'utf8')).toBe('Keep the occupied directory.\n');
  const sha256 = createHash('sha256').update(readFileSync(join(dir, art))).digest('hex');
  expect(read('project.json').inputs).toContainEqual(expect.objectContaining({ path: art, origin, sha256 }));
  expect(read('project.json').derived).toContainEqual(expect.objectContaining({ path: folder, source: { path: art, sha256 } }));
  expect(next().report.moves.some(m => m.field === layersField && m.command?.includes('layers --export'))).toBe(false);
});

test('#1550 unregistered painting is named on both Layers moves before binding a PNG-sourced run', () => {
  const { dir, create, shown, read, next, painting, retainPainting, propose } = project();
  propose();
  create('plan', 'add', 'seethrough', '--by', 'agent');
  const destination = 'inputs/layers';
  const exportHint = 'If <registered-painting> is shown, follow the painting registration move and rerun next before preparing PNG-sourced layers.';
  const bindHint = 'If --source shows <registered-painting>, use the painting registration move and rerun next. Use the path of the registered PNG only if that PNG produced these layers.';
  const exported = next();
  const producer = exported.report.moves.find(m => m.field === layersField && m.role === 'producer');
  expect(producer?.act).toContain(exportHint);
  expect(exported.plain).toContain(exportHint);

  // This existing producer fixture came from the very same painting bytes,
  // but has not yet been bound by this project's writer.
  cpSync(join(example, destination), join(dir, destination), { recursive: true });
  const found = next();
  const binding = found.report.moves.find(m => m.field === layersField && m.role === 'agent');
  expect(binding).toMatchObject({ awaits: layersField, command: expect.stringContaining("--source '<registered-painting>' --file inputs/layers") });
  expect(binding?.act).toContain(bindHint);
  expect(found.plain).toContain(bindHint);
  expect(read('project.json').painting).toBeUndefined();

  retainPainting();
  const register = found.report.moves.find(m => m.field === 'painting')?.command;
  expect(register).toBeDefined();
  shown(replace(replace(register!, 'inputs/<painting-file>', painting), '<origin>', 'Synthetic PNG'));
  const ready = next().report.moves.find(m => m.field === layersField && m.role === 'agent');
  expect(ready?.command).toEndWith(`--source ${shellWord(painting)} --file inputs/layers`);
  shown(ready!.command!);
  expect(read('project.json').derived).toContainEqual(expect.objectContaining({
    path: destination, source: expect.objectContaining({ path: painting }),
  }));
  expect(next().report.moves.find(m => m.field === layersField)).toBeUndefined();
});

test('#1550 a code-read value takes the agent rationale from its own text file', () => {
  const { dir, create, shown, next, painting, retainPainting } = project();
  retainPainting();
  create('input', 'add', painting, '--painting', '--origin', 'Synthetic PNG');
  writeFileSync(join(dir, 'parts.md'), `${planSentence}\n`);
  create('plan', 'propose', 'parts', '--file', 'parts.md', '--by', 'agent');
  const { report, plain } = next();
  const field = 'interview.framing[rig_type].answer';
  const move = report.moves.find(m => m.field === field && m.command?.includes('--plan-quote-file'));
  const source = 'Write your rationale for the plan-stated value in a UTF-8 text file and pass its path as --reasoning-file <why.md>.';
  expect(move).toMatchObject({ role: 'agent', awaits: field, act: expect.stringContaining(source),
    command: `rig-create interview-decision rig_type ${shellWord(dir)} --by agent --reasoning-file '<why.md>' --value-file '<value.json>' --plan-quote-file '<plan sentence>'` });
  expect(move?.value_shape).toContain('"character.idle"');
  expect(plain).toContain(source);
  expect(plain).toContain('Accepted value for <value.json>');
  expect(existsSync(join(dir, 'rationale.txt'))).toBe(false);
  const reasoning = 'An idle loop matches the standing character in the plan.\n';
  const files = [
    ['<why.md>', 'rationale.txt', reasoning],
    ['<value.json>', 'value.json', '"character.idle"\n'],
    ['<plan sentence>', 'quote.txt', planSentence],
  ] as const;
  let command = move!.command!;
  for (const [placeholder, file, content] of files) {
    writeFileSync(join(dir, file), content);
    command = replace(command, placeholder, file);
  }
  const result = JSON.parse(shown(command));
  expect(result).toMatchObject({
    source: 'step plan', plan_quote: planSentence, agent_decision: { reasoning, value: 'character.idle' },
  });
  expect(next().report.moves.some(m => m.field === field && m.command?.includes('--plan-quote-file'))).toBe(false);
});
