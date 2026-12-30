import { expect, test } from 'bun:test';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commentEntry } from '../src/comment-record.ts';
import { jobHash } from '../src/job-outbox.ts';
import type { NextReport } from '../src/next.ts';
import { decodeReviewAct, reviewedPartsAct } from '../src/review-act.ts';
import { type JsonObject } from '../src/templates.ts';
import { AT, CODE, RIG_STAGE, read, write, invokeAt, invoke, setPreRenderStage, seedSplitReview, recordRigAt } from './rig-parts-membership-fixture.ts';

test.each([false, true])('a checked handoff is not an older Parts display (matching owner act: %s)', withMatchingAct => {
  const { dir, project, displayParts } = seedSplitReview('pixels');
  setPreRenderStage(project, 'rigging');
  delete (project.current as JsonObject).rig;
  project.signoffs = [];
  const handoff = (project.advances as JsonObject[])[0]!;
  handoff.signoff = null;
  handoff.signoffs_before = [];
  if (withMatchingAct) {
    const entry = (project.review_acts as JsonObject[])[0]!;
    const raw = JSON.parse(String(entry.bytes)) as JsonObject;
    (raw.source as JsonObject).parts = displayParts;
    const bytes = JSON.stringify(raw);
    entry.bytes = bytes;
    entry.sha256 = jobHash(bytes);
    project.comments = [commentEntry(decodeReviewAct(bytes, 'comments'), 'user', null)];
  } else {
    delete project.review_acts;
    delete project.comments;
  }
  write(dir, 'project.json', project);
  const reviewed = reviewedPartsAct(project, displayParts.manifest.path);
  expect(reviewed?.source.parts?.images).toEqual(withMatchingAct ? displayParts.images : undefined);
  const reportPath = String((handoff.parts_check as JsonObject).path);
  const retainedReport = readFileSync(join(dir, reportPath));
  cpSync(join(dir, 'outputs/rig'), join(dir, RIG_STAGE), { recursive: true });

  const recorded = recordRigAt(dir, AT);
  expect(recorded.exitCode, recorded.stderr.toString()).toBe(0);
  expect(JSON.parse(recorded.stdout.toString()).at).toBe(AT);
  expect(read(dir, 'project.json').advances).toEqual(project.advances);
  expect(readFileSync(join(dir, reportPath))).toEqual(retainedReport);
  const next = invoke<NextReport>(dir, 'next');
  expect([...next.refusals, ...(next.warnings ?? [])].map(finding => finding.code)).not.toContain(CODE);
  const advanced = invokeAt(dir, AT, 'advance', 'motion');
  expect(advanced.exitCode, advanced.stderr.toString()).toBe(0);
});
