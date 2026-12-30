import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Finding } from '../src/check.ts';
import { reviewActFindings } from '../src/review-act.ts';
import type { JsonObject } from '../src/templates.ts';
import { treeDigest } from './helpers.ts';
import { registerCleanup, projectAt, reviewVerdictReceipts, published, command } from './helpers/review-act.ts';

registerCleanup();

/** #840: the version verdict record an owner-host act writes, as exact bytes. */
function ownerVerdictBytes(act: { jobId: string; actId: string; at: string }, verdict: string, verbatim: string): string {
  return `{"by":"user","at":"${act.at}","review":"rig-review","verdict":"${verdict}","verbatim":${JSON.stringify(verbatim)},"source":"review act ${act.jobId}/${act.actId}","on_items":[]}`;
}

for (const [verdict, recorded, words] of [['approved', 'accepted', '  Synthetic approval.\r\n'], ['changes-requested', 'bounced', '  Synthetic changes.\r\n']] as const) {
  test(`#840 an owner ${verdict} verdict from an owner host keeps its record bytes`, async () => {
    const { root, act } = await published('3-rig-review', 1, 'owner', words, verdict, 1, false, undefined, undefined, undefined, 'synthetic-owner');
    const result = await command(root, act.actId);
    expect(result.stderr).toBe(''); expect(result.exit).toBe(0);
    const record = ((projectAt(root).versions as JsonObject[])[0]!.verdicts as JsonObject[]).at(-1)!;
    expect(JSON.stringify(record)).toBe(ownerVerdictBytes(act, recorded, `[general]\n${words}`));
    expect(reviewActFindings(projectAt(root))).toEqual([]);
  });

  test(`#840 a ${verdict} verdict from an owner host opened for the agent refuses REVIEW_NOT_HUMAN and writes nothing`, async () => {
    const { root, act } = await published('3-rig-review', 1, 'owner', words, verdict, 1, false, undefined, undefined, undefined, verdict === 'approved' ? 'Agent' : 'agent');
    const before = treeDigest(root);
    const result = await command(root, act.actId);
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain('REVIEW_NOT_HUMAN:');
    expect(treeDigest(root)).toEqual(before);
  });
}

function historicalActSnapshot(name: string): JsonObject {
  return JSON.parse(readFileSync(join(import.meta.dir, 'fixtures/historical-review/acts/fold-signoff-actor/snapshots', `${name}.json`), 'utf8')) as JsonObject;
}

test('#1211 a published folded rig verdict retains its receipt signoff index', () => {
  const project = historicalActSnapshot('folded-rig');
  const receipt = reviewVerdictReceipts(project).at(-1)!;
  const signoffs = project.signoffs as JsonObject[];
  const rig = (project.versions as JsonObject[])[0]!;
  const verdict = (rig.verdicts as JsonObject[])[Number(receipt.verdict)]!;
  expect(receipt.signoff).toBe(signoffs.length - 1);
  expect(signoffs[Number(receipt.signoff)]).toMatchObject({
    stage: 'rig-review', source: verdict.source, target: {
      version: 1, verdict: 'versions[0].verdicts[0]', review_package: { path: 'versions[0].review_package' },
    },
  });
  expect(reviewActFindings(project)).toEqual([]);
});

test('#1211 a published direction signoff receipt binds the displayed record and verdict', () => {
  const project = historicalActSnapshot('direction-signoff');
  const receipt = (project.review_acts as JsonObject[]).at(-1)!;
  const signoff = (project.signoffs as JsonObject[]).at(-1)!;
  const post = (project.versions as JsonObject[])[1]!;
  expect(receipt).toMatchObject({ kind: 'signoff', stage: 'direction-review', record_sha256: project.before_sha256,
    target_version: 2, verdict: 'versions[1].verdicts[0]' });
  expect(signoff.target).toEqual({ version: 2, verdict: receipt.verdict, direction: (post.provenance as JsonObject).direction });
  expect(reviewActFindings(project)).toEqual([]);
});

test('#840 the ledger keeps an earlier agent verdict recorded as user with a WARN and refuses one from REVIEW_ACT_ACTOR_SINCE', () => {
  // The same published writer recorded both independent owner-host submissions as user.
  const earlier = historicalActSnapshot('legacy-actor-before-cutoff');
  const current = historicalActSnapshot('legacy-actor-at-cutoff');
  expect(reviewActFindings(current).map(f => f.code)).toEqual(['REVIEW_ACT_LEDGER_INVALID']);
  const warnings: Finding[] = [];
  expect(reviewActFindings(earlier, warnings)).toEqual([]);
  expect(warnings.map(f => f.code)).toEqual(['REVIEW_ACT_ACTOR_LEGACY']);
});
