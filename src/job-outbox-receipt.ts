import { join } from 'node:path';
import { lstatSync, readFileSync } from './check-reads.ts';
import { decodeReceipt } from './job-outbox-json.ts';
import { assertPrivateDirectory, assertPrivateFile, jobPrivateRoot } from './job-outbox-storage.ts';

/** Check the private root even when its child has no directory entry. */
export function privatePublicationDirectory(root: string, name: string): string | undefined {
  const privateRoot = jobPrivateRoot(root);
  if (!lstatSync(privateRoot, { throwIfNoEntry: false })) return;
  assertPrivateDirectory(privateRoot);
  const directory = join(privateRoot, name);
  if (!lstatSync(directory, { throwIfNoEntry: false })) return;
  assertPrivateDirectory(directory);
  return directory;
}

/** Keep missing and unsafe file errors distinct from malformed receipt bytes. */
export function readReceipt(path: string): unknown {
  assertPrivateFile(path);
  return decodeReceipt(readFileSync(path));
}
