import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decodeReviewAct, reviewActVerdict, reviewActVersionHash } from '../src/review-act.ts';
import { checkReviewPackages } from '../src/review-package.ts';
import { readTemplate, type JsonObject } from '../src/templates.ts';
import { checkProject } from './clock.ts';
import { fixture as exampleFixture, obj, version } from './fixtures.ts';
import { run } from './helpers.ts';
import { seedRetainedReviewPackage } from './numbered-seed.ts';
import { reviewExampleFiles } from './review-fixture.ts';
import { BUILD_AT, checked, config, createReviewPackageRoots, put, sha, write } from './review-package-fixture.ts';

const { roots, cleanup, fixture } = createReviewPackageRoots();
afterEach(cleanup);

describe('frozen review package reader', () => {
  test('#981 a selected package is checked without reading the Parts approval', () => {
    const dir = exampleFixture(() => {}, 'example-numbered/example-project.json');
    roots.push(dirname(dir));
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const history = version(project, 1);
    const bytes = JSON.stringify({
      schema: 'rig-review/act@2', kind: 'review-verdict', jobId: 'synthetic-history-job', actId: 'rig-one-verdict',
      askId: 'ask-rig-one', publicationId: 'publication-rig-one', at: history.at,
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
      source: { sourceHash: sha('source'), projectHash: sha('project'), package: { id: 'rig-one', revision: 'one' },
        selector: { kind: 'rig', version: 1 }, model: { path: 'skeleton.model.json', sha256: sha('model') },
        direction: null, plan: null, parts: { enumeratorVersion: '2.45.0', manifest: { path: 'parts.json', sha256: sha('parts') }, images: [] } },
      value: { stage: 'rig-review', verdict: 'changes-requested', words: 'Revise the synthetic rig.' },
    });
    const act = decodeReviewAct(bytes);
    history.verdicts = [reviewActVerdict(act)];
    project.review_acts = [...(project.review_acts as JsonObject[]), {
      schema: 'rig-create/review-act@1', jobId: act.jobId, actId: act.actId, bytes, sha256: sha(bytes),
      version: 1, verdict: 0, version_hash: reviewActVersionHash(project, act, 0), added_evidence: [],
    }];
    const refusals = (record: JsonObject, selected?: number) => {
      const ctx: Parameters<typeof checkReviewPackages>[0] = { dir, project: record, refusals: [], warnings: [] };
      checkReviewPackages(ctx, selected);
      return ctx.refusals;
    };
    expect(refusals(project)).toEqual([]);
    expect(refusals({ ...project, versions: [version(project, 2)] })).toEqual([]);

    history.review_package = {};
    expect(refusals(project).map(({ code, path }) => [code, path])).toEqual([
      ['REVIEW_PACKAGE_MALFORMED', 'versions[v1].review_package'],
    ]);
    expect(refusals(project, 2)).toEqual([]);

    const partsApproval = (project.signoffs as JsonObject[]).find(row => row.stage === 'parts-review')!;
    appendFileSync(join(dir, String(obj(partsApproval.evidence).path)), '\n');
    expect(refusals(project, 2)).toEqual([]);
  });

  test('unknown build dates compare both identities against the latest approval as WARNs', () => {
    const dir = exampleFixture(project => {
      for (const raw of project.versions as JsonObject[]) raw.at = 'unknown';
    }, 'legacy-example-project.json', {}, true);
    roots.push(dirname(dir));
    const result = checked(dir);
    expect(result.refusals.map(f => f.code)).toEqual(['RIG_VERSION_AT_INVALID', 'RIG_VERSION_AT_INVALID']);
    expect(result.warnings.map(f => f.code)).toEqual(['REVIEW_PACKAGE_CONFIG_MISMATCH', 'REVIEW_PACKAGE_CONFIG_MISMATCH']);
  });

  test('names a planted config build mismatch in an otherwise passing signed example', () => {
    const dir = exampleFixture(() => {}, 'example-numbered/example-project.json');
    roots.push(dirname(dir));
    expect(checkProject(dir).refusals).toEqual([]);
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    obj(version(project, 1).provenance).config = { ...obj(obj(version(project, 1).provenance).config), sha256: sha('another build config') };
    writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
    const report = checkProject(dir);
    expect(report.refusals.map(f => f.code)).toContain('REVIEW_PACKAGE_CONFIG_MISMATCH');
    expect(report.refusals.find(f => f.code === 'REVIEW_PACKAGE_CONFIG_MISMATCH')?.message).toContain(sha('another build config'));
  });

  test('file drift does not conceal disagreement between recorded config identities', () => {
    const dir = exampleFixture(() => {}, 'example-numbered/example-project.json');
    roots.push(dirname(dir));
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const cfg = obj(obj(version(project, 1).provenance).config);
    writeFileSync(join(dir, String(cfg.path)), '{}');
    cfg.sha256 = sha('a third recorded config');
    writeFileSync(join(dir, 'project.json'), JSON.stringify(project));
    const report = checkProject(dir);
    expect(report.refusals.map(f => f.code)).toContain('REVIEW_PACKAGE_CONFIG_MISMATCH');
    expect(report.warnings.map(f => f.code)).toContain('PROVENANCE_CONFIG_CHANGED');
  });

  test('before-SINCE raw identities warn while their frozen bytes remain readable', () => {
    const dir = exampleFixture(project => {
      for (const raw of project.versions as JsonObject[]) raw.at = '2026-11-02T00:00:00Z';
      for (const raw of project.signoffs as JsonObject[]) raw.at = '2026-11-01T00:00:00Z';
    }, 'legacy-example-project.json', {}, true);
    roots.push(dirname(dir));
    const result = checked(dir);
    expect(result.refusals).toEqual([]);
    expect(result.warnings.map(f => f.code)).toEqual(['REVIEW_PACKAGE_CONFIG_MISMATCH', 'REVIEW_PACKAGE_CONFIG_MISMATCH']);
  });

  test('the unchanged config resolves its adjacent requirements inside the frozen package', () => {
    const dir = fixture();
    put(dir, 'frozen/config.json', JSON.stringify({ requirements: 'interview-requirements.json' }));
    put(dir, 'frozen/interview-requirements.json', '{"requirements":[]}\n');
    const record = write(dir);
    expect(readFileSync(join(dir, 'derived/review/v1/config.json'))).toEqual(readFileSync(join(dir, 'frozen/config.json')));
    expect(readFileSync(join(dir, 'derived/review/v1/interview-requirements.json'), 'utf8')).toBe('{"requirements":[]}\n');
    expect((record.files as JsonObject[]).find(f => f.path === 'interview-requirements.json')?.sha256).toBe(sha('{"requirements":[]}\n'));
    expect(checked(dir).refusals).toEqual([]);
  });

  test('retained review-package seeder reproduces the raw legacy records and bytes', () => {
    const root = mkdtempSync(join(tmpdir(), 'example-review-'));
    roots.push(root);
    const dir = join(root, 'first');
    const files = reviewExampleFiles();
    const example = readTemplate('legacy-example-project.json');
    const project = structuredClone(example);
    project.signoffs = [];
    for (const [path, bytes] of Object.entries(files)) {
      if (!path.startsWith('derived/review/')) put(dir, path, bytes);
    }
    for (const n of [1, 2]) {
      const cfg = `evidence/v${n}/review-config.json`;
      obj(version(project, n).provenance).config = { path: cfg, sha256: sha(files[cfg]!) };
    }
    put(dir, 'project.json', `${JSON.stringify(project, null, 2)}\n`);
    for (const n of [1, 2]) {
      const written = seedRetainedReviewPackage([String(n), dir, '--config', `evidence/v${n}/review-config.json`, '--from', `outputs/v${n}/out`, '--json']);
      expect(written.exit).toBe(0);
      expect(JSON.parse(written.stdout)).toEqual(obj(version(example, n).review_package));
    }
    for (const [path, bytes] of Object.entries(files)) {
      expect(readFileSync(join(dir, path), 'utf8')).toBe(bytes);
    }
  });

  test('the raw legacy example is refused by build-identity and missing review targets', () => {
    const dir = exampleFixture(() => {}, 'legacy-example-project.json', {}, true);
    roots.push(dirname(dir));
    const report = checkProject(dir);
    expect(report.refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING', 'SIGNOFF_TARGET_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'PARTS_VERDICT_RECEIPT_REQUIRED', 'REVIEW_PACKAGE_CONFIG_MISMATCH', 'REVIEW_PACKAGE_CONFIG_MISMATCH', 'DIRECTION_SCENE_REQUIRED', 'DIRECTION_SCENE_REQUIRED']);
    expect(report.warnings.map(f => f.code)).toEqual(['CREATE_PIN_MISSING', 'QUESTION_SET_STALE', 'RIGGING_INTERVIEW_PAINTING_LEGACY', 'STAGE_ORDER_LEGACY', 'INPUT_WRITER_MISSING', 'CHOICE_ANSWERS_LEGACY', 'CORRECTION_PATH_LEGACY', 'OWNER_LANGUAGE_MISSING']);
  });

  test('stripping a raw legacy package warns and still refuses the other build mismatch', () => {
    const dir = exampleFixture(project => { delete version(project, 1).review_package; }, 'legacy-example-project.json', {}, true);
    roots.push(dirname(dir));
    const report = checkProject(dir);
    expect(report.refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING', 'SIGNOFF_TARGET_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'PARTS_VERDICT_RECEIPT_REQUIRED', 'REVIEW_PACKAGE_CONFIG_MISMATCH', 'DIRECTION_SCENE_REQUIRED', 'DIRECTION_SCENE_REQUIRED']);
    expect(report.warnings.map(finding => finding.code)).toEqual(['CREATE_PIN_MISSING', 'QUESTION_SET_STALE', 'RIGGING_INTERVIEW_PAINTING_LEGACY', 'REVIEW_PACKAGE_MISSING', 'STAGE_ORDER_LEGACY', 'INPUT_WRITER_MISSING', 'CHOICE_ANSWERS_LEGACY', 'CORRECTION_PATH_LEGACY', 'OWNER_LANGUAGE_MISSING']);
  });

  test('removing a raw legacy package warns and keeps declared build mismatches visible', () => {
    const dir = exampleFixture(() => {}, 'legacy-example-project.json', {}, true);
    roots.push(dirname(dir));
    rmSync(join(dir, 'derived/review/v1'), { recursive: true });
    const report = checkProject(dir);
    expect(report.refusals.map(f => f.code)).toEqual(['SIGNOFF_TARGET_MISSING', 'SIGNOFF_TARGET_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'SIGNOFF_ANSWERS_MISSING', 'PARTS_VERDICT_RECEIPT_REQUIRED', 'REVIEW_PACKAGE_CONFIG_MISMATCH', 'REVIEW_PACKAGE_CONFIG_MISMATCH', 'DIRECTION_SCENE_REQUIRED', 'DIRECTION_SCENE_REQUIRED']);
    expect(report.warnings.map(finding => finding.code)).toEqual(['CREATE_PIN_MISSING', 'QUESTION_SET_STALE', 'RIGGING_INTERVIEW_PAINTING_LEGACY', 'REVIEW_PACKAGE_MISSING', 'STAGE_ORDER_LEGACY', 'INPUT_WRITER_MISSING', 'CHOICE_ANSWERS_LEGACY', 'CORRECTION_PATH_LEGACY', 'OWNER_LANGUAGE_MISSING']);
  });

  test('seeded package resolves config hash through installed rig-review feedback and detects changed files', () => {
    const dir = fixture();
    const record = write(dir);
    expect((record.config as JsonObject).sha256).toBe(sha(config));
    expect(record.open).toBe("rig-review open 'derived/review/v1/out'");
    const feedback = run([process.execPath, join(import.meta.dir, '../node_modules/.bin/rig-review'), 'feedback', join(dir, 'derived/review/v1/out')], dir, { ...process.env, XDG_STATE_HOME: join(dir, 'state') } as Record<string, string>);
    expect(feedback.stderr).toBe('');
    expect(feedback.code).toBe(0);
    const session = JSON.parse(feedback.stdout);
    expect(session.reviewedSource.handoff.how).toBe('discovered');
    expect(session.reviewedSource.handoff.config.sha256).toBe((record.config as JsonObject).sha256);
    expect(session.reviewedSource.handoff.missing).toEqual([]);
    expect(checked(dir).refusals).toEqual([]);
    expect(checkProject(dir).refusals.some(f => f.code === 'REVIEW_PACKAGE_CHANGED')).toBe(false);
    put(dir, 'derived/review/v1/config.json', '{}');
    expect(checkProject(dir).refusals.some(f => f.code === 'REVIEW_PACKAGE_CHANGED')).toBe(true);
  });

  test('copies survive cleaning the original build', () => {
    const dir = fixture();
    write(dir);
    rmSync(join(dir, 'build'), { recursive: true });
    expect(checked(dir).refusals).toEqual([]);
    expect(readFileSync(join(dir, 'derived/review/v1/config.json'), 'utf8')).toBe(config);
  });

  test('missing recorded package warns with REVIEW_PACKAGE_MISSING', () => {
    const dir = fixture();
    write(dir);
    rmSync(join(dir, 'derived'), { recursive: true });
    const ctx = checked(dir);
    expect(ctx.refusals).toEqual([]);
    expect(ctx.warnings[0]?.code).toBe('REVIEW_PACKAGE_MISSING');
  });

  test('legacy rigs warn while post and pre-interview versions are exempt', () => {
    const dir = fixture();
    expect(checked(dir).warnings[0]?.code).toBe('REVIEW_PACKAGE_MISSING');
    put(dir, 'project.json', JSON.stringify({ schema: 'rig-create/project@0', versions: [{ n: 1, kind: 'rig', at: BUILD_AT, pre_interview: true }, { n: 2, kind: 'post' }] }));
    expect(checked(dir).warnings).toEqual([]);
  });

  for (const path of ['config.json', 'out/parts.json', 'out/parts/piece.png', 'out/rig/rig.json', 'out/check/build/skeleton.model.json']) {
    test(`refuses changed ${path}`, () => {
      const dir = fixture(); write(dir);
      put(dir, `derived/review/v1/${path}`, 'changed');
      expect(checked(dir).refusals[0]?.code).toBe('REVIEW_PACKAGE_CHANGED');
    });
  }

  test('added and removed package files refuse', () => {
    const dir = fixture(); write(dir);
    put(dir, 'derived/review/v1/out/rig/unrecorded.json', '{}');
    expect(checked(dir).refusals[0]?.code).toBe('REVIEW_PACKAGE_CHANGED');
    rmSync(join(dir, 'derived/review/v1/out/rig/unrecorded.json'));
    rmSync(join(dir, 'derived/review/v1/out/parts/piece.png'));
    expect(checked(dir).refusals[0]?.code).toBe('REVIEW_PACKAGE_CHANGED');
  });

  test('a malformed recorded manifest refuses even while the package is absent', () => {
    const dir = fixture(); write(dir);
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
    project.versions[0].review_package.files = [{ path: '../outside', sha256: 'invalid' }];
    put(dir, 'project.json', JSON.stringify(project));
    rmSync(join(dir, 'derived'), { recursive: true });
    expect(checked(dir).refusals[0]?.code).toBe('REVIEW_PACKAGE_MALFORMED');
  });
});
