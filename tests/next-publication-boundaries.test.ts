import { expect, test } from 'bun:test';
import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { jobHash } from '../src/job-outbox.ts';
import { prepareDraftManifest, readPublished } from '../src/job-publication.ts';
import { nextProject } from '../src/next.ts';
import { handoff } from '../src/review-handoff.ts';
import { arr, fixture, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';

test('#1666 a paused target in the advance history cannot authorize accepted handoff', () => {
  const dir = fixture(project => {
    obj(arr(project.advances).at(-1)).stage = 'paused';
  }, 'example-current/project.json');
  const report = nextProject(dir, EXAMPLE_NOW);
  expect(report.refusals.map(item => item.code)).toContain('ADVANCE_MALFORMED');
  expect(report.accepted).toBe(false);
  expect(report.moves.some(move => /^rig-create (advance|handoff) /.test(move.command ?? ''))).toBe(false);
});

test('#1666 stale rig inputs with intact outputs block handoff and expose upstream repair', () => {
  const dir = fixture(undefined, 'example-current/project.json');
  expect(nextProject(dir, EXAMPLE_NOW).moves.map(move => move.command)).toContainEqual(expect.stringMatching(/^rig-create handoff /));
  appendFileSync(join(dir, 'specs/rig/config.json'), '\n');
  const report = nextProject(dir, EXAMPLE_NOW);
  expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'OUTPUT_STALE', path: 'current.rig' }));
  expect(report.moves.some(move => move.field === 'current.rig')).toBe(true);
  expect(report.moves.some(({ command }) => command?.startsWith('rig-create handoff '))).toBe(false);
  expect(() => handoff(dir, null, EXAMPLE_NOW)).toThrow(expect.objectContaining({ code: 'OUTPUT_STALE' }));
});

function draftPublication() {
  const root = tempDir();
  cpSync(join(import.meta.dir, '../templates/example-chain/checkpoints/1-parts-verdict'), root, { recursive: true });
  const bytes = readFileSync(join(root, 'project.json'));
  const path = prepareDraftManifest(root, JSON.parse(bytes.toString()), 'chain');
  const result = { path, selector: { kind: 'draft', id: 'chain' } as const };
  const record = { path: 'project.json', sha256: jobHash(bytes) };
  return { root, result, record };
}

test('#1666 a draft manifest cannot authorize a changed project record', async () => {
  const input = draftPublication();
  appendFileSync(join(input.root, input.record.path), '\n');
  await expect(readPublished(input)).rejects.toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
});

test('#1666 a changed draft manifest cannot be sealed under the original record', async () => {
  const input = draftPublication();
  const path = join(input.root, input.result.path);
  const bytes = readFileSync(path);
  const manifest = JSON.parse(bytes.toString());
  expect((await readPublished(input)).files).toContainEqual({ path: input.result.path, sha256: jobHash(bytes) });
  manifest.producer.source = 'inputs/other.png';
  const changed = JSON.stringify(manifest, null, 2) + '\n';
  writeFileSync(path, changed);
  await expect(readPublished(input)).rejects.toMatchObject({ code: 'JOB_PUBLICATION_INVALID' });
  expect(readFileSync(path, 'utf8')).toBe(changed);
});

test('#1666 both retained pre-producer draft formats keep their original seals', async () => {
  const input = draftPublication();
  const path = join(input.root, input.result.path);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  for (const key of ['producer', 'panels']) {
    delete manifest[key];
    const bytes = JSON.stringify(manifest, null, 2) + '\n';
    writeFileSync(path, bytes);
    expect((await readPublished(input)).files).toContainEqual({ path: input.result.path, sha256: jobHash(bytes) });
    expect(readFileSync(path, 'utf8')).toBe(bytes);
  }
});
