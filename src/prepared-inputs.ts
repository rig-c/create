import { createHash, randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { lstatSync, readdirSync, readFileSync } from './check-reads.ts';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { asArray, isObject, readJsonObject, type Ctx } from './check.ts';
import { literalFile } from './choices.ts';
import { acquireBoundJobWrite } from './job-writer.ts';
import { FLATTEN_PAINTING, opaquePaintingCanvas, type CanvasSize } from './painting-opacity.ts';
import { sourceSha256, type FileBinding } from './parts-verdict.ts';
import { checkDerivedReceipt, checkPlateRegistrations, derivedReceiptExtraBindings, maskReceiptSpec, MASK_RECEIPT_SPECS, readDerivedReceipt } from './plate-receipt.ts';
import { toolSubject } from './history-subjects.ts';
import { assertCleanProjectStep, commitToolWrite } from './project-step-commit.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { assertNotScratchBinding } from './scratch-bindings.ts';
import { trackableBoundPaths } from './structure.ts';
import type { Json, JsonObject } from './templates.ts';
import { eligibleBoundPaths } from './writer-commit-paths.ts';

const nonempty = (v: Json | undefined): v is string => typeof v === 'string' && v.trim() !== '';
const hex = (v: Json | undefined): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v);
const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const memberPath = (v: Json | undefined): v is string =>
  nonempty(v) && !isAbsolute(v) && !v.includes('\\') && v.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const joinMember = (folder: string, member: string): string => `${folder.replace(/\/+$/, '')}/${member}`;

export function derivedTime(value: Json | undefined): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  const at = Date.parse(value);
  const day = Date.parse(value.slice(0, 10));
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value.slice(0, 10) ? at : NaN;
}

class RunMemberUnreadable extends Error {
  readonly rel: string;
  readonly memberPath: string;
  constructor(folder: string, rel: string) {
    const full = joinMember(folder, rel);
    super(full);
    this.rel = rel;
    this.memberPath = full;
  }
}

function inside(dir: string, path: string): boolean {
  const rel = relative(dir, resolve(dir, path));
  return !isAbsolute(path) && rel !== '' && rel !== 'project.json' && rel !== '..' && !rel.startsWith(`..${sep}`);
}

/** Whether a project-relative path names the folder itself or anything under it. */
function underFolder(dir: string, folder: string, path: string): boolean {
  const rel = relative(resolve(dir, folder), resolve(dir, path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function readHash(dir: string, path: string): string {
  return hash(readFileSync(resolve(dir, path)));
}

export function hashRunFolder(dir: string, folder: string, readLayersManifest?: (bytes: Buffer) => void): { members: FileBinding[]; sha256: string } {
  const root = resolve(dir, folder);
  if (!lstatSync(root).isDirectory()) throw new Error(`${folder} is not a directory`);
  const members: FileBinding[] = [];
  const walk = (prefix: string): void => {
    const current = prefix ? resolve(root, prefix) : root;
    let names: string[];
    try { names = readdirSync(current).sort(); }
    catch (error) {
      if (prefix) throw new RunMemberUnreadable(folder, prefix);
      throw error;
    }
    for (const name of names) {
      const rel = prefix ? `${prefix}/${name}` : name;
      const target = resolve(root, rel);
      let info;
      try { info = lstatSync(target); }
      catch { throw new RunMemberUnreadable(folder, rel); }
      if (info.isDirectory()) walk(rel);
      else if (info.isFile()) {
        try {
          const bytes = readFileSync(target);
          members.push({ path: rel, sha256: hash(bytes) });
          if (rel === 'layers.json') readLayersManifest?.(bytes);
        }
        catch { throw new RunMemberUnreadable(folder, rel); }
      } else {
        throw new RunMemberUnreadable(folder, rel);
      }
    }
  };
  walk('');
  members.sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')));
  return { members, sha256: sourceSha256(members) };
}

type CheckedFile = { record: JsonObject; at: string; optional: boolean };

export const DERIVED_LAYERS_SOURCE_MISMATCH = 'DERIVED_LAYERS_SOURCE_MISMATCH';
const DERIVED_RUN_MISSING_LAYERS = 'DERIVED_RUN_MISSING_LAYERS';
const LAYERS_RUN_FILE_GUIDANCE = "Pass each Layers run folder containing 'layers.json' separately to --file.";

type LayersExportSource =
  | ({ kind: 'psd' } & FileBinding)
  | ({ kind: 'wrapper' } & FileBinding)
  | { kind: 'invalid-psd' };

export function layersExportSource(bytes: Buffer): LayersExportSource | undefined {
  let manifest: Json;
  try { manifest = JSON.parse(bytes.toString('utf8')) as Json; } catch { return undefined; }
  if (!isObject(manifest) || !isObject(manifest.source)) return undefined;
  const source = manifest.source;
  if (!nonempty(source.path) || !hex(source.sha256)
      || source.sha256 !== source.sha256.toLowerCase() || !nonempty(source.parts_version)
      || source.command !== 'rig-parts layers --export') {
    if (source.format === 'psd') return { kind: 'invalid-psd' };
    return undefined;
  }
  if (source.format === 'psd') return { kind: 'psd', path: source.path, sha256: source.sha256 };
  // The wrapper receipt hashes its manifest. It carries no painting binding.
  if (source.format === 'wrapper-directory') return { kind: 'wrapper', path: joinMember(source.path, 'layers.json'), sha256: source.sha256 };
  if (source.format === 'layers.json') return { kind: 'wrapper', path: source.path, sha256: source.sha256 };
}

/** Return the optional prepared result's bytes only when its hash matches. */
function verifySourceFiles(ctx: Pick<Ctx, 'dir' | 'refusals' | 'warnings'>, files: CheckedFile[], entry: JsonObject): Buffer | undefined {
  let result: Buffer | undefined;
  for (const { record, at, optional } of files) {
    const name = record.path as string;
    let bytes: Buffer;
    try { bytes = readFileSync(resolve(ctx.dir, name)); } catch (error) {
      if (optional && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        ctx.warnings.push({ code: 'DERIVED_RESULT_MISSING', path: `${at}.path`, message: `${at}: '${name}' is absent; regenerate with the recorded operation: ${entry.operation as string}` });
        continue;
      }
      ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${at}.path`, message: `${at}: cannot read '${name}'; restore the recorded file` });
      continue;
    }
    if (hash(bytes) !== (record.sha256 as string).toLowerCase()) ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${at}.sha256`, message: `${at}: '${name}' no longer matches its recorded sha256` });
    else if (optional) result = bytes;
  }
  return result;
}

function checkRunEntry(ctx: Pick<Ctx, 'dir' | 'refusals' | 'warnings'>, entry: JsonObject, path: string, sourceFiles: CheckedFile[]): void {
  const rawMembers = entry.members;
  if (
    sourceFiles.length === 0
    || (entry.operation !== undefined && !nonempty(entry.operation))
    || !nonempty(entry.path)
    || !inside(ctx.dir, entry.path)
    || !hex(entry.sha256)
    || sourceFiles.some(({ record }) => !nonempty(record.path) || !inside(ctx.dir, record.path) || !hex(record.sha256))
    || sourceFiles.some(({ record }) => typeof record.path === 'string' && underFolder(ctx.dir, entry.path as string, record.path))
    || !Array.isArray(rawMembers)
    || !rawMembers.every((m): m is JsonObject => isObject(m) && memberPath(m.path) && hex(m.sha256))
  ) {
    ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: run needs source or sources { path, sha256 }, sorted members [{ path, sha256 }], and run folder path and sha256; paths are distinct project-relative paths other than project.json` });
    return;
  }
  const members = rawMembers.map((m) => ({ path: m.path as string, sha256: (m.sha256 as string).toLowerCase() }));
  if (!members.every((m, idx) => idx === 0 || Buffer.compare(Buffer.from(members[idx - 1]!.path, 'utf8'), Buffer.from(m.path, 'utf8')) < 0)) {
    ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: run members must be sorted by unique path` });
    return;
  }
  if (!members.some((m) => m.path === 'layers.json')) {
    ctx.refusals.push({ code: DERIVED_RUN_MISSING_LAYERS, path, message: `${path}: run folder '${entry.path}' must contain 'layers.json'` });
    return;
  }
  verifySourceFiles(ctx, sourceFiles, entry);
  const folder = entry.path;
  let actualRun: { members: FileBinding[]; sha256: string };
  try {
    actualRun = hashRunFolder(ctx.dir, folder);
  } catch (error) {
    if (error instanceof RunMemberUnreadable) {
      const idx = members.findIndex((m) => m.path === error.rel);
      const at = idx >= 0 ? `${path}.members[${idx}]` : path;
      ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${at}.path`, message: `${at}: cannot read '${error.memberPath}'; restore the recorded file` });
      return;
    }
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      if (sourceSha256(members) !== entry.sha256.toLowerCase()) {
        ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: run sha256 does not match the digest of its recorded members` });
        return;
      }
      const regen = nonempty(entry.operation) ? `regenerate with the recorded operation: ${entry.operation}` : 'regenerate the recorded run';
      ctx.warnings.push({ code: 'DERIVED_RESULT_MISSING', path: `${path}.path`, message: `${path}: '${folder}' is absent; ${regen}` });
      return;
    }
    ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${path}.path`, message: `${path}: cannot read '${folder}'; restore the recorded run folder` });
    return;
  }
  const actualByPath = new Map(actualRun.members.map((m) => [m.path, m.sha256]));
  const recordedPaths = new Set(members.map((m) => m.path));
  let memberMismatch = false;
  members.forEach((m, idx) => {
    const at = `${path}.members[${idx}]`;
    const name = joinMember(folder, m.path);
    const actualSha = actualByPath.get(m.path);
    if (actualSha === undefined) {
      memberMismatch = true;
      ctx.refusals.push({ code: 'DERIVED_FILE_UNREADABLE', path: `${at}.path`, message: `${at}: cannot read '${name}'; restore the recorded file` });
    } else if (actualSha !== m.sha256) {
      memberMismatch = true;
      ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${at}.sha256`, message: `${at}: '${name}' no longer matches its recorded sha256` });
    }
  });
  for (const actualMember of actualRun.members) {
    if (!recordedPaths.has(actualMember.path)) {
      memberMismatch = true;
      const name = joinMember(folder, actualMember.path);
      ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${path}.sha256`, message: `${path}: '${name}' no longer matches its recorded sha256` });
    }
  }
  if (!memberMismatch && actualRun.sha256 !== entry.sha256.toLowerCase()) {
    ctx.refusals.push({ code: 'DERIVED_FILE_CHANGED', path: `${path}.sha256`, message: `${path}: '${folder}' no longer matches its recorded sha256` });
  }
}

interface VerifiedFlattenedPainting extends CanvasSize, FileBinding { sourceSha256: string }

function checkPreparedInput(ctx: Pick<Ctx, 'dir' | 'refusals' | 'warnings'>, entry: JsonObject, path: string,
  painting?: string): VerifiedFlattenedPainting | undefined {
  const before = ctx.refusals.length;
  if (entry.at !== undefined && !Number.isFinite(derivedTime(entry.at))) {
    ctx.refusals.push({ code: 'DERIVED_AT_INVALID', path: `${path}.at`, message: `${path}.at: expected an ISO date-time with a zone; restore the timestamp recorded by derived add` });
  }
  checkDerivedReceipt(ctx, entry, path);
  if (entry.kind !== 'prepared-input' && entry.kind !== 'run') return;
  const maskSpec = entry.kind === 'prepared-input' ? maskReceiptSpec(entry.receipt) : undefined;
  if (maskSpec) {
    if (entry.operation !== undefined && !nonempty(entry.operation)) {
      ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: omit operation for a ${maskSpec} receipt or record non-empty operation text` });
    }
    return;
  }
  const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
  const sourceFiles = sources.map((source, index) => ({
    record: isObject(source) ? source : {},
    at: entry.sources === undefined ? `${path}.source` : `${path}.sources[${index}]`,
    optional: false,
  }));
  if (entry.kind === 'run') {
    checkRunEntry(ctx, entry, path, sourceFiles);
    return;
  }
  const files = [
    ...sourceFiles,
    { record: entry, at: path, optional: true },
  ];
  if (sources.length === 0 || !nonempty(entry.operation) || files.some(({ record }) => !nonempty(record.path) || !inside(ctx.dir, record.path) || !hex(record.sha256)) || sources.some((source) => isObject(source) && typeof source.path === 'string' && typeof entry.path === 'string' && resolve(ctx.dir, source.path) === resolve(ctx.dir, entry.path))) {
    ctx.refusals.push({ code: 'DERIVED_MALFORMED', path, message: `${path}: prepared-input needs operation, source or sources { path, sha256 }, and derived path and sha256; paths are distinct project-relative files other than project.json` });
    return;
  }
  const bytes = verifySourceFiles(ctx, files, entry);
  if (!bytes || ctx.refusals.length !== before || painting === undefined || entry.operation !== FLATTEN_PAINTING
      || entry.receipt !== undefined || sourceFiles.length !== 1
      || (entry.source !== undefined && entry.sources !== undefined)) return;
  const source = sourceFiles[0]!.record;
  if (resolve(ctx.dir, source.path as string) !== resolve(ctx.dir, painting)) return;
  const canvas = opaquePaintingCanvas(bytes);
  if (canvas) return { ...canvas, path: entry.path as string, sha256: (entry.sha256 as string).toLowerCase(),
    sourceSha256: (source.sha256 as string).toLowerCase() };
}

interface PreparedInputs {
  flattenedPainting?: string;
  boundLayers?: string;
  layerInputPaths?: readonly string[];
}

/** Read the PSD binding on a derived record, including runs written before producer receipts. */
export function authoredLayersSource(entry: JsonObject): FileBinding | undefined {
  if (entry.kind !== 'run' || (entry.source !== undefined && entry.sources !== undefined)) return;
  const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
  const source = sources[0];
  if (sources.length === 1 && isObject(source) && nonempty(source.path) && /\.psd$/i.test(source.path) && hex(source.sha256)) {
    return { path: source.path, sha256: source.sha256.toLowerCase() };
  }
}

export function registeredLayersPsdPath(dir: string, project: JsonObject, source: FileBinding): string | undefined {
  const path = relative(dir, resolve(dir, source.path)).split(sep).join('/');
  if (asArray(project.inputs).some(input => isObject(input) && input.path === path
    && hex(input.sha256) && input.sha256.toLowerCase() === source.sha256)) return path;
}

function hasPsdHeader(bytes: Buffer): boolean {
  return bytes.length >= 26 && bytes.toString('ascii', 0, 4) === '8BPS' && bytes.readUInt16BE(4) === 1;
}

/** Only tagged entries carry the prepared file/hash contract. Undated history remains readable. */
export function checkPreparedInputs(ctx: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'>, readLayers: boolean,
  transparent?: CanvasSize & { sha256: string }, readLayerInputs = false): PreparedInputs {
  const painting = typeof ctx.project.painting === 'string' ? ctx.project.painting : undefined;
  const flattened: VerifiedFlattenedPainting[] = [];
  const runs: JsonObject[] = [];
  asArray(ctx.project.derived).forEach((entry, i) => {
    if (!isObject(entry)) return;
    const before = ctx.refusals.length + ctx.warnings.length;
    const result = checkPreparedInput(ctx, entry, `derived[${i}]`, painting);
    if (result) flattened.push(result);
    if ((readLayers || readLayerInputs) && entry.kind === 'run' && before === ctx.refusals.length + ctx.warnings.length) runs.push(entry);
  });
  checkPlateRegistrations(ctx);

  const selected = transparent && flattened.find(candidate => candidate.sourceSha256 === transparent.sha256
    && candidate.width === transparent.width && candidate.height === transparent.height);
  let boundLayers: string | undefined;
  let layerInputPaths: readonly string[] | undefined;
  const paintings = new Map<string, string>();
  if (runs.length > 0 && painting !== undefined) {
    const registered = asArray(ctx.project.inputs).find(input => isObject(input) && input.path === painting && hex(input.sha256));
    if (isObject(registered) && hex(registered.sha256)) paintings.set(resolve(ctx.dir, painting), registered.sha256.toLowerCase());
    if (selected) paintings.set(resolve(ctx.dir, selected.path), selected.sha256);
  }
  for (const entry of runs) {
    if (typeof entry.path !== 'string') continue;
    const folder = relative(ctx.dir, resolve(ctx.dir, entry.path)).split(sep).join('/');
    const isLayerInputFolder = readLayerInputs && folder === 'inputs/layers';
    if (!readLayers && !isLayerInputFolder) continue;
    const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
    const fromPainting = sources.every(source => isObject(source) && typeof source.path === 'string' && hex(source.sha256)
      && paintings.get(resolve(ctx.dir, source.path)) === source.sha256.toLowerCase());
    const psd = authoredLayersSource(entry);
    const psdPath = psd && registeredLayersPsdPath(ctx.dir, ctx.project, psd);
    if (!fromPainting && psdPath === undefined) continue;
    // The existing run check binds every member, including this report. Read its
    // wrapper shape only; Parts owns interpretation of layers and measurements.
    const members = new Map(asArray(entry.members).filter(isObject).map(member => [member.path, member.sha256]));
    const digest = members.get('layers.json');
    if (typeof digest !== 'string') continue;
    try {
      if (!fromPainting && psd && psdPath) {
        const bytes = readFileSync(literalFile(ctx.dir, psdPath));
        if (!hasPsdHeader(bytes) || hash(bytes) !== psd.sha256) continue;
      }
      const file = joinMember(folder, 'layers.json');
      const bytes = readFileSync(literalFile(ctx.dir, file));
      if (hash(bytes) !== digest.toLowerCase()) continue;
      const report = JSON.parse(bytes.toString('utf8')) as Json;
      if (!isObject(report)) continue;
      const { width, height, layers } = report;
      if (typeof width === 'number' && Number.isSafeInteger(width) && width > 0
        && typeof height === 'number' && Number.isSafeInteger(height) && height > 0
        && Array.isArray(layers) && layers.length > 0 && layers.every(layer => isObject(layer)
          && nonempty(layer.name) && memberPath(layer.filename)
          && (members.has(layer.filename) || members.has(`parts/${layer.name}.png`)))) {
        if (readLayers) boundLayers = folder;
        if (isLayerInputFolder) {
          const paths = [...members.keys()].filter(memberPath).map(path => joinMember(folder, path));
          layerInputPaths = psdPath === undefined ? paths : [...paths, psdPath];
        }
      }
    } catch { /* The done row needs a readable, bound report. */ }
  }
  return { flattenedPainting: selected?.path, boundLayers, layerInputPaths };
}

export const DERIVED_HELP = `derived add [<project dir>] --source <file> [--source <file> …] --file <file> [--operation <text>] [--receipt <path>] [--json]
  --operation is required unless --receipt names a mask receipt (${MASK_RECEIPT_SPECS}).
  ${LAYERS_RUN_FILE_GUIDANCE}
  Records an operation already run by another tool, with the files' sha256s.
  Paths are relative to the project. No files are transformed; no stage moves.`;

export function derivedCommand(args: string[], now: number): { stdout: string; exit: number; stderr?: string } {
  if (args[0] !== 'add') refuse('DERIVED_USAGE', DERIVED_HELP, USAGE_EXIT);
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  const sources: string[] = [];
  let json = false;
  for (let i = 1; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === '--json') json = true;
    else if (['--source', '--file', '--operation', '--receipt'].includes(arg)) {
      const value = args[++i];
      if ((arg !== '--source' && opts[arg] !== undefined) || value === undefined || value.startsWith('--') || value.trim() === '') refuse('DERIVED_USAGE', `${arg} needs one non-empty value`, USAGE_EXIT);
      opts[arg] = value;
      if (arg === '--source') sources.push(value);
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `derived add does not take ${arg}`, USAGE_EXIT);
    else positional.push(arg);
  }
  const operation = opts['--operation'];
  const receiptPath = opts['--receipt'];
  const dir = resolve(positional[0] ?? process.cwd());
  const output = opts['--file'];
  let isRun = false;
  if (output !== undefined && inside(dir, output)) {
    try { isRun = lstatSync(resolve(dir, output)).isDirectory(); } catch {}
  }
  if (positional.length > 1 || sources.length === 0 || output === undefined || (!isRun && operation === undefined && receiptPath === undefined)) refuse('DERIVED_USAGE', DERIVED_HELP, USAGE_EXIT);
  const file = resolve(dir, 'project.json');
  const firstRead = readJsonObject(file);
  if (!firstRead.ok) refuse('PROJECT_JSON_INVALID', `${file}: ${firstRead.error}`);
  if (firstRead.value.schema !== 'rig-create/project@0') refuse('SCHEMA_UNKNOWN', 'derived add reads rig-create/project@0');
  const release = acquireBoundJobWrite(dir, undefined, true);
  const tmp = join(dirname(file), `.derived-${process.pid}-${randomUUID()}.tmp`);
  try {
    const read = readJsonObject(file);
    if (!read.ok) refuse('PROJECT_JSON_INVALID', `${file}: ${read.error}`);
    const project = read.value;
    if (project.schema !== 'rig-create/project@0') refuse('SCHEMA_UNKNOWN', 'derived add reads rig-create/project@0');
    if (project.derived !== undefined && !Array.isArray(project.derived)) refuse('DERIVED_MALFORMED', 'derived must be an array');
    if (![...sources, output].every((p) => inside(dir, p)) || sources.some((p) => (isRun ? underFolder(dir, output, p) : resolve(dir, p) === resolve(dir, output)))) refuse('DERIVED_PATH_INVALID', 'source and derived file must be distinct project-relative files other than project.json');
    sources.forEach((p, idx) => assertNotScratchBinding(relative(dir, resolve(dir, p)), sources.length === 1 ? 'derived[].source.path' : `derived[].sources[${idx}].path`));
    assertNotScratchBinding(relative(dir, resolve(dir, output)), 'derived[].path');
    if (receiptPath !== undefined) assertNotScratchBinding(relative(dir, resolve(dir, receiptPath)), 'derived[].receipt.path');
    let receipt: ReturnType<typeof readDerivedReceipt>['binding'] | undefined;
    let receiptReport: JsonObject | undefined;
    if (receiptPath !== undefined) {
      try {
        const parsed = readDerivedReceipt(dir, receiptPath);
        receipt = parsed.binding;
        receiptReport = parsed.report;
      }
      catch (error) { refuse('PLATE_RECEIPT_INVALID', `derived.receipt: ${(error as Error).message}; supply an intact project-relative producer receipt; no record written`); }
    }
    if (!isRun && operation === undefined && !maskReceiptSpec(receipt)) refuse('DERIVED_USAGE', DERIVED_HELP, USAGE_EXIT);
    const inputs = sources.map((p) => {
      try { return { path: p, sha256: readHash(dir, p) }; } catch { refuse('DERIVED_FILE_UNREADABLE', `cannot read '${p}'; no record written`); }
    });
    const toRel = (p: string) => relative(dir, resolve(dir, p)).split(sep).join('/');
    const entries = asArray(project.derived);
    const path = `derived[${entries.length}]`;
    let entry: JsonObject;
    let outputPaths: string[];
    let run: ReturnType<typeof hashRunFolder> | undefined;
    if (isRun) {
      let producerSource: ReturnType<typeof layersExportSource>;
      try { run = hashRunFolder(dir, output, bytes => { producerSource = layersExportSource(bytes); }); }
      catch (error) {
        const failed = error instanceof RunMemberUnreadable ? error.memberPath : output;
        refuse('DERIVED_FILE_UNREADABLE', `cannot read '${failed}'; no record written`);
      }
      const manifest = joinMember(output, 'layers.json');
      if (producerSource?.kind === 'invalid-psd') {
        refuse(DERIVED_LAYERS_SOURCE_MISMATCH, `${path}.path: '${manifest}' has invalid producer source metadata. Restore it or rerun rig-parts layers --export before binding.`);
      }
      if (producerSource) {
        const [input] = inputs;
        const expectedHash = producerSource.sha256;
        const mismatch = producerSource.kind === 'psd'
          ? inputs.length !== 1 || input?.sha256 !== expectedHash || !/\.psd$/i.test(input.path)
          : inputs.some(input => /\.psd$/i.test(input.path) && input.sha256 !== expectedHash);
        if (mismatch) {
          const supplied = inputs.map(input => `${input.path} (${input.sha256})`).join(', ');
          const remedy = producerSource.kind === 'psd'
            ? 'Restore and bind the single registered PSD used for export, or export again from the intended PSD.'
            : 'Bind the run through its verified painting lineage, or export directly from the intended PSD.';
          refuse(DERIVED_LAYERS_SOURCE_MISMATCH, `${path}.source: '${manifest}' records producer input '${producerSource.path}' (sha256 ${expectedHash}), which does not match the supplied source list ${supplied}. ${remedy}`);
        }
      }
      const outRel = toRel(output);
      outputPaths = run.members.map(member => joinMember(outRel, member.path));
      entry = {
        kind: 'run',
        ...(inputs.length === 1 ? { source: inputs[0] as JsonObject } : { sources: inputs }),
        path: output,
        members: run.members,
        sha256: run.sha256,
        ...(operation === undefined ? {} : { operation }),
        ...(receipt === undefined ? {} : { receipt }),
      };
    } else {
      let outputHash: string;
      try { outputHash = readHash(dir, output); } catch { refuse('DERIVED_FILE_UNREADABLE', `cannot read '${output}'; no record written`); }
      outputPaths = [toRel(output)];
      entry = {
        kind: 'prepared-input',
        ...(inputs.length === 1 ? { source: inputs[0] as JsonObject } : { sources: inputs }),
        path: output,
        sha256: outputHash,
        ...(operation === undefined ? {} : { operation }),
        ...(receipt === undefined ? {} : { receipt }),
      };
    }
    const instant = new Date(now);
    entry.at = Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
    const ctx: Pick<Ctx, 'dir' | 'refusals' | 'warnings'> = { dir, refusals: [], warnings: [] };
    checkPreparedInput(ctx, entry, path);
    const finding = ctx.refusals[0];
    if (finding?.code === DERIVED_RUN_MISSING_LAYERS && run) {
      const children = run.members.filter(member => /^[^/]+\/layers\.json$/.test(member.path))
        .map(member => JSON.stringify(joinMember(toRel(output), dirname(member.path))));
      const discovered = children.length ? ` Found run folders: ${children.join(', ')}.` : '';
      refuse(finding.code, `${finding.message}. ${LAYERS_RUN_FILE_GUIDANCE}${discovered}`);
    }
    if (finding) refuse(finding.code, finding.message);
    const psd = authoredLayersSource(entry);
    if (psd && registeredLayersPsdPath(dir, project, psd) === undefined) {
      refuse('DERIVED_PSD_SOURCE_UNREGISTERED', `${path}.source.path: '${psd.path}' does not match a registered inputs path and sha256. Register the PSD with rig-create input add or restore the registered bytes before retrying.`);
    }
    project.derived = [...entries, entry];
    const extraReceiptFiles = derivedReceiptExtraBindings(entry, receiptReport);
    const relSources = sources.map(toRel);
    const assets = [
      ...eligibleBoundPaths([
        ...relSources,
        ...outputPaths,
        ...(receipt === undefined ? [] : [toRel(String(receipt.path))]),
      ]),
      ...trackableBoundPaths(dir, extraReceiptFiles.map(file => toRel(file.path)), { allowPartsOutputs: true }),
    ];
    assertCleanProjectStep(dir, ['project.json']);
    assertCleanProjectStep(dir, assets, true);
    for (const extra of extraReceiptFiles) {
      let actual: string | undefined;
      try { actual = readHash(dir, extra.path); } catch { actual = undefined; }
      if (actual !== extra.sha256) {
        refuse('PLATE_RECEIPT_INVALID', `derived.receipt: raw_output '${extra.path}' changed while validating; supply an intact project-relative producer receipt; no record written`);
      }
    }
    const original = readFileSync(file);
    writeFileSync(tmp, `${JSON.stringify(project, null, 2)}\n`, { flag: 'wx' });
    renameSync(tmp, file);
    const sourceLabel = relSources.length === 1 ? relSources[0]! : `${relSources[0]!} (+${relSources.length - 1})`;
    commitToolWrite(dir, 'derived add', ['project.json', ...assets], original,
      toolSubject('derived add', `${sourceLabel} -> ${toRel(output)}`));
    return {
      stdout: json ? JSON.stringify(entry, null, 2) : `derived: recorded '${sources.join("', '")}' → '${output}' (${operation ?? receipt?.spec ?? 'run'}); stage unchanged`,
      exit: 0,
    };
  } finally {
    rmSync(tmp, { force: true });
    release();
  }
}
