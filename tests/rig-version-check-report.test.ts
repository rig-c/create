import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import { RIG_CHECK_REPORT_SINCE } from '../src/rig-check-report.ts';
import { checkProject, testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { registerCleanup, put, seedRig, setup, approveFrozenParts } from './helpers/rig-version.ts';

registerCleanup();

describe('#573 frozen Parts check report reader', () => {
  const path = 'versions[v1].registration.check_report';
  const source = 'source/check.json';
  const retained = 'evidence/v1/registration/check.json';
  const producer = 'rig-parts check --rig <rig dir> --parts <parts dir> --source <painting> --requirements <requirements file> --out <check dir>';
  const beforeGate = '2026-11-18T23:59:59.999Z';
  const reportFlag = ['--check-report', source];
  const barFailure = { code: 'RIG_CHECK_BAR_FAILED', path: `${path}.bar_outcomes["shared"]` };
  const lineFailure = { code: 'RIG_CHECK_LINE_UNMET', path: `${path}.requirements.lines["shared"]` };
  const unmeasurable = { code: 'RIG_CHECK_LINE_UNMET', path: `${path}.requirements.lines["unmeasured"]` };

  function withCheck(at: string) {
    const f = setup();
    if (at === RIG_CHECK_REPORT_SINCE) approveFrozenParts(f.dir, f.load(), f.args);
    testClock.set(new Date(at));
    const modelHash = jobHash(readFileSync(join(f.dir, 'source/build/skeleton.model.json')));
    const report: JsonObject = {
      spec: 'rig-parts-check/1', build: { model_sha256: modelHash },
      bar_outcomes: { gate: { status: 'PASS' }, loop: { status: 'SKIP', reason: 'no-idle' } },
      requirements: { lines: { steady: { status: 'PASS' } } },
    };
    const store = (): void => put(f.dir, source, report);
    const projectWithRegistration = () => {
      const project = f.load();
      return { project, registration: obj(obj(arr(project.versions)[0]).registration) };
    };
    return { ...f, modelHash, report, store, projectWithRegistration };
  }

  function redReport(report: JsonObject): void {
    obj(report.bar_outcomes).shared = { status: 'FAIL' };
    const lines = obj(obj(report.requirements).lines);
    lines.shared = { status: 'FAIL' };
    lines.unmeasured = { status: 'NOT MEASURABLE', reason: 'undefined in these frames' };
  }

  test.each([beforeGate, RIG_CHECK_REPORT_SINCE])('omission warns and never discovers a report at %s', at => {
    const f = withCheck(at);
    delete f.report.build;
    f.store();
    expect(seedRig(f.args).exit).toBe(0);
    expect(f.projectWithRegistration().registration.check_report).toBeUndefined();
    expect(existsSync(join(f.dir, retained))).toBe(false);
    const report = checkProject(f.dir);
    expect(report.warnings).toContainEqual({ code: 'RIG_CHECK_REPORT_MISSING', path, message: expect.stringContaining(producer) });
  });

  test.each([beforeGate, RIG_CHECK_REPORT_SINCE])('a retained spec-less report warns at %s', at => {
    const f = withCheck(at);
    delete f.report.spec;
    delete f.report.build;
    redReport(f.report);
    f.store();
    expect(seedRig([...f.args, ...reportFlag]).exit).toBe(0);
    expect(obj(f.projectWithRegistration().registration.check_report).spec).toBeNull();
    const checked = checkProject(f.dir);
    const finding = checked.warnings.find(w => w.code === 'RIG_CHECK_REPORT_SPEC_MISSING');
    expect(finding?.path).toBe(path);
    expect(finding?.message).toContain(producer);
    expect(finding!.message.includes('Parts release carrying #1372')).toBe(at === RIG_CHECK_REPORT_SINCE);
    expect(checked.warnings.filter(w => [barFailure.code, lineFailure.code].includes(w.code))).toEqual([]);
  });

  test('binds raw report bytes and matching model digest, preserving SKIP outside Review inputs', () => {
    const f = withCheck(RIG_CHECK_REPORT_SINCE);
    f.report.PASS = false;
    f.report.loop_max_diff = 99;
    f.store();
    const bytes = readFileSync(join(f.dir, source));
    expect(seedRig([...f.args, ...reportFlag]).exit).toBe(0);
    const { project, registration } = f.projectWithRegistration();
    expect(registration.check_report).toEqual({ path: retained, sha256: jobHash(bytes), bytes: bytes.length, spec: 'rig-parts-check/1' });
    expect(readFileSync(join(f.dir, retained))).toEqual(bytes);
    const version = obj(arr(project.versions)[0]);
    expect(arr(registration.files).map(row => obj(row).path)).not.toContain(retained);
    expect(arr(obj(version.review_package).files).some(row => String(obj(row).path).endsWith('/check.json'))).toBe(false);
    expect(rigRegistrationFindings(f.dir, project)).toEqual([]);
    obj(registration.check_report).spec = 'other/1';
    expect(checkProject(f.dir, project).refusals).toContainEqual({ code: 'RIG_CHECK_REPORT_INVALID', path, message: expect.stringContaining('recorded spec differs') });
    put(f.dir, retained, `${bytes.toString()}\n`);
    expect(checkProject(f.dir).refusals).toContainEqual({ code: 'RIG_CHECK_REPORT_INVALID', path, message: expect.stringContaining('bytes changed') });
  });

  test('spec’d report with missing or mismatched model digest refuses in registration reader', () => {
    const f = withCheck(RIG_CHECK_REPORT_SINCE);
    f.store();
    expect(seedRig([...f.args, ...reportFlag]).exit).toBe(0);
    const { project, registration } = f.projectWithRegistration();
    const badMissing = Buffer.from(`${JSON.stringify({ ...f.report, build: {} })}\n`);
    writeFileSync(join(f.dir, retained), badMissing);
    obj(registration.check_report).sha256 = jobHash(badMissing);
    obj(registration.check_report).bytes = badMissing.length;
    expect(rigRegistrationFindings(f.dir, project).map(r => r.code)).toContain('RIG_CHECK_REPORT_MODEL_HASH_INVALID');

    const wrongHash = jobHash('a different synthetic compiled model');
    const badMismatch = Buffer.from(`${JSON.stringify({ ...f.report, build: { model_sha256: wrongHash } })}\n`);
    writeFileSync(join(f.dir, retained), badMismatch);
    obj(registration.check_report).sha256 = jobHash(badMismatch);
    obj(registration.check_report).bytes = badMismatch.length;
    const mismatchFindings = rigRegistrationFindings(f.dir, project);
    expect(mismatchFindings.map(r => r.code)).toContain('RIG_CHECK_REPORT_MODEL_MISMATCH');
  });

  test('pre-contract reds warn individually, including array-free requirement names', () => {
    const f = withCheck(beforeGate);
    redReport(f.report);
    f.store();
    expect(seedRig([...f.args, ...reportFlag]).exit).toBe(0);
    const warnings: Parameters<typeof rigRegistrationFindings>[2] = [];
    expect(rigRegistrationFindings(f.dir, f.load(), warnings)).toEqual([]);
    expect(warnings.map(({ code, path }) => ({ code, path }))).toEqual([barFailure, lineFailure, unmeasurable]);
  });

  test('at the boundary only the owner-accepted typed keys clear findings', () => {
    const f = withCheck(RIG_CHECK_REPORT_SINCE);
    redReport(f.report);
    f.store();
    const args = [...f.args, ...reportFlag];
    const words = 'I accept the shared bar, the shared requirement, and the unmeasured requirement.\n';
    put(f.dir, 'source/words.txt', words);
    const chat = ['--check-accepted-by', 'user', '--owner-chat', 'source/words.txt', '--said-at', beforeGate, '--relayed-by', 'operator'];
    const all = [...args, '--accept-check-bar', 'shared', '--accept-check-line', 'shared', '--accept-check-line', 'unmeasured', ...chat];
    expect(seedRig(all).exit).toBe(0);
    const { project, registration } = f.projectWithRegistration();
    const binding = obj(registration.check_report);
    const authority = { by: 'user', owner_words: words, at: registration.at, said_at: beforeGate, relayed_by: 'operator', source: 'owner chat, relayed' };
    expect(binding.acceptances).toEqual([
      { kind: 'bar', id: 'shared', ...authority }, { kind: 'line', id: 'shared', ...authority }, { kind: 'line', id: 'unmeasured', ...authority },
    ]);
    expect(rigRegistrationFindings(f.dir, project)).toEqual([]);
    const invalidAcceptance = structuredClone(project);
    arr(obj(obj(obj(arr(invalidAcceptance.versions)[0]).registration).check_report).acceptances).push({ kind: 'bar', id: 'loop', ...authority });
    expect(rigRegistrationFindings(f.dir, invalidAcceptance).map(r => r.code)).toContain('RIG_CHECK_ACCEPTANCE_INVALID');
    delete obj(arr(binding.acceptances)[0]).owner_words;
    expect(rigRegistrationFindings(f.dir, project).map(finding => finding.code)).toEqual(['OWNER_CHAT_INVALID', barFailure.code]);
    delete binding.acceptances;
    const checkFindings = checkProject(f.dir, project).refusals;
    expect(checkFindings.filter(w => [barFailure.code, lineFailure.code].includes(w.code)).map(({ code, path }) => ({ code, path })))
      .toEqual([barFailure, lineFailure, unmeasurable]);
  });

  const exposureBlock = (status: string, unmeasured = false): JsonObject => ({
    status, instrument: 'synthetic renderer', reading: 'synthetic reading', max_px: status === 'REPORTED' ? null : 4, alternates: 'not measured',
    parts: unmeasured ? [] : ['torso'], texels: unmeasured ? {} : { torso: { hidden: 3, undecided: 1 } }, frames: unmeasured ? 0 : 2, animations: [],
    rows: unmeasured ? [] : [{ part: 'torso', state: 'hidden', px: status === 'FAIL' ? 9 : 2, frame: 'setup', animation: null, index: 0, time: 0 }],
    unmeasured: [],
    ...(unmeasured ? { reason: 'no part in parts.json carries a source_state_map' } : {}),
  });
  const exposureFailure = { code: 'RIG_CHECK_LINE_UNMET', path: `${path}.SOURCE_EXPOSURE` };

  test.each([
    ['REPORTED (no declared limit)', exposureBlock('REPORTED')],
    ['PASS', exposureBlock('PASS')],
    ['absent', undefined],
  ] as const)('a %s SOURCE_EXPOSURE line is met', (_name, block) => {
    const f = withCheck(RIG_CHECK_REPORT_SINCE);
    if (block !== undefined) f.report.SOURCE_EXPOSURE = block;
    f.store();
    expect(seedRig([...f.args, ...reportFlag]).exit).toBe(0);
    expect(rigRegistrationFindings(f.dir, f.load())).toEqual([]);
  });

  test.each([
    ['FAIL over the declared max_px', exposureBlock('FAIL')],
    ['FAIL unmeasured with a declared max_px', exposureBlock('FAIL', true)],
  ] as const)('a %s SOURCE_EXPOSURE line is unmet until the owner accepts it', (_name, block) => {
    const f = withCheck(RIG_CHECK_REPORT_SINCE);
    f.report.SOURCE_EXPOSURE = block;
    f.store();
    const args = [...f.args, ...reportFlag];
    const words = 'I accept the source exposure.\n';
    put(f.dir, 'source/words.txt', words);
    const chat = ['--check-accepted-by', 'user', '--owner-chat', 'source/words.txt', '--said-at', beforeGate, '--relayed-by', 'operator'];
    expect(seedRig([...args, '--accept-check-exposure', ...chat]).exit).toBe(0);
    const { project, registration } = f.projectWithRegistration();
    const binding = obj(registration.check_report);
    expect(arr(binding.acceptances).map(row => [obj(row).kind, obj(row).id])).toEqual([['exposure', 'SOURCE_EXPOSURE']]);
    expect(rigRegistrationFindings(f.dir, project)).toEqual([]);
    delete binding.acceptances;
    expect(checkProject(f.dir, project).refusals.filter(r => r.code === exposureFailure.code).map(({ code, path }) => ({ code, path })))
      .toEqual([exposureFailure]);
  });

  test('a pre-contract FAIL SOURCE_EXPOSURE warns; a malformed status is invalid', () => {
    const f = withCheck(beforeGate);
    f.report.SOURCE_EXPOSURE = exposureBlock('FAIL');
    f.store();
    expect(seedRig([...f.args, ...reportFlag]).exit).toBe(0);
    const warnings: Parameters<typeof rigRegistrationFindings>[2] = [];
    expect(rigRegistrationFindings(f.dir, f.load(), warnings)).toEqual([]);
    expect(warnings.map(({ code, path }) => ({ code, path }))).toEqual([exposureFailure]);
    const { project, registration } = f.projectWithRegistration();
    const badReport = Buffer.from(`${JSON.stringify({ ...f.report, SOURCE_EXPOSURE: { ...exposureBlock('PASS'), status: 'SKIP' } })}\n`);
    writeFileSync(join(f.dir, retained), badReport);
    obj(registration.check_report).sha256 = jobHash(badReport);
    obj(registration.check_report).bytes = badReport.length;
    expect(rigRegistrationFindings(f.dir, project).map(r => r.code)).toContain('RIG_CHECK_REPORT_INVALID');
  });
});
