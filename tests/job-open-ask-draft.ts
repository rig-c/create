import { expect, test } from 'bun:test';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { jobHash, jobHostStateRoot, pendingPublications, readAcknowledgedPublication, readWriterBinding } from '../src/job-outbox.ts';
import { prepareDraftIntent } from '../src/job-writer.ts';
import type { JsonObject } from '../src/templates.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { cli, read, type JobOpenFixture } from './job-open-ask-fixture.ts';
import { latestReceipt, page, publication, publishedLine, WORDS } from './job-open-ask-page.ts';

export function registerDraftTests({ roots, partsReview, open }: JobOpenFixture): void {
  test('job open publishes the recorded draft, asks its subjects, and the page acts are ingested by the CLI', async () => {
    const root = await partsReview(false);
    const opening = await open(root);
    expect(opening.lines[0]).toContain('WARN DIFF_MAP_MISSING:');
    expect(opening.lines.slice(1)).toEqual([publishedLine('draft chain published', root)]);
    expect(opening.lines.at(-1)).toBe(publishedLine('draft chain published', root));
    const missing = await page(root, opening.url, 0);
    expect(missing.asks.map(ask => ask.subject)).toEqual([]);
    expect(pendingPublications(root)).toEqual([]);
    const firstMap = await cli(root, ['diff-classes', root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']);
    expect({ exit: firstMap.exit, stderr: firstMap.stderr }).toEqual({ exit: 0, stderr: '' });
    const initialReady = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect(initialReady.exit).toBe(0);
    expect(initialReady.stdout.trim().split('\n').slice(1)).toEqual([
      publishedLine('draft chain published', root),
    ]);
    // A re-open while the host runs shows the same publication and asks nothing.
    const again = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect({ exit: again.exit, stderr: again.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(again.stdout.trim().split('\n')).toEqual([opening.url.href, publishedLine('draft chain already published', root)]);
    // Producer report drift invalidates approval even when project.json and its selector are unchanged.
    const oldReport = readFileSync(join(root, 'evidence/diff-components.json'));
    const beforeDrift = readFileSync(join(root, 'project.json'));
    writeFileSync(join(root, 'evidence/diff-components.json'), 'synthetic invalid producer report');
    const invalid = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect(invalid.exit).toBe(0);
    expect(invalid.stdout).toContain('WARN DIFF_MAP_REPORT:');
    expect(invalid.stdout).not.toContain('signoff parts-review');
    expect(invalid.stdout.trim().split('\n').at(-1)).toBe(publishedLine('draft chain already published', root));
    const inspection = await page(root, opening.url, 0);
    expect(inspection.asks.map(ask => ask.subject)).toEqual([]);
    expect(readFileSync(join(root, 'project.json'))).toEqual(beforeDrift);
    expect(pendingPublications(root)).toEqual([]);
    const invalidWrite = await cli(root, ['diff-classes', root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']);
    expect(invalidWrite.exit).not.toBe(0);
    expect(invalidWrite.stderr).toContain('DIFF_MAP_REPORT:');
    expect(readFileSync(join(root, 'project.json'))).toEqual(beforeDrift);
    writeFileSync(join(root, 'evidence/diff-components.json'), oldReport);
    const repaired = await cli(root, ['diff-classes', root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent']);
    expect(repaired.exit).toBe(0);

    // A synthetic producer rebuild changes the stack before the public draft writer records it.
    cpSync(join(root, 'derived/drafts/chain'), join(root, 'derived/drafts/next'), { recursive: true });
    const stack = join(root, 'derived/drafts/next/input/recomposite_rig.png');
    writeFileSync(stack, Buffer.concat([readFileSync(stack), Buffer.from('\n')]));
    const replacementReport = JSON.parse(readFileSync(join(root, 'evidence/diff-components.json'), 'utf8')) as JsonObject;
    (replacementReport.stack as JsonObject).sha256 = jobHash(readFileSync(stack));
    writeFileSync(join(root, 'evidence/next-diff-components.json'), `${JSON.stringify(replacementReport, null, 2)}\n`);
    const replacement = seedRetainedDraft(['next', root, '--config', 'derived/drafts/next/config.json',
      '--from', 'derived/drafts/next/out', '--parts', 'derived/drafts/next/input']);
    expect(replacement.exit).toBe(0);
    const replacementIntent = prepareDraftIntent(root, readFileSync(join(root, 'project.json')), 'next');
    expect(replacementIntent.intent).toBeNull();
    expect(replacementIntent.deferred).toContain('open page not updated: structure snapshot missing or invalid');
    expect(replacementIntent.deferred).toContain('DIFF_MAP_STACK_MISMATCH');
    expect(replacementIntent.deferred).not.toContain('job: asked');
    expect((read(root).drafts as JsonObject[]).at(-1)!.id).toBe('next');
    expect(pendingPublications(root)).toEqual([]);
    const unready = await page(root, opening.url, 0);
    expect(unready.head.publicationId).toBe(inspection.head.publicationId);
    expect(unready.asks.map(ask => ask.subject)).toEqual([]);
    expect(readAcknowledgedPublication(root, readWriterBinding(root)!.jobId, String(unready.head.publicationId))!.subjects)
      .toEqual([]);
    const unreadyOpen = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect(unreadyOpen.exit).toBe(0);
    expect(unreadyOpen.stdout).toContain('WARN DIFF_MAP_STACK_MISMATCH:');
    expect(unreadyOpen.stdout).not.toContain('asked parts-verdict next');
    expect(unreadyOpen.stdout).not.toContain('signoff parts-review');
    expect(unreadyOpen.stdout.trim().split('\n').at(-1)).toBe(publishedLine('draft next published', root));
    expect((await cli(root, ['structure-snapshot', root, '--draft', 'next', '--out', 'evidence/structure-next.json'])).exit).toBe(0);
    const mapped = await cli(root, ['diff-classes', root, '--diff-report', 'evidence/next-diff-components.json', '--by', 'agent']);
    expect({ exit: mapped.exit, stderr: mapped.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(pendingPublications(root)).toEqual([]);
    const ready = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect({ exit: ready.exit, stderr: ready.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(ready.stdout.trim().split('\n').slice(1)).toEqual([
      publishedLine('draft next published', root),
    ]);
    const readyAgain = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect(readyAgain.exit).toBe(0);
    expect(readyAgain.stdout).toContain('draft next already published');
    const person = await page(root, opening.url, 0);
    expect((person.head.source as JsonObject).selector).toEqual({ kind: 'draft', id: 'next' });
    expect(person.asks).toEqual([]);
    const commentAct = await person.comment(WORDS);

    const retired = await cli(root, ['parts-review', root, '--from-review', String(commentAct.actId), '--json']);
    expect(retired.exit).toBe(2);
    expect(retired.stderr).toContain('NUMBERED_WRITER_REMOVED:');

    const ingested = await cli(root, ['comment', '--from-review', String(commentAct.actId), root, '--json']);
    expect({ exit: ingested.exit, stderr: ingested.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(JSON.parse(ingested.stdout)).toMatchObject({ comment: 'comments[0]' });
    expect((read(root).comments as JsonObject[]).at(-1)).toMatchObject({ by: 'user', comments: [{ text: WORDS }] });
    const report = JSON.parse((await cli(root, ['interview', '--check', root, '--json'])).stdout);
    expect(report.refusals.map((finding: JsonObject) => finding.code)).toEqual([]);
    expect(report.holes ?? []).toEqual([]);

    // The comment write changed the record, so a re-open publishes the draft again without asks.
    const after = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner']);
    expect({ exit: after.exit, stderr: after.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(after.stdout.trim().split('\n').slice(1)).toEqual([publishedLine('draft next published', root)]);
  }, 45_000);

  test('a --draft that the record does not hold refuses before writing project.json or starting a host', async () => {
    const root = await partsReview();
    const before = readFileSync(join(root, 'project.json'));
    const refused = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--draft', 'absent']);
    expect(refused.exit).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toStartWith('JOB_DRAFT_UNKNOWN: ');
    expect(readFileSync(join(root, 'project.json'))).toEqual(before);
    expect(read(root).review_job).toBeUndefined();
    expect(readWriterBinding(root)).toBeNull();
    expect(existsSync(jobHostStateRoot(root))).toBe(false);
  });

  test('a parts-review job open --draft publishes view-only without requiring a structure snapshot', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'create-job-open-snapshot-')));
    roots.push(root);
    cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
    cpSync(join(import.meta.dir, '../templates/example-chain/evidence/diff-components.json'), join(root, 'evidence/diff-components.json'));
    expect((await cli(root, ['diff-classes', root, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'])).exit).toBe(0);
    expect((await cli(root, ['advance', 'rigging', root, '--parts-check', 'evidence/parts-check.json', '--parts', 'derived/drafts/chain/input'])).exit).toBe(0);

    const opening = await open(root, ['--draft', 'chain']);
    expect(opening.lines).toEqual([publishedLine('draft chain published', root)]);
    const view = await publication(root, opening.url, 0);
    expect(view.asks).toEqual([]);
    expect(latestReceipt(root).subjects).toEqual([]);

    const snap = await cli(root, ['structure-snapshot', root, '--draft', 'chain']);
    expect({ exit: snap.exit, stderr: snap.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(existsSync(join(root, 'evidence/structure-chain.json'))).toBe(true);
    const again = await cli(root, ['job', 'open', root, '--reviewer', 'synthetic-owner', '--role', 'owner', '--draft', 'chain']);
    expect({ exit: again.exit, stderr: again.stderr }).toEqual({ exit: 0, stderr: '' });
    expect(again.stdout.trim().split('\n').slice(1)).toEqual([publishedLine('draft chain already published', root)]);
  }, 20_000);
}
