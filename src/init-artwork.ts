import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { readFileSync, readdirSync, statSync } from './check-reads.ts';
import { readVerbatim } from './record-input.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export interface SameArtworkOptions {
  /** Where sibling projects live; default the new project's parent folder. */
  projectsRoot?: string | undefined;
  /** A file saying why this is a new project for an artwork another project already binds. */
  sameArtworkReason?: string | undefined;
  /** The input index being registered; default 0. */
  index?: number | undefined;
}

export interface PaintingOption extends SameArtworkOptions {
  file: string;
  origin: string;
}

interface Artwork {
  readonly path: string;
  readonly bytes: Buffer;
  readonly entry: JsonObject & { sha256: string };
  readonly same: JsonObject | null;
}

/**
 * One artwork is one project (create#285, create#291): refuse before writing anything when a
 * project directly under the projects root binds an input with the painting's sha256, unless a reason is given.
 */
export function sameArtworkFor(dir: string, name: string, sha256: string, now: number, options: SameArtworkOptions = {}): JsonObject | null {
  const root = resolve(options.projectsRoot ?? dirname(dir));
  let siblings: string[] = [];
  try { siblings = readdirSync(root).sort(); } catch {
    if (options.projectsRoot !== undefined) refuse('INIT_ARTWORK_USAGE', `--projects-root ${root}: not a readable folder`, USAGE_EXIT);
  }
  const matches = siblings.filter(sibling => {
    if (resolve(root, sibling) === dir) return false;
    let record: unknown;
    try { record = JSON.parse(readFileSync(join(root, sibling, 'project.json'), 'utf8')); } catch { return false; }
    const inputs = record !== null && typeof record === 'object' && 'inputs' in record && Array.isArray(record.inputs) ? record.inputs as unknown[] : [];
    return inputs.some(input => input !== null && typeof input === 'object' && (input as JsonObject).sha256 === sha256);
  });
  if (matches.length > 0 && options.sameArtworkReason === undefined) {
    refuse('INIT_ARTWORK_EXISTS', `inputs[${options.index ?? 0}]: ${name} (sha256 ${sha256}) is already an input of ${matches.join(', ')} under ${root}; continue in that existing project as a new version; restart there inherits its correction ledger. A new project is only for different artwork or a different rig kind (--same-artwork-reason <file> for the latter); do not copy the artwork to bypass this refusal`);
  }
  if (options.sameArtworkReason !== undefined) {
    if (matches.length === 0) refuse('INIT_ARTWORK_USAGE', `--same-artwork-reason: no project under ${root} binds ${name}; drop the reason`, USAGE_EXIT);
    const reason = readVerbatim(options.sameArtworkReason).trim();
    if (!reason) refuse('INIT_ARTWORK_USAGE', '--same-artwork-reason: the reason file is empty; say why this artwork needs a second project', USAGE_EXIT);
    return { reason, at: new Date(now).toISOString(), projects: matches };
  }
  return null;
}

export function artworkFor(dir: string, painting: PaintingOption, now: number): Artwork {
  let bytes: Buffer;
  try {
    if (!statSync(painting.file).isFile()) throw new Error('not a file');
    bytes = readFileSync(painting.file);
  } catch { refuse('INIT_ARTWORK_USAGE', `--painting ${painting.file}: not a readable file`, USAGE_EXIT); }
  const name = basename(painting.file);
  if (name.startsWith('.') || name === 'references') refuse('INIT_ARTWORK_USAGE', `--painting ${painting.file}: name the painting file so it can sit in inputs/`, USAGE_EXIT);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const same = sameArtworkFor(dir, name, sha256, now, painting);
  const path = `inputs/${name}`;
  return { path, bytes, same, entry: { path, sha256, bytes: bytes.length, origin: painting.origin, at: new Date(now).toISOString() } };
}
