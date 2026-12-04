import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { withExampleReviewJob } from '../scripts/example-current-review.ts';
import { acknowledgedDirectionCitation, jobHostStateRoot, readWriterBinding } from '../src/job-outbox.ts';
import { shellWord } from '../src/shell-word.ts';
import type { JsonObject } from '../src/templates.ts';

export const directionPublicationMove = (root: string): string =>
  `rig-create job open ${shellWord(root)} --current direction --reviewer '<reviewer>' --role owner`;

/** Offer the real CLI adapter to walks that must publish and then run next again before accepting. */
export async function withCurrentDirectionPublisher<T>(
  root: string, run: (publishDirection: (now: number) => Promise<void>) => T | Promise<T>,
): Promise<T> {
  let result!: T;
  let ownHost = false;
  try {
    await withExampleReviewJob(root, async publish => {
      result = await run(async now => {
        if (readWriterBinding(root)) throw new Error('Direction publication fixture requires an unbound project');
        ownHost = true;
        await publish('direction', now);
        const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
        if (!acknowledgedDirectionCitation(root, project)) {
          throw new Error('job open did not retain an acknowledgment for the exact current direction');
        }
      });
    });
  } finally {
    if (ownHost && existsSync(root)) rmSync(jobHostStateRoot(root), { recursive: true, force: true });
  }
  return result;
}

/** Run the accepting writer while the acknowledged Review job is still open. */
export function withPublishedCurrentDirection<T>(root: string, now: number, run: () => T | Promise<T>): Promise<T> {
  return withCurrentDirectionPublisher(root, async publish => {
    await publish(now);
    return run();
  });
}
