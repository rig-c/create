import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { asArray, isObject, type Item } from './check-context.ts';
import { structurePathIsIgnored } from './structure.ts';
import { hasRoundedInteger } from './record-json.ts';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import { CHOICE_ORDER_SPEC } from './stages.ts';
import type { Json, JsonObject } from './templates.ts';

export const OPTIONS_SPEC = 'rig-create/interview-options@1';
export const CHOICE_SPEC = 'rig-create/interview-choice@1';
export const FRAMING_DECISION_MISSING = 'FRAMING_DECISION_MISSING';
/** Labels legacy warnings; dates alone never adopt choices. Correct at landing. */
export const CHOICE_ANSWERS_SINCE = '2026-11-06T00:00:00Z';
/** Scene-kind option sets drafted earlier keep the rule of their day: the latest scene, current or not. */
export const SCENE_CONTEXT_SINCE = '2026-11-08T00:00:00Z';
/** Source option sets drafted earlier keep input record order. */
export const INTERVIEW_PAINTING_FIRST_SINCE = '2026-11-24T00:00:00Z';
export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const text = (v: Json | undefined): v is string => typeof v === 'string' && v.trim() !== '';
export const date = (v: Json | undefined): number => typeof v === 'string' ? Date.parse(v) : NaN;
export const digest = (v: Json | undefined): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const id = (v: Json | undefined): v is string => typeof v === 'string' && ID_PATTERN.test(v);
export const objects = (v: Json | undefined): JsonObject[] => asArray(v).filter(isObject);
export class ChoiceError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
export function fail(code: string, why: string): never { throw new ChoiceError(code, why); }
export function invalid(why: string): never { return fail('INTERVIEW_OPTIONS_INVALID', why); }
export function badChoice(why: string): never { return fail('INTERVIEW_CHOICE_INVALID', why); }
export function choiceAdoption(project: JsonObject, item?: Item): number | null {
  const interview = isObject(project.interview) ? project.interview : {};
  if (item?.kind === 'post' && isObject(interview.post) && interview.post.choices_adopted_at !== undefined) return date(interview.post.choices_adopted_at);
  if (!isObject(interview.order) || interview.order.spec !== CHOICE_ORDER_SPEC) return null;
  return date(interview.order.choices_adopted_at);
}

/** Read exact retained bytes, rejecting both lexical and canonical ignored roots. */
export function literalFile(dir: string, path: string): string {
  if (isAbsolute(path) || path.includes('\0') || path.includes('\\') || Buffer.from(path).toString('utf8') !== path
    || path.split('/').some(p => !p || p === '.' || p === '..')) throw Error('expected literal project-relative file path');
  let file = realpathSync(dir);
  const segments = path.split('/');
  for (const [i, segment] of segments.entries()) {
    file = resolve(file, segment);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || (i < segments.length-1 && !stat.isDirectory()) || (i === segments.length-1 && !stat.isFile())) throw Error('symlinks and nonregular files are not supported');
  }
  return file;
}
export function optionFile(dir: string, binding: Json | undefined): { set: JsonObject; bytes: Buffer } {
  try {
    if (!isObject(binding) || !text(binding.path) || isAbsolute(binding.path) || binding.path.split('/').some(p => !p || p === '.' || p === '..')
      || typeof binding.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(binding.sha256)) throw Error('expected retained project-relative path and raw sha256');
    const file = literalFile(dir, binding.path);
    const rel = relative(realpathSync(dir), realpathSync(file));
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || structurePathIsIgnored(dir, binding.path) || !lstatSync(file).isFile()) throw Error('expected retained regular file within the project');
    const bytes = readFileSync(file);
    if (sha256(bytes) !== binding.sha256) throw Error('retained option bytes changed');
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const parsed: Json = JSON.parse(source);
    try { checkNoDuplicateKeys(source); }
    catch { throw Error(`${binding.path}: retain one value per JSON key`); }
    if (!isObject(parsed)) throw Error('expected option object');
    if (hasRoundedInteger(source)) throw Error(`${binding.path}: integer literal loses precision when read`);
    return { set: parsed, bytes };
  } catch (e) { fail('INTERVIEW_OPTIONS_FILE', `${e instanceof Error ? e.message : String(e)}; restore the original retained option file`); }
}
