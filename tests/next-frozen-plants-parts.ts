import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startJobHost, type JobOwnerHost } from '@rig-c/review/job-host';
import { checkProject } from '../src/check.ts';
import { openCreateJob } from '../src/job-host.ts';
import { prepareDraftManifest, readPublished } from '../src/job-publication.ts';
import { acknowledgePublication, enqueuePublication, jobHostStateRoot, readWriterBinding, reconcilePublication } from '../src/job-outbox.ts';
import { jobRuntimeExecArgv } from '../src/job-writer.ts';
import { agentCall } from '../src/job-acts.ts';
import { nextProject } from '../src/next.ts';
import { testClock } from './clock.ts';
import { seedHistoricalPendingAsk, seedHistoricalVerdictAct, seedStoredPartsVerdictAct } from './historical-review-fixture.ts';
import { arr, obj } from './fixtures.ts';
import { tempDir } from './helpers.ts';
import { seedRetainedDraft } from './numbered-seed.ts';
import { recordPartsReceipt } from './parts-receipt-fixture.ts';
import type { JsonObject } from '../src/templates.ts';
import { REPO, CHAIN_DIR, CHECKPOINTS_DIR, CHAIN_NOW, historicalAdvance, sha256, runMainCapture, printedArgs } from './next-test-helpers.ts';
import { figureMask } from './next-frozen-plants-mask.ts';

export async function checkPartsVerdictReceipts(): Promise<void> {
  // Route 1: CLI parts-verdict receipt (`rig-create/parts-verdict-cli@1`, uses `status: "approved"`).
  const cliDir = join(tempDir(), 'parts-cli-route');
  cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), cliDir, { recursive: true });
  recordPartsReceipt(cliDir, 'chain', CHAIN_NOW, 'approved');

  const cliReport = nextProject(cliDir, CHAIN_NOW);
  const cliSnapshotMove = cliReport.moves.find(
    m => m.role === 'agent' && m.command?.startsWith('rig-create structure-snapshot'),
  );
  expect(cliSnapshotMove).toMatchObject({
    role: 'agent',
    field: 'drafts[chain]',
    awaits: 'evidence/structure-chain.json',
    command: `rig-create structure-snapshot ${cliDir} --draft chain`,
  });
  const cliScratch = join(tempDir(), 'parts-cli-scratch');
  cpSync(cliDir, cliScratch, { recursive: true });
  const cliRun = runMainCapture(
    printedArgs(cliSnapshotMove!.command!).slice(1).map(arg => arg === cliDir ? cliScratch : arg),
    CHAIN_NOW,
  );
  expect(cliRun.stderr).toBe('');
  expect(cliRun.code).toBe(0);
  expect(checkProject(cliScratch, undefined, { now: CHAIN_NOW, readOnly: true }).refusals).toEqual([]);

  // Route 2: API parts-verdict receipt (`rig-create/review-act@1`, uses serialized `bytes`).
  const apiDir = realpathSync(mkdtempSync(join(tmpdir(), 'create-next-parts-api-')));
  let host: JobOwnerHost | undefined;
  try {
    cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), apiDir, { recursive: true });
    cpSync(join(CHAIN_DIR, 'evidence/diff-components.json'), join(apiDir, 'evidence/diff-components.json'));
    const proj = JSON.parse(readFileSync(join(apiDir, 'project.json'), 'utf8')) as Record<string, unknown>;
    proj.drafts = [];
    writeFileSync(join(apiDir, 'project.json'), `${JSON.stringify(proj, null, 2)}\n`);

    host = await openCreateJob(apiDir, { id: 'synthetic-owner', role: 'owner' }, Date.now(), options => startJobHost({
      ...options,
      readPublished: async input => {
        const context = await readPublished(input);
        const sel = input.result.selector;
        return sel?.kind === 'draft' && 'id' in sel
          ? { ...context, subjects: [{ kind: 'parts-verdict', draftId: sel.id }] }
          : context;
      },
    }));
    expect(seedRetainedDraft([
      'chain',
      apiDir,
      '--config',
      'derived/drafts/chain/config.json',
      '--from',
      'derived/drafts/chain/out',
      '--parts',
      'derived/drafts/chain/input',
      '--json',
    ], Date.now()).exit).toBe(0);

    for (const args of [
      ['structure-snapshot', apiDir, '--draft', 'chain', '--out', 'evidence/structure-chain.json'],
      ['diff-classes', apiDir, '--diff-report', 'evidence/diff-components.json', '--by', 'agent'],
    ]) {
      const child = Bun.spawn([process.execPath, ...jobRuntimeExecArgv(), join(REPO, 'src/cli.ts'), ...args],
        { cwd: apiDir, stdout: 'pipe', stderr: 'pipe' });
      const [stderr, exit] = await Promise.all([new Response(child.stderr).text(), child.exited, new Response(child.stdout).text()]);
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
    }
    historicalAdvance(apiDir, 'parts-review', Date.now());
    const apiProj = JSON.parse(readFileSync(join(apiDir, 'project.json'), 'utf8')) as JsonObject;
    const draftResult = { path: prepareDraftManifest(apiDir, apiProj, 'chain'), selector: { kind: 'draft' as const, id: 'chain' } };
    const binding = readWriterBinding(apiDir)!;
    const outboxEntry = enqueuePublication(apiDir, binding, draftResult);
    const pubReqId = randomUUID();
    await reconcilePublication(apiDir, outboxEntry, async pending => {
      const reply = await agentCall(host!, {
        schema: binding.identity.apiSchema,
        verb: 'publish',
        requestId: pubReqId,
        idempotencyKey: pubReqId,
        expectedGeneration: host!.session.status().generation,
        result: draftResult,
        freeze: { kind: 'producer-held', holdId: pending.id, record: { path: 'project.json', sha256: pending.recordHash } },
      });
      expect(reply.ok).toBe(true);
      const pub = host!.session.status().publication!;
      acknowledgePublication(pending, pub.publicationId, pub.generation, pubReqId, [{ kind: 'parts-verdict', draftId: 'chain' }]);
    });
    const publication = host.session.status().publication!;
    const ask = seedHistoricalPendingAsk(host, publication.publicationId, { kind: 'parts-verdict', draftId: 'chain' });
    const committed = seedHistoricalVerdictAct(host, ask.askId, {
      verdict: 'approved', comments: [{ text: 'Synthetic API parts review.\n' }],
    });

    seedStoredPartsVerdictAct(apiDir, committed as unknown as JsonObject, {
      now: Date.now(),
      checkProjectHash: true,
      checkArrival: true,
    });

    const apiNow = Date.now();
    const apiReport = nextProject(apiDir, apiNow);
    expect(apiReport.moves.some(move => move.command?.startsWith('rig-create structure-snapshot'))).toBe(false);
    expect(apiReport.moves.some(move => move.review_act?.kind === 'signoff' && move.review_act.stage === 'parts-review')).toBe(false);
    const recorded = JSON.parse(readFileSync(join(apiDir, 'project.json'), 'utf8')) as JsonObject;
    expect(arr(recorded.signoffs).map(obj)).toContainEqual(expect.objectContaining({ stage: 'parts-review', draft_id: 'chain' }));
    expect(checkProject(apiDir, undefined, { now: apiNow, readOnly: true }).refusals.map(f => f.code)).toEqual([]);
  } finally {
    host?.stop();
    rmSync(jobHostStateRoot(apiDir), { recursive: true, force: true });
    rmSync(apiDir, { recursive: true, force: true });
  }
}

export function checkDraftDiffComponents(): void {
  const dir = join(tempDir(), 'draft-build-layout');
  cpSync(join(CHECKPOINTS_DIR, '1-parts-verdict'), dir, { recursive: true });
  testClock.set(new Date(CHAIN_NOW));
  historicalAdvance(dir, 'parts-review', CHAIN_NOW);

  // Construct a draft shaped like real draft output (`build/rig/` + `build/render/`).
  const draftId = 'scene-draft';
  const draftRoot = join(dir, 'derived/drafts', draftId);
  const buildRig = join(draftRoot, 'build/rig');
  const buildRender = join(draftRoot, 'build/render');
  const buildOut = join(draftRoot, 'build/out');
  mkdirSync(join(buildRig, 'parts'), { recursive: true });
  mkdirSync(buildRender, { recursive: true });
  cpSync(join(dir, 'derived/drafts/chain/config.json'), join(draftRoot, 'config.json'));
  cpSync(
    join(dir, 'derived/drafts/chain/interview-requirements.json'),
    join(draftRoot, 'interview-requirements.json'),
  );
  cpSync(join(dir, 'derived/drafts/chain/out'), buildOut, { recursive: true });
  cpSync(join(dir, 'derived/drafts/chain/input/parts'), join(buildRig, 'parts'), { recursive: true });
  cpSync(
    join(dir, 'derived/drafts/chain/input/painting_in_rig.png'),
    join(buildRig, 'painting_in_rig.png'),
  );
  // The stack sits ONLY in build/render/, not beside parts.json in build/rig/.
  cpSync(
    join(dir, 'derived/drafts/chain/input/recomposite_rig.png'),
    join(buildRender, 'recomposite_rig.png'),
  );

  // Generate a binary figure_rig.png mask (128x128: top half opaque white, bottom half opaque black).
  const load = createRequire(import.meta.url);
  const { encodePng } = load('@rig-c/core/plate') as {
    encodePng: (w: number, h: number, rgba: Uint8Array) => Uint8Array;
  };
  const { W, H, figureRgba, expectedInside } = figureMask();
  const expectedInsideSha = sha256(expectedInside);
  const figurePng = encodePng(W, H, figureRgba);
  writeFileSync(join(buildRender, 'figure_rig.png'), figurePng);
  writeFileSync(join(buildRig, 'figure_rig.png'), figurePng);

  const partsManifest = JSON.parse(
    readFileSync(join(dir, 'derived/drafts/chain/input/parts.json'), 'utf8'),
  ) as Record<string, unknown>;
  partsManifest.scene = {
    figure_alpha_above: 128,
    figure_px: (W * H) / 2,
    figure_mask: 'figure_rig.png',
  };
  writeFileSync(join(buildRig, 'parts.json'), `${JSON.stringify(partsManifest, null, 2)}\n`);

  // Seed the retained draft record on disk.
  const recordRes = seedRetainedDraft(
    [
      draftId,
      dir,
      '--config',
      `derived/drafts/${draftId}/config.json`,
      '--from',
      `derived/drafts/${draftId}/build/out`,
      '--parts',
      `derived/drafts/${draftId}/build/rig`,
    ],
    CHAIN_NOW + 1000,
  );
  expect(recordRes.exit).toBe(0);

  // Produce the draft's own diff-components report using the installed rig-parts CLI.
  const rigPartsBin = join(REPO, 'node_modules/@rig-c/parts/bin/rig-parts.cjs');
  const draftDiffRun = Bun.spawnSync(
    [
      process.execPath,
      rigPartsBin,
      'diff-components',
      '--stack',
      `derived/drafts/${draftId}/build/render/recomposite_rig.png`,
      '--painting',
      'inputs/painting.png',
      '--parts',
      `derived/drafts/${draftId}/build/rig/parts.json`,
      '--figure',
      `derived/drafts/${draftId}/build/render/figure_rig.png`,
      '--floor',
      '2',
      '--threshold',
      '40',
      '--out',
      `derived/drafts/${draftId}/diff-components.json`,
    ],
    { cwd: dir, stdout: 'pipe', stderr: 'pipe' },
  );
  expect(draftDiffRun.exitCode).toBe(0);

  const beforeCheck = checkProject(dir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
  expect(beforeCheck.refusals).toEqual([]);

  mkdirSync(join(dir, `evidence/parts-${draftId}`), { recursive: true });
  // Route 1: Draft's own report exists over the same stack and painting sha256 -> move points at it.
  const reportWithOwnDiff = nextProject(dir, CHAIN_NOW + 1000);
  const copyMove = reportWithOwnDiff.moves.find(m => m.field === `drafts[${draftId}].parts`);
  expect(copyMove).toMatchObject({
    role: 'producer',
    field: `drafts[${draftId}].parts`,
    awaits: `evidence/parts-${draftId}/diff-components.json`,
    command: `cp ${dir}/derived/drafts/${draftId}/diff-components.json ${dir}/evidence/parts-${draftId}/diff-components.json`,
  });

  const copyExec = Bun.spawnSync(copyMove!.command!.split(/\s+/), {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(copyExec.exitCode).toBe(0);
  const copiedReport = JSON.parse(
    readFileSync(join(dir, `evidence/parts-${draftId}/diff-components.json`), 'utf8'),
  ) as { definition: { inside_sha256: string | null } };
  expect(copiedReport.definition.inside_sha256).toBe(expectedInsideSha);
  expect(nextProject(dir, CHAIN_NOW + 1000).awaits).not.toContain(`evidence/parts-${draftId}/diff-components.json`);
  const afterCopyCheck = checkProject(dir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
  expect(afterCopyCheck.refusals).toEqual(beforeCheck.refusals);

  // Route 2: Without the draft's own report, next emits rig-parts diff-components with the real stack path and --figure.
  rmSync(join(dir, `evidence/parts-${draftId}/diff-components.json`));
  rmSync(join(draftRoot, 'diff-components.json'));

  const reportWithoutOwnDiff = nextProject(dir, CHAIN_NOW + 1000);
  const rerunMove = reportWithoutOwnDiff.moves.find(m => m.field === `drafts[${draftId}].parts`);
  expect(rerunMove).toMatchObject({
    role: 'producer',
    field: `drafts[${draftId}].parts`,
    awaits: `evidence/parts-${draftId}/diff-components.json`,
    command: `rig-parts diff-components --stack ${dir}/derived/drafts/${draftId}/build/render/recomposite_rig.png --painting ${dir}/inputs/painting.png --parts ${dir}/derived/drafts/${draftId}/build/rig/parts.json --figure ${dir}/derived/drafts/${draftId}/build/render/figure_rig.png --floor 2 --threshold 40 --out ${dir}/evidence/parts-${draftId}/diff-components.json`,
  });

  const rerunArgs = rerunMove!.command!.slice('rig-parts '.length).split(/\s+/);
  const rerunExec = Bun.spawnSync([process.execPath, rigPartsBin, ...rerunArgs], {
    cwd: dir,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(rerunExec.exitCode).toBe(0);
  const rerunReport = JSON.parse(
    readFileSync(join(dir, `evidence/parts-${draftId}/diff-components.json`), 'utf8'),
  ) as { definition: { inside_sha256: string | null } };
  expect(rerunReport.definition.inside_sha256).toBe(expectedInsideSha);
  expect(nextProject(dir, CHAIN_NOW + 1000).awaits).not.toContain(`evidence/parts-${draftId}/diff-components.json`);
  const afterRerunCheck = checkProject(dir, undefined, { now: CHAIN_NOW + 1000, readOnly: true });
  expect(afterRerunCheck.refusals).toEqual(beforeCheck.refusals);
}
