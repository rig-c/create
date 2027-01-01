import { expect } from 'bun:test';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Finding } from '../src/check.ts';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import { checkProject, testClock } from './clock.ts';
import { FROZEN_RUN_SPECS, RUN_RECORD_SINCE, validateRunRecord } from '../src/run-record.ts';
import type { JsonObject } from '../src/templates.ts';
import { fixture, obj } from './fixtures.ts';
import { seedRetainedRigVersion } from './numbered-seed.ts';
import { coreRunRecord, partsCheckRunRecord, partsRunRecord } from './run-record-fixtures.ts';

const frozen = join(import.meta.dir, 'fixtures/rig-registration');

function put(dir: string, path: string, value: unknown): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
}

export function registrationCases(roots: string[]) {
  function setup(at = '2026-11-08T00:00:00Z') {
    const dir = fixture(project => {
      project.stage = 'interview';
      project.signoffs = [];
      project.versions = [];
      project.reopens = [];
      for (const step of obj(project.plan).steps as JsonObject[]) step.status = 'pending';
    });
    roots.push(dirname(dir));
    testClock.set(new Date(at));
    for (const path of ['outputs', 'derived/review']) rmSync(join(dir, path), { recursive: true, force: true });
    cpSync(frozen, join(dir, 'source'), { recursive: true });
    put(dir, 'source/config.json', { key: 'synthetic', requirements: 'requirements.json' });
    put(dir, 'source/requirements.json', { spec: 'spine-parts-requirements/1', fps: 4, requirements: [], setup_painting: { required: true } });
    put(dir, 'source/adapter.json', []);
    put(dir, 'source/parts/parts.json', { rig_size: [8, 16], scale_rig_per_source: 1, ghost_px: {},
      parts: [{ name: 'rectangle', from: 'painting:rectangle', x: 0, y: 0, w: 8, h: 16,
        opaque_px: 128, projected_core_px: 128, source_px_taken: 128, refused_drift_px: 0, merged_px: 0, seam_override_px: 0 }] });
    mkdirSync(join(dir, 'source/parts/parts'), { recursive: true });
    cpSync(join(dir, 'source/rig/images/rectangle.png'), join(dir, 'source/parts/parts/rectangle.png'));
    put(dir, 'source/parts-run.json', partsRunRecord());
    put(dir, 'source/core-run.json', coreRunRecord());
    const model = readFileSync(join(dir, 'source/build/skeleton.model.json'));
    put(dir, 'source/check.json', { spec: 'rig-parts-check/1', bar_outcomes: { gate: { status: 'PASS' } },
      build: { model_sha256: new Bun.CryptoHasher('sha256').update(model).digest('hex') } });
    const baseArgs = ['1', dir, '--parts', 'source/parts', '--rig', 'source/rig', '--build', 'source/build', '--idle', 'source/idle',
      '--config', 'source/config.json', '--path-adapter', 'source/adapter.json', '--compile-report', 'source/compile-report.json',
      '--check-report', 'source/check.json',
      '--toolchain-lock', 'source/package-lock.json', '--at-source', 'source/at-source.json', '--at-pointer', '/finished_at', '--by', 'registrant', '--json'];
    const args = [...baseArgs, '--run-record', 'source/parts-run.json', '--run-record', 'source/core-run.json'];
    const load = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    return { dir, baseArgs, args, load };
  }

  return {
    bindsRunsInOrder() {
      const { dir, baseArgs, load } = setup();
      const result = seedRetainedRigVersion([...baseArgs, '--run-record', 'source/core-run.json', '--run-record', 'source/parts-run.json'], testClock.now());
      expect(result.exit).toBe(0);
      const version = JSON.parse(result.stdout) as JsonObject;
      const registration = obj(version.registration);
      expect(obj(registration.toolchain).kind).toBe('npm-lock-v3');
      const runs = registration.runs as JsonObject[];
      expect(runs.map(r => r.spec)).toEqual(['rigc-run/1', 'rig-run/1']);
      for (const run of runs) {
        const source = obj(run.source);
        expect(typeof source.path).toBe('string');
        expect(typeof source.sha256).toBe('string');
        expect(existsSync(join(dir, String(source.path)))).toBe(true);
      }
      const warnings: Finding[] = [];
      expect(rigRegistrationFindings(dir, load(), warnings)).toEqual([]);
      expect(warnings).toEqual([]);
      expect(checkProject(dir, load()).refusals).toEqual([]);
    },

    rejectsUnknownSpec() {
      const { dir, args, load } = setup();
      expect(() => validateRunRecord(Buffer.from(JSON.stringify({ ...partsRunRecord(), spec: 'rig-run/2' })), 'runs[0]', { specs: FROZEN_RUN_SPECS }))
        .toThrow(expect.objectContaining({ code: 'RUN_RECORD_SPEC_UNKNOWN' }));
      seedRetainedRigVersion(args, testClock.now());
      const project = load();
      const runs = obj((project.versions as JsonObject[])[0]!.registration).runs as JsonObject[];
      runs[0]!.spec = 'unknown-run/1';
      expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RUN_RECORD_SPEC_UNKNOWN');
      expect(checkProject(dir, project).refusals.map(f => f.code)).toContain('RUN_RECORD_SPEC_UNKNOWN');
    },

    rejectsHashMismatch() {
      const { dir, args, load } = setup();
      seedRetainedRigVersion(args, testClock.now());
      const project = load();
      const runs = obj((project.versions as JsonObject[])[0]!.registration).runs as JsonObject[];
      const targetPath = String(obj(runs[0]!.source).path);
      const originalBytes = readFileSync(join(dir, targetPath));

      writeFileSync(join(dir, targetPath), `${originalBytes.toString()} `);
      expect(rigRegistrationFindings(dir, load()).map(f => f.code)).toEqual(['RUN_RECORD_HASH_MISMATCH']);
      expect(checkProject(dir, load()).refusals.map(f => f.code)).toContain('RUN_RECORD_HASH_MISMATCH');

      writeFileSync(join(dir, targetPath), originalBytes);
      obj(runs[0]!.source).sha256 = 'f'.repeat(64);
      expect(rigRegistrationFindings(dir, project).map(f => f.code)).toEqual(['RUN_RECORD_HASH_MISMATCH']);
    },

    rejectsMissingCoreRole() {
      const { dir, args, load } = setup();
      seedRetainedRigVersion(args, testClock.now());
      const project = load();
      const registration = obj((project.versions as JsonObject[])[0]!.registration);
      const coreEntry = (registration.runs as JsonObject[]).find(r => r.spec === 'rigc-run/1')!;
      const source = obj(coreEntry.source);
      const badBytes = Buffer.from(`${JSON.stringify(coreRunRecord({
        inputs: [{ role: 'rig', path: '../rig/rig.json', sha256: '5'.repeat(64) }],
      }), null, 2)}\n`);
      const badSha = new Bun.CryptoHasher('sha256').update(badBytes).digest('hex');
      writeFileSync(join(dir, String(source.path)), badBytes);
      source.sha256 = badSha;
      source.bytes = badBytes.length;
      const fileEntry = (registration.files as JsonObject[]).find(f => f.path === source.path)!;
      fileEntry.sha256 = badSha;
      expect(rigRegistrationFindings(dir, project).map(f => f.code)).toEqual(['RUN_RECORD_ROLE_INVALID']);
      expect(checkProject(dir, project).refusals.map(f => f.code)).toContain('RUN_RECORD_ROLE_INVALID');
    },

    rejectsDuplicateRuns() {
      const { dir, args, load } = setup();
      seedRetainedRigVersion(args, testClock.now());
      const project = load();
      const runs = obj((project.versions as JsonObject[])[0]!.registration).runs as JsonObject[];
      runs.push(structuredClone(runs[0]!));
      expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RUN_RECORD_MALFORMED');
    },

    enforcesRunRecordSince() {
      expect(RUN_RECORD_SINCE).toBe('2026-11-08T00:00:00Z');

      const beforeSince = setup('2026-11-07T23:59:59Z');
      const res = seedRetainedRigVersion(beforeSince.baseArgs, testClock.now());
      expect(res.exit).toBe(0);
      const preProject = beforeSince.load();
      expect(obj((preProject.versions as JsonObject[])[0]!.registration).runs).toBeUndefined();
      const preWarnings: Finding[] = [];
      expect(rigRegistrationFindings(beforeSince.dir, preProject, preWarnings)).toEqual([]);
      expect(preWarnings.map(f => f.code)).toEqual(['RUN_RECORD_REQUIRED']);
      const preCheck = checkProject(beforeSince.dir, preProject);
      expect(preCheck.warnings.map(f => f.code)).toContain('RUN_RECORD_REQUIRED');
      expect(preCheck.refusals.map(f => f.code)).not.toContain('RUN_RECORD_REQUIRED');

      obj((preProject.versions as JsonObject[])[0]!.registration).at = '2026-11-08T00:00:00Z';
      const postWarnings: Finding[] = [];
      expect(rigRegistrationFindings(beforeSince.dir, preProject, postWarnings).map(f => f.code)).toEqual(['RUN_RECORD_REQUIRED']);
      expect(postWarnings).toEqual([]);
      expect(checkProject(beforeSince.dir, preProject).refusals.map(f => f.code)).toContain('RUN_RECORD_REQUIRED');
    },

    rejectsVersionTwo() {
      const { dir, args, load } = setup();
      seedRetainedRigVersion(args, testClock.now());
      const project = load();
      const registration = obj((project.versions as JsonObject[])[0]!.registration);
      const run = (registration.runs as JsonObject[])[0]!;
      const source = obj(run.source);
      const v2Bytes = Buffer.from(`${JSON.stringify(partsCheckRunRecord(), null, 2)}\n`);
      const v2Sha = new Bun.CryptoHasher('sha256').update(v2Bytes).digest('hex');
      writeFileSync(join(dir, String(source.path)), v2Bytes);
      source.sha256 = v2Sha;
      run.spec = 'rig-run/2';
      const fileEntry = (registration.files as JsonObject[]).find(f => f.path === source.path)!;
      fileEntry.sha256 = v2Sha;
      expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RUN_RECORD_SPEC_UNKNOWN');
    },

    rejectsVersionThree() {
      const { dir, args, load } = setup();
      seedRetainedRigVersion(args, testClock.now());
      const project = load();
      const runs = obj((project.versions as JsonObject[])[0]!.registration).runs as JsonObject[];
      runs[0]!.spec = 'rig-run/3';
      expect(checkProject(dir, project).refusals.map(f => f.code)).toContain('RUN_RECORD_SPEC_UNKNOWN');
    },
  };
}
