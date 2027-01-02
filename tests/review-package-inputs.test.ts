import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
import { checkAppliedReview } from '../src/applied-review.ts';
import { plateReceiptSpec } from '../src/config-inputs.ts';
import { PINNED_PACKAGES } from '../src/pins.ts';
import { reviewConfigInputs, reviewHandoffInputs } from '../src/review-package.ts';
import { readReview } from '../src/review-read.ts';
import type { JsonObject } from '../src/templates.ts';
import { checkCorrections, TEST_NOW, testClock } from './clock.ts';
import { obj } from './fixtures.ts';
import { run } from './helpers.ts';
import { retainedCorrectionCommand as correctionCommand } from './retained-correction-writer.ts';
import { checked, createReviewPackageRoots, model, put, sha, write } from './review-package-fixture.ts';

const { cleanup, fixture } = createReviewPackageRoots();
afterEach(cleanup);

test('package binds every nested config input and ignores later live edits', () => {
  const dir = fixture();
  const named = ['inputs/requirements.json', 'inputs/animations.json', 'inputs/skeleton.json'];
  put(dir, 'frozen/config.json', JSON.stringify({ requirements: named[0], motion: { animations_from: named[1] }, generation: { control: { skeleton: named[2] } } }));
  for (const path of named) put(dir, `frozen/${path}`, JSON.stringify({ synthetic: path }));
  const record = write(dir);
  const files = record.files as JsonObject[];
  const frozen = reviewConfigInputs(record, dir, 1);
  for (const path of named) {
    expect(files.find(f => f.path === path)?.sha256).toBe(sha(JSON.stringify({ synthetic: path })));
    expect(readFileSync(join(dir, 'derived/review/v1', path), 'utf8')).toBe(JSON.stringify({ synthetic: path }));
    put(dir, `frozen/${path}`, 'changed live input');
  }
  put(dir, 'frozen/config.json', '{"note":"edited live config"}');
  expect(reviewConfigInputs(record, dir, 1)).toEqual(frozen);
  expect(checked(dir).refusals).toEqual([]);
});

for (const legacy of [false, true]) test(`a frozen config input missing from inventory ${legacy ? 'warns historically' : 'refuses currently'}`, () => {
  const dir = fixture(); put(dir, 'frozen/config.json', '{"requirements":"inputs/requirements.json"}');
  put(dir, 'frozen/inputs/requirements.json', '{"synthetic":"bound input"}');
  write(dir);
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  project.versions[0].at = legacy ? '2026-11-05T00:00:00Z' : '2026-11-06T00:00:00Z';
  project.versions[0].review_package.files = project.versions[0].review_package.files.filter((f: JsonObject) => f.path !== 'inputs/requirements.json');
  rmSync(join(dir, 'derived/review/v1/inputs/requirements.json'));
  put(dir, 'project.json', JSON.stringify(project));
  const result = checked(dir);
  expect((legacy ? result.warnings : result.refusals).map(f => f.code)).toEqual(['REVIEW_PACKAGE_INPUT_MISSING']);
  expect((legacy ? result.warnings : result.refusals)[0]?.message).toContain('inputs/requirements.json');
  expect(legacy ? result.refusals : result.warnings).toEqual([]);
});

test('a mask nested relative to requirements is retained at its declared locator', () => {
  const dir = fixture();
  put(dir, 'frozen/config.json', JSON.stringify({ requirements: 'inputs/requirements.json' }));
  put(dir, 'frozen/inputs/requirements.json', JSON.stringify({ setup_painting: { figure_mask: { path: 'masks/figure.png', sha256: sha('matte') } } }));
  put(dir, 'frozen/inputs/masks/figure.png', 'matte');
  const record = write(dir);
  expect((record.files as JsonObject[]).find(f => f.path === 'inputs/masks/figure.png')?.sha256).toBe(sha('matte'));
  expect(readFileSync(join(dir, 'derived/review/v1/inputs/masks/figure.png'), 'utf8')).toBe('matte');
  expect(checked(dir).refusals).toEqual([]);
});

test('package freezes an occluder plate directory by its receipt without copying or hashing sibling rasters', () => {
  const dir = fixture();
  const receipt = JSON.stringify({ spec: plateReceiptSpec(dir), synthetic: 'occluder plate receipt' });
  put(dir, 'frozen/config.json', JSON.stringify({
    requirements: 'inputs/requirements.json',
    assemble: { occluders: [{ image: 'inputs/occ.png', plate: 'inputs/plate' }] },
  }));
  put(dir, 'frozen/inputs/requirements.json', '{"synthetic":"requirements"}');
  put(dir, 'frozen/inputs/occ.png', 'synthetic occluder image');
  put(dir, 'frozen/inputs/plate/receipt.json', receipt);
  put(dir, 'frozen/inputs/plate/plate.png', 'synthetic plate raster');
  put(dir, 'frozen/inputs/plate/mask.png', 'synthetic plate mask');
  const record = write(dir);
  const files = record.files as JsonObject[];
  expect(files.find(f => f.path === 'inputs/plate/receipt.json')?.sha256).toBe(sha(receipt));
  expect(files.some(f => String(f.path).startsWith('inputs/plate/') && f.path !== 'inputs/plate/receipt.json')).toBe(false);
  expect(existsSync(join(dir, 'derived/review/v1/inputs/plate/receipt.json'))).toBe(true);
  expect(existsSync(join(dir, 'derived/review/v1/inputs/plate/plate.png'))).toBe(false);
  expect(existsSync(join(dir, 'derived/review/v1/inputs/plate/mask.png'))).toBe(false);
  const frozen = reviewConfigInputs(record, dir, 1);
  expect(frozen).toEqual([
    { path: 'inputs/requirements.json', sha256: sha('{"synthetic":"requirements"}') },
    { path: 'inputs/occ.png', sha256: sha('synthetic occluder image') },
    { path: 'inputs/plate/receipt.json', sha256: sha(receipt) },
  ]);
  expect(reviewHandoffInputs(record, dir, 1)).toContainEqual({ path: 'inputs/plate/receipt.json', sha256: sha(receipt) });
  const feedback = run([process.execPath, join(import.meta.dir, '../node_modules/.bin/rig-review'), 'feedback', join(dir, 'derived/review/v1/out')], join(import.meta.dir, '..'), { ...process.env, XDG_STATE_HOME: join(dir, 'state') } as Record<string, string>);
  expect(feedback.stderr).toBe('');
  expect(feedback.code).toBe(0);
  const session = JSON.parse(feedback.stdout);
  expect(session.reviewedSource.handoff.missing).toEqual([]);
  expect(session.reviewedSource.handoff.config.sha256).toBe(obj(record.config).sha256);
  expect((session.reviewedSource.handoff.files as JsonObject[]).map((f): JsonObject => ({ path: posix.normalize(`out/check/${String(f.path)}`), sha256: String(f.sha256) }))).toEqual([...reviewHandoffInputs(record, dir, 1)].sort((a, b) => String(a.path).localeCompare(String(b.path))));
  expect(session.reviewedSource.handoff.files).toContainEqual({ path: '../../inputs/plate/receipt.json', sha256: sha(receipt), directory: '../../inputs/plate', spec: plateReceiptSpec(dir) });
  expect(checked(dir).refusals).toEqual([]);
  expect(checked(dir).warnings).toEqual([]);
  put(dir, 'frozen/inputs/plate/plate.png', 'altered sibling raster');
  rmSync(join(dir, 'frozen/inputs/plate/mask.png'));
  expect(checked(dir).refusals).toEqual([]);
  put(dir, 'derived/review/v1/inputs/plate/receipt.json', JSON.stringify({ spec: plateReceiptSpec(dir), synthetic: 'tampered frozen receipt' }));
  expect(checked(dir).refusals.map(f => f.code)).toEqual(['REVIEW_PACKAGE_CHANGED']);
});

test('check refuses a frozen occluder plate directory that records sibling files or a wrong receipt spec', () => {
  const dir = fixture();
  const receipt = JSON.stringify({ spec: plateReceiptSpec(dir), synthetic: 'occluder plate receipt' });
  put(dir, 'frozen/config.json', JSON.stringify({ assemble: { occluders: [{ plate: 'inputs/plate' }] } }));
  put(dir, 'frozen/inputs/plate/receipt.json', receipt);
  write(dir);
  put(dir, 'derived/review/v1/inputs/plate/plate.png', 'unexpected sibling');
  const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  project.versions[0].review_package.files.push({ path: 'inputs/plate/plate.png', sha256: sha('unexpected sibling') });
  project.versions[0].review_package.files.sort((a: JsonObject, b: JsonObject) => String(a.path).localeCompare(String(b.path)));
  put(dir, 'project.json', JSON.stringify(project));
  const extraSibling = checked(dir);
  expect(extraSibling.refusals.map(f => f.code)).toEqual(['REVIEW_PACKAGE_INPUT_INVALID']);
  expect(extraSibling.refusals[0]?.message).toContain('directory input inputs/plate must bind only inputs/plate/receipt.json');
  rmSync(join(dir, 'derived/review/v1/inputs/plate/plate.png'));
  const wrongSpec = '{"spec":"rig-run/1"}';
  put(dir, 'derived/review/v1/inputs/plate/receipt.json', wrongSpec);
  project.versions[0].review_package.files = project.versions[0].review_package.files
    .filter((f: JsonObject) => f.path !== 'inputs/plate/plate.png')
    .map((f: JsonObject) => f.path === 'inputs/plate/receipt.json' ? { path: f.path, sha256: sha(wrongSpec) } : f);
  put(dir, 'project.json', JSON.stringify(project));
  const badSpec = checked(dir);
  expect(badSpec.refusals.map(f => f.code)).toEqual(['REVIEW_PACKAGE_INPUT_INVALID']);
  expect(badSpec.refusals[0]?.message).toContain('inputs/plate/receipt.json declares spec "rig-run/1"');
  rmSync(join(dir, 'derived/review/v1/inputs/plate/receipt.json'));
  project.versions[0].review_package.files = project.versions[0].review_package.files
    .filter((f: JsonObject) => f.path !== 'inputs/plate/receipt.json');
  put(dir, 'project.json', JSON.stringify(project));
  const missingReceipt = checked(dir);
  expect(missingReceipt.refusals.map(f => f.code)).toEqual(['REVIEW_PACKAGE_INPUT_MISSING']);
  expect(missingReceipt.refusals[0]?.message).toContain('inputs/plate');
});

test('check accepts a config naming both an occluder plate directory and an explicit image inside it', () => {
  const dir = fixture();
  const receipt = JSON.stringify({ spec: plateReceiptSpec(dir), synthetic: 'occluder plate receipt' });
  put(dir, 'frozen/config.json', JSON.stringify({
    assemble: { occluders: [{ image: 'inputs/plate/plate.png', plate: 'inputs/plate' }] },
  }));
  put(dir, 'frozen/inputs/plate/receipt.json', receipt);
  put(dir, 'frozen/inputs/plate/plate.png', 'explicitly declared occluder image');
  put(dir, 'frozen/inputs/plate/mask.png', 'unreferenced sibling mask');
  const record = write(dir);
  const files = record.files as JsonObject[];
  expect(files).toContainEqual({ path: 'inputs/plate/plate.png', sha256: sha('explicitly declared occluder image') });
  expect(files).toContainEqual({ path: 'inputs/plate/receipt.json', sha256: sha(receipt) });
  expect(files.some(f => f.path === 'inputs/plate/mask.png')).toBe(false);
  expect(existsSync(join(dir, 'derived/review/v1/inputs/plate/plate.png'))).toBe(true);
  expect(existsSync(join(dir, 'derived/review/v1/inputs/plate/receipt.json'))).toBe(true);
  expect(existsSync(join(dir, 'derived/review/v1/inputs/plate/mask.png'))).toBe(false);
  expect(reviewConfigInputs(record, dir, 1)).toEqual([
    { path: 'inputs/plate/plate.png', sha256: sha('explicitly declared occluder image') },
    { path: 'inputs/plate/receipt.json', sha256: sha(receipt) },
  ]);
  expect(checked(dir).refusals).toEqual([]);
  expect(checked(dir).warnings).toEqual([]);
  put(dir, 'derived/review/v1/inputs/plate/mask.png', 'unreferenced sibling mask');
  const updated = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  updated.versions[0].review_package.files.push({ path: 'inputs/plate/mask.png', sha256: sha('unreferenced sibling mask') });
  updated.versions[0].review_package.files.sort((a: JsonObject, b: JsonObject) => String(a.path).localeCompare(String(b.path)));
  put(dir, 'project.json', JSON.stringify(updated));
  const withUnreferenced = checked(dir);
  expect(withUnreferenced.refusals.map(f => f.code)).toEqual(['REVIEW_PACKAGE_INPUT_INVALID']);
  expect(withUnreferenced.refusals[0]?.message).toContain('directory input inputs/plate must bind only inputs/plate/receipt.json');
});

for (const mode of ['separate', 'overlapping'] as const) {
  test(`installed rig-review feedback handoff for ${mode} occluder image + plate is accepted by applied-review and corrections`, () => {
    const dir = fixture();
    const spec = plateReceiptSpec(dir);
    const receipt = JSON.stringify({ spec, synthetic: 'occluder plate receipt' });
    const imagePath = mode === 'separate' ? 'inputs/occ.png' : 'inputs/plate/plate.png';
    put(dir, 'frozen/config.json', JSON.stringify({
      requirements: 'inputs/requirements.json',
      assemble: { occluders: [{ image: imagePath, plate: 'inputs/plate' }] },
    }));
    put(dir, 'frozen/inputs/requirements.json', '{"synthetic":"requirements"}');
    put(dir, `frozen/${imagePath}`, 'synthetic occluder image');
    put(dir, 'frozen/inputs/plate/receipt.json', receipt);
    put(dir, 'frozen/inputs/plate/mask.png', 'unreferenced sibling mask');
    const record = write(dir);
    const expectedHandoff = reviewHandoffInputs(record, dir, 1);
    expect(expectedHandoff).toHaveLength(9);

    const outcomeModel = JSON.stringify({ ...JSON.parse(model), referenceScale: 101 });
    const configSha = String(obj(record.config).sha256);
    const patch = {
      schema: 'rig-review-config-patch/1', config_sha256: configSha,
      ops: [{ op: 'replace', path: '/requirements', value: 'inputs/requirements.json' }],
      producer: { name: '@rig-c/parts', version: PINNED_PACKAGES['@rig-c/parts'] },
      op: { cmd: 'rig', args: [] },
    };
    const applied = {
      schema: 'rig-review-applied/2', buildId: sha('synthetic-build-id'),
      patch, patchSha256: sha(JSON.stringify(patch)), configHash: configSha,
      producer: { package: '@rig-c/parts', version: PINNED_PACKAGES['@rig-c/parts'] },
      compiler: { package: '@rig-c/core', version: PINNED_PACKAGES['@rig-c/core'] },
      line: 'synthetic shape-only, not measured',
      check: { schema: 'rig-review-check-summary/1', pass: true, exitCode: 0, line: 'check: synthetic shape-only', bars: { SYNTHETIC: 'PASS' }, gate: true },
      diff: { count: 1, paths: ['/requirements'] },
      modelHash: sha(outcomeModel),
    };
    const state = join(dir, 'state');
    const repoRoot = join(import.meta.dir, '..');
    const seeded = run([process.execPath, '-e', `
      import { loadReview } from ${JSON.stringify(join(import.meta.dir, '../node_modules/@rig-c/review/src/manifest.ts'))};
      import { freshSession, saveSession } from ${JSON.stringify(join(import.meta.dir, '../node_modules/@rig-c/review/src/session.ts'))};
      const pkg = await loadReview(${JSON.stringify(join(dir, 'derived/review/v1/out'))});
      const session = freshSession(pkg);
      session.feedback = [{ id: 'apply-occluder', frameStart: 0, frameEnd: 0,
        target: { kind: 'rig', name: pkg.feedbackCatalog.rig }, category: 'quality',
        summary: 'Keep the occluder adjustment.', context: { applied: ${JSON.stringify(applied)} } }];
      await saveSession(pkg, session, ${JSON.stringify(state)});
    `], repoRoot, { ...process.env } as Record<string, string>);
    expect(seeded.stderr).toBe('');
    expect(seeded.code).toBe(0);

    const exported = run([process.execPath, join(import.meta.dir, '../node_modules/.bin/rig-review'), 'feedback', join(dir, 'derived/review/v1/out')], repoRoot, { ...process.env, RIG_REVIEW_STATE_HOME: state, RIG_REVIEW_STATE_DIR: state } as Record<string, string>);
    expect(exported.stderr).toBe('');
    expect(exported.code).toBe(0);
    const session = JSON.parse(exported.stdout) as JsonObject;
    const handoff = obj(obj(session.reviewedSource).handoff);
    expect(handoff.missing).toEqual([]);
    const handoffFiles = handoff.files as JsonObject[];
    expect(handoffFiles).toHaveLength(9);
    expect(handoffFiles.map((f): JsonObject => ({ path: posix.normalize(`out/check/${String(f.path)}`), sha256: String(f.sha256) }))).toEqual([...expectedHandoff].sort((a, b) => String(a.path).localeCompare(String(b.path))));
    expect(handoffFiles).toContainEqual({ path: `../../${imagePath}`, sha256: sha('synthetic occluder image') });
    expect(handoffFiles).toContainEqual({ path: '../../inputs/plate/receipt.json', sha256: sha(receipt), directory: '../../inputs/plate', spec });

    const reviewTool = JSON.parse(readFileSync(join(import.meta.dir, '../node_modules/@rig-c/review/package.json'), 'utf8')).version as string;
    const read = readReview(dir, 'derived/review/v1/out', () => ({
      stdout: Buffer.from(exported.stdout), stderr: '', exitCode: 0,
      tool: { name: '@rig-c/review', version: reviewTool },
    }));
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    project.stage = 'rig-review';
    const v1 = (project.versions as JsonObject[])[0]!;
    v1.outputs = [{ role: 'model', path: 'derived/review/v1/out/check/build/skeleton.model.json', sha256: sha(model) }];
    v1.provenance = { config: { path: 'frozen/config.json', sha256: configSha }, sections: {} };
    v1.review_origin = null;
    put(dir, 'derived/review/v2/out/check/build/skeleton.model.json', outcomeModel);
    (project.versions as JsonObject[]).push({
      n: 2, kind: 'rig', at: '2026-11-06T01:00:00Z', changed: 'synthetic bytes',
      outputs: [{ role: 'model', path: 'derived/review/v2/out/check/build/skeleton.model.json', sha256: sha(outcomeModel) }],
      verdicts: [], provenance: { config: { path: 'frozen/config.json', sha256: configSha }, sections: {} },
      review_package: { config: { path: 'frozen/config.json', sha256: configSha }, files: [{ path: 'config.json', sha256: configSha }, { path: 'out/check/build/skeleton.model.json', sha256: sha(outcomeModel) }] },
      review_origin: { feedback: read.file, review_read: read.receipt, source_version: 1, feedback_id: 'apply-occluder', applied },
    });
    put(dir, 'project.json', JSON.stringify(project, null, 2));

    const appliedCtx = { dir, project: JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
    checkAppliedReview(appliedCtx);
    expect(appliedCtx).toMatchObject({ refusals: [], warnings: [] });

    put(dir, 'reasoning.txt', 'Resolved occluder adjustment.\n');
    try {
      testClock.set(TEST_NOW - 1000);
      expect(correctionCommand(['--adopt', dir]).exit).toBe(0);
      testClock.set(TEST_NOW);
      expect(correctionCommand(['record', dir, '--id', 'occ-fix', '--path', 'made', '--stage', 'rig-review', '--by', 'user', '--version', '1', '--feedback-file', 'derived/review/v1/out', '--item', 'apply-occluder'], () => ({
        stdout: Buffer.from(exported.stdout), stderr: '', exitCode: 0,
        tool: { name: '@rig-c/review', version: reviewTool },
      })).exit).toBe(0);
      const afterRecord = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
      ((afterRecord.versions as JsonObject[])[1]!).at = new Date(TEST_NOW + 1000).toISOString();
      put(dir, 'project.json', JSON.stringify(afterRecord, null, 2));
      testClock.set(TEST_NOW + 2000);
      expect(correctionCommand(['resolve', 'occ-fix', dir, '--by', 'agent', '--reasoning-file', join(dir, 'reasoning.txt'), '--version', '2']).exit).toBe(0);
      const corrCtx = { dir, project: JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
      checkCorrections(corrCtx);
      expect(corrCtx).toMatchObject({ refusals: [], warnings: [] });

      const omitted = JSON.parse(exported.stdout) as JsonObject;
      const omittedHandoff = obj(obj(omitted.reviewedSource).handoff);
      omittedHandoff.files = (omittedHandoff.files as JsonObject[]).filter(f => !String(f.path).endsWith(imagePath) && !String(f.path).endsWith('inputs/plate/receipt.json'));
      expect(omittedHandoff.files).toHaveLength(7);
      const omittedBytes = JSON.stringify(omitted);
      const omittedBinding = { path: `evidence/review-reads/${sha(omittedBytes)}.json`, sha256: sha(omittedBytes) };
      put(dir, omittedBinding.path, omittedBytes);
      const brokenProject = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
      const brokenOrigin = obj(((brokenProject.versions as JsonObject[])[1]!).review_origin);
      brokenOrigin.feedback = omittedBinding;
      obj(brokenOrigin.review_read).stdout = omittedBinding;
      const brokenCorrection = obj(((brokenProject.corrections as JsonObject[])[0]!).artifact);
      brokenCorrection.feedback = omittedBinding;
      obj(brokenCorrection.review_read).stdout = omittedBinding;

      const brokenAppliedCtx = { dir, project: brokenProject, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
      checkAppliedReview(brokenAppliedCtx);
      expect(brokenAppliedCtx.refusals.map(f => f.code)).toEqual(['APPLIED_REVIEW_SOURCE']);
      const brokenCorrCtx = { dir, project: brokenProject, refusals: [] as { code: string; path: string; message: string }[], warnings: [] as { code: string; path: string; message: string }[] };
      checkCorrections(brokenCorrCtx);
      expect(brokenCorrCtx.refusals.map(f => f.code)).toEqual(['CORRECTION_APPLIED_INVALID']);
    } finally {
      testClock.reset();
    }
  });
}
