import { afterEach, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectItems, isObject, type Ctx } from '../src/check.ts';
import * as checkReads from '../src/check-reads.ts';
import { interviewDecisionCommand, interviewOptionsCommand, save } from '../src/choice-writers.ts';
import { freshProjectRecord } from '../src/init.ts';
import { checkEntry, checkProvenance } from '../src/provenance.ts';
import { CHOICE_ORDER_SPEC, STEP_PLAN_SCHEMA } from '../src/stages.ts';
import type { Json, JsonObject } from '../src/templates.ts';

const now = Date.parse('2026-12-15T10:00:00Z');
const roots: string[] = [];
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const stale = {
  code: 'REVIEW_ACT_SOURCE_STALE', exitCode: 1,
  message: 'project.json: record changed during interview validation; retry against the current job',
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function directory(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-record-integrity-')));
  roots.push(root);
  return root;
}

function context(dir: string, project: JsonObject): Ctx {
  const collection = null;
  return {
    dir, project, collection, refusals: [], warnings: [], items: collectItems(project, { collection }),
    steps: [], signoffs: [], stage: 'direction', effectiveStage: 'direction', predatesPartsReview: null,
  };
}

function provenanceContext(dir: string, config: Json, sections: JsonObject = {}): Ctx {
  return context(dir, { versions: [{ n: 1, kind: 'post', provenance: { config, sections } }] });
}

const malformedRecords = [
  ['duplicate', Buffer.from('{"camera":{},"camera":{}}')],
  ['escaped duplicate', Buffer.from('{"camera":{},"ca\\u006dera":{}}')],
  ['invalid UTF-8', Buffer.concat([Buffer.from('{"camera":"'), Buffer.from([0xff]), Buffer.from('"}')])],
  ['overflow', Buffer.from('{"camera":{"keys":[1e400]}}')],
] as const;

test.each(malformedRecords)('#1744 provenance classifies a digest-matching %s config as unreadable', (_kind, bytes) => {
  const dir = directory();
  const path = 'config.json';
  writeFileSync(join(dir, path), bytes);
  const ctx = provenanceContext(dir, { path, sha256: sha(bytes) });

  expect(checkProvenance(ctx, null)).toEqual([{
    config: 'unreadable', config_path: path, kind: 'post', sections: [], version: 'versions[v1]',
  }]);
  expect(ctx.refusals).toEqual([]);
  expect(ctx.warnings).toEqual([]);
});

test('#1744 provenance binds the section list to the same bytes it hashes', () => {
  const dir = directory();
  const path = 'config.json';
  const file = join(dir, path);
  const bytes = Buffer.from('{"camera":{}}');
  writeFileSync(file, bytes);
  const ctx = provenanceContext(dir, { path, sha256: sha(bytes) });
  const read = checkReads.readFileSync;
  const spy = spyOn(checkReads, 'readFileSync').mockImplementation(((...args: Parameters<typeof read>) => {
    const result = read(...args);
    if (args[0] === file && Buffer.isBuffer(result)) writeFileSync(file, '{"timing":{}}');
    return result;
  }) as typeof read);
  try {
    expect(checkProvenance(ctx, null)[0]?.sections).toEqual(['camera']);
    expect(ctx.refusals).toEqual([{
      code: 'SECTION_UNCITED', path: 'versions[v1].provenance.sections[camera]',
      message: "versions[v1].provenance.sections[camera]: the config has section 'camera' and nothing cites the guide or delegation it rests on",
    }]);
  } finally { spy.mockRestore(); }
});

test.each(['file', 'parent'])('#1744 provenance refuses to verify a config reached through an escaping %s symlink', kind => {
  const dir = directory();
  const external = directory();
  const bytes = Buffer.from('{"camera":{}}');
  writeFileSync(join(external, 'config.json'), bytes);
  const path = kind === 'file' ? 'config.json' : 'configs/config.json';
  if (kind === 'file') symlinkSync(join(external, 'config.json'), join(dir, path));
  else symlinkSync(external, join(dir, 'configs'));

  const ctx = provenanceContext(dir, { path, sha256: sha(bytes) });
  expect(checkProvenance(ctx, null)[0]?.config).toBe('unreadable');
  expect(ctx.refusals).toEqual([]);
});

test.each(['NUL', 'lone surrogate'])('#1744 provenance reports a path containing %s as unreadable', kind => {
  const dir = directory();
  const bytes = Buffer.from('{"camera":{}}');
  writeFileSync(join(dir, `config${String.fromCharCode(0xFFFD)}.json`), bytes);
  const invalid = String.fromCharCode(kind === 'NUL' ? 0 : 0xD800);
  const ctx = provenanceContext(dir, { path: `config${invalid}.json`, sha256: sha(bytes) });

  expect(checkProvenance(ctx, null)[0]?.config).toBe('unreadable');
});

test('#1744 provenance retains the missing-config fallback and digest-mismatch warning', () => {
  const dir = directory();
  const path = 'config.json';
  const ctx = provenanceContext(dir, { path, sha256: sha(Buffer.from('{}')) });
  expect(checkProvenance(ctx, null)[0]?.config).toBe('absent');
  expect(ctx.warnings).toEqual([]);
  writeFileSync(join(dir, path), '{"camera":{}}');
  expect(checkProvenance(ctx, null)[0]?.config).toBe('changed');
  expect(ctx.warnings).toEqual([{
    code: 'PROVENANCE_CONFIG_CHANGED', path: 'versions[v1].provenance.config',
    message: "versions[v1].provenance.config: config.json is present but its sha256 is not the recorded one; the sections listed were checked, not the file's",
  }]);
});

test('#1744 sparse citation entries fail at the missing index', () => {
  const ctx = provenanceContext(directory(), null, { camera: new Array<Json>(1) });

  checkProvenance(ctx, null);
  expect(ctx.refusals).toEqual([{
    code: 'ENTRY_UNCITED', path: 'versions[v1].provenance.sections[camera][0]',
    message: 'versions[v1].provenance.sections[camera][0]: an entry is an object { entry, guide, quote | delegated: true }',
  }]);
});

test('#1744 a sparse ask list is malformed at its citation', () => {
  const answer = { delegated: false, verbatim: 'A quote.', value: true };
  const ctx = context(directory(), { interview: { waypoints: [{ id: 'bones', guide: answer }] } });

  checkEntry(ctx, 'rig', 'citation', { guide: 'bones', quote: 'A quote.', asks: new Array<Json>(1) });
  expect(ctx.refusals).toEqual([{
    code: 'CITATION_ASKS_MALFORMED', path: 'citation',
    message: "citation: guide 'bones' needs asks as a nonempty list of unique ask ids; name each recorded ask once",
  }]);
});

test('#1744 the singleton fixed camera still requires a nonempty quote', () => {
  const dir = directory();
  const path = 'config.json';
  const bytes = Buffer.from('{"camera":{"keys":[{}]}}');
  writeFileSync(join(dir, path), bytes);
  const ctx = context(dir, {
    interview: { post: { items: [{ id: 'camera_depth', guide: { not_applicable: true, because: 'Fixed camera.', verbatim: 'Fixed camera.' } }] } },
    versions: [{ n: 1, kind: 'post', provenance: {
      config: { path, sha256: sha(bytes) }, direction: {}, sections: {
        camera: [{ guide: 'camera_depth', quote: '' }], timing: [{ guide: 'camera_depth', quote: 'Fixed camera.' }],
      },
    } }],
  });

  checkProvenance(ctx, null);
  const citation = 'versions[v1].provenance.sections[camera][0]';
  expect(ctx.refusals).toEqual([{
    code: 'ENTRY_UNCITED', path: citation,
    message: `${citation}: neither a quote nor delegated: true; a decision nobody gave — find the sentence, ask for one, or remove the entry`,
  }]);
});

test.each(['constructor', '__proto__'])('#1744 ask lookup ignores inherited properties on a waypoint named %s', id => {
  const ctx = context(directory(), { interview: { waypoints: [{ id, guide: { delegated: false, verbatim: 'A quote.', value: true } }] } });

  checkEntry(ctx, 'rig', 'citation', { guide: id, quote: 'A quote.', asks: ['invented'] });
  expect(ctx.refusals).toEqual([{
    code: 'CITATION_ASK_UNKNOWN', path: 'citation',
    message: `citation: guide '${id}' has no ask 'invented'; choose an id from its waypoint asks`,
  }]);
});

test('#1744 a covering step plan cannot give a post section authority from a rig waypoint', () => {
  const ctx = context(directory(), {
    interview: { step_plans: [{ schema: STEP_PLAN_SCHEMA, step: 'parts' }], waypoints: [{ id: 'assemble', guide: null }] },
  });
  checkEntry(ctx, 'post', 'citation', { guide: 'assemble', delegated: true });
  expect(ctx.refusals).toEqual([{
    code: 'CITATION_WRONG_PHASE', path: 'citation',
    message: "citation: a post version cites rig waypoint 'assemble'; a post config section rests on a post item (or a framing answer) — rig feedback makes a new rig version",
  }]);
});

test.each(['symlink', 'whitespace'])('#1744 a plan citation refuses a %s quote', kind => {
  const dir = directory();
  const path = 'rigging.md';
  const file = join(dir, path);
  const text = 'The guide sentence.';
  if (kind === 'symlink') {
    const external = join(directory(), path);
    writeFileSync(external, text);
    symlinkSync(external, file);
  } else writeFileSync(file, text);
  const ctx = context(dir, {
    interview: { step_plans: [{ schema: STEP_PLAN_SCHEMA, step: 'rigging', path }], waypoints: [{ id: 'bones', guide: null }] },
  });

  checkEntry(ctx, 'rig', 'citation', { guide: 'bones', quote: kind === 'symlink' ? text : ' ' });
  expect(ctx.refusals).toEqual([{
    code: 'CITATION_GUIDE_SILENT', path: 'citation',
    message: "citation: cites 'bones', which has no answer (interview.waypoints[bones].guide is silent)",
  }]);
});

const adopted = JSON.stringify({ interview: { order: { spec: CHOICE_ORDER_SPEC } } });
const ambiguousProjects = [
  ['duplicate', Buffer.from('{"interview":null,' + adopted.slice(1))],
  ['escaped duplicate', Buffer.from('{"intervi\\u0065w":null,' + adopted.slice(1))],
  ['invalid UTF-8', Buffer.concat([Buffer.from('{"name":"'), Buffer.from([0xff]), Buffer.from('",' + adopted.slice(1))])],
  ['overflow', Buffer.from('{"extension":1e400,' + adopted.slice(1))],
  ['rounded integer', Buffer.from('{"extension":9007199254740993,' + adopted.slice(1))],
] as const;

test.each(ambiguousProjects)('#1744 interview-options refuses a %s project before the adoption replay', (_kind, bytes) => {
  const dir = directory();
  const file = join(dir, 'project.json');
  writeFileSync(file, bytes);

  expect(() => interviewOptionsCommand(['--adopt', dir], now)).toThrow(expect.objectContaining({
    code: 'PROJECT_JSON_INVALID', exitCode: 1,
    message: expect.stringContaining('restore a regular UTF-8 JSON object with unique keys and finite numbers'),
  }));
  expect(readFileSync(file)).toEqual(bytes);
  expect(readdirSync(dir)).toEqual(['project.json']);
});

test('#1744 interview-options refuses a symlink to a regular project record', () => {
  const dir = directory();
  const external = join(directory(), 'project.json');
  writeFileSync(external, adopted);
  const file = join(dir, 'project.json');
  symlinkSync(external, file);

  expect(() => interviewOptionsCommand(['--adopt', dir], now)).toThrow(expect.objectContaining({
    code: 'PROJECT_JSON_INVALID', exitCode: 1,
  }));
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
  expect(readFileSync(external, 'utf8')).toBe(adopted);
  expect(readdirSync(dir)).toEqual(['project.json']);
});

test('#1744 interview-decision refuses an escaped duplicate in a step-plan value file', () => {
  const dir = directory();
  const project = freshProjectRecord('synthetic-decision', now);
  if (!isObject(project.interview)) throw new Error('expected the interview template');
  const plan = Buffer.from('Project the parts from the core masks on a plain ground.');
  writeFileSync(join(dir, 'parts.md'), plan);
  project.interview.step_plans = [{
    schema: STEP_PLAN_SCHEMA, step: 'parts', path: 'parts.md', sha256: sha(plan), bytes: plan.length,
    by: 'agent', at: new Date(now).toISOString(), inputs: [], feedback: [],
  }];
  const file = join(dir, 'project.json');
  const original = Buffer.from(JSON.stringify(project));
  writeFileSync(file, original);
  const value = join(dir, 'value.json');
  writeFileSync(value, '{"project":"visible","proje\\u0063t":"core","ground":"plain"}');
  const reason = join(dir, 'reason.md');
  writeFileSync(reason, plan);

  expect(() => interviewDecisionCommand(['assemble', dir, '--by', 'agent', '--reasoning-file', reason,
    '--value-file', value, '--plan-quote-file', reason], now + 1000)).toThrow(expect.objectContaining({
    code: 'INTERVIEW_OPTIONS_USAGE', exitCode: 2, message: expect.stringContaining(`invalid JSON file ${value}`),
  }));
  expect(readFileSync(file)).toEqual(original);
  expect(readdirSync(dir).sort()).toEqual(['parts.md', 'project.json', 'reason.md', 'value.json']);
});

function saveFixture(dir: string) {
  const file = join(dir, 'project.json');
  const original = freshProjectRecord('synthetic-record', now);
  const bytes = Buffer.from(JSON.stringify(original));
  writeFileSync(file, bytes);
  return { file, bytes, write: (beforeWrite?: () => void) => save(file, dir, original, original, now, [], [], bytes, beforeWrite) };
}

test.each(['different bytes', 'same bytes', 'symlink', 'missing'])('#1744 save declines a callback destination swap with %s', kind => {
  const dir = directory();
  const external = join(directory(), 'project.json');
  const { file, bytes, write } = saveFixture(dir);
  const displaced = join(dir, 'original.json');
  writeFileSync(external, bytes);
  const replacement = kind === 'different bytes' ? Buffer.concat([bytes, Buffer.from('\n')]) : bytes;

  expect(() => write(() => {
    renameSync(file, displaced);
    if (kind === 'symlink') symlinkSync(external, file);
    else if (kind !== 'missing') writeFileSync(file, replacement);
  })).toThrow(expect.objectContaining(stale));
  expect(readFileSync(displaced)).toEqual(bytes);
  expect(readFileSync(external)).toEqual(bytes);
  if (kind === 'symlink') expect(lstatSync(file).isSymbolicLink()).toBe(true);
  if (kind !== 'missing') expect(readFileSync(file)).toEqual(replacement);
  expect(readdirSync(dir).sort()).toEqual(kind === 'missing' ? ['original.json'] : ['original.json', 'project.json']);
});

test('#1744 save declines a callback symlink swap of the destination parent', () => {
  const root = directory();
  const dir = join(root, 'project');
  const external = directory();
  mkdirSync(dir);
  const { bytes, write } = saveFixture(dir);
  const externalFile = join(external, 'project.json');
  writeFileSync(externalFile, bytes);
  const displaced = join(root, 'original');

  expect(() => write(() => {
    renameSync(dir, displaced);
    symlinkSync(external, dir);
  })).toThrow(expect.objectContaining(stale));
  expect(readFileSync(join(displaced, 'project.json'))).toEqual(bytes);
  expect(readFileSync(externalFile)).toEqual(bytes);
  expect(readdirSync(external)).toEqual(['project.json']);
});

test('#1744 an unchanged regular destination still saves a parseable record', () => {
  const dir = directory();
  const { bytes, file, write } = saveFixture(dir);
  let calls = 0;
  write(() => { calls++; });
  expect(calls).toBe(1);
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(JSON.parse(bytes.toString('utf8')));
  expect(readdirSync(dir)).toEqual(['project.json']);
});
