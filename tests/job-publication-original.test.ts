import { checkInputs } from '../src/inputs.ts';
import { checkpointProblem } from '../src/signable.ts';
import { stepHash } from '../src/step-hash.ts';
import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { jobHash } from '../src/job-outbox.ts';
import { prepareDraftManifest, prepareLiveManifest, readPublished } from '../src/job-publication.ts';
import type { JsonObject } from '../src/templates.ts';
import { registerCleanup, roots, now, setup } from './helpers/job-publication.ts';

registerCleanup();

test('normal publication omits only the withdrawn checkpoint and retains its signed step bytes', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-withdraw-publication-')));
  roots.push(root);
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  const plan = project.plan as JsonObject;
  const steps = plan.steps as JsonObject[];
  const assemble = steps.find(step => step.id === 'assemble')!;
  assemble.status = 'at-checkpoint'; assemble.status_history = [];
  project.signoffs = (project.signoffs as JsonObject[]).filter(signoff => signoff.checkpoint !== 'assemble');
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const hash = stepHash(assemble);
  expect(checkpointProblem(project, 'parts', 'assemble')).toBeNull();
  plan.checkpoint_withdrawals = [{ schema: 'rig-create/checkpoint-withdrawal@1', step: structuredClone(assemble),
    sha256: hash, generation: 0, by: 'operator', at: new Date(now).toISOString(), reason: 'Retire one checkpoint.',
    verbatim: 'Keep its evidence.' }];
  writeFileSync(join(root, 'project.json'), JSON.stringify(project));
  const after = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  expect(checkpointProblem(after, 'parts', 'assemble')).not.toBeNull();
  const path = prepareDraftManifest(root, after, 'chain');
  const published = await readPublished({ root, record: { path: 'project.json', sha256: jobHash(readFileSync(join(root, 'project.json'))) },
    result: { path, selector: { kind: 'draft', id: 'chain' } } });
  expect(published.subjects).toEqual([]);
  expect(stepHash(((after.plan as JsonObject).steps as JsonObject[])[1]!)).toBe(hash);
  const rigStep = { id: 'meshes', phase: 'rig', status: 'at-checkpoint', checkpoint: { delegated: false, value: true, by: 'user', at: '2026-11-06T00:00:00Z', verbatim: 'Inspect.' } };
  const motionStep = { ...rigStep, id: 'motion' };
  const rig: JsonObject = { plan: { steps: [rigStep, motionStep], checkpoint_withdrawals: [{ schema: 'rig-create/checkpoint-withdrawal@1', step: rigStep,
    sha256: stepHash(rigStep), generation: 0, by: 'operator', at: '2026-11-07T00:00:00Z', reason: 'Retire meshes.', verbatim: 'Keep motion.' }] } };
  expect(checkpointProblem(rig, 'rigging', 'meshes')).not.toBeNull();
  expect(checkpointProblem(rig, 'rigging', 'motion')).toBeNull();
});

test.each(['rig', 'post'] as const)('new %s publication binds exactly one original PNG without writing the project', kind => {
  const { root, project } = setup();
  if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
  const before = readFileSync(join(root, 'project.json'));
  const path = prepareLiveManifest(root, project, kind === 'post' ? 2 : 1);
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
  const painting = (project.inputs as JsonObject[])[0];
  expect(manifest.references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: painting.path, width: 8, height: 16 }]);
  expect(jobHash(readFileSync(join(root, manifest.references[0].path)))).toBe(String(painting.sha256));
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
  const bytes = readFileSync(join(root, path));
  expect(prepareLiveManifest(root, project, kind === 'post' ? 2 : 1)).toBe(path);
  expect(readFileSync(join(root, path)).equals(bytes)).toBe(true);
});

test.each(['rig', 'post'] as const)('old %s publication stays byte-identical and arbitrary edits are refused', kind => {
  const { root, project } = setup();
  if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
  const n = kind === 'post' ? 2 : 1;
  const path = prepareLiveManifest(root, project, n);
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
  manifest.references = [];
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(root, path), bytes);
  // Legacy reopening must not acquire a new source requirement.
  const inputs = project.inputs;
  delete project.inputs;
  expect(prepareLiveManifest(root, project, n)).toBe(path);
  expect(readFileSync(join(root, path)).equals(bytes)).toBe(true);
  project.inputs = inputs;
  manifest.title = 'Arbitrary replacement';
  const changed = JSON.stringify(manifest);
  writeFileSync(join(root, path), changed);
  expect(() => prepareLiveManifest(root, project, n)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(readFileSync(join(root, path), 'utf8')).toBe(changed);
});

test.each(['hash', 'header', 'path'] as const)('invalid original painting %s refuses before publication', defect => {
  const { root, project } = setup();
  const painting = (project.inputs as JsonObject[])[0];
  if (defect === 'hash') painting.sha256 = '0'.repeat(64);
  if (defect === 'header') {
    const bytes = Buffer.from('not a PNG');
    writeFileSync(join(root, String(painting.path)), bytes);
    painting.sha256 = jobHash(bytes);
    painting.bytes = bytes.length;
  }
  if (defect === 'path') painting.path = '../painting.png';
  const before = readFileSync(join(root, 'project.json'));
  expect(() => prepareLiveManifest(root, project, 1)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
});

test('an SVG original publishes exactly one image reference without dimensions', () => {
  const { root, project } = setup();
  const bytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="16"><rect width="8" height="16"/></svg>');
  const source = 'derived/review/v1/original.svg';
  writeFileSync(join(root, source), bytes);
  project.inputs = [{ path: source, sha256: jobHash(bytes), bytes: bytes.length }];
  const before = readFileSync(join(root, 'project.json'));
  const path = prepareLiveManifest(root, project, 1);
  const manifest = JSON.parse(readFileSync(join(root, path), 'utf8'));
  expect(manifest.references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: source }]);
  expect(jobHash(readFileSync(join(root, manifest.references[0].path)))).toBe(jobHash(bytes));
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
});

test.each(['rig', 'post'] as const)('#404 a %s publication references the declared painting when it is not inputs[0]', kind => {
  const { root, project } = setup();
  if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
  const n = kind === 'post' ? 2 : 1;
  const painting = (project.inputs as JsonObject[])[0]!;
  const decoy = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
  writeFileSync(join(root, 'derived/review/v1/sketch.svg'), decoy);
  const sketch = { path: 'derived/review/v1/sketch.svg', sha256: jobHash(decoy), bytes: decoy.length, origin: 'synthetic sketch', at: new Date(now).toISOString() };
  project.inputs = [sketch, painting];
  // An undeclared record keeps the positional original.
  const undeclared = prepareLiveManifest(root, project, n);
  expect(JSON.parse(readFileSync(join(root, undeclared), 'utf8')).references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: sketch.path }]);
  rmSync(join(root, undeclared));
  project.painting = painting.path;
  const declared = prepareLiveManifest(root, project, n);
  expect(JSON.parse(readFileSync(join(root, declared), 'utf8')).references).toEqual([{ id: 'original-painting', label: 'Original painting', type: 'image', path: painting.path, width: 8, height: 16 }]);
  rmSync(join(root, declared));
  project.painting = 'derived/review/v1/unregistered.png';
  expect(() => prepareLiveManifest(root, project, n)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(join(root, declared))).toBe(false);
});

test.each(['rig', 'post'] as const)('a %s publication without an original preserves the optional-input contract', kind => {
  for (const inputs of [undefined, []]) {
    const { root, project } = setup();
    if (inputs === undefined) delete project.inputs;
    else project.inputs = inputs;
    if (kind === 'post') (project.versions as JsonObject[]).push({ n: 2, kind: 'post', rig_version: 1 });
    const before = readFileSync(join(root, 'project.json'));
    const n = kind === 'post' ? 2 : 1;
    const path = prepareLiveManifest(root, project, n);
    const bytes = readFileSync(join(root, path));
    expect(JSON.parse(bytes.toString()).references).toEqual([]);
    expect(prepareLiveManifest(root, project, n)).toBe(path);
    expect(readFileSync(join(root, path)).equals(bytes)).toBe(true);
    expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
    const changed = JSON.parse(bytes.toString());
    changed.title = 'Unexpected replacement';
    writeFileSync(join(root, path), JSON.stringify(changed));
    expect(() => prepareLiveManifest(root, project, n)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  }
});

test.each(['missing', 'hash'] as const)('a complete original with %s bytes is already a check refusal', defect => {
  const { root, project } = setup();
  const input = (project.inputs as JsonObject[])[0];
  if (defect === 'missing') rmSync(join(root, String(input.path)));
  else input.sha256 = '0'.repeat(64);
  const findings = { dir: root, project, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
  checkInputs(findings);
  expect(findings.refusals.map(finding => finding.code)).toEqual([defect === 'missing' ? 'INPUT_FILE_UNREADABLE' : 'INPUT_FILE_CHANGED']);
  expect(() => prepareLiveManifest(root, project, 1)).toThrow(expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }));
  expect(existsSync(join(root, 'review-live-v1.json'))).toBe(false);
});

test.each(['missing', 'hash'] as const)('a legacy original with %s bytes retains the existing input warning and publishes without a reference', defect => {
  const { root, project } = setup();
  const input = (project.inputs as JsonObject[])[0];
  delete input.at;
  if (defect === 'missing') rmSync(join(root, String(input.path)));
  else input.sha256 = '0'.repeat(64);
  const findings = { dir: root, project, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
  checkInputs(findings);
  expect(findings.refusals).toEqual([]);
  expect(findings.warnings.map(finding => finding.code)).toEqual(['INPUT_WRITER_MISSING']);
  const warnings: typeof findings.warnings = [];
  const before = readFileSync(join(root, 'project.json'));
  const path = prepareLiveManifest(root, project, 1, warnings);
  expect(JSON.parse(readFileSync(join(root, path), 'utf8')).references).toEqual([]);
  expect(warnings).toEqual(findings.warnings);
  expect(readFileSync(join(root, 'project.json')).equals(before)).toBe(true);
});
