import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { main } from '../src/cli.ts';
import { correctionApprovalFindings } from '../src/corrections-approval.ts';
import { date } from '../src/corrections-evidence.ts';
import { draftHandoffFiles, rigHandoffFiles } from '../src/corrections-handoff.ts';
import { isPublicationPath } from '../src/job-publication-files.ts';
import { recordOptionSets } from '../src/job-publication-record-options.ts';
import { readMotionLoopSeamPolicy } from '../src/motion-loop-seam.ts';
import { pinPathIsConfined } from '../src/pins-file-path.ts';
import { readPins } from '../src/pins-stored.ts';
import { decodeRecordJson } from '../src/record-json.ts';
import { unambiguousActJson } from '../src/review-act-receipt.ts';
import { signoffActVersion } from '../src/review-act-evidence.ts';
import { unmetChecks } from '../src/rig-check-report.ts';
import { bindRigKeypointsReceipt } from '../src/rig-keypoints-receipt.ts';
import { Refusal } from '../src/refusal.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import type { Finding } from '../src/check.ts';

const tempDirs: string[] = [];
const sha = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

function makeTemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

test('corrections date rejects calendar rollover and accepts real dates', () => {
  expect(Number.isFinite(date('2026-11-28T12:00:00Z'))).toBe(true);
  expect(Number.isNaN(date('2026-02-29T12:00:00Z'))).toBe(true);
  expect(Number.isNaN(date('2026-02-31T12:00:00Z'))).toBe(true);
  expect(Number.isNaN(date('2026-04-31T00:00:00+09:00'))).toBe(true);
});

test('handoff file readers reject sparse holes, NUL, backslash, absolute, and traversal segments', () => {
  const artifact: JsonObject = { review_read: { argv: ['rig-review', 'feedback', 'derived/parts/out'] } };
  const sparse: Json[] = [];
  sparse[1] = { path: 'ok.json' };
  expect(() => draftHandoffFiles(artifact, sparse)).toThrow('sparse holes');
  expect(() => rigHandoffFiles(sparse)).toThrow('sparse holes');

  for (const bad of ['\0a.json', 'a\\b.json', '/etc/passwd', '../../../escape.json']) {
    expect(() => rigHandoffFiles([{ path: bad }]), bad).toThrow();
  }
  expect(rigHandoffFiles([{ path: '../../config.json' }])).toEqual([{ path: 'config.json' }]);
  for (const bad of ['\0a.json', 'a\\b.json', '/abs.json', '../../../../outside.json']) {
    expect(() => draftHandoffFiles(artifact, [{ path: bad }]), bad).toThrow();
  }
  expect(draftHandoffFiles(artifact, [{ path: '../config.json' }]).files).toEqual([
    { path: 'derived/parts/config.json' },
  ]);
});

test('correctionApprovalFindings rejects NaN clocks and honors non-null replacement outcome', () => {
  const project: JsonObject = {
    corrections_contract: { schema: 'rig-create/corrections@1', adopted_at: '2026-11-01T00:00:00Z' },
    corrections: [
      { id: 'c1', stage: 'rig-review', at: '2026-11-02T00:00:00Z', verdict: 'open', outcome: { kind: 'rig' }, closure: { at: 'not-a-date' } },
    ],
  };
  const findings = correctionApprovalFindings(project, 'rig-review', { at: '2026-11-03T00:00:00Z' });
  expect(findings.some(f => f.code === 'CORRECTION_PENDING')).toBe(true);

  const invalidAdopted = {
    ...project,
    corrections_contract: { schema: 'rig-create/corrections@1', adopted_at: 'invalid' },
  };
  expect(correctionApprovalFindings(invalidAdopted, 'rig-review')).toEqual([]);

  const resolved: JsonObject = {
    corrections_contract: { schema: 'rig-create/corrections@1', adopted_at: '2026-11-01T00:00:00Z' },
    corrections: [
      { id: 'c1', stage: 'rig-review', at: '2026-11-02T00:00:00Z', verdict: 'open' },
      { id: 'c2', stage: 'rig-review', at: '2026-11-02T01:00:00Z', verdict: 'open', resolves: 'c1', outcome: { kind: 'rig' }, closure: { at: '2026-11-02T02:00:00Z' } },
    ],
  };
  expect(correctionApprovalFindings(resolved, 'rig-review', { at: '2026-11-03T00:00:00Z' })).toEqual([]);
});

test('unambiguousActJson rejects raw lone surrogates while preserving ASCII-escaped sequences', () => {
  expect(unambiguousActJson('{"text":"ok"}')).toBe(true);
  expect(unambiguousActJson('{"text":"\\uD83D\\uDE00"}')).toBe(true);
  expect(unambiguousActJson('{"text":"\\uD800"}')).toBe(true);
  expect(unambiguousActJson('{"text":"\uD800"}')).toBe(false);
  expect(unambiguousActJson('{"text":"\uDC00"}')).toBe(false);
});

test('signoffActVersion returns null for prototype stage keys', () => {
  expect(signoffActVersion({
    value: { stage: '__proto__' },
    source: { selector: { kind: 'rig', version: 1 } },
  } as unknown as Parameters<typeof signoffActVersion>[0])).toBeNull();
  expect(signoffActVersion({
    value: { stage: 'toString' },
    source: { selector: { kind: 'rig', version: 1 } },
  } as unknown as Parameters<typeof signoffActVersion>[0])).toBeNull();
});

test('pinPathIsConfined rejects symlink/../target and raw traversal segments', () => {
  const root = makeTemp('create-pin-confine-');
  const outside = makeTemp('create-pin-outside-');
  mkdirSync(join(root, 'sub'));
  writeFileSync(join(outside, 'secret.txt'), 'nope');
  symlinkSync(outside, join(root, 'sub', 'link'));
  writeFileSync(join(root, 'ok.txt'), 'ok');

  expect(pinPathIsConfined(root, 'ok.txt')).toBe(true);
  expect(pinPathIsConfined(root, 'sub/link/../ok.txt')).toBe(false);
  expect(pinPathIsConfined(root, 'sub/link/secret.txt')).toBe(false);
  expect(pinPathIsConfined(root, 'a\\b.txt')).toBe(false);
  expect(pinPathIsConfined(root, './ok.txt')).toBe(false);
  expect(pinPathIsConfined(root, 'sub//ok.txt')).toBe(false);
});

test('readPins rejects sparse arrays and blank fields', () => {
  const digest = 'a'.repeat(64);
  const sparse: Json[] = [];
  sparse[1] = {
    member: 'm1',
    version: 1,
    rigs: [{ variant: 'default', files: [{ role: 'rig', path: 'rig.json', sha256: digest }] }],
  };
  const sparseRefusals: Finding[] = [];
  readPins(sparse, 1, new Set(), sparseRefusals);
  expect(sparseRefusals.some(f => f.code === 'PIN_MALFORMED')).toBe(true);

  const badRefusals: Finding[] = [];
  readPins([
    { member: '', version: 1, rigs: [{ variant: 'default', files: [{ role: 'rig', path: 'r.json', sha256: digest }] }] },
    { member: 'm2', version: 1, rigs: [{ variant: 'default', files: [{ role: '', path: 'r.json', sha256: digest }] }] },
    { member: 'm3', version: 1, rigs: [{ variant: '', files: [{ role: 'rig', path: 'r.json', sha256: digest }] }] },
    { member: 'm4', version: 1, rigs: [{ variant: 'default', files: [{ role: 'rig', path: 'r.json', sha256: digest }] }] },
  ], 1, new Set(), badRefusals);
  expect(badRefusals.filter(f => f.code === 'PIN_MALFORMED').length).toBe(3);
});

test('isPublicationPath rejects lone surrogates', () => {
  expect(isPublicationPath('outputs/parts/rig.json')).toBe(true);
  expect(isPublicationPath('outputs/parts/\uD800.json')).toBe(false);
});

test('recordOptionSets rejects arrays, empty ids, duplicates, and reports 2 to 64 range', () => {
  expect(() => recordOptionSets({
    kind: 'option-set',
    questionId: 'q1',
    setId: 's1',
    sets: [{ questionId: 'q1', setId: 's1' }],
  } as Parameters<typeof recordOptionSets>[0])).toThrow('2 to 64 sets');

  expect(() => recordOptionSets({
    kind: 'option-set',
    questionId: 'q1',
    setId: 's1',
    sets: [{ questionId: 'q1', setId: 's1' }, ['q2', 's2']],
  } as unknown as Parameters<typeof recordOptionSets>[0])).toThrow(Refusal);

  expect(() => recordOptionSets({
    kind: 'option-set',
    questionId: 'q1',
    setId: 's1',
    sets: [{ questionId: 'q1', setId: 's1' }, { questionId: 'q1', setId: 's1' }],
  } as Parameters<typeof recordOptionSets>[0])).toThrow(expect.objectContaining({ code: 'JOB_OPTION_SET_DUPLICATE' }));
});

test('decodeRecordJson, motion seam policy, and keypoints receipt reject duplicate keys and invalid UTF-8', () => {
  const dup = Buffer.from('{"a":1,"a":2}', 'utf8');
  const badUtf8 = Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]);
  expect(() => decodeRecordJson(dup)).toThrow();
  expect(() => decodeRecordJson(badUtf8)).toThrow();

  const dir = makeTemp('create-seam-receipt-');
  mkdirSync(join(dir, 'specs/motion'), { recursive: true });
  writeFileSync(join(dir, 'specs/motion/loop-seam.json'), '{"channel_delta":1,"channel_delta":2,"pixels_above":0,"warmup_cap":0}');
  expect(readMotionLoopSeamPolicy(dir).finding?.code).toBe('MOTION_LOOP_SEAM_POLICY_INVALID');

  const kpBytes = Buffer.from('{}');
  const cfgBytes = Buffer.from('{}');
  writeFileSync(join(dir, 'kp.json'), kpBytes);
  writeFileSync(join(dir, 'cfg.json'), cfgBytes);
  writeFileSync(join(dir, 'receipt.json'), '{"spec":"rig-parts-propose-write-config/1","spec":"rig-parts-propose-write-config/1"}');
  expect(() => bindRigKeypointsReceipt(dir, 'receipt.json', 'kp.json', { path: 'cfg.json', sha256: sha(cfgBytes) }))
    .toThrow(expect.objectContaining({ code: 'RIG_KEYPOINTS_RECEIPT_INVALID' }));
});

test('unmetChecks rejects non-string SOURCE_EXPOSURE status', () => {
  expect(() => unmetChecks({
    bar_outcomes: {},
    SOURCE_EXPOSURE: { status: ['FAIL'] },
  } as unknown as JsonObject)).toThrow('invalid SOURCE_EXPOSURE status');
});

test('cli quotes empty or control-character unknown commands and refuses prototype keys', () => {
  const run = (argv: string[]) => {
    const stderr: string[] = [];
    const orig = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderr.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stderr.write;
    try {
      return { exit: main(argv, Date.UTC(2026, 10, 28)), stderr: stderr.join('') };
    } finally {
      process.stderr.write = orig;
    }
  };
  const empty = run(['']);
  expect(empty.exit).toBe(2);
  expect(empty.stderr).toContain('no command named ""');

  const proto = run(['__proto__']);
  expect(proto.exit).toBe(2);
  expect(proto.stderr).toContain('UNKNOWN_COMMAND:');
});
