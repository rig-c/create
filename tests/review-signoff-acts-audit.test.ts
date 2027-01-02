import * as fs from 'node:fs';
import * as projectStepCommit from '../src/project-step-commit.ts';
import { expect, spyOn, test } from 'bun:test';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { testClock } from './clock.ts';
import { fixture } from './fixtures.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import type { Finding } from '../src/check.ts';
import { tempDir } from './helpers.ts';
import { signoffCommand } from '../src/signoff.ts';
import { checkSignoffTarget, selectSignoffTarget, signoffTargetFormat } from '../src/signoff-target.ts';

function interviewSignature(dir: string) {
  const words = join(dir, 'words.txt');
  fs.writeFileSync(words, 'Keep this take.');
  return () => signoffCommand(['interview', dir, '--by', 'owner', '--verbatim-file', words], testClock.now());
}

const invalidJson = 'restore UTF-8 JSON with unique keys before writing';
const invalidNumber = 'restore finite numbers and safe integers before writing';
for (const [name, field, remedy] of [
  ['duplicate key', Buffer.from('{"a":1,"a":2}'), invalidJson],
  ['escaped duplicate key', Buffer.from('[{"a":1,"\\u0061":2}]'), invalidJson],
  ['invalid UTF-8', Buffer.from([34, 255, 34]), invalidJson],
  ['unsafe integer', Buffer.from('9007199254740993'), invalidNumber],
  ['overflow', Buffer.from('1.25e999'), invalidNumber],
] as const) {
  test(`#1737 signing cannot silently rewrite a field containing ${name}`, () => {
    const dir = fixture();
    const file = join(dir, 'project.json');
    const input = Buffer.concat([Buffer.from('{"metadata":'), field, Buffer.from(','), fs.readFileSync(file).subarray(1)]);
    fs.writeFileSync(file, input);
    expect(interviewSignature(dir)).toThrow(expect.objectContaining({ code: 'PROJECT_JSON_INVALID', message: `${file}: ${remedy}` }));
    expect(fs.readFileSync(file)).toEqual(input);
  });
}

test('#1737 a valid signature preserves own keys and a supplementary character', () => {
  const dir = fixture();
  const file = join(dir, 'project.json');
  const metadata = JSON.parse('{"__proto__":"🚀","constructor":1.25}');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), metadata }));
  expect(interviewSignature(dir)().exit).toBe(0);
  expect(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')).metadata)).toEqual(Object.entries(metadata));
});

test('#1737 a signoff cannot replace a linked project record', () => {
  const dir = fixture();
  const file = join(dir, 'project.json');
  const target = join(dir, 'other.json');
  const input = fs.readFileSync(file);
  fs.renameSync(file, target);
  fs.symlinkSync(target, file);
  expect(interviewSignature(dir)).toThrow(expect.objectContaining({
    code: 'PROJECT_JSON_INVALID', message: `${file}: restore project.json as a regular file, not a symlink`,
  }));
  expect(fs.readlinkSync(file)).toBe(target);
  expect(fs.readFileSync(target)).toEqual(input);
});

for (const swap of ['edit', 'replacement', 'symlink', 'missing'] as const) {
  test(`#1737 a staged signature refuses a destination change under the writer lock (${swap})`, () => {
    const dir = fixture();
    const sign = interviewSignature(dir);
    const file = join(dir, 'project.json');
    const lock = join(dir, '.rig-create-job-write.lock');
    const previous = join(dir, 'before.json');
    const input = fs.readFileSync(file);
    let staged = false;
    const write = fs.writeFileSync;
    const intercept = spyOn(fs, 'writeFileSync').mockImplementation((...args: Parameters<typeof write>) => {
      write(...args);
      if (typeof args[0] !== 'string' || !args[0].startsWith(join(dir, '.signoff-')) || !args[0].endsWith('.tmp')) return;
      staged = fs.existsSync(lock);
      if (swap === 'edit') write(file, '{}');
      else {
        fs.renameSync(file, previous);
        if (swap === 'replacement') write(file, input);
        if (swap === 'symlink') fs.symlinkSync(previous, file);
      }
    });
    try {
      expect(sign).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_SOURCE_STALE',
        message: 'project.json: record changed during signoff validation; retry against the current record' }));
    } finally { intercept.mockRestore(); }
    expect(staged).toBe(true);
    expect(fs.existsSync(lock)).toBe(false);
    expect(fs.readdirSync(dir).filter(name => name.startsWith('.signoff-'))).toEqual([]);
    if (swap === 'missing') expect(fs.existsSync(file)).toBe(false);
    else expect(fs.readFileSync(file)).toEqual(swap === 'edit' ? Buffer.from('{}') : input);
    if (swap === 'symlink') expect(fs.readlinkSync(file)).toBe(previous);
  });
}

const signoffAuditAt = '2026-11-26T00:00:03.000Z';
const signoffAuditRoot = 'outputs/rig';
const signoffAuditHash = (text: string): string => createHash('sha256').update(text).digest('hex');

function signoffAuditRig() {
  const dir = tempDir();
  fs.mkdirSync(join(dir, signoffAuditRoot), { recursive: true });
  const product = 'synthetic product';
  const report = { path: `${signoffAuditRoot}/product.txt`, sha256: signoffAuditHash(product) };
  const run = { path: `${signoffAuditRoot}/run.json`, sha256: signoffAuditHash('{}') };
  fs.writeFileSync(join(dir, report.path), product);
  fs.writeFileSync(join(dir, run.path), '{}');
  const node: JsonObject = {
    at: '2026-11-26T00:00:00.000Z', built_by: 'builder', built_with: {}, built_from: [],
    files: [{ ...report, bytes: product.length }, { ...run, bytes: 2 }],
    files_sha256: signoffAuditHash(JSON.stringify([[report.path, report.sha256]])),
    report, run, rebuild: { recorded: false, note: 'synthetic fixture' },
  };
  const project: JsonObject = { current: { rig: node }, signoffs: [] };
  return { dir, node, project };
}

const signoffAuditUnavailable =
  'signoffs[0].target: outputs/rig is missing or differs from current.rig.files_sha256; restore the reviewed current.rig record and its outputs or record them with rig-create record rig, then sign rig-review again';

test('#1737 signoff refuses byte-identical current output reached through a symlinked parent', () => {
  const { dir, project } = signoffAuditRig();
  const target = selectSignoffTarget(dir, project, 'rig-review')!;
  const outsideOutputs = join(tempDir(), 'outputs');
  fs.renameSync(join(dir, 'outputs'), outsideOutputs);
  fs.symlinkSync(outsideOutputs, join(dir, 'outputs'), 'dir');

  expect(() => selectSignoffTarget(dir, project, 'rig-review')).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', message: signoffAuditUnavailable, exitCode: 1,
  }));
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  checkSignoffTarget(dir, project, { stage: 'rig-review', at: signoffAuditAt, target }, 'signoffs[0]', refusals, warnings);
  expect(refusals).toEqual([expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', path: 'signoffs[0].target',
    message: expect.stringContaining('outputs/rig is missing or differs from current.rig.files_sha256'),
  })]);
  expect(warnings).toEqual([]);
});

test('#1737 signoff refuses a flat file whose digest equals the recorded output-set hash', () => {
  const { dir, node, project } = signoffAuditRig();
  const run = { path: `${signoffAuditRoot}/run.json`, sha256: signoffAuditHash('{}') };
  node.files = [{ ...run, bytes: 2 }];
  node.report = run;
  node.files_sha256 = signoffAuditHash('[]');
  fs.rmSync(join(dir, signoffAuditRoot), { recursive: true });
  fs.writeFileSync(join(dir, signoffAuditRoot), '[]');

  expect(() => selectSignoffTarget(dir, project, 'rig-review')).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE', message: signoffAuditUnavailable, exitCode: 1,
  }));
});

test('#1737 current signoff permits an alias above the output path and binds own shadow keys', () => {
  const { dir, node, project } = signoffAuditRig();
  const alias = join(tempDir(), 'project-link');
  fs.symlinkSync(dir, alias, 'dir');
  node.audit = JSON.parse('{"constructor":{"note":"\\u0000"},"\\u005f_proto__":"\\ud800"}') as JsonObject;
  const target = selectSignoffTarget(dir, project, 'rig-review');
  expect(target).toEqual(expect.objectContaining({ subject: 'current.rig' }));
  expect(selectSignoffTarget(alias, project, 'rig-review')).toEqual(target);
  node.audit = JSON.parse('{"__proto__":"\\ufffd","constructor":{"note":"\\u0000"}}') as JsonObject;
  const changed = selectSignoffTarget(dir, project, 'rig-review');
  expect(changed?.record_sha256).not.toBe(target?.record_sha256);
  expect(changed?.files_sha256).toBe(target?.files_sha256);
});

test('#1737 a sparse current inventory and an overflowing byte count keep their shape refusal', () => {
  const { dir, node, project } = signoffAuditRig();
  const files = node.files as Json[];
  for (const malformed of [new Array<Json>(1), [{ ...(files[0] as JsonObject), bytes: Infinity }, files[1]!]]) {
    node.files = malformed;
    expect(() => selectSignoffTarget(dir, project, 'rig-review')).toThrow(expect.objectContaining({
      code: 'SIGNOFF_TARGET_STALE',
      message: 'signoffs[0].target: current.rig.files[0] is malformed; restore the reviewed current.rig record and its outputs or record them with rig-create record rig, then sign rig-review again',
    }));
  }
});

test.each(['__proto__', 'constructor'])('#1737 the inherited name %s is outside the review stage set', stage => {
  const { dir, project } = signoffAuditRig();
  expect(selectSignoffTarget(dir, project, stage)).toBeUndefined();
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  checkSignoffTarget(dir, project, { stage, at: signoffAuditAt }, 'signoffs[0]', refusals, warnings);
  expect(refusals).toEqual([]);
  expect(warnings).toEqual([]);
});

function signoffAuditPost(n: number, accepted = true): JsonObject {
  return {
    n, kind: 'post', provenance: { config: { path: 'evidence/post.json', sha256: 'a'.repeat(64) } },
    verdicts: accepted ? [{ review: 'direction-review', verdict: 'accepted', by: 'owner' }] : [],
  };
}

test('#1737 the sole accepted numbered candidate must still identify a unique version', () => {
  const dir = tempDir();
  const project: JsonObject = { versions: [signoffAuditPost(1), signoffAuditPost(1, false)], signoffs: [] };
  expect(() => selectSignoffTarget(dir, project, 'direction-review')).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE',
    message: 'signoffs[0].target: target version does not exist uniquely; candidates [1]; numbered direction-review targets are read-only and current.direction is absent, so no signable direction-review target resolves',
  }));
});

test.each([undefined, '9007199254740992'])('#1737 numbered signoff cannot select an unsafe version with option %s', requested => {
  const dir = tempDir();
  const project: JsonObject = { versions: [signoffAuditPost(9007199254740992)], signoffs: [] };
  const reason = requested === undefined ? 'target version missing or malformed' : 'requested version does not exist uniquely with this stage kind';
  expect(() => selectSignoffTarget(dir, project, 'direction-review', requested)).toThrow(expect.objectContaining({
    code: 'SIGNOFF_TARGET_STALE',
    message: `signoffs[0].target: ${reason}; candidates [9007199254740992]; numbered direction-review targets are read-only and current.direction is absent, so no signable direction-review target resolves`,
  }));
});

test('#1737 a valid singleton numbered target retains its verdict index', () => {
  const dir = tempDir();
  const project: JsonObject = { versions: [signoffAuditPost(1)], signoffs: [] };
  const target = selectSignoffTarget(dir, project, 'direction-review')!;
  expect(signoffTargetFormat(target)).toBe('numbered');
  expect(target).toEqual({
    version: 1, verdict: 'versions[0].verdicts[0]', post_config: { path: 'evidence/post.json', sha256: 'a'.repeat(64) },
  });
  const refusals: Finding[] = [];
  const warnings: Finding[] = [];
  checkSignoffTarget(dir, project, { stage: 'direction-review', at: signoffAuditAt, target }, 'signoffs[0]', refusals, warnings);
  expect(refusals).toEqual([]);
  expect(warnings).toEqual([]);
});

function signoffAuditRelay(dir: string, wordsFile: string): string[] {
  return ['interview', dir, '--by', 'owner', '--owner-chat', wordsFile,
    '--said-at', '2026-11-26T00:00:02Z', '--relayed-by', 'operator', '--json'];
}

test('#1737 signoff refuses changed owner words after the commit scope was checked', () => {
  const dir = fixture();
  const wordsFile = join(dir, 'signoff-audit-words.txt');
  const record = join(dir, 'project.json');
  const before = fs.readFileSync(record);
  fs.writeFileSync(wordsFile, 'Original words.');
  const realAssert = projectStepCommit.assertCleanProjectStep;
  const swap = spyOn(projectStepCommit, 'assertCleanProjectStep').mockImplementation((...args) => {
    realAssert(...args);
    if (args[1].includes('signoff-audit-words.txt')) fs.writeFileSync(wordsFile, 'Different words.');
  });
  try {
    expect(() => signoffCommand(signoffAuditRelay(dir, wordsFile), Date.parse(signoffAuditAt))).toThrow(expect.objectContaining({
      code: 'PROJECT_COMMIT_FAILED',
      message: 'signoff-audit-words.txt: owner chat file changed after reading; restore the relayed words or review the file and retry',
    }));
    expect(fs.readFileSync(record)).toEqual(before);
    expect(fs.readFileSync(wordsFile, 'utf8')).toBe('Different words.');
  } finally {
    swap.mockRestore();
  }
});

test('#1737 signoff rejects a UTF-8 encoded surrogate and relays literal Unicode and NUL unchanged', () => {
  const dir = fixture();
  const wordsFile = join(dir, 'signoff-audit-words.txt');
  const record = join(dir, 'project.json');
  const before = fs.readFileSync(record);
  const args = signoffAuditRelay(dir, wordsFile);
  fs.writeFileSync(wordsFile, Buffer.from([0xed, 0xa0, 0x80]));
  expect(() => signoffCommand(args, Date.parse(signoffAuditAt))).toThrow(expect.objectContaining({
    code: 'VERBATIM_INVALID_UTF8', message: 'verbatim input must be valid UTF-8 to round-trip through project.json', exitCode: 2,
  }));
  expect(fs.readFileSync(record)).toEqual(before);
  const words = '\uFEFF  Approve. \u0000 \u{1F680}\r\n';
  fs.writeFileSync(wordsFile, words);
  const result = signoffCommand(args, Date.parse(signoffAuditAt));
  expect(result.exit).toBe(0);
  expect((JSON.parse(result.stdout) as JsonObject).verbatim).toBe(words);
});
