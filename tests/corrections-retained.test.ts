import { afterEach, expect, test } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CORRECTION_LEGACY_VIEW_SINCE, CORRECTION_SPEC, CORRECTION_VIEW_STAMP, correctionBinding, correctionApprovalFindings, correctionHash, currentDirectionIdentity, isLegacyCorrectionIdentity } from '../src/corrections.ts';
import { arr, obj } from './fixtures.ts';
import { Refusal } from '../src/refusal.ts';
import { PROJECT_STAGE_ORDER } from '../src/stages.ts';
import type { JsonObject } from '../src/templates.ts';
import { advanceCommand, checkProject, correctionCommand, testClock } from './clock.ts';
import { nextProject } from '../src/next.ts';
import { handoff } from '../src/review-handoff.ts';
import { legacyViewSince, roots, fixture, load, check, rejected, recordPartsCorrection, closePartsCorrection, retainedCorrection, openCorrection, resetCorrections } from './corrections-fixture.ts';

afterEach(resetCorrections);

test('stored described post correction preserves exact words and resolves the historical obligation', () => {
  const f = retainedCorrection('post');
  expect(f.correction.verbatim).toBe('Keep the precise words.  \r\n');
  expect(check(f.dir)).toMatchObject({ refusals: [], warnings: [] });
  expect(f.correction.closure).toMatchObject({ by: 'agent' });
  const pending = { ...f.project, corrections: [openCorrection(f.correction)] };
  expect(check(f.dir, pending).warnings.map(warning => warning.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
  expect(correctionApprovalFindings(pending, 'direction-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING']);
  rejected(f.dir, 'CORRECTION_OUTCOME', () => correctionCommand([
    'resolve', 'response', f.dir, '--by', 'agent', '--reasoning-file', join(f.dir, 'reasoning.txt'),
  ]));
});

test('retired-view cutoff preserves normally validated stored closures on both sides', () => {
  const f = retainedCorrection('post');
  const file = join(f.dir, 'project.json');
  const before = readFileSync(file);
  testClock.set(legacyViewSince);
  expect(check(f.dir)).toMatchObject({ refusals: [], warnings: [] });

  // Stored evidence can represent work finalized on either side of the write cutoff.
  const closure = obj(f.correction.closure);
  closure.at = CORRECTION_LEGACY_VIEW_SINCE;
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });
  f.correction.at = CORRECTION_LEGACY_VIEW_SINCE;
  obj(arr(f.project.versions)[1]).at = CORRECTION_LEGACY_VIEW_SINCE;
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });

  writeFileSync(join(f.dir, 'evidence/outcome.model.json'), 'tampered retained output');
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_HASH']);
  expect(readFileSync(file)).toEqual(before);
});

test('retired correction identity classifier selects the three historical kinds', () => {
  for (const kind of ['draft', 'rig', 'post']) expect(isLegacyCorrectionIdentity({ kind })).toBe(true);
  for (const value of [undefined, null, [], {}, { kind: 'parts' }, { kind: 'current.direction' }, { kind: 'mesh-delta' }]) {
    expect(isLegacyCorrectionIdentity(value)).toBe(false);
  }
});

test('a finalized mesh receipt keeps its validated evidence across the retired-view cutoff', () => {
  const f = fixture('rig');
  const versions = arr(f.project.versions).map(obj);
  f.project.versions = versions.slice(0, 1);
  const revision = 'derived/mesh-revision';
  const path = join(f.dir, revision);
  mkdirSync(path, { recursive: true });
  const outputs = ['rig.json', 'motion.json'].map(name => {
    const bytes = Buffer.from('{}\n');
    writeFileSync(join(path, name), bytes);
    return { path: name, sha256: correctionHash(bytes), bytes: bytes.length };
  });
  const actId = 'synthetic-act';
  const sourceHash = 'a'.repeat(64);
  const payloadSha256 = 'b'.repeat(64);
  const edit = { skin: 'default', slot: 'torso', attachment: 'torso' };
  const provenance = { spec: 'rig-parts-remesh/1', request: {
    act_id: actId, act_source_hash: sourceHash, payload_sha256: payloadSha256, part: 'torso', edit,
  }, revision: outputs };
  writeFileSync(join(path, 'remesh.json'), JSON.stringify(provenance));
  const closure = { by: 'agent', at: new Date(legacyViewSince - 1).toISOString(), reasoning: 'Retained synthetic Parts result.' };
  f.project.corrections = [{
    schema: CORRECTION_SPEC, id: 'mesh', path: 'made', by: 'user', at: '2026-11-04T09:10:00Z',
    verbatim: null, stage: 'rig-review', resolves: null, closure,
    on: { kind: 'rig', n: 1, config: obj(versions[0]!.provenance).config!,
      model: correctionBinding(f.dir, 'derived/review/v1/out/check/build/skeleton.model.json') },
    artifact: { kind: 'mesh-delta', actId, sourceHash, payloadSha256, ...edit },
    outcome: { kind: 'mesh-delta', revision, code: null, object: null, provenance,
      written: ['rig.json', 'motion.json', 'remesh.json'].map(name => correctionBinding(f.dir, `${revision}/${name}`)) },
  }];
  testClock.set(legacyViewSince);
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });
  closure.at = CORRECTION_LEGACY_VIEW_SINCE;
  expect(check(f.dir, f.project)).toMatchObject({ refusals: [], warnings: [] });
  expect(correctionApprovalFindings(f.project, 'rig-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING']);

  writeFileSync(join(path, 'rig.json'), '{}');
  expect(check(f.dir, f.project).refusals.map(finding => finding.code)).toEqual(['CORRECTION_HASH']);
});

test('an open authored numbered direction correction still needs an explicit current outcome', () => {
  const dir = mkdtempSync(join(tmpdir(), 'correction-direction-migration-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, '../templates/example-numbered/example-direction'), dir, { recursive: true });
  const project = load(dir);
  const stored = obj(arr(project.corrections)[0]);
  const open = openCorrection(stored);
  project.corrections = [open];
  const current = load(join(import.meta.dir, 'fixtures/correction-current-direction'));
  project.current = current.current!;
  const direction = obj(obj(project.current).direction);
  direction.at = new Date(legacyViewSince).toISOString();
  const outcome = currentDirectionIdentity(project);
  expect(obj(outcome.direction).sha256).not.toBe(obj(obj(open.on).direction).sha256);

  testClock.set(legacyViewSince);
  const pending = check(dir, project);
  expect(pending.refusals).toEqual([]);
  expect(pending.warnings).toContainEqual(expect.objectContaining({
    code: 'CORRECTION_LEGACY_PENDING', path: 'corrections[0]',
    message: expect.stringContaining('rig-create correction resolve frame --by agent --reasoning-file <file>'),
  }));
  expect(correctionApprovalFindings(project, 'direction-review').map(finding => finding.code)).toEqual(['CORRECTION_PENDING']);
  expect(open.outcome).toBeNull();

  open.outcome = outcome;
  open.closure = { ...obj(stored.closure), at: CORRECTION_LEGACY_VIEW_SINCE };
  expect(check(dir, project)).toMatchObject({ refusals: [], warnings: [] });
  expect(correctionApprovalFindings(project, 'direction-review')).toEqual([]);

  const currentRequest = { ...openCorrection(open), id: 'current-frame', at: CORRECTION_LEGACY_VIEW_SINCE, on: outcome };
  expect(check(dir, { ...project, corrections: [currentRequest] })).toMatchObject({
    refusals: [], warnings: [expect.objectContaining({ code: 'CORRECTION_OPEN' })],
  });
});

test('#1319 a retained described rig correction is readable in motion and blocks the move to direction while open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'correction-motion-'));
  roots.push(dir);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/3-rig-review'), dir, { recursive: true });

  testClock.set(legacyViewSince - 1000);
  const historical = load(dir);
  expect(historical.stage).toBe('rig-review');
  expect(checkProject(dir).refusals).toEqual([]);
  expect(advanceCommand(['motion', dir]).exit).toBe(0);
  const inMotion = load(dir);
  expect(inMotion.stage).toBe('motion');
  const advances = arr(inMotion.advances);
  expect(advances.slice(0, -1)).toEqual(arr(historical.advances));
  expect(advances.at(-1)).toMatchObject({ stage: 'motion', from_stage: 'rigging', order: PROJECT_STAGE_ORDER });

  testClock.set(legacyViewSince - 1);
  const words = join(dir, 'words.txt');
  writeFileSync(words, 'Adjust the synthetic rig before continuing.\n');
  rejected(dir, 'CORRECTION_USAGE', () => correctionCommand(['record', dir, '--id', 'rig-fix', '--path', 'described',
    '--stage', 'rig-review', '--version', '1', '--by', 'owner', '--verbatim-file', words]));
  const rig = arr(inMotion.versions).map(obj).find(version => version.kind === 'rig' && version.n === 1)!;
  const config = obj(obj(rig.provenance).config);
  const corrections = arr(inMotion.corrections);
  corrections.push({
    schema: CORRECTION_SPEC, id: 'rig-fix', stage: 'rig-review', by: 'owner', path: 'described',
    at: new Date(testClock.now()).toISOString(), verbatim: readFileSync(words, 'utf8'),
    on: { kind: 'rig', n: 1, config: { path: config.path!, sha256: config.sha256! },
      model: correctionBinding(dir, 'derived/review/v1/out/check/build/skeleton.model.json') },
    artifact: { kind: 'description' }, outcome: null, resolves: null,
  });
  inMotion.corrections = corrections;
  writeFileSync(join(dir, 'project.json'), JSON.stringify(inMotion));
  const recorded = load(dir);
  expect(recorded.stage).toBe('motion');
  expect(recorded.advances).toEqual(advances);
  expect((recorded.corrections as JsonObject[]).at(-1)).toMatchObject({
    id: 'rig-fix', stage: 'rig-review', outcome: null, on: { kind: 'rig', n: 1 },
  });
  const file = join(dir, 'project.json');
  const before = readFileSync(file);
  const beforeCutoff = checkProject(dir);
  expect(beforeCutoff.refusals).toEqual([]);
  expect(beforeCutoff.warnings.filter(w => w.path === 'corrections[0]').map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);
  rejected(dir, 'CORRECTION_PENDING', () => advanceCommand(['direction', dir]));

  testClock.set(legacyViewSince);
  const atCutoff = checkProject(dir);
  expect(atCutoff.refusals).toEqual([]);
  expect(atCutoff.warnings.filter(w => w.code === 'CORRECTION_LEGACY_PENDING')).toEqual([
    expect.objectContaining({ path: 'corrections[0]', message: expect.stringMatching(/rig-fix.*Preserve its evidence and owner's words.*rig-create next.*actual owner amendment/) }),
  ]);
  expect(nextProject(dir, testClock.now()).moves.some(move => /^rig-create advance direction\b/.test(move.command ?? ''))).toBe(false);
  rejected(dir, 'CORRECTION_PENDING', () => advanceCommand(['direction', dir]));

  // An unstamped capture dated after the retired-view instant was still written by an earlier release: it only warns.
  const lateUnstamped = { ...recorded, corrections: [{ ...obj(corrections[0]), at: CORRECTION_LEGACY_VIEW_SINCE }] };
  const lateReport = checkProject(dir, lateUnstamped);
  expect(lateReport.refusals.filter(f => f.path === 'corrections[0]')).toEqual([]);
  expect(lateReport.warnings.filter(w => w.path === 'corrections[0]').map(w => w.code)).toEqual(['CORRECTION_OPEN', 'CORRECTION_LEGACY_PENDING']);

  // A capture carrying this release's stamp on a retired view is refused, whatever its date.
  const fresh = { ...recorded, corrections: [{ ...obj(corrections[0]), [CORRECTION_VIEW_STAMP]: true }] };
  const freshReport = checkProject(dir, fresh);
  expect(freshReport.refusals).toContainEqual(expect.objectContaining({ code: 'CORRECTION_LEGACY_VIEW_READ_ONLY', path: 'corrections[0]' }));
  expect(freshReport.warnings.some(w => w.code === 'CORRECTION_LEGACY_PENDING')).toBe(false);
  // Handoff reads the same rule: the unstamped request holds only as an open obligation, the stamped one as read-only.
  const handoffCode = (project: JsonObject): string | null => {
    writeFileSync(file, JSON.stringify(project));
    try { handoff(dir, null, testClock.now()); return null; }
    catch (error) { if (!(error instanceof Refusal)) throw error; return error.code; }
    finally { writeFileSync(file, before); }
  };
  expect(handoffCode(lateUnstamped)).toBe('CORRECTION_PENDING');
  expect(handoffCode(fresh)).toBe('CORRECTION_LEGACY_VIEW_READ_ONLY');
  expect(readFileSync(file)).toEqual(before);

  const crossed = { ...recorded, stage: 'direction', advances: [...advances, {
    ...obj(advances.at(-1)), stage: 'direction', from_stage: 'motion', at: CORRECTION_LEGACY_VIEW_SINCE,
  }] };
  writeFileSync(file, JSON.stringify(crossed));
  const crossedBytes = readFileSync(file);
  expect(checkProject(dir).refusals).toContainEqual(expect.objectContaining({ code: 'CORRECTION_PENDING', path: 'corrections[rig-fix]' }));
  expect(nextProject(dir, testClock.now()).refusals).toContainEqual(expect.objectContaining({ code: 'CORRECTION_PENDING', field: 'corrections[rig-fix]' }));
  expect(readFileSync(file)).toEqual(crossedBytes);
});

test.each([
  ['missing', 'CORRECTION_SOURCE'],
  ['fix', 'CORRECTION_OUTCOME'],
] as const)('#1684 closing %s after resolution leaves the prior closure intact', (id, finding) => {
  const f = fixture('parts');
  testClock.set(new Date('2026-11-04T09:10:00Z'));
  recordPartsCorrection(f.dir, f.args);
  testClock.set(new Date('2026-11-04T10:00:00Z'));
  closePartsCorrection(f.dir, f.outcome);
  rejected(f.dir, finding, () => closePartsCorrection(f.dir, f.outcome, id));
});
