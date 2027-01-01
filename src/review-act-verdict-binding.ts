import { isDeepStrictEqual } from 'node:util';
import { asArray, isObject } from './review-versions.ts';
import { outputsHash, reviewPackageHash } from './signoff-target-numbered.ts';
import type { Json, JsonObject } from './templates.ts';

/** A folded approval binds exactly one of the two historical output formats. */
export function foldedTarget(version: JsonObject, versionIndex: number) {
  if (version.pre_interview === true && Array.isArray(version.outputs)) {
    return { outputs: { path: `versions[${versionIndex}].outputs`, sha256: outputsHash(version.outputs) } };
  }
  if (isObject(version.review_package)) {
    return { review_package: { path: `versions[${versionIndex}].review_package`, sha256: reviewPackageHash(version.review_package) } };
  }
  return null;
}

export function matchesStillEvidence(version: JsonObject, added: Json, expected: unknown): boolean {
  if (!Array.isArray(added)) return false;
  if (expected === undefined) return added.length === 0;
  return asArray(version.evidence).some(e => isDeepStrictEqual(e, expected))
    && Array.from(added).every(e => isDeepStrictEqual(e, expected));
}
