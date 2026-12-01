import { partsFileReferences } from '@rig-c/parts/src/parts.ts';
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync, realpathSync } from './check-reads.ts';
import { asArray, isObject } from './check.ts';
import { literalFile } from './choices.ts';
import { currentRecordHash, currentShapeFindings, PARTS_REPLACEMENT_SPEC, partsConfigPath, sha256, treeFiles } from './current.ts';
import { refuse } from './refusal.ts';
import type { Json, JsonObject } from './templates.ts';

const load = createRequire(import.meta.url);

// Load the producer API only on replacement paths so other commands can also
// run against a Parts pin without the replacement reader.
export type ReadReplacementRecord = (bytes: Buffer) => {
  change?: unknown;
  source_sha256: string;
  result_sha256: string;
  copied: string[];
  rederived: string[];
  omitted: string[];
};

type ReplacementApi = {
  REPLACEMENT_RECORD_SPEC: string;
  readReplacementRecord: ReadReplacementRecord;
  replacementTreeDigest(root: string, options?: { result: true }): string;
};

export function partsReplacementApi(): ReplacementApi {
  try {
    const api = load('@rig-c/parts/replace-parts') as ReplacementApi;
    if (api.REPLACEMENT_RECORD_SPEC === PARTS_REPLACEMENT_SPEC && typeof api.readReplacementRecord === 'function'
      && typeof api.replacementTreeDigest === 'function') return api;
    throw Error(`expected ${PARTS_REPLACEMENT_SPEC}`);
  } catch (error) {
    throw Error(`install the Parts 2.68.0 source build at 94c1e76 or a later Parts release that includes the #1635 replacement reader (${String(error)})`);
  }
}

export function readPartsReplacement(dir: string, project: JsonObject, from: string, receipt: string, readRecord?: ReadReplacementRecord) {
  const staged = `${from}/rig`;
  const invalid = (detail: string): never => refuse('RECORD_REPLACEMENT_INVALID',
    `${receipt}: ${detail}. Stage the Parts set and its original replacement receipt under ${staged}`);
  const sourceMismatch = (detail: string): never => refuse('RECORD_REPLACEMENT_SOURCE_MISMATCH',
    `current.parts: ${detail}. Restore changed or missing recorded files and derive a fresh replacement from the recorded Parts directory`);
  const resultMismatch = (detail: string): never => refuse('RECORD_REPLACEMENT_RESULT_MISMATCH',
    `${staged}: ${detail}. Stage the exact Parts replacement result and rerun rig-parts check-parts`);
  if (from === 'outputs/parts' || !receipt.startsWith(`${staged}/`)) {
    invalid('the receipt must be inside a separate staged Parts set');
  }
  let bytes: Buffer;
  try {
    const manifest = JSON.parse(readFileSync(literalFile(dir, `${staged}/parts.json`), 'utf8')) as Json;
    if (!isObject(manifest) || manifest.replacement_record !== receipt.slice(staged.length + 1)) {
      return invalid('parts.json does not name this receipt');
    }
    bytes = readFileSync(literalFile(dir, receipt));
  } catch (error) { return invalid(String(error)); }

  const current = isObject(project.current) ? project.current : {};
  const previous = current.parts;
  if (!isObject(previous) || currentShapeFindings('parts', previous, project).length) {
    return sourceMismatch('there is no valid prior parts record');
  }
  const expected = asArray(previous.files).filter(isObject).map(file => ({
    path: String(file.path), sha256: String(file.sha256), bytes: Number(file.bytes),
  }));
  const matchesInventory = (root: string, readAt = root): boolean => {
    try {
      if (realpathSync(join(dir, readAt)) !== join(realpathSync(dir), readAt)) return false;
      const rows = expected.filter(file => file.path.startsWith(`${root}/`));
      return isDeepStrictEqual(treeFiles(dir, readAt, root), rows);
    } catch { return false; }
  };
  const canonical = previous.adopted === undefined;
  const roots = canonical ? ['outputs/parts/rig'] : expected
    .filter(file => posix.basename(file.path) === 'parts.json')
    .map(file => posix.dirname(file.path));
  if (roots.length !== 1) return sourceMismatch('the retained inventory does not select one complete Parts directory');
  const source = roots[0]!;
  if (!expected.some(file => file.path === `${source}/parts.json`)) {
    return sourceMismatch('the Parts manifest is absent from the retained inventory');
  }
  const verifyCanonicalSource = (oldCanonical?: string): void => {
    if (!matchesInventory('outputs/parts', oldCanonical)) sourceMismatch('the recorded output inventory differs from disk');
  };
  if (canonical) verifyCanonicalSource();

  let api: ReplacementApi;
  let record: ReturnType<ReadReplacementRecord>;
  try {
    api = partsReplacementApi();
    record = (readRecord ?? api.readReplacementRecord)(bytes);
  } catch (error) { return invalid(`${String(error)}; use a Parts build that supports this receipt`); }
  const { change } = record;
  if (change !== undefined && change !== 'depth') return invalid('change must be "depth" or absent');
  const sourceFiles = new Map(expected.filter(file => file.path.startsWith(`${source}/`))
    .map(file => [file.path.slice(source.length + 1), { sha256: file.sha256, bytes: file.bytes }]));
  const omitted = new Set(record.omitted);
  const verifyAdoptedSource = (): Set<string> => {
    for (const file of expected) {
      try {
        const content = readFileSync(literalFile(dir, file.path));
        if (content.length === file.bytes && sha256(content) === file.sha256) continue;
      } catch { /* Report the missing or changed binding below. */ }
      sourceMismatch(`${file.path} differs from its adopted binding`);
    }
    let files: ReturnType<typeof treeFiles>;
    try { files = treeFiles(dir, source); }
    catch (error) { return sourceMismatch(String(error)); }
    const extras = new Set<string>();
    for (const file of files) {
      const relative = file.path.slice(source.length + 1);
      if (sourceFiles.has(relative)) continue;
      if (!omitted.has(relative)) sourceMismatch(`${file.path} is outside the adopted inventory and is not declared omitted by the receipt`);
      extras.add(relative);
    }
    return extras;
  };
  const verifySourceDigest = (): string => {
    let digest: string;
    try { digest = api.replacementTreeDigest(join(dir, source)); }
    catch (error) { return sourceMismatch(String(error)); }
    if (digest !== record.source_sha256) return sourceMismatch('source_sha256 does not match the recorded Parts directory');
    return digest;
  };
  const extras = canonical ? undefined : verifyAdoptedSource();
  const sourceDigest = verifySourceDigest();
  const verifySource = (oldCanonical?: string): void => {
    if (canonical) return verifyCanonicalSource(oldCanonical);
    verifyAdoptedSource();
    verifySourceDigest();
  };
  const verifyResult = (root: string): void => {
    let digest: string;
    try { digest = api.replacementTreeDigest(join(dir, root), { result: true }); }
    catch (error) { return resultMismatch(String(error)); }
    if (digest !== record.result_sha256) resultMismatch('result_sha256 does not match the staged Parts directory');
  };
  verifyResult(staged);
  const resultFiles = new Map(treeFiles(dir, staged).filter(file => file.path !== receipt)
    .map(file => [file.path.slice(staged.length + 1), { sha256: file.sha256, bytes: file.bytes }]));
  for (const path of record.copied) {
    const before = sourceFiles.get(path), after = resultFiles.get(path);
    if (!before || !after || before.sha256 !== after.sha256 || before.bytes !== after.bytes) {
      return resultMismatch(`${path} does not match the recorded source file declared copied`);
    }
  }
  if (record.rederived.some(path => !resultFiles.has(path))
    || record.omitted.some(path => (!sourceFiles.has(path) && !extras?.has(path)) || resultFiles.has(path))) {
    return resultMismatch('the staged files differ from the receipt’s rederived and omitted paths');
  }
  if (change === 'depth') {
    // Use Parts' manifest references for file ownership. Semantic depth-delta
    // verification belongs to Parts.
    let before: ReturnType<typeof partsFileReferences>;
    let after: ReturnType<typeof partsFileReferences>;
    try { before = partsFileReferences(join(dir, source)); }
    catch (error) { return sourceMismatch(String(error)); }
    try { after = partsFileReferences(join(dir, staged)); }
    catch (error) { return resultMismatch(String(error)); }
    const sourceDepth = new Set(before.filter(ref => ref.role === 'depth').map(ref => ref.path));
    const resultDepth = new Set(after.filter(ref => ref.role === 'depth').map(ref => ref.path));
    const nonDepth = new Set([...before, ...after].filter(ref => ref.role !== 'depth').map(ref => ref.path));
    for (const path of record.rederived) {
      if (path !== 'parts.json' && (!resultDepth.has(path) || nonDepth.has(path)
        || (sourceFiles.has(path) && !sourceDepth.has(path)))) {
        return resultMismatch(`${path} is not a depth sheet that can be rederived`);
      }
    }
    for (const path of omitted) {
      if (!sourceFiles.has(path) || !sourceDepth.has(path) || resultDepth.has(path) || nonDepth.has(path)) {
        return resultMismatch(`${path} is not a recorded depth sheet that can be omitted`);
      }
    }
    const retained = new Set([...record.copied, ...record.rederived]);
    if (!record.rederived.includes('parts.json') || [...resultFiles.keys()].some(path => !retained.has(path))
      || [...sourceFiles.keys()].some(path => !retained.has(path) && !omitted.has(path))) {
      return resultMismatch('the depth receipt must classify the complete source and result inventories, including rederived parts.json');
    }
  }

  const superseded: JsonObject = {};
  for (const kind of ['rig', 'motion', 'direction'] as const) {
    const output = current[kind];
    if (isObject(output)) superseded[kind] = currentRecordHash(output);
  }
  const prior = isObject(previous.replacement) ? previous.replacement : undefined;
  const configPath = !prior && canonical ? partsConfigPath(dir, previous) : undefined;
  const config = prior?.assembly_config ?? asArray(previous.built_from).filter(isObject).find(row => row.path === configPath);
  const replacement: JsonObject = {
    spec: PARTS_REPLACEMENT_SPEC, ...(change === undefined ? {} : { change }),
    source, source_sha256: sourceDigest, result_sha256: record.result_sha256,
    previous, superseded, ...(isObject(config) ? { assembly_config: config } : {}),
  };
  return { replacement, sha256: sha256(bytes), verifySource, verifyResult };
}
