import { posix } from 'node:path';
import { type CurrentKind } from './current-inventory.ts';

export type Step = 'scene' | CurrentKind;
const MAX_SUBJECT = 72;
const UPSTREAM_ORDER = ['motion', 'rig', 'parts'] as const;
const UPSTREAM_PRIMARY: Record<(typeof UPSTREAM_ORDER)[number], readonly string[]> = {
  motion: ['outputs/motion', 'outputs/motion/frames.json'],
  rig: ['outputs/rig', 'outputs/rig/check/build/skeleton.model.json'],
  parts: ['outputs/parts', 'outputs/parts/rig/parts.json'],
};

export const cleanToken = (text: string): string => text.replace(/[\x00-\x1f\x7f\uD800-\uDFFF]+/g, ' ').replace(/\s+/g, ' ').trim();

export interface StepBinding {
  path: string;
  sha256: string;
}

export interface ChangedStepPath {
  status: string;
  path: string;
}

export type SharedOriginals = Buffer | ReadonlyMap<string, Buffer | null>;

export interface RecordCommitOptions {
  exactPaths?: readonly string[];
  migratedGitignore?: boolean;
  gitignoreError?: string;
  partsFiles?: readonly string[];
  filesSha256?: string;
  builtFrom?: readonly StepBinding[];
  previousBuiltFrom?: readonly StepBinding[];
  inPlace?: boolean;
  originals?: SharedOriginals;
  rollback?: () => void;
  boundHashes?: ReadonlyMap<string, string>;
}

export function clampSubject(text: string, max = MAX_SUBJECT): string {
  if (text.length <= max) return text;
  if (max <= 3) return text.slice(0, Math.max(0, max));
  let cut = text.slice(0, max - 3);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut}...`;
}

function joinWithinBudget(prefix: string, items: readonly string[], max = MAX_SUBJECT): string {
  const cleaned = items.map(cleanToken).filter(Boolean);
  if (!cleaned.length) return clampSubject(prefix.trimEnd(), max);
  const full = `${prefix}${cleaned.join(', ')}`;
  if (full.length <= max) return full;
  for (let count = cleaned.length - 1; count >= 1; count--) {
    const more = ` (+${cleaned.length - count})`;
    const candidate = `${prefix}${cleaned.slice(0, count).join(', ')}${more}`;
    if (candidate.length <= max) return candidate;
  }
  const more = cleaned.length > 1 ? ` (+${cleaned.length - 1})` : '';
  return `${prefix}${clampSubject(cleaned[0]!, max - prefix.length - more.length)}${more}`;
}

function formatActionGroups(prefix: string, entries: readonly { status: string; name: string }[]): string {
  const buckets = { add: new Set<string>(), update: new Set<string>(), remove: new Set<string>() };
  for (const { status, name } of entries) {
    const cleaned = cleanToken(name);
    if (!cleaned) continue;
    if (status === 'A') buckets.add.add(cleaned);
    else if (status === 'D') buckets.remove.add(cleaned);
    else buckets.update.add(cleaned);
  }
  const groups = (['add', 'update', 'remove'] as const)
    .map(verb => [verb, [...buckets[verb]].sort()] as const)
    .filter(([, names]) => names.length > 0);
  if (groups.length === 1) {
    const [verb, names] = groups[0]!;
    return joinWithinBudget(`${prefix}${verb} `, names);
  }
  const full = `${prefix}${groups.map(([verb, names]) => `${verb} ${names.join(', ')}`).join('; ')}`;
  if (full.length <= MAX_SUBJECT) return full;
  const compact = `${prefix}${groups.map(([verb, names]) =>
    `${verb} ${names[0]!}${names.length > 1 ? ` (+${names.length - 1})` : ''}`).join('; ')}`;
  return clampSubject(compact, MAX_SUBJECT);
}

function isPartsProvenance(path: string): boolean {
  const base = posix.basename(path);
  return base === 'run.json' || base.endsWith('-run.json') || path === 'outputs/parts/check/parts-check.json';
}

interface UpstreamToken {
  key: string;
  label: string;
  digest: string;
}

function upstreamTokens(builtFrom: readonly StepBinding[]): UpstreamToken[] {
  const tokens: UpstreamToken[] = [];
  const used = new Set<string>();
  for (const up of UPSTREAM_ORDER) {
    const root = `outputs/${up}`;
    const group = builtFrom
      .filter(entry => entry.path === root || entry.path.startsWith(`${root}/`))
      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    if (!group.length) continue;
    for (const entry of group) used.add(entry.path);
    const rep = UPSTREAM_PRIMARY[up].map(primary => group.find(entry => entry.path === primary)).find(Boolean) ?? group[0]!;
    tokens.push({
      key: `kind:${up}`,
      label: `${up} ${rep.sha256.slice(0, 8)}`,
      digest: group.map(entry => `${entry.path}:${entry.sha256}`).join('|'),
    });
  }
  const rest = builtFrom.filter(entry => !used.has(entry.path)).slice().sort((a, b) => {
    const rank = (path: string): number =>
      path === 'specs/direction/direction.json' ? 0
        : path === 'specs/direction/scene.json' ? 1
          : path.startsWith('specs/') ? 2 : 3;
    return rank(a.path) - rank(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  });
  const strip = (path: string): string => path.replace(/^(?:specs\/(?:rig|direction|motion)\/|specs\/|inputs\/|derived\/)/, '');
  const counts = new Map<string, number>();
  for (const entry of rest) {
    const short = strip(entry.path);
    counts.set(short, (counts.get(short) ?? 0) + 1);
  }
  for (const entry of rest) {
    const short = strip(entry.path);
    const display = (counts.get(short) ?? 0) > 1 ? entry.path : short;
    tokens.push({
      key: `file:${entry.path}`,
      label: `${display} ${entry.sha256.slice(0, 8)}`,
      digest: entry.sha256,
    });
  }
  return tokens;
}

/** Derive a `<= 72`-character `<kind>: <what changed>` commit subject from changed paths and upstream hashes (§4.2). */
export function stepCommitSubject(
  kind: Step,
  path: string,
  trackedTree: string | undefined,
  changed: readonly ChangedStepPath[],
  options: RecordCommitOptions = {},
): string {
  const prefix = `${kind}: `;
  if (!trackedTree) return clampSubject(`${prefix}write ${cleanToken(path)}`);

  const treeChanges = changed.filter(entry => entry.path.startsWith(`${trackedTree}/`));
  if (kind === 'parts' && treeChanges.length) {
    const partImages = treeChanges.flatMap(entry => {
      const match = /^outputs\/parts\/(?:rig\/)?parts\/([^/]+)\.png$/.exec(entry.path);
      return match ? [{ status: entry.status, name: match[1]! }] : [];
    });
    if (partImages.length) return formatActionGroups(prefix, partImages);
    const product = treeChanges.filter(entry => !isPartsProvenance(entry.path));
    const chosen = product.length ? product : treeChanges;
    return formatActionGroups(prefix, chosen.map(entry => ({
      status: entry.status,
      name: entry.path.slice(`${trackedTree}/`.length).replace(/^rig\//, ''),
    })));
  }

  const tokens = upstreamTokens(options.builtFrom ?? []);
  if (tokens.length) {
    if (!options.previousBuiltFrom) {
      const verb = options.inPlace ? 'rebind' : 'build';
      return joinWithinBudget(`${prefix}${verb} from `, tokens.map(token => token.label));
    }
    const prior = new Map(upstreamTokens(options.previousBuiltFrom).map(token => [token.key, token.digest]));
    const updated = tokens.filter(token => prior.get(token.key) !== token.digest);
    const verb = options.inPlace ? 'rebind' : 'rebuild';
    if (updated.length) return joinWithinBudget(`${prefix}${verb} from `, updated.map(token => token.label));
    const tag = options.filesSha256 ? ` ${options.filesSha256.slice(0, 8)}` : '';
    return joinWithinBudget(`${prefix}${verb}${tag} from `, tokens.map(token => token.label));
  }

  if (treeChanges.length) {
    return formatActionGroups(prefix, treeChanges.map(entry => ({
      status: entry.status,
      name: entry.path.slice(`${trackedTree}/`.length),
    })));
  }
  if (options.filesSha256) {
    const verb = options.inPlace ? 'rebind' : options.previousBuiltFrom ? 'rebuild' : 'record';
    return clampSubject(`${prefix}${verb} ${options.filesSha256.slice(0, 8)}`);
  }
  return clampSubject(`${prefix}update ${cleanToken(path)}`);
}
