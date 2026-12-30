import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, formatReport, type CheckReport } from '../src/check.ts';
import { currentFindings, currentHash, currentMotionSetBinding, currentShapeFindings, legacyMotionProvenance, outputSetHash, treeFiles, verifiedLegacyMotionProvenance } from '../src/current.ts';
import { type JsonObject } from '../src/templates.ts';
import { now, outputs, frame, config, acceptedLegacyFixture, postVersion, adoptDownstream, staleOutputs, stagedRig } from './record-adopt-fixture.ts';

test('adopts accepted co-registered motion with a normalized attestation and preserves frozen bytes', () => {
  const f = acceptedLegacyFixture();
  const inventory = treeFiles(f.dir, `${outputs}/idle`);
  const normalized = outputSetHash(inventory.map(file => ({ ...file, path: file.path.replace(`${outputs}/idle/`, 'outputs/motion/') })));
  const motion = f.record('motion');
  const provenance = { kind: 'legacy-co-registration', version: 4, registration: 'versions[v4].registration',
    model_sha256: f.version.outputs[0]!.sha256, frames_sha256: f.frames.sha256, files_sha256: normalized };
  expect(motion.provenance).toEqual(provenance);
  expect(motion.files_sha256).toBe(outputSetHash(inventory));
  expect(motion.files_sha256).not.toBe(normalized);
  const project = f.load();
  expect(legacyMotionProvenance(project)).toEqual(provenance);
  expect(verifiedLegacyMotionProvenance(f.dir, project)).toEqual(provenance);
  const report = checkProject(f.dir, project, { now });
  expect(report.current_motion_provenance).toEqual(provenance);
  expect(formatReport(report)).toContain('INFO CURRENT_MOTION_PROVENANCE_VERIFIED');
  expect(currentMotionSetBinding(f.dir, project)).toEqual({ path: `${outputs}/idle`, sha256: normalized });
  expect(currentHash(f.dir, `${outputs}/idle`)).toBe(normalized);
  expect(treeFiles(f.dir, `${outputs}/idle`)).toEqual(inventory);
  expect(existsSync(join(f.dir, 'outputs/motion'))).toBe(false);

  f.write(f.receipt.path, 'changed run receipt');
  expect(currentHash(f.dir, `${outputs}/idle`)).toBe(normalized);
  expect(currentMotionSetBinding(f.dir, project)).toBeUndefined();
  expect(checkProject(f.dir, project, { now }).refusals).toContainEqual(expect.objectContaining({ code: 'CURRENT_MOTION_PROVENANCE_INVALID' }));
  f.write(f.receipt.path, '{}');
  f.write(f.png.path, 'changed frame');
  expect(currentHash(f.dir, `${outputs}/idle`)).not.toBe(normalized);
  expect(verifiedLegacyMotionProvenance(f.dir, project)).toBeUndefined();
});

test('derives compatible old motion and backfills provenance once without changing bindings or output bytes', () => {
  const f = acceptedLegacyFixture();
  const motion = f.record('motion');
  const { provenance, ...oldMotion } = motion;
  f.project.current = { motion: oldMotion };
  f.save();
  const legacyBytes = treeFiles(f.dir, outputs);
  const oldCheck = checkProject(f.dir, undefined, { now });
  expect(oldCheck.current_motion_provenance).toEqual(provenance as JsonObject);
  expect(f.record('motion')).toEqual(motion);
  const backfilled = f.original();
  expect(f.record('motion')).toEqual(motion);
  expect(f.original()).toEqual(backfilled);
  expect(treeFiles(f.dir, outputs)).toEqual(legacyBytes);
  const newCheck = checkProject(f.dir, undefined, { now });
  expect(newCheck.refusals).toEqual(oldCheck.refusals);
  expect(newCheck.warnings).toEqual(oldCheck.warnings);
});

test.each(['no-acceptance', 'wrong-idle-binding', 'incomplete-sidecar'] as const)('retains old motion adoption behavior when legacy provenance is ineligible (%s)', defect => {
  const f = acceptedLegacyFixture();
  if (defect === 'no-acceptance') f.version.verdicts = [];
  if (defect === 'wrong-idle-binding') f.version.registration.idle.sha256 = '0'.repeat(64);
  if (defect === 'incomplete-sidecar') {
    const frames = f.write(frame, '{"spec":"rigc-frames/1","sets":[{"animation":"idle","dir":"idle@1fps","fps":1,"written":2}]}');
    f.version.registration.idle.sha256 = frames.sha256;
    f.version.outputs = f.version.outputs.map(file => file.path === frames.path ? frames : file);
  }
  f.save();
  const motion = f.record('motion');
  expect(motion.provenance).toBeUndefined();
  const project = f.load();
  if (defect !== 'incomplete-sidecar') expect(legacyMotionProvenance(project)).toBeUndefined();
  expect(verifiedLegacyMotionProvenance(f.dir, project)).toBeUndefined();
  const report = checkProject(f.dir, project, { now });
  expect(report.current_motion_provenance).toBeUndefined();
  expect(report.refusals.map(finding => finding.code)).not.toContain('CURRENT_MOTION_PROVENANCE_INVALID');
  const saved = f.original();
  expect(() => f.record('motion')).toThrow(expect.objectContaining({ code: 'RECORD_ADOPT_CURRENT_EXISTS' }));
  expect(f.original()).toEqual(saved);
});

test('explicit motion provenance is closed and must use the normalized digest', () => {
  const f = acceptedLegacyFixture();
  const motion = f.record('motion');
  const provenance = motion.provenance as JsonObject;
  const project = f.load();
  for (const invalid of [null, { ...provenance, extra: true }, { ...provenance, files_sha256: motion.files_sha256! }, { ...provenance, registration: 'versions[v5].registration' }]) {
    expect(currentShapeFindings('motion', { ...motion, provenance: invalid }, project)).toContainEqual(expect.objectContaining({
      code: 'CURRENT_MOTION_PROVENANCE_INVALID', path: 'current.motion.provenance',
    }));
  }
});

test('an adopted motion root propagates staleness by its frame set and through its adopted rig', () => {
  const f = acceptedLegacyFixture();
  f.project.versions = [f.version, postVersion(f)];
  f.save();
  f.record('rig');
  f.record('motion');
  const direction = f.record('direction');
  const project = f.load();
  const motion = currentMotionSetBinding(f.dir, project)!;
  (project.current as JsonObject).direction = { ...direction, built_from: [motion] };
  const stale = () => {
    const warnings: CheckReport['warnings'] = [];
    currentFindings(f.dir, project, warnings);
    return warnings.filter(finding => finding.code === 'OUTPUT_STALE');
  };
  expect(stale()).toEqual([]);
  f.write(config, '{"changed":true}');
  // Remove the numbered post's direct rig dependency to exercise propagation through built_from.
  (project.versions as JsonObject[])[1]!.rig_version = null;
  expect(stale()).toContainEqual(expect.objectContaining({ path: 'current.direction', message: expect.stringContaining('upstream motion is stale') }));
  f.write(config, '{}');
  f.write(f.png.path, 'different frame');
  expect(stale()).toContainEqual(expect.objectContaining({ path: 'current.direction', message: expect.stringContaining(`${motion.path} now hashes`) }));
});

test('adopted motion and direction can be current before any rig is adopted', () => {
  const f = adoptDownstream();
  expect((JSON.parse(f.original().toString()) as JsonObject).current).not.toHaveProperty('rig');
  expect(staleOutputs(f.dir)).toEqual([]);
});

test('adopted motion and direction stay current with a matching adopted rig', () => {
  const f = adoptDownstream();
  expect(f.record('rig').adopted).toEqual({ version: 4 });
  expect(staleOutputs(f.dir)).toEqual([]);
});

test('adopted motion and direction inherit staleness from their matching adopted rig', () => {
  const f = adoptDownstream();
  f.record('rig');
  f.write(config, '{"changed":true}');
  expect(staleOutputs(f.dir)).toEqual([
    expect.objectContaining({ path: 'current.rig', message: expect.stringContaining(config) }),
    expect.objectContaining({ path: 'current.motion', message: expect.stringContaining('upstream rig is stale') }),
    expect.objectContaining({ path: 'current.direction', message: expect.stringContaining('upstream rig is stale') }),
  ]);
});

test('rebuilding an adopted rig canonically stales adopted motion and direction while the legacy bytes survive', () => {
  const f = adoptDownstream();
  f.record('rig');
  const legacyFiles = treeFiles(f.dir, 'outputs');
  const rig = f.record('rig', stagedRig(f).args);
  expect(rig).not.toHaveProperty('adopted');
  expect(treeFiles(f.dir, 'outputs').filter(file => file.path.startsWith('outputs/v'))).toEqual(legacyFiles);
  expect(staleOutputs(f.dir)).toEqual(['motion', 'direction'].map(kind => expect.objectContaining({
    path: `current.${kind}`, message: expect.stringContaining('requires upstream rig v4 (current.rig is canonical)'),
  })));
});
