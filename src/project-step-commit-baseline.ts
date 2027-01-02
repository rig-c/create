import { createHash } from 'node:crypto';
import { join, posix } from 'node:path';
import { readFileSync } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { collectItems } from './check-interview.ts';
import { PROJECT_SCHEMA } from './check-project-record.ts';
import { answerCameraScenes, optionSetCameraScenes } from './camera-choice-scenes.ts';
import { CHOICE_SPEC, OPTIONS_SPEC } from './choices-specs.ts';
import { optionSetWindRefusalBindings } from './compose-wind-refusals.ts';
import { CURRENT_KINDS } from './current-inventory.ts';
import { currentShapeFindings } from './current-bindings.ts';
import { gitSpawnError, spawnGitSync } from './git-spawn.ts';
import { intakeItem } from './intake-item.ts';
import { parseStrictIsoClock } from './iso-clock.ts';
import { derivedReceiptExtraBindings } from './plate-receipt.ts';
import { decodeRecordObject } from './record-json.ts';
import { refuse } from './refusal.ts';
import { retainedCurrentRigActPath, retainedRigActPath } from './review-act-paths.ts';
import { PLAN_STEPS, STEP_PLAN_SCHEMA } from './stages.ts';
import { type Json, type JsonObject } from './templates.ts';
import { BASELINE_PATHS } from './writer-commit-paths.ts';
import { type StepBinding } from './project-step-commit-subject.ts';
import { quote, pathsFrom, projectGit, gitFailure, gitRead, listPaths, exactDiff, worktreeEntry, exactChanges } from './project-step-commit-git.ts';

const BASELINE_PROJECT_FILES = new Set<string>([...BASELINE_PATHS, 'collection.json', 'review-live.json', 'members']);
const BASELINE_RESERVED = new Set([
  '.git', '.gitignore', '.gitattributes', '.gitmodules', 'scratch', 'node_modules', '.plan.lock', 'project.json.record.lock',
]);

function baselineAssetPath(path: string, windRefusal = false): boolean {
  const parts = path.toLowerCase().split('/');
  const windEvidence = windRefusal && path.startsWith('evidence/wind/');
  return !BASELINE_PROJECT_FILES.has(parts[0]!) && !/[\\:\0\r\n]/.test(path) && !/[\uD800-\uDFFF]/u.test(path)
    && parts.every((part, index) => part && part !== '.' && part !== '..'
      && (!BASELINE_RESERVED.has(part) || (part === 'scratch' && windEvidence && index >= 4))
      && !part.startsWith('.rig-create-'));
}

type BaselineBinding = StepBinding & { question?: string };

type BaselineRecordBindingSpec = {
  readonly kind: string;
  readonly select: (project: JsonObject) => readonly (Json | undefined)[];
};

function baselineBinding(value: Json | undefined): StepBinding | undefined {
  if (!isObject(value) || typeof value.path !== 'string' || typeof value.sha256 !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.sha256)) return;
  return { path: value.path, sha256: value.sha256 };
}

function nestedBindings(value: Json | undefined, out: Json[] = []): Json[] {
  if (Array.isArray(value)) {
    for (const item of value) nestedBindings(item, out);
    return out;
  }
  if (!isObject(value)) return out;
  if (baselineBinding(value)) out.push(value);
  for (const child of Object.values(value)) nestedBindings(child, out);
  return out;
}

const BASELINE_RECORD_BINDING_SPECS: readonly BaselineRecordBindingSpec[] = [
  { kind: 'inputs', select: project => asArray(project.inputs) },
  {
    kind: 'review_acts',
    select: project => asArray(project.review_acts).filter(isObject).flatMap(row => {
      const items: (Json | undefined)[] = [row.bust_config];
      if (typeof row.sha256 === 'string' && typeof row.bytes === 'string') {
        const parsed = jsonObject(Buffer.from(row.bytes, 'utf8'));
        const selector = isObject(parsed?.source) && isObject(parsed.source.selector) ? parsed.source.selector : undefined;
        if (selector?.kind === 'rig' && Number.isSafeInteger(selector.version) && Number(selector.version) > 0) {
          items.push({ path: retainedRigActPath(Number(selector.version), row.sha256), sha256: row.sha256 });
        } else if (selector?.kind === 'current' && selector.output === 'rig' && row.kind === 'comments' && baselineBinding(row.bust_config)) {
          items.push({ path: retainedCurrentRigActPath(row.sha256), sha256: row.sha256 });
        }
      }
      return items;
    }),
  },
  { kind: 'comment_closures', select: project => asArray(project.comment_closures).filter(isObject).flatMap(row => asArray(row.after)) },
  { kind: 'corrections', select: project => nestedBindings(project.corrections) },
  { kind: 'diff_map', select: project => (isObject(project.diff_map) ? [project.diff_map.report] : []) },
  {
    kind: 'derived',
    select: project => asArray(project.derived).filter(isObject).flatMap(entry => {
      const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
      const folder = typeof entry.path === 'string' ? entry.path.replace(/\/+$/, '') : undefined;
      const outputs = entry.kind === 'run' && folder !== undefined
        ? asArray(entry.members).filter(isObject).map(member => ({
          path: `${folder}/${String(member.path ?? '')}`,
          sha256: member.sha256 ?? null,
        }))
        : [entry];
      return [...sources, ...outputs, entry.receipt];
    }),
  },
  { kind: 'intake', select: project => (isObject(project.intake) ? asArray(project.intake.reports).filter(isObject).map(row => row.report) : []) },
  {
    kind: 'checkpoint_evidence',
    select: project => (isObject(project.plan)
      ? asArray(project.plan.checkpoint_evidence).filter(isObject).flatMap(packet => [...asArray(packet.tiles), packet.table])
      : []),
  },
  { kind: 'signoffs', select: project => asArray(project.signoffs).filter(isObject).map(row => row.structure) },
  { kind: 'amendments', select: project => asArray(project.amendments).filter(isObject).flatMap(row => asArray(row.changes)) },
  { kind: 'collection_binding', select: project => [project.collection_binding] },
  { kind: 'advances', select: project => asArray(project.advances).filter(isObject).map(row => row.parts_check) },
];

function baselineSecondaryPaths(...records: (JsonObject | undefined)[]): string[] {
  const paths = new Set<string>();
  const collect = (value: Json | undefined): void => {
    const binding = baselineBinding(value);
    if (binding && baselineAssetPath(binding.path)) paths.add(binding.path);
  };
  for (const project of records) {
    if (!project) continue;
    const items = collectItems(project, { collection: null });
    const intake = intakeItem(project);
    if (intake) items.push(intake);
    for (const item of items) {
      collect(item.record.pending_options);
      for (const answer of [item.raw, ...asArray(item.record.history)].filter(isObject)) {
        if (isObject(answer.choice) && answer.choice.spec === CHOICE_SPEC) collect(answer.choice.set);
      }
    }
    for (const entry of asArray(project.derived).filter(isObject)) collect(entry.receipt);
  }
  return [...paths];
}

function baselineRecordBindings(
  records: readonly (JsonObject | undefined)[],
  readBlob?: (path: string) => Buffer | undefined,
): Map<string, BaselineBinding[]> {
  const bindings = new Map<string, BaselineBinding[]>();
  const add = (value: Json | undefined, question?: string, windRefusal = false): StepBinding | undefined => {
    const binding = baselineBinding(value);
    if (!binding || !baselineAssetPath(binding.path, windRefusal)) return;
    if (question !== undefined && /^(?:derived|outputs)(?:\/|$)/i.test(binding.path)) return;
    const entries = bindings.get(binding.path) ?? [];
    entries.push({ ...binding, question });
    bindings.set(binding.path, entries);
    return binding;
  };
  const verifiedJson = (binding: StepBinding | undefined): JsonObject | undefined => {
    if (!binding || !readBlob) return;
    const bytes = readBlob(binding.path);
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== binding.sha256) return;
    return jsonObject(bytes);
  };
  const addOptionSetChildren = (value: Json | undefined, question: string): void => {
    const binding = add(value, question);
    const set = verifiedJson(binding);
    if (set?.schema !== OPTIONS_SPEC || set.question !== question) return;
    for (const scene of optionSetCameraScenes(set)) add(scene);
    for (const evidence of optionSetWindRefusalBindings(set)) add(evidence, undefined, true);
    if (isObject(set.context) && set.context.kind === 'current-parts') add(set.context.structure);
  };
  for (const project of records) {
    if (!project) continue;
    const items = collectItems(project, { collection: null });
    const intake = intakeItem(project);
    if (intake) items.push(intake);
    for (const item of items) {
      addOptionSetChildren(item.record.pending_options, item.id);
      for (const answer of [item.raw, ...asArray(item.record.history)].filter(isObject)) {
        if (isObject(answer.choice) && answer.choice.spec === CHOICE_SPEC) addOptionSetChildren(answer.choice.set, item.id);
        if (item.id === 'post_composition') for (const scene of answerCameraScenes(answer)) add(scene);
      }
    }
    const interview = project.interview;
    for (const plan of asArray(isObject(interview) ? interview.step_plans : undefined).filter(isObject)) {
      if (plan.schema !== STEP_PLAN_SCHEMA || !PLAN_STEPS.some(step => step === plan.step) || !baselineBinding(plan)
        || !Number.isSafeInteger(plan.bytes) || Number(plan.bytes) <= 0 || typeof plan.by !== 'string' || !plan.by.trim()
        || typeof plan.at !== 'string' || !Number.isFinite(parseStrictIsoClock(plan.at)) || !Array.isArray(plan.feedback)
        || !Array.isArray(plan.inputs) || !Array.from(plan.inputs).every(input => baselineBinding(input))) continue;
      add(plan);
      // plan propose stores registered inputs and --input together, with no source marker.
      for (const input of plan.inputs) add(input);
    }
    if (isObject(project.current)) {
      for (const kind of CURRENT_KINDS) {
        const node = project.current[kind];
        if (isObject(node) && !currentShapeFindings(kind, node, project).length) {
          for (const file of asArray(node.files)) add(file);
          if (node.adopted === undefined) {
            for (const input of asArray(node.built_from)) add(input);
            if (kind === 'parts' && isObject(node.ledger)) add(node.ledger.report);
          }
        }
      }
    }
    for (const { select } of BASELINE_RECORD_BINDING_SPECS) {
      for (const candidate of select(project)) add(candidate);
    }
    for (const entry of asArray(project.derived).filter(isObject)) {
      const receipt = baselineBinding(entry.receipt);
      const parsed = verifiedJson(receipt && baselineAssetPath(receipt.path) ? receipt : undefined);
      for (const extra of derivedReceiptExtraBindings(entry, parsed)) add(extra);
    }
  }
  return bindings;
}

function jsonObject(bytes: Buffer | undefined): JsonObject | undefined {
  if (!bytes) return;
  try {
    return decodeRecordObject(bytes);
  } catch { /* Malformed, invalid UTF-8, or ambiguous JSON supplies no bindings. */ }
}

function baselineRecord(bytes: Buffer | undefined): JsonObject | undefined {
  const record = jsonObject(bytes);
  if (record?.schema === PROJECT_SCHEMA) return record;
}

function matchingBaselineHash(bindings: readonly BaselineBinding[], bytes: Buffer): string | undefined {
  const hash = createHash('sha256').update(bytes).digest('hex');
  for (const binding of bindings) {
    if (binding.sha256 !== hash) continue;
    if (binding.question === undefined) return hash;
    const set = jsonObject(bytes);
    if (set?.schema === OPTIONS_SPEC && set.question === binding.question) return hash;
  }
}

function baselineTreeEntries(dir: string, commit: string, paths: readonly string[]): Map<string, { mode: string; oid: string }> {
  return new Map(pathsFrom(gitRead(dir, ['ls-tree', '-z', commit, '--', ...paths])).flatMap(entry => {
    const match = /^(\d+) \w+ ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
    return match ? [[match[3]!, { mode: match[1]!, oid: match[2]! }]] : [];
  }));
}

function baselineBlob(dir: string, entry: { mode: string; oid: string } | undefined): Buffer | undefined {
  if (!entry || !/^100(?:644|755)$/.test(entry.mode)) return;
  const result = spawnGitSync(['cat-file', 'blob', entry.oid], { cwd: dir, optionalLocks: false });
  const spawnErr = gitSpawnError(result);
  if (spawnErr || result.status !== 0) {
    throw new Error(spawnErr || result.stderr?.toString('utf8').trim() || 'Git could not read the baseline blob');
  }
  return result.stdout;
}

/** Verify added baseline paths against the exact contents of the commit and its parent record. */
export function baselineCommitMatches(dir: string, commit: string, parent: string | undefined, assets: ReadonlyMap<string, string>): boolean {
  if (!assets.size) return true;
  // Wind citations may retain the candidate's original scratch/ path under evidence/wind/.
  // The binding census below still requires a verified option set and exact artifact bytes.
  if ([...assets.keys()].some(path => !baselineAssetPath(path, true))) return false;
  const tree = baselineTreeEntries(dir, commit, ['project.json', ...assets.keys()]);
  const parentTree = parent ? baselineTreeEntries(dir, parent, ['project.json']) : new Map<string, { mode: string; oid: string }>();
  const currentRecord = baselineRecord(baselineBlob(dir, tree.get('project.json')));
  const previousRecord = baselineRecord(baselineBlob(dir, parentTree.get('project.json')));
  const secondary = baselineSecondaryPaths(currentRecord, previousRecord).filter(path => !tree.has(path));
  const extraCommitTree = secondary.length ? baselineTreeEntries(dir, commit, secondary) : new Map<string, { mode: string; oid: string }>();
  const extraParentTree = parent && secondary.length ? baselineTreeEntries(dir, parent, secondary) : new Map<string, { mode: string; oid: string }>();
  const blobCache = new Map<string, Buffer | undefined>();
  const readBlob = (path: string): Buffer | undefined => {
    if (blobCache.has(path)) return blobCache.get(path);
    const bytes = baselineBlob(dir, tree.get(path) ?? extraCommitTree.get(path) ?? extraParentTree.get(path));
    blobCache.set(path, bytes);
    return bytes;
  };
  const bindings = baselineRecordBindings([currentRecord, previousRecord], readBlob);
  for (const [path, declared] of assets) {
    const candidates = bindings.get(path);
    const bytes = candidates && baselineBlob(dir, tree.get(path));
    if (!candidates || !bytes || matchingBaselineHash(candidates, bytes)?.slice(0, 12) !== declared) return false;
  }
  return true;
}

export function baselineWorktreeFile(dir: string, path: string): string | undefined {
  if (!path || path.startsWith('/') || /[\\:\0\r\n]/.test(path) || /[\uD800-\uDFFF]/u.test(path)) return;
  const parts = path.split('/');
  if (parts.some(part => !part || part === '.' || part === '..')) return;
  const name = parts.pop()!;
  for (const part of parts) {
    if (!worktreeEntry(dir, part)?.isDirectory()) return;
    dir = join(dir, part);
    if (worktreeEntry(dir, '.git')) return;
  }
  if (worktreeEntry(dir, name)?.isFile()) return join(dir, name);
}

/** Select only changed, non-ignored regular files whose working bytes match a record binding. */
export function baselineBoundAssetHashes(dir: string, head: string | undefined): Map<string, string> {
  const working = baselineWorktreeFile(dir, 'project.json');
  const previous = head ? baselineTreeEntries(dir, head, ['project.json']).get('project.json') : undefined;
  const currentRecord = baselineRecord(working ? readFileSync(working) : undefined);
  const previousRecord = baselineRecord(baselineBlob(dir, previous));
  const secondary = baselineSecondaryPaths(currentRecord, previousRecord);
  const headSecondary = head && secondary.length ? baselineTreeEntries(dir, head, secondary) : new Map<string, { mode: string; oid: string }>();
  const readBlob = (path: string): Buffer | undefined => {
    const full = baselineWorktreeFile(dir, path);
    if (full) return readFileSync(full);
    return baselineBlob(dir, headSecondary.get(path));
  };
  const bindings = baselineRecordBindings([currentRecord, previousRecord], readBlob);
  const files = new Map([...bindings.keys()].flatMap(path => {
    const full = baselineWorktreeFile(dir, path);
    return full ? [[path, full] as const] : [];
  }));
  if (!files.size) return new Map();
  // check-ignore reads filenames from stdin and rejects pathspec magic, including the global literal flag.
  const ignored = projectGit(dir, ['--no-literal-pathspecs', 'check-ignore', '--no-index', '-z', '--stdin'],
    `${[...files.keys()].join('\0')}\0`);
  if (ignored.status !== 0 && ignored.status !== 1) throw new Error(gitFailure(ignored));
  for (const path of pathsFrom(ignored.stdout)) files.delete(path);
  const candidates = [...files.keys()];
  const staged = exactDiff(dir, ['--cached'], candidates);
  const pending = new Set([...staged, ...exactChanges(dir, candidates, staged)].map(entry => entry.path));
  const hashes = new Map<string, string>();
  for (const path of pending) {
    const hash = matchingBaselineHash(bindings.get(path)!, readFileSync(files.get(path)!));
    if (hash !== undefined) hashes.set(path, hash);
  }
  return hashes;
}

export function assertBaselineNamespace(dir: string, head: string | undefined, paths: readonly string[]): void {
  if (!paths.length) return;
  const files = new Set(paths);
  const indexed = listPaths(dir, ['--cached'], paths);
  const tree = head ? baselineTreeEntries(dir, head, paths) : new Map<string, { mode: string }>();
  const collisions = indexed.filter(path => !files.has(path));
  for (const [path, entry] of tree) {
    if (!files.has(path) || !/^100(?:644|755)$/.test(entry.mode)) collisions.push(path);
  }
  const parents = new Set<string>();
  for (const file of paths) {
    for (let path = posix.dirname(file); path !== '.'; path = posix.dirname(path)) parents.add(path);
  }
  if (parents.size) {
    const prefix = gitRead(dir, ['rev-parse', '--show-prefix']).replace(/\r?\n$/, '');
    // Exact object expressions avoid scanning the files beneath each parent directory.
    const queries = [...parents].flatMap(path => [
      ...(head ? [{ path, ref: `${head}:${prefix}${path}`, treeAllowed: true }] : []),
      ...[0, 1, 2, 3].map(stage => ({ path, ref: `:${stage}:${prefix}${path}`, treeAllowed: false })),
    ]);
    const rows = gitRead(dir, ['cat-file', '--batch-check=%(objecttype)'], `${queries.map(query => query.ref).join('\n')}\n`).split('\n');
    for (const [i, { path, ref, treeAllowed }] of queries.entries()) {
      if (rows[i] !== `${ref} missing` && !(treeAllowed && rows[i] === 'tree')) collisions.push(path);
    }
  }
  if (collisions.length) {
    refuse('PROJECT_COMMIT_DIRTY', `${[...new Set(collisions)].map(quote).join(', ')}: overlaps a different Git entry; resolve the file or directory changes before retrying history baseline`);
  }
}
