import { realpathSync, statSync } from './check-reads.ts';
import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import type { Json, JsonObject } from './templates.ts';
import { fail, isObject, text } from './corrections-evidence.ts';

const outsideProject = (p: string): boolean => p === '..' || p.startsWith('../') || posix.isAbsolute(p);
/**
 * Review's input contract, @rig-c/review 2.7.0 src/manifest.ts:89-92 (`loadReview`):
 * a directory input is the package, and any other input is a manifest file whose
 * folder is the package. create reads which one a retained input was from its
 * `.json` suffix; the writer refuses an input whose kind on disk disagrees.
 */
const manifestInput = (input: string): boolean => posix.extname(input) === '.json';
/**
 * The `rig-review feedback` input as it is retained. Review runs with the project
 * as its working directory (review-read.ts `runReview`), so an absolute input inside
 * the project names the same package as its project-relative form, which survives
 * the project being moved. A draft route's input must say by its form alone whether
 * it is the package directory or its manifest file, since check reads it that way.
 */
export function feedbackPackageInput(dir: string, input: string, draft: boolean): string {
  if (typeof input !== 'string') fail('CORRECTION_APPLIED_INVALID', 'expected a feedback package path');
  let value = input;
  if (isAbsolute(input)) for (const root of [resolve(dir), realpathSync(dir)]) {
    const rel = relative(root, resolve(input)).split(sep).join('/');
    if (!outsideProject(rel)) { value = rel || '.'; break; }
  }
  if (draft) {
    let directory: boolean | null = null;
    try { directory = statSync(resolve(dir, value)).isDirectory(); } catch { /* Review refuses a missing input by name. */ }
    if (directory !== null && directory === manifestInput(value)) fail('CORRECTION_APPLIED_INVALID', `--feedback-file ${value} is a ${directory ? 'directory named .json' : 'manifest file without a .json suffix'}; pass the package directory, or its manifest as a .json file`);
  }
  return value;
}
/**
 * Review writes handoff paths relative to the package it opened (`../../config.json`
 * for a package at `<draft>/out/check`). The package is the retained input of the
 * `rig-review feedback <input>` read, or the folder of a manifest file opened
 * directly, read from the input's form and never from the current filesystem. Each
 * path is rebased onto it to the project-relative form create binds; one that leaves
 * the project is refused by name.
 */
export function draftHandoffFiles(artifact: JsonObject, raw: Json[]): { base: string; files: JsonObject[] } {
  const input = String(((artifact.review_read as JsonObject).argv as Json[])[2]);
  if (input.includes('\0') || isAbsolute(input) || input.includes('\\')) fail('CORRECTION_APPLIED_INVALID', `feedback package ${input} is not project-relative; record the correction again with --feedback-file relative to the project`);
  const base = posix.normalize(manifestInput(input) ? posix.dirname(input) : input).replace(/\/+$/, '') || '.';
  if (outsideProject(base)) fail('CORRECTION_APPLIED_INVALID', `feedback package ${input} is outside the project; read the review feedback from the package inside the project`);
  const files: JsonObject[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) fail('CORRECTION_APPLIED_INVALID', 'handoff files must not contain sparse holes');
    const f = raw[i];
    if (!isObject(f)) fail('CORRECTION_APPLIED_INVALID', 'expected a handoff file object');
    if (!text(f.path) || f.path.includes('\0') || f.path.includes('\\') || posix.isAbsolute(f.path)) fail('CORRECTION_APPLIED_INVALID', `handoff path ${JSON.stringify(f.path)} is not a literal package-relative path`);
    const path = posix.normalize(posix.join(base, f.path));
    if (outsideProject(path)) fail('CORRECTION_APPLIED_INVALID', `handoff path ${f.path} resolves outside the project from package ${base}`);
    files.push({ ...f, path });
  }
  return { base, files };
}

/** Numbered handoffs bind each package file once, relative to out/check. */
export function rigHandoffFiles(raw: Json[]): JsonObject[] {
  const files: JsonObject[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (!Object.hasOwn(raw, i)) fail('CORRECTION_APPLIED_INVALID', 'handoff files must not contain sparse holes');
    const file = raw[i];
    if (!isObject(file) || !text(file.path) || file.path.includes('\0') || file.path.includes('\\') || posix.isAbsolute(file.path)) {
      fail('CORRECTION_APPLIED_INVALID', 'expected a literal handoff file path');
    }
    const path = posix.normalize(`out/check/${file.path}`);
    if (outsideProject(path)) fail('CORRECTION_APPLIED_INVALID', `handoff path ${file.path} resolves outside the project`);
    files.push({ ...file, path });
  }
  return files;
}
