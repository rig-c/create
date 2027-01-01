import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { planCommand } from '../src/plan-writers.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { advanceCommand, stepStatusCommand } from '../src/progress-writers.ts';
import { fixture, waypoint } from './fixtures.ts';
import { partsProject } from './progress-writers-fixture.ts';
import { fields } from './plan-writers-fixture.ts';
import { tempDir } from './helpers.ts';
import './audit-1740-inputs.ts';
import './audit-1740-bindings.ts';
import './audit-1740-writers.ts';

const now = Date.parse('2026-12-25T00:00:00Z');
const record = '{"schema":"rig-create/project@0","stage":"parts","plan":{"steps":[]}}';
function setup(bytes: string | Buffer = record) {
  const dir = tempDir();
  const file = join(dir, 'project.json');
  fs.writeFileSync(file, bytes);
  fs.writeFileSync(join(dir, 'source.bin'), 'source');
  fs.writeFileSync(join(dir, 'result.bin'), 'result');
  return { dir, file };
}
const derive = (dir: string) => derivedCommand(['add', dir, '--source', 'source.bin', '--file', 'result.bin', '--operation', 'prepare'], now);

for (const [name, bad] of [
  ['duplicate keys', '"stage":"other",'],
  ['escaped duplicate keys', '"nested":{"id":1,"\\u0069d":2},'],
  ['unsafe integer', '"nested":[9007199254740993],'],
  ['overflow', '"nested":[1e400],'],
  ['invalid UTF-8', Buffer.from([34, 120, 34, 58, 34, 255, 34, 44])],
] as const) {
  test(`#1740 derived add preserves record bytes on ${name}`, () => {
    const bytes = Buffer.concat([Buffer.from('{'), Buffer.from(bad), Buffer.from(record.slice(1))]);
    const { dir, file } = setup(bytes);
    expect(() => derive(dir)).toThrow(expect.objectContaining({
      code: 'PROJECT_JSON_INVALID', message: `${file}: restore a UTF-8 JSON object with unique keys, finite numbers and safe integers`,
    }));
    expect(fs.readFileSync(file)).toEqual(bytes);
  });
}

test('#1740 writers preserve missing and malformed project refusals', () => {
  const { dir, file } = setup('[]');
  const plan = () => planCommand(['remove', 'item', dir, '--by', 'operator'], now);
  for (const run of [plan, () => derive(dir), () => advanceCommand(['parts', dir], now)]) {
    expect(run).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID', message: `${file}: not a JSON object` }));
    expect(fs.readFileSync(file, 'utf8')).toBe('[]');
  }
  fs.unlinkSync(file);
  expect(plan).toThrow(expect.objectContaining({
    code: 'PROJECT_JSON_MISSING', message: `${file} does not exist; run in a project folder or name one`,
  }));
  expect(() => derive(dir)).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID' }));
  expect(fs.existsSync(file)).toBe(false);
});

test('#1740 derived add preserves own keys, singleton arrays and decimal values', () => {
  const extra = '"__proto__":{"constructor":[0.125]},"constructor":null';
  const { dir, file } = setup(`{${extra},${record.slice(1)}`);
  expect(derive(dir).exit).toBe(0);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  expect(Object.hasOwn(saved, '__proto__')).toBe(true);
  expect(saved.__proto__).toEqual({ constructor: [0.125] });
  expect(saved.constructor).toBeNull();
  expect(saved.derived).toHaveLength(1);
});

for (const [name, run] of [
  ['plan', (dir: string) => planCommand(['remove', 'item', dir, '--by', 'operator'], now)],
  ['advance', (dir: string) => advanceCommand(['rigging', dir], now)],
  ['step-status', (dir: string) => stepStatusCommand(['item', 'in-progress', dir, '--by', 'operator'], now)],
  ['derived add', derive],
] as const) {
  test(`#1740 ${name} refuses a linked destination before reading its record`, () => {
    const { dir, file } = setup();
    const other = join(tempDir(), 'outside.json');
    fs.renameSync(file, other);
    fs.symlinkSync(other, file);
    expect(() => run(dir)).toThrow(expect.objectContaining({
      code: 'PROJECT_JSON_INVALID', message: `${file}: restore project.json as a regular file without a symlink`,
    }));
    expect(fs.readlinkSync(file)).toBe(other);
    expect(fs.readFileSync(other, 'utf8')).toBe(record);
  });
}

for (const [writer, swap, prefix] of [
  ['derived add', 'edit', '.derived-'],
  ['derived add', 'replacement', '.derived-'],
  ['derived add', 'link', '.derived-'],
  ['plan', 'replacement', '.plan-'],
  ['step-status', 'edit', '.step-status-'],
  ['advance', 'edit', '.project.json.advance-'],
] as const) {
  test(`#1740 ${writer} leaves a concurrent ${swap} intact after staging`, () => {
    const dir = writer === 'derived add' ? setup().dir : writer === 'advance' ? partsProject() : fixture(project => {
      waypoint(project, 'bones').guide = { delegated: false, by: 'user', at: '2026-11-10T00:00:00Z',
        verbatim: 'Use the approved rig.', value: 'Use the approved rig.' };
    }, 'project.json');
    const add = () => planCommand(['add', 'camera', dir, '--by', 'agent', ...fields], now);
    if (writer === 'step-status') expect(add().exit).toBe(0);
    const run = {
      'derived add': () => derive(dir),
      plan: add,
      'step-status': () => stepStatusCommand(['camera', 'in-progress', dir, '--by', 'agent'], now + 1000),
      advance: () => advanceCommand(['parts', dir], now),
    }[writer];
    const file = join(dir, 'project.json');
    const original = fs.readFileSync(file, 'utf8');
    const other = join(dir, 'other.json');
    fs.writeFileSync(other, original);
    const write = fs.writeFileSync;
    let staged = false;
    const hook = spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof fs.writeFileSync>) => {
      write(...args);
      if (typeof args[0] !== 'string' || !args[0].startsWith(join(dir, prefix))) return;
      staged = true;
      if (swap === 'edit') write(file, original + '\n');
      if (swap === 'replacement') fs.renameSync(other, file);
      if (swap === 'link') { fs.unlinkSync(file); fs.symlinkSync(other, file); }
    });
    try {
      expect(run).toThrow(expect.objectContaining(writer === 'plan'
        ? { code: 'PLAN_WRITE_CONFLICT', message: 'project.json: changed while drafting; reload it and retry the plan command' }
        : { code: 'PROJECT_COMMIT_DIRTY', message: 'project.json: changed during validation; reload the project and retry' }));
    } finally { hook.mockRestore(); }
    expect(staged).toBe(true);
    expect(fs.lstatSync(file).isSymbolicLink()).toBe(swap === 'link');
    expect(fs.readFileSync(file, 'utf8')).toBe(swap === 'edit' ? original + '\n' : original);
    expect(fs.readdirSync(dir).filter(name => name.startsWith(prefix))).toEqual([]);
  });
}
