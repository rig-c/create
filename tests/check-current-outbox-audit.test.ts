import { expect, test } from 'bun:test';
import { cpSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkProject, formatReport } from '../src/check.ts';
import { currentFindings, currentShapeFindings } from '../src/current.ts';
import { jobHash, jobPrivateRoot, pendingPublicationHoles, pendingPublications, writePrivateJson } from '../src/job-outbox.ts';
import { TEST_NOW } from './clock.ts';
import { tempDir } from './helpers.ts';

const example = 'templates/example-current';
const project = () => JSON.parse(readFileSync(join(example, 'project.json'), 'utf8'));
const digest = '0'.repeat(64);

for (const change of ['missing report', 'stale report', 'invalid item'] as const) {
  test(`check refuses ${change}`, () => {
    const candidate = project();
    const direction = candidate.current.direction;
    if (change === 'missing report') delete direction.report;
    if (change === 'stale report') direction.report.sha256 = digest;
    if (change === 'invalid item') candidate.signoffs = [{ severity: 'warning' }];
    const report = checkProject(example, candidate, { now: TEST_NOW, readOnly: true });
    const finding = change === 'invalid item'
      ? { code: 'SIGNOFF_MALFORMED', path: 'signoffs[0]' }
      : { code: 'CURRENT_MALFORMED', path: 'current.direction.report' };
    expect(report.ok).toBe(false);
    expect(report.refusals).toContainEqual(expect.objectContaining(finding));
    expect(report.warnings).not.toContainEqual(expect.objectContaining(finding));
    expect(formatReport(report)).toContain(`REFUSED ${finding.code}`);
  });
}

for (const change of ['traversal', 'duplicate', 'digest'] as const) {
  test(`inventory rejects ${change}`, () => {
    const node = project().current.direction;
    expect(currentShapeFindings('direction', node)).toEqual([]);
    if (change === 'traversal') node.files[0].path = 'outputs/direction/../other';
    if (change === 'duplicate') node.files.splice(1, 0, node.files[0]);
    if (change === 'digest') node.files_sha256 = digest;
    const suffix = change === 'digest' ? 'files_sha256' : change === 'duplicate' ? 'files[1]' : 'files[0]';
    expect(currentShapeFindings('direction', node)).toContainEqual(
      expect.objectContaining({ code: 'CURRENT_MALFORMED', path: `current.direction.${suffix}` }));
  });
}

for (const change of ['missing', 'corrupt', 'symlink'] as const) {
  test(`direction rejects a ${change} report on disk`, () => {
    const root = tempDir();
    const direction = project().current.direction;
    cpSync(join(example, 'outputs/direction'), join(root, 'outputs/direction'), { recursive: true });
    const file = join(root, direction.report.path);
    const check = () => currentFindings(root, { stage: 'direction', current: { direction } }, []).filter(f => f.code === 'DIRECTION_OUTPUT_INTEGRITY');
    expect(check()).toEqual([]);
    if (change === 'missing') rmSync(file);
    if (change === 'corrupt') writeFileSync(file, '{}');
    if (change === 'symlink') {
      renameSync(file, file + '.original');
      symlinkSync(file + '.original', file);
    }
    expect(check()).toContainEqual(expect.objectContaining({ path: 'current.direction.report' }));
  });
}

function outbox() {
  const root = realpathSync(tempDir());
  const bytes = JSON.stringify({ drafts: [{ id: 'draft' }] });
  writeFileSync(join(root, 'project.json'), bytes);
  const result = { path: 'review.json', selector: { kind: 'draft', id: 'draft' } };
  const versionHash = jobHash(JSON.stringify({ id: 'draft' }, null, 2) + '\n');
  const id = jobHash(JSON.stringify(['job', versionHash, result]));
  const entry = { schema: 'rig-create/job-pending@1', root, id, jobId: 'job', identity: { root },
    recordHash: jobHash(bytes), versionHash, result, failure: null, phase: 'pending' };
  const file = join(jobPrivateRoot(root), 'outbox', id + '.json');
  writePrivateJson(file, entry);
  expect(pendingPublicationHoles(root, true).map(f => f.code)).toEqual(['JOB_PUBLISH_PENDING']);
  return { root, file, entry };
}

for (const change of ['partial', 'duplicate', 'invalid id', 'invalid payload', 'invalid phase', 'stale'] as const) {
  test(`outbox detects ${change}`, () => {
    const { root, file, entry } = outbox();
    if (change === 'partial') writeFileSync(file, '{"schema":');
    if (change === 'duplicate') writePrivateJson(join(jobPrivateRoot(root), 'outbox', digest + '.json'), entry);
    if (change === 'invalid id') {
      rmSync(file);
      writePrivateJson(join(jobPrivateRoot(root), 'outbox', 'bad.json'), { ...entry, id: 'bad' });
    }
    if (change === 'invalid payload') writePrivateJson(file, { ...entry, result: {} });
    if (change === 'invalid phase') writePrivateJson(file, { ...entry, phase: 'lost' });
    if (change === 'stale') writeFileSync(join(root, 'project.json'), '{"drafts":[]}');
    expect(pendingPublicationHoles(root, true).map(f => f.code)).toEqual([
      change === 'stale' ? 'JOB_PUBLICATION_STALE' : 'JOB_OUTBOX_INVALID',
    ]);
  });
}

test('interrupted write leaves the committed receipt readable and the temporary file unconsumed', () => {
  const { root, file, entry } = outbox();
  writeFileSync(file + '.interrupted.tmp', '{', { mode: 0o600 });
  const receipts: unknown[] = pendingPublications(root);
  expect(receipts).toEqual([entry]);
  expect(readFileSync(file + '.interrupted.tmp', 'utf8')).toBe('{');
});
