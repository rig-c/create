import { randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isObject } from './check-context.ts';
import { toolListSubject, toolSubject } from './history-subjects.ts';
import { prepareOwnerChatCommit } from './owner-chat-commit.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { refuse } from './refusal.ts';
import type { readReviewWriteInput } from './review-write-input.ts';
import type { JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

export function writeSignoff(
  dir: string, input: ReturnType<typeof readReviewWriteInput>, signoff: JsonObject, stage: string,
  requested: string[] | undefined, fromPicks: boolean, chat: JsonObject | undefined, ownerChatFile: string | undefined,
): void {
  const { file, project, bytes, assertUnchanged } = input;
  const assets = isObject(signoff.structure) && typeof signoff.structure.path === 'string'
    ? eligibleBoundPaths([signoff.structure.path])
    : [];
  const ownerInput = prepareOwnerChatCommit(dir, ownerChatFile, chat);
  if (ownerInput) assets.push(ownerInput.path);
  assertCleanProjectStep(dir, ['project.json']);
  assertCleanProjectStep(dir, assets, true);
  const tmp = join(dirname(file), fromPicks
    ? `.rig-create-review-act-${randomUUID()}.tmp`
    : `.signoff-${process.pid}-${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(project, null, 2)}\n`, { flag: 'wx' });
    if (ownerInput && !ownerInput.unchanged()) {
      refuse('PROJECT_COMMIT_FAILED', `${ownerInput.path}: owner chat file changed after reading; restore the relayed words or review the file and retry`);
    }
    assertUnchanged('signoff');
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  const suffix = chat ? ' (relayed)' : '';
  const signoffSubject = fromPicks
    ? toolSubject('signoff', `${stage} (from-picks)`)
    : requested !== undefined
      ? toolListSubject('signoff', `${stage} (`, requested, `)${suffix}`)
      : toolSubject('signoff', stage, suffix);
  commitToolWrite(dir, 'signoff', ['project.json', ...assets], bytes, signoffSubject);
}
