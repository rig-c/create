import type { Json, JsonObject } from './templates.ts';

/** The part of `interview --check`'s context this module reads and writes. */
export interface ReviewCtx {
  readonly project: JsonObject;
  readonly effectiveStage: string;
  readonly refusals: { code: string; path: string; message: string }[];
}

const SHA256 = /^[0-9a-f]{64}$/;

export interface Acceptance {
  readonly verdict: number;
  readonly by: string;
  readonly at: string;
  readonly verbatim: string | null;
  readonly source?: string;
  readonly note?: string;
}

export interface Still {
  readonly evidence: number;
  readonly path: string;
  readonly sha256: string;
  /** Seconds into the motion, or `setup`: the renderer's setup pose, which an idle may pass through rather than start at. */
  readonly frame: number | 'setup';
}

export interface RigVersion {
  readonly preInterview: boolean;
  readonly configLost?: { readonly note: string; readonly source: string };
  readonly outputsLost?: { readonly note: string; readonly source: string };
  readonly live: boolean;
  readonly n: number;
  readonly path: string;
  /** When the version was built; a reopen or amendment after it makes the version history (`live: false`). */
  readonly at: string | null;
  /** The last human `accepted` verdict at `rig-review`, or `null`. */
  readonly accepted: Acceptance | null;
  /** The well-formed still-frame evidence entries. */
  readonly stills: Still[];
  readonly malformedStills: { index: number; why: string }[];
}

export interface PostVersion {
  readonly n: number;
  readonly path: string;
  readonly at: string | null;
  readonly live: boolean;
  readonly rigVersion: Json | undefined;
}

export interface Versions {
  readonly rigs: RigVersion[];
  readonly posts: PostVersion[];
  readonly malformed: { path: string; why: string }[];
}

export function isObject(v: Json | undefined): v is JsonObject {
  return v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v);
}
export function asArray(v: Json | undefined): Json[] {
  return Array.isArray(v) ? v : [];
}
function asString(v: Json | undefined): string | null {
  return typeof v === 'string' ? v : null;
}
function isHuman(by: string | null): by is string {
  return by !== null && by.toLowerCase() !== 'agent';
}

/** Human, non-provisional verdicts retain their original array indices. */
export function humanReviewVerdicts(value: Json | undefined, stage: string): { index: number; record: JsonObject }[] {
  return asArray(value).flatMap((record, index) =>
    isObject(record) && record.review === stage && isHuman(asString(record.by)) && record.verdict !== 'provisional'
      ? [{ index, record }] : []);
}

/** A later human verdict withdraws any earlier acceptance. */
export function acceptedReviewVerdict(version: JsonObject, stage: string): number {
  const last = humanReviewVerdicts(version.verdicts, stage).at(-1);
  return last?.record.verdict === 'accepted' ? last.index : -1;
}

function readStill(e: JsonObject): Still | string {
  const missing = ['path', 'sha256'].filter((k) => asString(e[k]) === null);
  if (missing.length > 0) return `missing ${missing.join(', ')}`;
  if (!SHA256.test(e.sha256 as string)) return 'sha256 is not 64 lowercase hex digits';
  if (e.camera !== 'fixed') return `camera is ${JSON.stringify(e.camera ?? null)}; the rig review is on a fixed camera ("camera": "fixed")`;
  if (e.frame === 'setup') return { evidence: -1, path: e.path as string, sha256: e.sha256 as string, frame: 'setup' };
  if (typeof e.frame !== 'number' || !Number.isFinite(e.frame) || e.frame < 0) {
    return `frame is ${JSON.stringify(e.frame ?? null)}; it is "setup" for the renderer's setup pose, or the time in seconds into the motion the still is posed at (0 is the motion's start, not necessarily the setup pose)`;
  }
  return { evidence: -1, path: e.path as string, sha256: e.sha256 as string, frame: e.frame };
}

/** Reads `versions[]` into rig and post versions, in record order. Paths name a version by its number: `versions[v2]`. */
export function parseVersions(project: JsonObject, rigReview: string, live: (stage: string, at: number) => boolean): Versions {
  const rigs: RigVersion[] = [];
  const posts: PostVersion[] = [];
  const malformed: { path: string; why: string }[] = [];
  asArray(project.versions).forEach((v, index) => {
    if (!isObject(v) || typeof v.n !== 'number' || !Number.isInteger(v.n)) {
      malformed.push({ path: `versions[${index}]`, why: 'a version is an object with an integer n' });
      return;
    }
    const path = `versions[v${v.n}]`;
    if (v.kind === 'post') {
      posts.push({ n: v.n, path, at: asString(v.at), rigVersion: v.rig_version, live: live('post', Date.parse(asString(v.at) ?? '')) });
      return;
    }
    if (v.kind !== 'rig') {
      malformed.push({ path, why: `kind is 'rig' or 'post', got ${JSON.stringify(v.kind ?? null)}` });
      return;
    }
    if (v.rig_version !== null && v.rig_version !== undefined) {
      malformed.push({ path: `${path}.rig_version`, why: 'a rig version has rig_version null; only a post version names the rig it is built on' });
    }
    // The last human rig-review verdict decides. A later bounce withdraws an
    // earlier acceptance, and only a dated acceptance can authorize handoff.
    let accepted: Acceptance | null = null;
    for (const { index: verdict, record: d } of humanReviewVerdicts(v.verdicts, rigReview)) {
      if (d.verdict !== 'accepted') {
        accepted = null;
        continue;
      }
      const at = asString(d.at);
      if (at === null || !Number.isFinite(Date.parse(at))) {
        malformed.push({ path: `${path}.verdicts[${verdict}].at`, why: 'an acceptance carries a valid `at`; an undated acceptance authorises nothing' });
        accepted = null;
        continue;
      }
      accepted = { verdict, by: d.by as string, at, verbatim: asString(d.verbatim) ?? '' };
      if (v.pre_interview === true) {
        accepted = { ...accepted, verbatim: asString(d.verbatim), source: asString(d.source) ?? '', note: asString(d.note) ?? undefined };
      }
    }
    const stills: Still[] = [];
    const malformedStills: { index: number; why: string }[] = [];
    asArray(v.evidence).forEach((e, i) => {
      if (!isObject(e) || e.kind !== 'still') return;
      const read = readStill(e);
      if (typeof read === 'string') malformedStills.push({ index: i, why: read });
      else stills.push({ ...read, evidence: i });
    });
    const outputsLost = v.pre_interview === true && isObject(v.outputs_lost)
      ? { note: asString(v.outputs_lost.note) ?? '', source: asString(v.outputs_lost.source) ?? '' } : undefined;
    const configLost = v.pre_interview === true && isObject(v.config_lost)
      ? { note: asString(v.config_lost.note) ?? '', source: asString(v.config_lost.source) ?? '' } : undefined;
    rigs.push({ configLost, outputsLost, n: v.n, path, at: asString(v.at), live: live(rigReview, Date.parse(asString(v.at) ?? '')), preInterview: v.pre_interview === true, accepted, stills, malformedStills });
  });
  return { rigs, posts, malformed };
}

/** The rig version with the highest number, accepted or not. */
export function latestRig(versions: Versions): RigVersion | null {
  return versions.rigs.filter(r => r.live).reduce<RigVersion | null>((a, r) => (a === null || r.n > a.n ? r : a), null);
}
/** The accepted rig version with the highest number. */
export function latestAccepted(versions: Versions): RigVersion | null {
  return versions.rigs.filter((r) => r.live && r.accepted !== null).reduce<RigVersion | null>((a, r) => (a === null || r.n > a.n ? r : a), null);
}
