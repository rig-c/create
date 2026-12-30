import { describe, expect, test } from 'bun:test';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TURN_OPTIONS, TURN_QUESTION } from '../src/waypoints.ts';
import { depthPlanFindings, registeredDepthPartsMatch, rigRegistrationFindings } from '../src/rig-version.ts';
import { testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { registerCleanup, put, seedRig, depthSetup } from './helpers/rig-version.ts';

registerCleanup();

describe('#514 producer depth bindings in frozen registration reader', () => {
  function acceptedDepthSetup(predepth = false) {
    const base = depthSetup();
    const acceptedPath = predepth ? 'source/assembled' : 'source/parts';
    if (predepth) {
      cpSync(join(base.dir, 'source/parts'), join(base.dir, acceptedPath), { recursive: true });
      const assembled = JSON.parse(readFileSync(join(base.dir, acceptedPath, 'parts.json'), 'utf8'));
      delete assembled.parts[0].depth;
      writeFileSync(join(base.dir, acceptedPath, 'parts.json'), JSON.stringify(assembled));
    }
    const project = base.load();
    project.drafts = [{ id: 'synthetic-depth', parts: { path: acceptedPath } }];
    project.signoffs = [
      { stage: 'parts-review', checkpoint: null, draft_id: 'synthetic-earlier', by: 'user', at: '2026-11-06T00:00:00Z', verbatim: 'Approve the earlier synthetic parts.' },
      { stage: 'parts-review', checkpoint: null, draft_id: 'synthetic-depth', by: 'user', at: '2026-11-07T00:00:00Z', verbatim: 'Approve these synthetic parts.' },
    ];
    put(base.dir, 'project.json', project);
    return { ...base, acceptedPath };
  }

  test('#567 accepted depth output binds the applied source and matches registered depth parts', () => {
    const { dir, args, load, acceptedPath } = acceptedDepthSetup();
    const source = readFileSync(join(dir, acceptedPath, 'parts.json'));
    const manifest = readFileSync(join(dir, 'source/manifest.json'));
    const report = readFileSync(join(dir, 'source/parts/depth-report.json'));
    const sheets = readFileSync(join(dir, 'source/rig/depth_sheets.json'));
    expect(JSON.parse(manifest.toString()).partsSha256).not.toBe(jobHash(source));
    expect(seedRig(args).exit).toBe(0);
    const project = load(), version = obj(arr(project.versions)[0]);
    const registration = obj(version.registration), depth = obj(registration.depth);
    const output = arr(version.outputs).map(obj).find(file => file.path === 'outputs/v1/out/parts.json')!;
    expect(depth.route).toBe('per-part');
    expect(depth.source_parts_applied).toBe(true);
    expect(obj(depth.source_parts).sha256).toBe(output.sha256);
    expect(readFileSync(join(dir, String(obj(depth.source_parts).path)))).toEqual(source);
    expect(readFileSync(join(dir, String(output.path)))).toEqual(source);
    for (const [field, bytes] of [['manifest', manifest], ['report', report], ['sheets', sheets]] as const) {
      expect(readFileSync(join(dir, String(obj(depth[field]).path)))).toEqual(bytes);
    }
    expect(rigRegistrationFindings(dir, project)).toEqual([]);
    expect(registeredDepthPartsMatch(dir, version, jobHash(source), String(output.sha256))).toBe(true);
  });

  test.each(['partsSha256', 'manifestSha256'] as const)('#567 applied source still rejects a resealed report with wrong %s', field => {
    const { dir, args, load, acceptedPath } = acceptedDepthSetup();
    const acceptedSha256 = jobHash(readFileSync(join(dir, acceptedPath, 'parts.json')));
    expect(seedRig(args).exit).toBe(0);
    const project = load(), version = obj(arr(project.versions)[0]);
    const registration = obj(version.registration), depth = obj(registration.depth);
    const output = arr(version.outputs).map(obj).find(file => file.path === 'outputs/v1/out/parts.json')!;
    const binding = obj(depth.report);
    const report = JSON.parse(readFileSync(join(dir, String(binding.path)), 'utf8'));
    report[field] = 'e'.repeat(64);
    const bytes = Buffer.from(`${JSON.stringify(report)}\n`);
    writeFileSync(join(dir, String(binding.path)), bytes);
    binding.sha256 = jobHash(bytes);
    for (const file of arr(registration.files).map(obj)) if (file.path === binding.path) file.sha256 = binding.sha256;
    expect(depth.source_parts_applied).toBe(true);
    expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
    expect(registeredDepthPartsMatch(dir, version, acceptedSha256, String(output.sha256))).toBe(false);
  });

  test('#567 predepth accepted source retains exact bytes and the original depth binding', () => {
    const { dir, args, load, acceptedPath } = acceptedDepthSetup(true);
    const source = readFileSync(join(dir, acceptedPath, 'parts.json'));
    const applied = readFileSync(join(dir, 'source/parts/parts.json'));
    expect(seedRig(args).exit).toBe(0);
    const project = load(), version = obj(arr(project.versions)[0]);
    const depth = obj(obj(version.registration).depth);
    expect(depth.source_parts_applied).toBeUndefined();
    expect(readFileSync(join(dir, String(obj(depth.source_parts).path)))).toEqual(source);
    expect(readFileSync(join(dir, 'outputs/v1/out/parts.json'))).toEqual(applied);
    expect(obj(depth.source_parts).sha256).toBe(jobHash(source));
    expect(JSON.parse(readFileSync(join(dir, String(obj(depth.manifest).path)), 'utf8')).partsSha256).toBe(jobHash(source));
    expect(rigRegistrationFindings(dir, project)).toEqual([]);
    expect(registeredDepthPartsMatch(dir, version, jobHash(source), jobHash(applied))).toBe(true);
  });

  test('retains per-part manifest/report/sheets by exact bytes and checks their producer spec', () => {
    const { dir, args, load } = depthSetup();
    const source = readFileSync(join(dir, 'source/manifest.json'));
    expect(seedRig(args).exit).toBe(0);
    const version = obj(arr(load().versions)[0]);
    const depth = obj(obj(version.registration).depth);
    expect(depth.route).toBe('per-part');
    expect(readFileSync(join(dir, String(obj(depth.manifest).path)))).toEqual(source);
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
    writeFileSync(join(dir, String(obj(depth.manifest).path)), '{}');
    expect(rigRegistrationFindings(dir, load()).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
  });

  test('a synthetic answer to the new turn/view question drives the depth plan and positive registration', () => {
    const { dir, args, load } = depthSetup();
    const chosen = TURN_OPTIONS[1];
    const p = load();
    arr(obj(p.interview).waypoints).push({
      id: 'turn', config: ['turn', 'depth'], prompts: [{ id: 'view', text: TURN_QUESTION }], history: [],
      guide: { delegated: false, by: 'synthetic-owner', at: '2026-11-14T01:00:00Z', verbatim: chosen.label, source: 'synthetic new-question fixture', value: { ...chosen.fragment }, asks: [{ id: 'view', state: 'user' }] },
    });
    arr(obj(p.plan).steps).push({ id: 'turn', phase: 'rig', order: 2.5, rests_on: ['turn'], status: 'pending', does: 'Prepare and apply depth before rig', produces: 'Producer depth reports', bar: 'Producer depth files are bound', checkpoint_proposed: false, checkpoint: null });
    writeFileSync(join(dir, 'project.json'), JSON.stringify(p));
    put(dir, 'source/depth-citations.json', { turn: [{ entry: 'new synthetic head turn', guide: 'turn', quote: chosen.label, asks: ['view'] }] });
    put(dir, 'source/at-source.json', { finished_at: '2026-11-14T01:30:00Z' });
    testClock.set(new Date('2026-11-14T02:00:00Z'));
    expect(depthPlanFindings({ ...p, stage: 'rigging' }, [])).toEqual([]);
    expect(seedRig(args).exit).toBe(0);
    expect(obj(obj(obj(arr(load().versions)[0]).provenance).sections).turn).toEqual([{ entry: 'new synthetic head turn', guide: 'turn', quote: chosen.label, asks: ['view'] }]);
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
  });

  test('depth-only manifest enrichment is accepted, while changed art declarations are not', () => {
    const { dir, args, load } = depthSetup();
    expect(seedRig(args).exit).toBe(0);
    const p = load(), v = obj(arr(p.versions)[0]), registration = obj(v.registration), depth = obj(registration.depth);
    const original = JSON.parse(readFileSync(join(dir, 'source/parts/parts.json'), 'utf8'));
    delete original.parts[0].depth;
    const bytes = Buffer.from(JSON.stringify(original)), path = 'evidence/v1/registration/depth-source-parts.json';
    writeFileSync(join(dir, path), bytes);
    depth.source_parts = { path, sha256: jobHash(bytes) };
    arr(registration.files).push(depth.source_parts);
    const output = arr(v.outputs).map(obj).find(f => f.path === 'outputs/v1/out/parts.json')!;
    expect(registeredDepthPartsMatch(dir, v, jobHash(bytes), String(output.sha256))).toBe(true);
    original.parts[0].x += 1;
    const changed = Buffer.from(JSON.stringify(original)); writeFileSync(join(dir, path), changed);
    obj(depth.source_parts).sha256 = jobHash(changed);
    const reseal = (binding: JsonObject, value: JsonObject): void => {
      const b = Buffer.from(`${JSON.stringify(value)}\n`);
      writeFileSync(join(dir, String(binding.path)), b); binding.sha256 = jobHash(b);
      for (const row of arr(registration.files).map(obj)) if (row.path === binding.path) row.sha256 = binding.sha256;
    };
    const manifestBinding = obj(depth.manifest), reportBinding = obj(depth.report);
    const manifest = JSON.parse(readFileSync(join(dir, String(manifestBinding.path)), 'utf8')) as JsonObject;
    manifest.partsSha256 = jobHash(changed); reseal(manifestBinding, manifest);
    const report = JSON.parse(readFileSync(join(dir, String(reportBinding.path)), 'utf8')) as JsonObject;
    report.partsSha256 = jobHash(changed); report.manifestSha256 = manifestBinding.sha256!; reseal(reportBinding, report);
    expect(rigRegistrationFindings(dir, p)).toEqual([]);
    expect(registeredDepthPartsMatch(dir, v, jobHash(changed), String(output.sha256))).toBe(false);
  });

  test('per-layer route keeps the existing config.depth image binding without an inference manifest', () => {
    const { dir, args, load } = depthSetup(true);
    expect(seedRig(args).exit).toBe(0);
    const registration = obj(obj(arr(load().versions)[0]).registration);
    expect(obj(registration.depth).route).toBe('per-layer');
    expect(obj(registration.depth).manifest).toBeUndefined();
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
    expect(arr(registration.files).some(raw => obj(raw).path === 'evidence/v1/registration/inputs/depth/full/layers/rectangle/image')).toBe(true);
  });

  test('tampered depth manifest/report/sheets digests refuse in registration reader', () => {
    const { dir, args, load } = depthSetup();
    expect(seedRig(args).exit).toBe(0);
    const base = load();
    const reseal = (project: JsonObject, kind: 'manifest' | 'report' | 'sheets', edit: (doc: JsonObject) => void) => {
      const ver = obj(arr(project.versions)[0]);
      const reg = obj(ver.registration);
      const binding = obj(obj(reg.depth)[kind]);
      const doc = JSON.parse(readFileSync(join(dir, String(binding.path)), 'utf8')) as JsonObject;
      edit(doc);
      const b = Buffer.from(`${JSON.stringify(doc)}\n`);
      writeFileSync(join(dir, String(binding.path)), b);
      binding.sha256 = jobHash(b);
      for (const row of arr(reg.files).map(obj)) if (row.path === binding.path) row.sha256 = binding.sha256;
    };
    const origReport = readFileSync(join(dir, String(obj(obj(obj(obj(arr(base.versions)[0]).registration).depth).report).path)));
    const p1 = structuredClone(base);
    reseal(p1, 'report', doc => { doc.manifestSha256 = 'd'.repeat(64); });
    expect(rigRegistrationFindings(dir, p1).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
    writeFileSync(join(dir, String(obj(obj(obj(obj(arr(base.versions)[0]).registration).depth).report).path)), origReport);

    const origSheets = readFileSync(join(dir, String(obj(obj(obj(obj(arr(base.versions)[0]).registration).depth).sheets).path)));
    const p2 = structuredClone(base);
    reseal(p2, 'sheets', doc => { obj(obj(arr(doc.parts)[0]).depth).sources = [{ ...(arr(obj(obj(arr(doc.parts)[0]).depth).sources)[0] as JsonObject), sha256: 'e'.repeat(64) }]; });
    expect(rigRegistrationFindings(dir, p2).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
    writeFileSync(join(dir, String(obj(obj(obj(obj(arr(base.versions)[0]).registration).depth).sheets).path)), origSheets);
  });

  test.each(['sourceSha256', 'sheetSha256', 'mapSha256', 'inputSha256'] as const)('another rig %s cannot be paired with a retained depth report', field => {
    const { dir, args, load } = depthSetup();
    expect(seedRig(args).exit).toBe(0);
    const project = load();
    const reg = obj(obj(arr(project.versions)[0]).registration);
    const binding = obj(obj(reg.depth).report);
    const report = JSON.parse(readFileSync(join(dir, String(binding.path)), 'utf8')) as JsonObject;
    obj(arr(report.parts)[0])[field] = 'e'.repeat(64);
    const bytes = Buffer.from(`${JSON.stringify(report)}\n`);
    writeFileSync(join(dir, String(binding.path)), bytes);
    binding.sha256 = jobHash(bytes);
    for (const row of arr(reg.files).map(obj)) if (row.path === binding.path) row.sha256 = binding.sha256;
    expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
  });

  test.each(['partsSha256', 'recipeSha256', 'rigConfigSha256'] as const)('missing mandatory digest %s is invalid even when both retained reports omit it', field => {
    const { dir, args, load } = depthSetup();
    expect(seedRig(args).exit).toBe(0);
    const project = load();
    const reg = obj(obj(arr(project.versions)[0]).registration);
    const depth = obj(reg.depth);
    const manifestBinding = obj(depth.manifest);
    const reportBinding = obj(depth.report);
    const manifest = JSON.parse(readFileSync(join(dir, String(manifestBinding.path)), 'utf8')) as JsonObject;
    const report = JSON.parse(readFileSync(join(dir, String(reportBinding.path)), 'utf8')) as JsonObject;
    delete manifest[field];
    delete report[field];
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
    writeFileSync(join(dir, String(manifestBinding.path)), manifestBytes);
    manifestBinding.sha256 = jobHash(manifestBytes);
    report.manifestSha256 = manifestBinding.sha256;
    const reportBytes = Buffer.from(`${JSON.stringify(report)}\n`);
    writeFileSync(join(dir, String(reportBinding.path)), reportBytes);
    reportBinding.sha256 = jobHash(reportBytes);
    for (const row of arr(reg.files).map(obj)) {
      if (row.path === manifestBinding.path) row.sha256 = manifestBinding.sha256;
      if (row.path === reportBinding.path) row.sha256 = reportBinding.sha256;
    }
    expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
  });

  test('an unregistered depth rig before the boundary WARNs, and on the boundary refuses', () => {
    const { dir } = depthSetup();
    const configPath = 'source/config.json';
    const config = { path: configPath, sha256: jobHash(readFileSync(join(dir, configPath))) };
    for (const [at, count] of [['2026-11-13T23:59:59Z', 0], ['2026-11-14T00:00:00Z', 1]] as const) {
      const project: JsonObject = { versions: [{ n: 1, kind: 'rig', at, provenance: { config } }] };
      const warnings: import('../src/check.ts').Finding[] = [];
      const findings = rigRegistrationFindings(dir, project, warnings);
      expect(findings.filter(f => f.code === 'RIG_DEPTH_BINDING_MISSING')).toHaveLength(count);
      expect(warnings.filter(f => f.code === 'RIG_DEPTH_BINDING_MISSING')).toHaveLength(1 - count);
    }
  });
});
