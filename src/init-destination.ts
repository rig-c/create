import { mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { lstatSync, readdirSync, realpathSync } from './check-reads.ts';
import { refuse } from './refusal.ts';

function notDirectory(dir: string): never {
  refuse('INIT_NOT_A_DIRECTORY', `${dir} exists and is not a directory`);
}

function inspectTarget(dir: string) {
  if (dir.includes('\0') || /[\uD800-\uDFFF]/u.test(dir)) notDirectory(dir);
  const target = resolve(dir);
  let info;
  try {
    info = lstatSync(target, { throwIfNoEntry: false });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') notDirectory(dir);
    throw error;
  }
  if (!info) return;
  if (!info.isDirectory()) notDirectory(dir);
  const entries = readdirSync(target).sort();
  if (entries.length > 0) {
    const shown = entries.slice(0, 5).join(', ') + (entries.length > 5 ? ', …' : '');
    refuse('INIT_DIR_NOT_EMPTY', `${dir} is not empty (${entries.length} entries: ${shown})`);
  }
  return info;
}

export function checkTarget(dir: string): void {
  inspectTarget(dir);
}

/** Anchor a missing destination in its nearest existing ancestor. */
function destinationAnchor(dir: string) {
  const targetInfo = inspectTarget(dir);
  let ancestor = dir;
  const missing: string[] = [];
  if (!targetInfo) {
    do {
      missing.unshift(basename(ancestor));
      ancestor = dirname(ancestor);
    } while (!lstatSync(ancestor, { throwIfNoEntry: false }));
  }
  let physical: string;
  let info;
  try {
    physical = realpathSync(ancestor);
    info = lstatSync(physical);
  } catch { notDirectory(dir); }
  if (!info.isDirectory()) notDirectory(dir);
  return { physical, dev: info.dev, ino: info.ino, missing };
}

/** Recheck the empty target after preflight, then write through the checked physical path. */
export function prepareInitDestination(dir: string): () => string {
  const before = destinationAnchor(dir);
  const changed = (): never => {
    refuse('INIT_NOT_A_DIRECTORY', `${dir} changed while initializing; choose a new or empty directory and retry`);
  };
  return () => {
    const after = destinationAnchor(dir);
    if (before.physical !== after.physical || before.dev !== after.dev || before.ino !== after.ino
      || before.missing.length !== after.missing.length) changed();

    let destination = after.physical;
    for (const segment of after.missing) {
      destination = join(destination, segment);
      try { mkdirSync(destination); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          inspectTarget(dir);
          changed();
        }
        throw error;
      }
    }
    return destination;
  };
}
