import { relative, resolve, sep } from 'node:path';
import { asArray, isObject, publicationObject } from './job-publication-json.ts';
import { publicationFile, type FileSeal } from './job-publication-files.ts';
import type { Json, JsonObject } from './templates.ts';

interface StackReaders {
  readonly diffStackCandidates: (path: string) => string[];
  readonly reportShape: (report: JsonObject) => boolean;
  readonly acceptsPartsCheck: (binding: JsonObject, index: number) => boolean;
  readonly pngDimensions: (bytes: Buffer, path: string) => { width: number; height: number };
  readonly jobHash: (bytes: Buffer) => string;
}

function stackPaths({ diffStackCandidates }: StackReaders, root: string, manifestPath: string): string[] {
  return diffStackCandidates(resolve(root, manifestPath)).map(file => relative(root, file).split(sep).join('/'));
}

function retainedReport({ jobHash }: StackReaders, root: string, binding: Json | undefined): JsonObject | undefined {
  if (!isObject(binding) || typeof binding.path !== 'string' || typeof binding.sha256 !== 'string') return;
  try {
    const bytes = publicationFile(root, binding.path);
    return jobHash(bytes) === binding.sha256 ? publicationObject(bytes, binding.path) : undefined;
  } catch { return undefined; }
}

function stackBindings(readers: StackReaders, root: string, project: JsonObject, draft: JsonObject, partsPath: string, candidates: string[]): JsonObject[] {
  const onCandidate = (row: JsonObject) => typeof row.path === 'string' && candidates.includes(row.path);
  const bound = asArray(draft.files).filter(isObject).filter(onCandidate);
  if (bound.length) return bound;

  // The shared map belongs to the stack named by the producer, not the draft currently being published.
  const maps = [project.diff_map, ...asArray(project.signoffs).filter(isObject)
    .filter(row => row.stage === 'parts-review' && row.checkpoint === null && row.draft_id === draft.id)
    .map(row => row.diff_map)];
  const measured = maps.filter(isObject).flatMap(map => {
    const report = retainedReport(readers, root, map.report);
    if (!report || !readers.reportShape(report) || !isObject(report.stack) || typeof report.stack.path !== 'string') return [];
    const row = { path: relative(root, resolve(root, report.stack.path)).split(sep).join('/'), sha256: report.stack.sha256 };
    return onCandidate(row) ? [row] : [];
  });
  if (measured.length) return measured;

  const partFiles = asArray((draft.parts as JsonObject).files).filter(isObject);
  const manifest = partFiles.find(row => row.path === `${partsPath}/parts.json`);
  const audited = manifest ? asArray(project.advances).flatMap((move, index) => {
    if (!isObject(move) || move.from_stage !== 'parts' || move.stage !== 'parts-review') return [];
    const binding = move.parts_check;
    if (!isObject(binding) || binding.parts !== partsPath || !readers.acceptsPartsCheck(binding, index)) return [];
    const report = retainedReport(readers, root, binding);
    const inputs = asArray(report?.inputs).filter(isObject).filter(row => row.status === 'read');
    if (!inputs.some(row => row.path === 'parts.json' && row.sha256 === manifest.sha256)) return [];
    return inputs.filter(row => row.path === 'recomposite_rig.png')
      .map(row => ({ path: `${partsPath}/${String(row.path)}`, sha256: row.sha256 }));
  }) : [];
  return [...partFiles.filter(onCandidate), ...audited];
}

export function sealedStack(readers: StackReaders, root: string, project: JsonObject, draft: JsonObject, rigSize: Json | undefined): FileSeal {
  if (!isObject(draft.parts) || typeof draft.parts.path !== 'string') throw Error('missing retained parts path');
  const partsPath = draft.parts.path;
  const candidates = stackPaths(readers, root, `${partsPath}/parts.json`);
  const bound = stackBindings(readers, root, project, draft, partsPath, candidates);
  const row = bound[0];
  if (!row || typeof row.path !== 'string' || typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) {
    throw Error(`no bound SHA-256 for ${candidates.join(' or ')}`);
  }
  if (bound.some(other => other.path !== row.path || other.sha256 !== row.sha256)) throw Error('conflicting retained recomposite identities');
  const { path, sha256 } = row;
  const bytes = publicationFile(root, path);
  if (readers.jobHash(bytes) !== sha256) throw Error(`${path} differs from its bound SHA-256`);
  const { width, height } = readers.pngDimensions(bytes, path);
  if (bytes[24] !== 8 || bytes[25] !== 6 || bytes[28] !== 0) throw Error(`${path} requires a noninterlaced RGBA8 producer PNG`);
  if (!Array.isArray(rigSize) || width !== rigSize[0] || height !== rigSize[1]) throw Error(`${path} does not match the current rig_size`);
  return { path, sha256 };
}
