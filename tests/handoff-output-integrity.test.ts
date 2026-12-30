import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CURRENT_PARTS_PUBLICATION_SINCE, DIRECTION_OUTPUT_INTEGRITY, DIRECTION_OUTPUT_INTEGRITY_SINCE, sha256 } from '../src/current.ts';
import { CURRENT_DIRECTION_PATH } from '../src/current-direction.ts';
import { jobHash, jobPrivateRoot, publicationVersionHash, writePrivateJson } from '../src/job-outbox.ts';
import { inspectCurrentPublication } from '../src/job-publication.ts';
import { MOTION_LOOP_SEAM_POLICY_PATH } from '../src/motion-loop-seam.ts';
import { type JsonObject } from '../src/templates.ts';
import { arr, copyLegacyCurrentExample, obj } from './fixtures.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import {
  DIRECTION_UNPUBLISHED,
  NOW,
  PARTS_CONFIG,
  PARTS_PUBLICATION,
  PARTS_STAGING,
  afterRecordedEvents,
  binding,
  checkedWithoutRefusals,
  cli,
  cliAt,
  currentProject,
  expectClean,
  expectHandoffOnlyRefusal,
  expectParity,
  findingKeys,
  load,
  offset,
  plantPartsPublicationTime,
  save,
  type FindingKey,
} from './handoff-refusal-parity-fixture.ts';

const DIRECTION_ROOT = 'outputs/direction';
const DIRECTION_REPORT = `${DIRECTION_ROOT}/check/check.json`;
const DIRECTION_CONTACT = `${DIRECTION_ROOT}/check/contact.png`;
const directionRecord = (dir: string) => obj(obj(load(join(dir, 'project.json')).current).direction);

function directionFileField(dir: string, filename: string): string {
  const index = arr(directionRecord(dir).files).findIndex(file => obj(file).path === filename);
  expect(index).toBeGreaterThanOrEqual(0);
  return `current.direction.files[${index}]`;
}

test('handoff and check refuse a changed direction report, missing file or missing output tree under #1488', () => {
  const dir = currentProject();
  // The optional seam policy independently checks the report. Exercise the general output check.
  rmSync(join(dir, MOTION_LOOP_SEAM_POLICY_PATH), { force: true });
  const staged = `${DIRECTION_ROOT}.next`;
  cpSync(join(dir, DIRECTION_ROOT), join(dir, staged), { recursive: true });
  writeFileSync(join(dir, staged, 'synthetic-evidence.txt'), 'Additional synthetic producer evidence.\n');
  const at = afterRecordedEvents(dir, DIRECTION_OUTPUT_INTEGRITY_SINCE);
  const recorded = cliAt(dir, at, {}, 'record', 'direction', '--from', staged, '--direction', CURRENT_DIRECTION_PATH);
  expect(recorded.code, recorded.stderr || recorded.stdout).toBe(0);
  expect(directionRecord(dir).at).toBe(at);
  // The re-recorded direction is not the one the acceptance cites until it is published and accepted again.
  expectParity(dir, [DIRECTION_UNPUBLISHED]);

  // The composed direction's motion-seams gate also binds the check report, so a
  // changed report refuses there as well. Integrity still names the record path.
  const seamsReport = { code: 'DIRECTION_MOTION_SEAMS_BINDING', path: 'outputs/direction/check/check.json' };
  const controls: [string, (copy: string) => void, FindingKey[]][] = [
    ['current.direction.report', copy => {
      const file = join(copy, DIRECTION_REPORT);
      const report = load(file);
      expect(report.PASS).toBe(true);
      report.PASS = false;
      save(file, report);
    }, [seamsReport]],
    ['current.direction.report', copy => appendFileSync(join(copy, DIRECTION_REPORT), '\n'), [seamsReport]],
    [directionFileField(dir, DIRECTION_CONTACT), copy => rmSync(join(copy, DIRECTION_CONTACT)), []],
    ['current.direction.files[0]', copy => renameSync(join(copy, DIRECTION_ROOT), join(copy, 'unavailable-direction')),
      [{ code: 'DIRECTION_MOTION_SEAMS_BINDING', path: 'outputs/direction/motion-seams/report.json' }]],
  ];
  for (const [path, damage, alsoRefused] of controls) {
    const copy = join(tempDir(), 'project');
    cpSync(dir, copy, { recursive: true });
    damage(copy);
    expectParity(copy, [{ code: DIRECTION_OUTPUT_INTEGRITY, path }, ...alsoRefused, DIRECTION_UNPUBLISHED]);
  }
});

test('handoff keeps the shared direction integrity warning for a pre-cutoff recording', () => {
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  expect(Date.parse(String(directionRecord(dir).at))).toBeLessThan(Date.parse(DIRECTION_OUTPUT_INTEGRITY_SINCE));
  expectClean(dir, { record: 'current.rig' });
  // Run records are excluded from files_sha256, so this leaves the historical target intact.
  const receipt = `${DIRECTION_ROOT}/compose-run.json`;
  const path = directionFileField(dir, receipt);
  rmSync(join(dir, receipt));
  const report = checkedWithoutRefusals(dir);
  const finding = report.warnings.find(row => row.code === DIRECTION_OUTPUT_INTEGRITY);
  expect(finding).toMatchObject({ code: DIRECTION_OUTPUT_INTEGRITY, path });
  const handedOff = cli(dir, 'handoff', '--json');
  expect(handedOff.code, handedOff.stderr || handedOff.stdout).toBe(0);
  expect(JSON.parse(handedOff.stdout).warnings).toContainEqual(finding);
});

test.each(['published_at', 'observed_at'] as const)('stored Parts publication uses %s and the signoff write cutoff', clock => {
  // This copy has fixed historical output times even after the current example is regenerated.
  const dir = join(tempDir(), 'project');
  copyLegacyCurrentExample(dir);
  const baselineWarnings = checkedWithoutRefusals(dir).warnings;
  const file = join(dir, 'project.json');
  const project = load(file);
  const legacy = structuredClone(project);
  const warning = plantPartsPublicationTime(dir, legacy, true, clock);
  save(file, legacy);
  expect(findingKeys(checkedWithoutRefusals(dir).warnings)).toEqual(findingKeys([...baselineWarnings, warning]));
  expectClean(dir, { record: 'current.rig' });

  const refusal = plantPartsPublicationTime(dir, project, false, clock);
  save(file, project);
  expectParity(dir, [refusal]);

  const signoff = obj(arr(project.signoffs).at(-1));
  signoff.said_at = obj(signoff.parts_publication)[clock]!;
  if (clock === 'published_at') obj(signoff.parts_publication).observed_at = NOW;
  save(file, project);
  expect(checkedWithoutRefusals(dir).warnings).toEqual(baselineWarnings);
  expectClean(dir, { record: 'current.rig' });
}, 15_000);

// Build the same record, package and owner-only acknowledgment bindings that a
// local Review publication leaves. No Review server or credentials are needed.
function partsPublicationFixture(signed: boolean, legacy = false) {
  // The retained legacy copy dates every event before the cutoff, so a record can precede it.
  const dir = legacy ? join(tempDir(), 'project') : currentProject();
  if (legacy) copyLegacyCurrentExample(dir);
  const env = gitEnv({ name: 'Synthetic Parts owner', email: 'parts@example.invalid' });
  const git = (...args: string[]): void => {
    const result = run(['git', ...args], dir, env);
    expect(result.code, result.stderr || result.stdout).toBe(0);
  };
  git('init', '-q');
  git('add', '--', '.gitignore', 'evidence', 'inputs', 'outputs/parts', 'project.json', 'specs');
  const publish = (generation: number, at: string): string => {
    const bytes = readFileSync(join(dir, 'project.json'));
    const digest = sha256(bytes);
    const result = { path: 'review-live.json', selector: { kind: 'current', output: 'parts', record: digest } } as const;
    const inspection = inspectCurrentPublication(dir, load(join(dir, 'project.json')), 'parts', digest);
    expect(inspection.parts).toBeDefined();
    writeFileSync(join(dir, result.path), inspection.manifestBytes);
    git('add', '--', result.path);
    git('commit', '-qm', `publish: current parts ${digest.slice(0, 12)}`);
    const jobId = 'synthetic-parts-handoff';
    const publicationId = `parts-display-${generation}`;
    const key = jobHash(JSON.stringify([jobId, publicationId]));
    writePrivateJson(join(jobPrivateRoot(dir), 'acknowledged-publications', `${key}.json`), {
      schema: 'rig-create/job-acknowledged@1', jobId, publicationId, generation, requestId: publicationId, result,
      versionHash: publicationVersionHash(bytes, result),
      partsDisplay: { sourceHash: sha256(publicationId), parts: inspection.parts, publishedAt: at, observedAt: at },
    });
    return publicationId;
  };
  const write = (at: string, ...args: string[]) => cliAt(dir, at, env, ...args);
  const sign = (at: string, saidAt: string, ...args: string[]) => write(at, 'signoff', 'parts-review', '--json', '--by', 'owner',
    '--relayed-by', 'operator', '--owner-chat', 'parts-owner.txt', '--said-at', saidAt, ...args);
  const project = load(join(dir, 'project.json'));
  const publishedAt = offset(String(obj(arr(project.advances).at(-1)).at), 1_000);
  publish(1, publishedAt);
  writeFileSync(join(dir, 'parts-owner.txt'), 'The Parts set shown in Review is ready.\n');
  if (signed) {
    const original = sign(offset(publishedAt, 1_000), publishedAt);
    expect(original.code, original.stderr).toBe(0);
    const signoff = JSON.parse(original.stdout) as JsonObject;
    expect(obj(arr(load(join(dir, 'project.json')).signoffs).at(-1))).toEqual(signoff);
    expect(signoff.parts_publication).toBeUndefined();
  }
  return { dir, publish, write, sign };
}

function stagePartsChange(dir: string, change: 'names' | 'png' | 'manifest'): void {
  const staged = join(dir, PARTS_STAGING);
  cpSync(join(dir, 'outputs/parts'), staged, { recursive: true });
  const manifestPath = join(staged, 'rig/parts.json');
  const manifest = load(manifestPath);
  const renamed = new Map([['lantern', 'renamed_lantern'], ['torso', 'renamed_torso']]);
  const paths = new Map<string, string>();
  if (change === 'names') {
    for (const part of arr(manifest.parts).map(obj)) part.name = renamed.get(String(part.name)) ?? part.name!;
    for (const [from, to] of renamed) {
      paths.set(`parts/${from}.png`, `parts/${to}.png`);
      renameSync(join(staged, `rig/parts/${from}.png`), join(staged, `rig/parts/${to}.png`));
    }
    save(manifestPath, manifest);
  } else if (change === 'png') {
    const lantern = arr(manifest.parts).map(obj).find(part => String(part.name).endsWith('lantern'))!;
    cpSync(join(staged, 'rig/parts/face.png'), join(staged, `rig/parts/${String(lantern.name)}.png`));
  } else appendFileSync(manifestPath, '\n');

  // These receipt rows seal only the controlled fixture files. The report's
  // passing status and producer measurement fields come from the fixture.
  const runFile = join(staged, 'run.json');
  const receipt = load(runFile);
  for (const row of arr(receipt.outputs).map(obj)) {
    const path = String(row.path);
    const renamedPath = path.startsWith('rig/') ? paths.get(path.slice(4)) : undefined;
    if (renamedPath) row.path = `rig/${renamedPath}`;
    row.sha256 = binding(staged, String(row.path)).sha256;
  }
  save(runFile, receipt);
  const reportPath = join(staged, 'check/parts-check.json');
  const report = load(reportPath);
  for (const row of arr(report.inputs).map(obj)) {
    row.path = paths.get(String(row.path)) ?? row.path!;
    if (row.status === 'read') row.sha256 = binding(staged, `rig/${String(row.path)}`).sha256;
  }
  if (change === 'names') {
    const names = obj(report.parts);
    names.primary = arr(names.primary).map(name => renamed.get(String(name)) ?? name);
  }
  save(reportPath, report);
}

test.each(['names', 'png', 'manifest', 'historical', 'unsigned publication'] as const)('signed Parts publication parity for %s', change => {
  const { dir, publish, write, sign } = partsPublicationFixture(change !== 'unsigned publication', change === 'historical');
  expectClean(dir, { record: 'current.rig' });
  const cutoff = CURRENT_PARTS_PUBLICATION_SINCE;
  const at = change === 'historical' ? offset(cutoff, -1) : afterRecordedEvents(dir, cutoff);
  stagePartsChange(dir, change === 'historical' || change === 'unsigned publication' ? 'names' : change);
  const recorded = write(at, 'record', 'parts', '--from', PARTS_STAGING, '--config', PARTS_CONFIG);
  expect(recorded.code, recorded.stderr).toBe(0);

  if (change === 'manifest' || change === 'historical' || change === 'unsigned publication') {
    const report = checkedWithoutRefusals(dir);
    const findings = report.warnings.filter(finding => finding.code === PARTS_PUBLICATION.code);
    expect(findingKeys(findings)).toEqual(change === 'historical' ? [PARTS_PUBLICATION] : []);
    expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');
    return;
  }
  const finding = expectParity(dir, [PARTS_PUBLICATION]).refusals[0]!;
  expect(finding.message).toContain(change === 'names'
    ? 'Added (2): ["renamed_lantern","renamed_torso"]. Removed (2): ["lantern","torso"]. Changed pixels (0): [].'
    : 'Added (0): []. Removed (0): []. Changed pixels (1): ["lantern"].');
  if (change !== 'names') return;

  const publishedAt = offset(at, 2_000);
  const publication = publish(2, publishedAt);
  const pending = expectParity(dir, [PARTS_PUBLICATION]).refusals[0]!;
  expect(pending.message).toContain(`structure-snapshot, then relay the owner's words with rig-create signoff parts-review --parts-publication ${publication}`);
  const snapshot = write(offset(at, 3_000), 'structure-snapshot');
  expect(snapshot.code, snapshot.stderr).toBe(0);
  const standalone = sign(offset(at, 4_000), publishedAt);
  expect(standalone.code, standalone.stderr).toBe(0);
  expectParity(dir, [PARTS_PUBLICATION]);
  const projectPath = join(dir, 'project.json');
  const before = readFileSync(projectPath);
  const early = sign(offset(at, 5_000), offset(publishedAt, -1), '--parts-publication', publication);
  expect(early.code, early.stderr).toBe(1);
  expect(early.stderr).toContain('SIGNOFF_PARTS_PUBLICATION_INVALID');
  expect(readFileSync(projectPath)).toEqual(before);
  const relayed = sign(offset(at, 5_000), publishedAt, '--parts-publication', publication);
  expect(relayed.code, relayed.stderr).toBe(0);
  checkedWithoutRefusals(dir);
  expectHandoffOnlyRefusal(dir, 'OUTPUT_STALE', 'current.rig:');

  // A later edit is measured from the explicitly signed set, even in a clone
  // whose owner-only publication receipts were left behind.
  rmSync(jobPrivateRoot(dir), { recursive: true });
  stagePartsChange(dir, 'png');
  const later = write(offset(at, 6_000), 'record', 'parts', '--from', PARTS_STAGING, '--config', PARTS_CONFIG);
  expect(later.code, later.stderr).toBe(0);
  expect(expectParity(dir, [PARTS_PUBLICATION]).refusals[0]?.message).toContain(`signed Parts publication ${publication}`);
}, 30_000);
