import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftPublishedContext, partsEnumerator, prepareDraftManifest } from '../src/job-publication.ts';
import { jobHash } from '../src/job-outbox.ts';
import { stepHash } from '../src/step-hash.ts';
import { assertPartsActSource, partsActDraftHash, partsActFindings } from '../src/parts-act.ts';
import { recordedPartsVerdict } from '../src/parts-verdict-record.ts';
import { decodeReviewAct, reviewActFindings, type PartsVerdictActV5 } from '../src/review-act.ts';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import type { JsonObject } from '../src/templates.ts';
import { fixture, read, write } from './parts-act-fixture.ts';

export function checksLegacyIssueListVerdicts(): void {
  const root = fixture(true);
  const project = read(root);
  const manifestFile = prepareDraftManifest(root, project, 'chain');
  const publishedManifest = JSON.parse(readFileSync(join(root, manifestFile), 'utf8')) as JsonObject;
  expect(publishedManifest.producer).toEqual({
    config: 'derived/drafts/chain/config.json',
    parts: 'derived/drafts/chain/input',
    source: 'inputs/painting.png',
  });
  expect(publishedManifest.panels).toEqual({
    schema: 'rig-review/panels@1',
    left: ['parts.list'],
    stage: ['parts.canvas'],
    toolbar: ['parts.layers'],
    side: ['parts.issues', 'act.submit'],
  });
  expect(draftPublishedContext(root, project, 'chain').files).toContainEqual({
    path: 'inputs/painting.png',
    sha256: String(((project.inputs as JsonObject[])[0]!).sha256),
  });
  expect(prepareDraftManifest(root, project, 'chain')).toBe(manifestFile);

  const canonicalBytes = `${JSON.stringify(publishedManifest, null, 2)}\n`;
  const { producer: _producer, ...legacyPanelsManifest } = publishedManifest;
  const { panels: _panels, ...legacyManifest } = legacyPanelsManifest;
  for (const legacyCandidate of [legacyManifest, legacyPanelsManifest]) {
    writeFileSync(join(root, manifestFile), `${JSON.stringify(legacyCandidate, null, 2)}\n`);
    expect(prepareDraftManifest(root, project, 'chain')).toBe(manifestFile);
    expect(readFileSync(join(root, manifestFile), 'utf8')).toBe(canonicalBytes);
    expect(JSON.parse(readFileSync(join(root, manifestFile), 'utf8')).producer).toEqual({
      config: 'derived/drafts/chain/config.json',
      parts: 'derived/drafts/chain/input',
      source: 'inputs/painting.png',
    });
  }

  writeFileSync(join(root, manifestFile), `${JSON.stringify({ ...legacyManifest, title: 'tampered' }, null, 2)}\n`);
  expect(() => prepareDraftManifest(root, project, 'chain')).toThrow(
    expect.objectContaining({ code: 'JOB_PUBLICATION_INVALID' }),
  );
  writeFileSync(join(root, manifestFile), canonicalBytes);

  const inputDir = join(root, 'derived/drafts/chain/input');
  const images = partsEnumerator.enumerate(inputDir).map(row => ({
    ...row,
    sha256: jobHash(readFileSync(join(inputDir, row.path))),
  }));
  const partImages = images.filter(img => img.role === 'part');
  const firstPart = partImages[0]!;
  const firstPartName = firstPart.path.slice('parts/'.length, -'.png'.length);
  const manifestPath = 'derived/drafts/chain/input/parts.json';
  const manifestSha = jobHash(readFileSync(join(root, manifestPath)));
  const modelPath = 'derived/drafts/chain/out/check/build/skeleton.model.json';
  const modelSha = jobHash(readFileSync(join(root, modelPath)));
  const steps = ((project.plan as JsonObject).steps as JsonObject[]).map(step => ({
    id: String(step.id),
    hash: stepHash(step),
  }));

  const baseSource = {
    sourceHash: 'a'.repeat(64),
    projectHash: jobHash(readFileSync(join(root, 'project.json'))),
    package: { id: 'create-draft-chain', revision: String(publishedManifest.revision) },
    selector: { kind: 'draft' as const, id: 'chain' },
    model: { path: modelPath, sha256: modelSha },
    direction: null,
    optionSet: null,
    appliedResult: null,
    plan: { steps },
    parts: {
      enumeratorVersion: partsEnumerator.version,
      manifest: { path: manifestPath, sha256: manifestSha },
      images,
    },
  };

  const baseView = {
    mode: 'item',
    camera: { zoom: 2, center: { x: 14, y: 13 }, viewport: { width: 800, height: 600 } },
    cameraSync: true,
    referenceCamera: null,
    background: 'checker',
    alpha: false,
    footprints: true,
    mesh: false,
  };

  const sampleIssue = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    schema: 'rig-review-parts-comment/2',
    id: 'issue-1',
    summary: 'Ragged sleeve cuff seam',
    parts: [{ name: firstPartName, imageHash: firstPart.sha256 }],
    sourceHash: 'b'.repeat(64),
    rigRegion: { x: 10, y: 12, width: 24, height: 18 },
    imageRegion: { x: 2, y: 4, width: 24, height: 18 },
    view: baseView,
    crop: { path: `comment-crops/${'c'.repeat(64)}.png`, sha256: 'c'.repeat(64), width: 24, height: 18 },
    nativeCrop: null,
    ...overrides,
  });

  // Reader control: all 27 Review pins for Create 1.0.0–1.27.0 finalize package parts verdicts as act@6. This act@5 issues envelope is synthetic.
  const makeActV5 = (value: Record<string, unknown>, sourceOverrides: Partial<typeof baseSource> = {}): Record<string, unknown> => ({
    schema: 'rig-review/act@5',
    actId: 'act-v5-1',
    jobId: 'job-v5-1',
    askId: 'ask-v5-1',
    publicationId: 'pub-v5-1',
    kind: 'parts-verdict',
    authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
    at: new Date(EXAMPLE_NOW).toISOString(),
    source: { ...baseSource, ...sourceOverrides },
    value,
  });

  // 1. act@5 approved with zero issues is accepted
  const approvedBytes = JSON.stringify(makeActV5({ verdict: 'approved', issues: [], words: 'All parts clean.' }));
  const approvedAct = decodeReviewAct(approvedBytes, 'parts-verdict');
  expect(approvedAct.schema).toBe('rig-review/act@5');
  expect(approvedAct.value.verdict).toBe('approved');
  if (approvedAct.schema !== 'rig-review/act@5') throw Error(approvedAct.schema);
  expect(approvedAct.value.issues).toEqual([]);
  assertPartsActSource(root, project, approvedAct);

  // 2. act@5 approved with one or more issues is refused
  expect(() =>
    decodeReviewAct(
      JSON.stringify(makeActV5({ verdict: 'approved', issues: [sampleIssue()], words: 'Contradictory.' })),
      'parts-verdict',
    ),
  ).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));

  // 3. act@5 changes-requested with zero issues is refused
  expect(() =>
    decodeReviewAct(
      JSON.stringify(makeActV5({ verdict: 'changes-requested', issues: [], words: 'No issues.' })),
      'parts-verdict',
    ),
  ).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));

  // 4. act@5 changes-requested with valid subset of parts is accepted by both decodeReviewAct and assertPartsActSource
  const changesAct = decodeReviewAct(
    JSON.stringify(
      makeActV5({
        verdict: 'changes-requested',
        issues: [sampleIssue({ imageRegion: null, view: { ...baseView, mode: 'assembled' } })],
        words: 'Fix cuff.',
      }),
    ),
    'parts-verdict',
  );
  expect(changesAct.schema).toBe('rig-review/act@5');
  assertPartsActSource(root, project, changesAct);

  // 5. an issue naming a part outside the bound manifest is refused in decodeReviewAct and in assertPartsActSource
  expect(() =>
    decodeReviewAct(
      JSON.stringify(
        makeActV5({
          verdict: 'changes-requested',
          issues: [sampleIssue({ parts: [{ name: 'nonexistent_part', imageHash: firstPart.sha256 }] })],
          words: 'Unknown part.',
        }),
      ),
      'parts-verdict',
    ),
  ).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));

  expect(() =>
    decodeReviewAct(
      JSON.stringify(
        makeActV5({
          verdict: 'changes-requested',
          issues: [
            sampleIssue({
              parts: [
                { name: firstPartName, imageHash: firstPart.sha256 },
                { name: firstPartName, imageHash: firstPart.sha256 },
              ],
            }),
          ],
          words: 'Duplicate part in one issue.',
        }),
      ),
      'parts-verdict',
    ),
  ).toThrow(expect.objectContaining({ code: 'REVIEW_ACT_INVALID' }));

  const forgedUnboundAct = makeActV5({
    verdict: 'changes-requested',
    issues: [sampleIssue({ parts: [{ name: 'nonexistent_part', imageHash: firstPart.sha256 }] })],
    words: 'Forged manifest mismatch.',
  }) as unknown as PartsVerdictActV5;
  expect(() => assertPartsActSource(root, project, forgedUnboundAct)).toThrow(
    expect.objectContaining({ code: 'REVIEW_ACT_SOURCE_STALE' }),
  );

  // 6. act@2 per-part rows still decode unchanged across all historical verdict/part/mesh combinations
  for (const [verdict, part, mesh] of [
    ['approved', 'clean', 'clean'],
    ['changes-requested', 'flagged', 'clean'],
    ['changes-requested', 'clean', 'flagged'],
    ['pending', 'pending', 'pending'],
  ] as const) {
    const actV2 = decodeReviewAct(
      JSON.stringify({
        ...makeActV5({}),
        schema: 'rig-review/act@2',
        value: {
          verdict,
          parts: partImages.map(img => ({
            partId: img.path.slice('parts/'.length, -'.png'.length),
            part: { outcome: part, note: part === 'flagged' ? 'Legacy edge finding.' : '' },
            mesh: { outcome: mesh, note: mesh === 'flagged' ? 'Legacy mesh finding.' : '' },
          })),
          words: 'Legacy v2 review.',
        },
      }),
      'parts-verdict',
    );
    expect(actV2.schema).toBe('rig-review/act@2');
    if (actV2.schema !== 'rig-review/act@2') throw Error(actV2.schema);
    expect(actV2.value.verdict).toBe(verdict);
    expect(actV2.value.parts.every(row => row.part.outcome === part && row.mesh.outcome === mesh)).toBe(true);
    assertPartsActSource(root, project, actV2);
  }

  // 7. recordedPartsVerdict preserves rig-review/act@5 as the evidence spec
  const evidencePath = `evidence/review-acts/${jobHash(JSON.stringify([approvedAct.jobId, approvedAct.actId]))}.json`;
  mkdirSync(join(root, 'evidence/review-acts'), { recursive: true });
  writeFileSync(join(root, evidencePath), approvedBytes);
  project.review_acts = [
    {
      schema: 'rig-create/review-act@1',
      kind: 'parts-verdict',
      jobId: approvedAct.jobId,
      actId: approvedAct.actId,
      draft_id: 'chain',
      version_hash: partsActDraftHash(project, approvedAct),
      bytes: approvedBytes,
      sha256: jobHash(approvedBytes),
      evidence: { path: evidencePath, sha256: jobHash(approvedBytes) },
    },
  ];
  write(root, project);
  const recorded = recordedPartsVerdict(root, project, 'chain');
  expect(recorded.evidence.spec).toBe('rig-review/act@5');
  const warnings: Parameters<typeof reviewActFindings>[1] = [];
  expect(reviewActFindings(project, warnings)).toEqual([]);
  expect(partsActFindings(root, project)).toEqual([]);
  expect(warnings).toEqual([]);
}
