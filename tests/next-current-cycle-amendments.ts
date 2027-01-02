import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { amendCommand } from '../src/amend-writer.ts';
import { asArray, checkProject } from '../src/check.ts';
import { nextProject } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';
import { handoff } from '../src/review-handoff.ts';
import type { JsonObject } from '../src/templates.ts';
import { obj } from './fixtures.ts';
import { tempDir, type Run } from './helpers.ts';
import { commands } from './next-current-cycle-helpers.ts';

export function registerAmendmentTests(getUnsignedReplay: () => Readonly<{ dir: string; result: Readonly<Run> }>): void {
  test('#1062 an unsigned current project walked to accepted recovers from amendments without signoff stops', () => {
    const root = tempDir();
    const { dir: walkedDir, result: walkResult } = getUnsignedReplay();
    expect(walkResult.code, `${walkResult.stdout}\n${walkResult.stderr}`).toBe(0);
    const walkedRecord = JSON.parse(readFileSync(join(walkedDir, 'project.json'), 'utf8')) as JsonObject;
    expect(walkedRecord.stage).toBe('accepted');
    expect(asArray(walkedRecord.signoffs)).toEqual([]);

    let t = EXAMPLE_ANCHOR + 5 * 60_000;
    const recordAmend = (dir: string, stage: string) => {
      mkdirSync(join(dir, 'evidence'), { recursive: true });
      mkdirSync(join(dir, 'scratch'), { recursive: true });
      writeFileSync(join(dir, 'evidence/change.json'), `{"amended":"${stage}"}\n`);
      const wordsFile = join(dir, 'scratch/amend-words.txt');
      writeFileSync(wordsFile, `Owner requested adjustment at ${stage}.\n`);
      const saidAt = new Date(t - 500).toISOString();
      expect(amendCommand([
        stage, dir,
        '--kind', 'config-field',
        '--target', 'motion',
        '--change', 'evidence/change.json',
        '--by', 'owner',
        '--owner-chat', wordsFile,
        '--said-at', saidAt,
        '--relayed-by', 'example-agent',
      ], t).exit).toBe(0);
      t += 1000;
    };

    for (const stage of ['rig-review', 'post']) {
      const dir = join(root, `amend-${stage}`);
      cpSync(walkedDir, dir, { recursive: true });
      recordAmend(dir, stage);
      const read = () => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
      expect(checkProject(dir, undefined, { now: t, readOnly: true })).toMatchObject({
        stage: 'accepted', effective_stage: 'accepted', refusals: [],
      });
      const next = () => nextProject(dir, t);
      const direction = 'specs/direction/direction.json';
      const request = 'outputs/direction.next.motion-seams-request.json';
      const json = '{"spec":"rig-parts-motion-seams-request/1","animation":"idle","fps":1}';
      const compose = `(cd ${dir} && printf '%s\\n' '${json}' > ${request} && rig-parts compose --scene specs/direction/compose-scene.json --out outputs/direction.next --loop-seam-bar 8,0 --loop-seam-cap 12 --motion-seams ${request}`
        + ` && (status=0; receipt=$(rig-parts compose --verify-motion-seams outputs/direction.next --motion-seams ${request} || { status=$?; printf .; exit "$status"; }; printf .) || status=$?; `
        + `receipt=\${receipt%.}; printf '%s' "$receipt"; `
        + `if [ "$status" -eq 1 ] && [ -n "$receipt" ] && [ "$receipt." = "$(printf '%s' "$receipt" | LC_ALL=C grep -E '^bound motion seams: SKIP — (NO_DECLARED_PAIRS|INCOMPLETE), [0-9]+ verified frame[(]s[)]; binding SHA-256 [a-f0-9]{64}$'; printf .)" ]; then exit 0; fi; exit "$status"))`;
      const pending = next();
      expect(pending.accepted).toBe(false);
      expect(pending.moves).toContainEqual(expect.objectContaining({ role: 'producer', field: 'current.direction', command: compose }));
      expect(commands(pending, 'rig-create record direction')).toEqual([]);
      expect(commands(pending, 'rig-create step-status')).toEqual([]);
      const amended = read();
      // This amendment leaves the producer inputs intact. Stage the retained take for the recorder to verify.
      cpSync(join(dir, 'outputs/direction'), join(dir, 'outputs/direction.next'), { recursive: true });
      const staged = next();
      expect(staged.accepted).toBe(false);
      expect(commands(staged, 'rig-create record direction')).toEqual([
        `rig-create record direction ${dir} --from outputs/direction.next --direction ${direction}`,
      ]);
      expect(commands(staged, 'rig-create step-status')).toEqual([]);
      expect(recordCommand(['direction', dir, '--from', 'outputs/direction.next', '--direction', direction], t += 1000).exit).toBe(0);
      expect(next()).toMatchObject({ stage: 'accepted', effective_stage: 'accepted', accepted: true, awaits: [],
        moves: [{ command: `rig-create handoff ${dir} --json` }], refusals: [] });
      expect(handoff(dir, null, t)).toMatchObject({ ok: true, record: 'current.rig' });
      const repaired = read();
      expect(obj(obj(repaired.current).direction).at).toBe(new Date(t).toISOString());
      expect(repaired.plan).toEqual(amended.plan!);
      expect(repaired.advances).toEqual(walkedRecord.advances!);
      expect(asArray(repaired.signoffs)).toEqual([]);
    }
  }, 120_000);
}
