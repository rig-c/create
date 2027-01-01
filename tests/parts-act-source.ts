import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { partsDraftEditable } from '../node_modules/@rig-c/review/src/interview-project.ts';
import { openDraftPublication } from '../src/job-host.ts';
import { jobHash } from '../src/job-outbox.ts';
import { checkProject, collectItems } from '../src/check.ts';
import { optionContext } from '../src/choices.ts';
import { interviewOptionsCommand, interviewAnswerCommand } from '../src/choice-writers.ts';
import { interviewStageOfGuide } from '../src/stages.ts';
import { stepHash } from '../src/step-hash.ts';
import { planCommand } from '../src/plan-writers.ts';
import { stepStatusCommand } from '../src/progress-writers.ts';
import { plantHistoricalAdvance } from './fixtures.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { latestPartsApproval } from '../src/structure.ts';
import { derivedCommand } from '../src/prepared-inputs.ts';
import { nextCommand, nextProject, type NextReport } from '../src/next.ts';
import { signoffCommand } from '../src/signoff.ts';
import { assertPartsActSource } from '../src/parts-act.ts';
import { latestPartsReceipt, latestPartsVerdictStatus, recordedPartsVerdict } from '../src/parts-verdict-record.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { read, write } from './parts-act-fixture.ts';
import { bound, expectAtomicRefusal, ingestSyntheticFetch, publishHistoricalDraft, readyForVerdict, submit } from './parts-act-historical.ts';

function answerRiggingInterview(root: string): void {
  const project = read(root);
  plantHistoricalAdvance(root, project, 'rigging-interview', Date.now());
  write(root, project);
  const items = collectItems(read(root), { collection: null })
    .filter(item => interviewStageOfGuide(item.id, item.kind === 'post', true) === 'rigging-interview');
  for (const item of items) {
    const now = Date.now();
    const path = `evidence/interview/${item.id}.json`;
    const set = JSON.parse(readFileSync(join(import.meta.dir, '../templates/example-chain', path), 'utf8')) as JsonObject;
    set.context = optionContext(read(root), 'rigging-interview', now, root);
    set.drafted_at = new Date(now).toISOString();
    writeFileSync(join(root, path), `${JSON.stringify(set, null, 2)}\n`);
    interviewOptionsCommand([item.id, root, '--file', path], now);
    const asks = set.asks as JsonObject[];
    interviewAnswerCommand([item.id, root, '--set', path, '--sha256', jobHash(readFileSync(join(root, path))), '--by', 'user',
      ...asks.flatMap(ask => ['--pick', `${ask.id}=${item.id === 'turn' ? 'fixed' : 'keep'}`])], now);
  }
}

export async function uncoveredEditClearsOnApproval(): Promise<void> {
  const { root, host } = await bound(false);
  const project = read(root);
  const assemble = ((project.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'assemble')!;
  assemble.status = 'at-checkpoint';
  (assemble.status_history as JsonObject[]).pop();
  write(root, project);
  const editedAt = Date.now() - 1000;
  expect(derivedCommand(['add', root, '--source', 'inputs/painting.png', '--file', 'derived/drafts/chain/input/parts/torso.png',
    '--operation', 'synthetic part edit'], editedAt).exit).toBe(0);
  const findings = () => checkProject(root, undefined, { now: Date.now() }).holes ?? [];
  expect(findings()).toMatchObject([{ code: 'PART_EDIT_UNCOVERED', path: 'derived[0]' }]);
  expect(checkProject(root, undefined, { now: Date.now(), recordPublication: true }).holes).toBeUndefined();
  expect(nextProject(root, Date.now()).moves.some(move => move.command?.startsWith('rig-create step-status assemble done'))).toBe(true);
  expect(stepStatusCommand(['assemble', 'done', root, '--by', 'agent'], Date.now()).exit).toBe(0);

  await readyForVerdict(root, host);
  const next = nextProject(root, Date.now());
  expect(next.refusals.map(finding => finding.code)).toEqual(['PART_EDIT_UNCOVERED']);
  expect(next.moves.some(move => move.awaits === 'review_acts[kind=parts-verdict,draft_id=chain]' && move.command === null)).toBe(true);
  const act = await submit(root, host);
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
  expect(findings()).toEqual([]);

  // Reuse the same part bytes and put the new derived event after the retained verdict.
  const prior = read(root);
  const retained = (prior.review_acts as JsonObject[]).at(-1)!;
  const verdictAt = Date.parse(decodeReviewAct(String(retained.bytes), 'parts-verdict').at);
  const later = verdictAt + 1_000;
  const now = later + 1;
  const edit = derivedCommand(['add', root, '--source', 'inputs/painting.png', '--file', 'derived/drafts/chain/input/parts/torso.png',
    '--operation', 'repeat synthetic part edit', '--json'], later);
  expect(edit.exit).toBe(0);
  const event = JSON.parse(edit.stdout) as JsonObject;
  const first = (prior.derived as JsonObject[])[0]!;
  expect(event).toMatchObject({ path: first.path, sha256: first.sha256, at: new Date(later).toISOString() });
  const stored = read(root);
  expect(stored.derived).toEqual([first, event]);
  expect(recordedPartsVerdict(root, stored, 'chain').partsFile).toBe(join(root, 'derived/drafts/chain/input/parts.json'));

  const before = readFileSync(join(root, 'project.json'));
  const checked = checkProject(root, undefined, { now, readOnly: true, rawStageReport: true });
  expect(checked).toMatchObject({ stage: 'parts-review', effective_stage: 'parts-review', refusals: [] });
  const code = 'PART_EDIT_UNCOVERED';
  const field = 'derived[1]';
  const holes = checked.holes?.filter(finding => finding.code === code) ?? [];
  expect(holes).toEqual([expect.objectContaining({
    code, path: field, message: expect.stringContaining('record parts --from <producer out> --config <rig config>'),
  })]);
  const result = nextCommand([root, '--json'], now);
  expect(result.exit).toBe(0);
  const report = JSON.parse(result.stdout) as NextReport;
  expect(report.refusals).toContainEqual(expect.objectContaining({ code, field, message: holes[0]!.message }));
  const move = report.moves.find(row => row.field === field);
  expect(move).toMatchObject({ role: 'agent', awaits: field, command: null });
  expect(move?.act).toContain('normally outputs/parts.next');
  expect(move?.act).toContain('assembly config named by its run.json');
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
}

export async function refusesStaleSourceReplay(source: 'parts' | 'config'): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host);
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
  const before = readFileSync(join(root, 'project.json'));
  const path = source === 'parts' ? act.source.parts!.manifest.path : 'derived/drafts/chain/config.json';
  writeFileSync(join(root, path), '{}\n');
  expectAtomicRefusal(root, 'REVIEW_ACT_SOURCE_STALE', () => ingestSyntheticFetch(root, act));
  expect(readFileSync(join(root, 'project.json'))).toEqual(before);
}

export async function retainsApprovalAcrossRiggingSignoff(): Promise<void> {
  const { root, host } = await bound();
  const act = await submit(root, host);
  expect(ingestSyntheticFetch(root, act).exit).toBe(0);
  answerRiggingInterview(root);
  const revisingAt = Date.now();
  const staleIds = ['bones', 'meshes', 'constraints', 'motion'];
  expect(checkProject(root, undefined, { now: revisingAt }).refusals.map(({ code, path }) => [code, path]))
    .toEqual(staleIds.map(id => ['PLAN_STEP_PREDATES_ANSWER', `plan.steps[${id}]`]));
  for (const id of staleIds) {
    expect(planCommand(['revise', id, root, '--by', 'agent',
      '--reason', 'Keep the existing definition after reviewing the recorded rigging guides.'], revisingAt).exit).toBe(0);
  }
  const steps = (read(root).plan as JsonObject).steps as JsonObject[];
  const before = steps.find(step => step.id === 'bones')!;
  expect(before.checkpoint).toBeNull();
  const hash = stepHash(before);
  const signedAt = Date.now();
  const verbatimPath = join(root, 'evidence/approval.txt');
  signoffCommand(['rigging-interview', root, '--by', 'user', '--verbatim-file', verbatimPath], signedAt);
  const signed = read(root);
  const signedSteps = (signed.plan as JsonObject).steps as JsonObject[];
  const signoff = (signed.signoffs as JsonObject[]).at(-1)!;
  // A retained stage signature may have filled the old proposal decisions.
  for (const id of signoff.steps as string[]) {
    const row = signedSteps.find(step => step.id === id)!;
    if (row.checkpoint !== null || typeof row.checkpoint_proposed !== 'boolean') continue;
    row.checkpoint = { by: 'user', at: signoff.at!, delegated: false, value: row.checkpoint_proposed,
      verbatim: readFileSync(verbatimPath, 'utf8') };
    (signoff.step_hashes as JsonObject)[id] = stepHash(row);
  }
  const updated = signedSteps.find(step => step.id === 'bones')!;
  expect(updated.checkpoint).not.toBeNull();
  expect(stepHash(updated)).not.toBe(hash);
  writeFileSync(join(root, 'project.json'), JSON.stringify(signed));
  expect(checkProject(root, undefined, { now: Date.now() }).refusals.map(finding => finding.code)).toEqual([]);
  const image = act.source.parts!.images.find(row => row.role === 'part')!;
  writeFileSync(join(root, 'derived/drafts/chain/input', image.path), Buffer.from('synthetic changed image'));
  expect(checkProject(root, undefined, { now: Date.now() }).refusals.map(finding => finding.code)).toContain('REVIEW_ACT_SOURCE_STALE');
}

export async function refusesChangedPlan(): Promise<void> {
  for (const replay of [false, true]) {
    const { root, host } = await bound();
    const act = await submit(root, host);
    if (replay) expect(ingestSyntheticFetch(root, act).exit).toBe(0);
    planCommand(['revise', 'bones', root, '--by', 'agent', '--bar', 'The revised synthetic bone plan meets its declared bar.'], Date.now());
    const before = readFileSync(join(root, 'project.json'));
    if (replay) {
      // Replay uses comparePlan: false on recorded receipts, while direct assertPartsActSource enforces plan identity.
      expect(() => assertPartsActSource(root, read(root), decodeReviewAct(JSON.stringify(act), 'parts-verdict'))).toThrow(
        expect.objectContaining({ code: 'REVIEW_ACT_SOURCE_STALE' }),
      );
    } else {
      expectAtomicRefusal(root, 'REVIEW_ACT_SOURCE_STALE', () => ingestSyntheticFetch(root, act));
    }
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
  }
}

export async function ownerAmendmentLapsesApproval(): Promise<void> {
  const { root, host } = await bound();
  const approved = await submit(root, host);
  ingestSyntheticFetch(root, approved);
  const before = read(root);
  expect(partsDraftEditable(before)).toBe(false);
  expect(await openDraftPublication(root, host, Date.now(), 'chain')).not.toContain('job: asked parts-verdict chain');

  const amendmentAt = Date.now();
  const words = 'Please enter the three synthetic corrections again.\n';
  writeFileSync(join(root, 'evidence/correction.txt'), words);
  // Keep exercising an amendment made before the draft writer retired.
  const amendmentTime = new Date(amendmentAt).toISOString();
  const amendedRecord = read(root);
  amendedRecord.amendments = [{
    target: { stage: 'parts-review', kind: 'draft', id: 'chain' },
    by: 'synthetic-owner', at: amendmentTime, verbatim: words,
    changes: [{ path: 'evidence/correction.txt', sha256: jobHash(words) }],
    said_at: amendmentTime, relayed_by: 'operator', source: OWNER_CHAT_SOURCE,
  }];
  write(root, amendedRecord);

  const amended = read(root);
  expect(amended.amendments).toEqual([expect.objectContaining({ target: { stage: 'parts-review', kind: 'draft', id: 'chain' },
    verbatim: words, said_at: new Date(amendmentAt).toISOString(), relayed_by: 'operator' })]);
  const report = checkProject(root, undefined, { now: Date.now() });
  expect(report.amendments?.[0]?.lapsed).toContainEqual(expect.objectContaining({ stage: 'parts-review', gap: 'G5' }));
  expect(partsDraftEditable(amended)).toBe(true);
  expect(latestPartsReceipt(amended, 'chain')).toBeUndefined();
  const sameTime = structuredClone(amended);
  const approval = (sameTime.signoffs as JsonObject[]).find(row => row.stage === 'parts-review')!;
  approval.at = new Date(amendmentAt).toISOString();
  expect(latestPartsApproval(sameTime)).toBeUndefined();
  expect(partsDraftEditable(sameTime)).toBe(true);

  expect(await openDraftPublication(root, host, Date.now(), 'chain')).not.toContain('job: asked parts-verdict chain');
  await publishHistoricalDraft(root, host, 'chain');
  const requested = await submit(root, host, 'changes-requested', 'flagged');
  expectAtomicRefusal(root, 'REVIEW_ACT_SOURCE_STALE', () =>
    ingestSyntheticFetch(root, { ...requested, at: new Date(amendmentAt).toISOString() }));
  expect(ingestSyntheticFetch(root, requested).exit).toBe(0);
  const after = read(root);
  expect(after.drafts).toEqual(before.drafts);
  expect(after.signoffs).toEqual(before.signoffs);
  expect(after.amendments).toEqual(amended.amendments);
  expect((after.review_acts as JsonObject[]).filter(row => row.kind === 'parts-verdict').map(row => row.actId)).toEqual([approved.actId, requested.actId]);
  expect(latestPartsReceipt(after, 'chain')?.actId).toBe(requested.actId);
  expect(latestPartsVerdictStatus(after, 'chain')).toBe('changes-requested');
  expect(checkProject(root, undefined, { now: Date.now() }).refusals).toEqual([]);
  expect(partsDraftEditable(after)).toBe(true);
  expect(await openDraftPublication(root, host, Date.now(), 'chain')).not.toContain('job: asked parts-verdict chain');
  await publishHistoricalDraft(root, host, 'chain');
  const reapproved = await submit(root, host);
  expect(ingestSyntheticFetch(root, reapproved).exit).toBe(0);
  expect(latestPartsReceipt(read(root), 'chain')?.actId).toBe(reapproved.actId);
  expect(latestPartsApproval(read(root))?.at).toBe(reapproved.at);
  expect(partsDraftEditable(read(root))).toBe(false);
}
