import { expect, setSystemTime, test } from 'bun:test';
import { cpSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { closeCreateJob, openCreateJob, openCurrentPublication } from '../src/job-host.ts';
import { inspectCurrentPublication } from '../src/job-publication.ts';
import { committedPartsPublication, jobHash, publicationVersionHash, writePrivateJson } from '../src/job-outbox.ts';
import type { NextReport } from '../src/next.ts';
import { decodeReviewAct } from '../src/review-act.ts';
import { type JsonObject } from '../src/templates.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import { EXAMPLE, CODE, RIG_STAGE, read, write, invokeAt, invoke, membership, recordRigAt, signPartsAt, prepareWords } from './rig-parts-membership-fixture.ts';

const FROZEN_CREATE_3 = process.env.CREATE_1513_FROZEN_ROOT
  ?? join(import.meta.dir, 'fixtures/create-3.0.0/accepted');

interface FrozenWalkHooks {
  /** Runs on the restored frozen project, before the new Parts publication. */
  readonly beforePublication?: (dir: string, at: string) => void;
  /** Runs after the owner relay and the rig re-record. */
  readonly afterRecord?: (dir: string, at: string) => void;
}

/** Publish the replacement Parts in a new job, relay the owner's words and re-record the rig on a frozen 3.0.0 snapshot. */
async function walkLegacyPartsDrift(frozen: string, stamped: boolean, hooks: FrozenWalkHooks = {}): Promise<void> {
    const root = realpathSync(tempDir('rig-parts-legacy-'));
    const dir = join(root, 'project');
    cpSync(frozen, dir, { recursive: true });
    const project = read(dir, 'project.json');
    const current = project.current as Record<string, JsonObject>;
    expect(current.rig!.parts_publication_required).toBeUndefined();
    if (stamped) current.rig!.parts_publication_required = true;

    // Isolate the publication-only path. The frozen owner act still supplies
    // the exact earlier inventory to verify the reconstructed publication commit.
    const partsAct = decodeReviewAct(String((project.review_acts as JsonObject[])[0]!.bytes), 'comments');
    delete project.comments;
    delete project.review_acts;
    delete project.comment_closures;
    const gitEnvironment = gitEnv();
    const git = (...args: string[]) => {
      const result = run(['git', ...args], dir, gitEnvironment);
      expect(result.code, result.stderr || result.stdout).toBe(0);
    };
    git('init', '-q');
    git('config', 'user.name', 'Synthetic Parts owner');
    git('config', 'user.email', 'parts@example.invalid');
    git('config', 'commit.gpgsign', 'false');

    const partsRoot = join(dir, 'outputs/parts');
    const frozenParts = join(root, 'retained-parts');
    renameSync(partsRoot, frozenParts);
    cpSync(join(EXAMPLE, 'outputs/parts'), partsRoot, { recursive: true });
    const older = read(EXAMPLE, 'project.json');
    const olderParts = (older.current as Record<string, JsonObject>).parts!;
    const record = write(dir, 'project.json', { ...project, current: { ...current, parts: olderParts } });
    const inspection = inspectCurrentPublication(dir, read(dir, 'project.json'), 'parts', record);
    expect(inspection.parts?.manifest).toEqual(partsAct.source.parts?.manifest);
    expect(inspection.parts?.images).toEqual(expect.arrayContaining(partsAct.source.parts!.images));
    const result = { path: 'review-live.json', selector: { kind: 'current', output: 'parts', record } } as const;
    writeFileSync(join(dir, result.path), inspection.manifestBytes);
    git('add', '--', 'project.json', result.path, 'outputs/parts', '.gitignore');
    git('commit', '-qm', `publish: current parts ${record.slice(0, 12)}`);
    const legacy = {
      schema: 'rig-create/job-acknowledged@1' as const, jobId: 'legacy-parts-job',
      publicationId: 'older-parts', generation: 99, requestId: 'old-request', result,
      versionHash: publicationVersionHash(readFileSync(join(dir, 'project.json')), result)!,
    };
    const ackPath = join(dir, '.rig-create-review/acknowledged-publications',
      `${jobHash(JSON.stringify([legacy.jobId, legacy.publicationId]))}.json`);
    writePrivateJson(ackPath, legacy);
    const oldBytes = readFileSync(ackPath);
    expect(committedPartsPublication(dir, legacy, inspection.parts!.manifest.path)?.inventory.images.length)
      .toBe(partsAct.source.parts!.images.length);

    rmSync(partsRoot, { recursive: true });
    renameSync(frozenParts, partsRoot);
    write(dir, 'project.json', project);
    git('add', '--', 'project.json', 'outputs/parts', 'inputs', 'specs', 'evidence', 'package.json');
    git('commit', '-qm', 'Restore the frozen project with the replacement Parts');

    const publishedAt = '2026-12-04T21:00:00Z';
    const signAt = '2026-12-04T21:00:01Z';
    hooks.beforePublication?.(dir, publishedAt);
    const readFinding = (at: string) => {
      const checked = invokeAt(dir, at, 'interview', '--check');
      return JSON.parse(checked.stdout.toString()) as { warnings: Finding[]; refusals: Finding[] };
    };
    const before = readFinding(publishedAt);
    const severity = stamped ? 'refusals' : 'warnings';
    expect(before[severity]).toContainEqual(expect.objectContaining({ code: CODE, path: 'current.rig',
      message: expect.stringContaining('the retained Parts publication older-parts') }));

    setSystemTime(new Date(publishedAt));
    try {
      const host = await openCreateJob(dir, { id: 'synthetic-owner', role: 'owner' }, Date.now());
      try {
        expect(host.session.jobId).not.toBe(legacy.jobId);
        await openCurrentPublication(dir, host, 'parts', Date.now());
        const publicationId = host.session.status().publication!.publicationId;
        await closeCreateJob(dir);
        expect(readFinding(publishedAt)[severity].some(finding => finding.code === CODE)).toBe(true);

        prepareWords(dir);
        const signed = signPartsAt(dir, publishedAt, publicationId, signAt);
        expect(signed.exitCode, signed.stderr.toString()).toBe(0);
        const after = readFinding(signAt);
        expect([...after.refusals, ...after.warnings].filter(finding => finding.code === CODE)).toEqual([]);
      } finally {
        host.stop();
      }
    } finally {
      setSystemTime();
    }
    expect(readFileSync(ackPath)).toEqual(oldBytes);

    const modules = join(import.meta.dir, '../node_modules');
    const produce = (...args: string[]) => {
      const result = run([process.execPath, join(modules, '@rig-c/parts/bin/rig-parts.cjs'), ...args], dir,
        { ...process.env, PATH: `${join(modules, '.bin')}${delimiter}${process.env.PATH ?? ''}`, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH } as Record<string, string>);
      expect(result.code, result.stderr || result.stdout).toBe(0);
    };
    const config = 'specs/rig/config.json';
    produce('rig', '--config', config, '--parts', 'outputs/parts/rig', '--out', RIG_STAGE);
    produce('check', '--rig', RIG_STAGE, '--parts', 'outputs/parts/rig', '--source', 'inputs/painting.png',
      '--requirements', 'specs/rig/interview-requirements.json', '--out', `${RIG_STAGE}/check`,
      '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
    const recorded = recordRigAt(dir, signAt);
    expect(recorded.exitCode, recorded.stderr.toString()).toBe(0);
    expect(JSON.parse(recorded.stdout.toString())).toMatchObject({ parts_publication_required: true });
    const final = readFinding(signAt);
    expect([...final.refusals, ...final.warnings].filter(finding => finding.code === CODE)).toEqual([]);
    hooks.afterRecord?.(dir, signAt);
}

test.skipIf(!existsSync(FROZEN_CREATE_3)).each([false, true])(
  'a new Review job clears legacy Parts publication drift on a frozen Create 3.0.0 rig (stamped: %s)',
  stamped => walkLegacyPartsDrift(FROZEN_CREATE_3, stamped), 30_000,
);

const FROZEN_CREATE_3_MOTION = join(dirname(FROZEN_CREATE_3), 'motion-open');

test.skipIf(!existsSync(FROZEN_CREATE_3))(
  'advance accepted refuses a Parts membership change on a frozen Create 3.0.0 rig and leaves project.json byte-identical',
  () => {
    const at = '2026-12-04T20:05:00Z';
    const dir = join(realpathSync(tempDir('rig-parts-legacy-accepted-')), 'project');
    cpSync(FROZEN_CREATE_3, dir, { recursive: true });
    // Step the frozen accepted project back to direction, one advance short of accepted.
    const project = read(dir, 'project.json');
    expect(((project.current as JsonObject).rig as JsonObject).parts_publication_required).toBeUndefined();
    project.stage = 'direction';
    project.advances = (project.advances as JsonObject[]).filter(move => move.stage !== 'accepted');
    write(dir, 'project.json', project);
    const checked = JSON.parse(invokeAt(dir, at, 'interview', '--check').stdout.toString()) as { refusals: Finding[]; warnings: Finding[] };
    expect(membership(checked)).toEqual([expect.objectContaining({ code: CODE, path: 'current.rig' })]);
    expect(checked.refusals).not.toContainEqual(expect.objectContaining({ code: CODE }));
    const before = readFileSync(join(dir, 'project.json'));
    const refused = invokeAt(dir, at, 'advance', 'accepted');
    expect(refused.exitCode, refused.stderr.toString()).toBe(1);
    expect(refused.stderr.toString()).toContain(`${CODE}: current.rig:`);
    expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
  }, 30_000,
);

test.skipIf(!existsSync(FROZEN_CREATE_3_MOTION))(
  'a frozen Create 3.0.0 motion project advances to direction only after the changed Parts are published and relayed',
  () => walkLegacyPartsDrift(FROZEN_CREATE_3_MOTION, false, {
    beforePublication: (dir, at) => {
      const project = readFileSync(join(dir, 'project.json'));
      const refused = invokeAt(dir, at, 'advance', 'direction');
      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.toString()).toContain(`${CODE}: current.rig:`);
      expect(refused.stderr.toString()).toContain('Changed pixels (1): ["lantern"]');
      expect(readFileSync(join(dir, 'project.json'))).toEqual(project);
      const next = invoke<NextReport>(dir, 'next');
      expect(next.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
      expect(next.moves.some(move => move.command?.startsWith('rig-create advance '))).toBe(false);
    },
    afterRecord: (dir, at) => {
      const advanced = invokeAt(dir, at, 'advance', 'direction');
      expect(advanced.exitCode, advanced.stderr.toString()).toBe(0);
    },
  }), 30_000,
);
