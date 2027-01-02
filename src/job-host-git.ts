import { join } from 'node:path';
import type { Finding } from './check-context.ts';
import { ensureJobPrivateIgnores, JOB_BINDING_FILE, writePrivateJson, type CurrentPublicationOutput, type WriterBinding } from './job-outbox.ts';
import { CURRENT_LIVE_MANIFEST } from './job-publication.ts';
import { projectStepDirtyPaths, trackedProjectStepPaths } from './project-step-commit.ts';
import { Refusal, refuse } from './refusal.ts';

/** Shared for the binding and publication phases of one job open. */
export interface JobOpenGitState {
  current?: CurrentPublicationOutput;
  /** Internal seeded-example mode: keep the locator and source commit out of the publication. */
  privateBindingOnly?: true;
  warning?: Finding;
  privateIgnoresChecked?: true;
  bindingCommitFailed?: true;
}

export function inspectJobGit<T>(git: JobOpenGitState, path: string, inspect: () => T): T | undefined {
  try {
    return inspect();
  } catch (error) {
    if (!(error instanceof Refusal) || error.code !== 'PROJECT_COMMIT_FAILED') throw error;
    const message = path === 'project.json' ? error.message : `${path}: ${error.message}`;
    git.warning ??= { code: error.code, path, message };
  }
}

export function inspectCurrentManifestGit(root: string, git: JobOpenGitState): boolean | undefined {
  return inspectJobGit(git, CURRENT_LIVE_MANIFEST, () =>
    trackedProjectStepPaths(root, [CURRENT_LIVE_MANIFEST]).length > 0
    && projectStepDirtyPaths(root, [CURRENT_LIVE_MANIFEST]).length > 0);
}

export function checkOpenPrivateIgnores(root: string, git: JobOpenGitState): void {
  if (git.privateIgnoresChecked) return;
  const warning = ensureJobPrivateIgnores(root);
  if (git.privateBindingOnly && warning) refuse(warning.code, warning.message);
  git.privateIgnoresChecked = true;
  git.warning ??= warning;
}

export function printJobGitWarning(warning: Finding): void {
  process.stderr.write(`rig-create: WARN ${warning.code}: ${warning.message}\n`);
}

export function installBinding(root: string, binding: WriterBinding, git: JobOpenGitState): void {
  checkOpenPrivateIgnores(root, git);
  writePrivateJson(join(root, JOB_BINDING_FILE), binding, true);
}
