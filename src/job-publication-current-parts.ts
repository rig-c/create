import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import type { partsFileReferences } from '@rig-c/parts/src/parts.ts';
import { asArray, isObject } from './job-publication-json.ts';
import { publicationFile, type FileSeal } from './job-publication-files.ts';
import { publicationPartIds } from './job-publication-inventory.ts';
import { Refusal, refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

interface PartsReaders {
  readonly partsConfigPath: typeof import('./current.ts').partsConfigPath;
  readonly jobHash: (bytes: Buffer) => string;
  readonly partsEnumerator: { version: string; enumerate: typeof partsFileReferences };
}

/** Review requires a config when declaring a painting. Use only a verifiable assembly binding. */
function currentPartsPublicationConfig({ partsConfigPath, jobHash }: PartsReaders, root: string, node: JsonObject, seals: ReadonlyMap<string, string>): FileSeal | undefined {
  const replacement = isObject(node.replacement) ? node.replacement.assembly_config : undefined;
  const configPath = isObject(node.run) && typeof node.run.path === 'string' && seals.get(node.run.path) === node.run.sha256
    ? partsConfigPath(root, node) : undefined;
  const binding = isObject(replacement) ? replacement : asArray(node.built_from).filter(isObject).find(row => row.path === configPath);
  if (typeof binding?.path !== 'string' || typeof binding.sha256 !== 'string') return undefined;
  try {
    if (jobHash(publicationFile(root, binding.path)) === binding.sha256) return { path: binding.path, sha256: binding.sha256 };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
  }
  return undefined;
}

export function inspectCurrentParts(
  readers: PartsReaders, root: string, node: JsonObject, revision: string,
  painting: { file: FileSeal; reference: JsonObject } | undefined,
  seals: ReadonlyMap<string, string>, addSeal: (path: string, sha256: string) => Buffer,
) {
  const { partsEnumerator, jobHash } = readers;
  const label = 'current.parts';
  const manifests = [...seals.keys()].filter(path => path === 'outputs/parts/rig/parts.json' || /\/(?:rig|out)\/parts\.json$/.test(path));
  if (manifests.length !== 1) {
    refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: expected one recorded parts manifest in ${label}.files; rerun rig-create record parts`);
  }
  const manifestPath = manifests[0]!;
  const manifestBuf = publicationFile(root, manifestPath);
  const directory = dirname(join(root, manifestPath));
  const partIds = publicationPartIds(manifestBuf, manifestPath);
  let enumerated: ReturnType<typeof partsFileReferences>;
  try { enumerated = partsEnumerator.enumerate(directory); }
  catch { refuse('JOB_PUBLICATION_INVALID', `project.json.${label}: official Parts enumeration refused ${manifestPath}; restore the recorded parts output before publishing`); }
  const images = enumerated.map(row => {
    const rel = relative(root, resolve(directory, row.path)).split(sep).join('/');
    const sha256 = jobHash(publicationFile(root, rel));
    addSeal(rel, sha256);
    return { ...row, sha256, projectPath: rel };
  });
  const references: JsonObject[] = images.map((image, index) => ({
    id: `image-${index}`,
    label: `${image.role} ${image.path}`,
    type: 'image',
    path: image.projectPath,
  }));
  if (painting && !images.some(image => image.role === 'painting')) {
    references.unshift(painting.reference);
  }
  const legacyManifest = {
    schema: 'rig-review/1',
    id: 'create',
    revision,
    title: 'current parts',
    references,
    animations: [],
    checkpoints: [],
    authoring: [],
    panels: {
      schema: 'rig-review/panels@1',
      left: ['parts.list'],
      stage: ['parts.canvas'],
      toolbar: ['parts.layers'],
      side: ['parts.issues', 'act.submit'],
    },
  };
  const sealedFiles = () => [...seals].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, sha256]) => ({ path, sha256 }));
  const config = painting ? currentPartsPublicationConfig(readers, root, node, seals) : undefined;
  const producer = config && painting ? { config: config.path, parts: posix.dirname(manifestPath), source: painting.file.path } : undefined;
  const legacy = producer ? { bytes: Buffer.from(`${JSON.stringify(legacyManifest, null, 2)}\n`), closureFiles: sealedFiles() } : undefined;
  if (config) addSeal(config.path, config.sha256);
  const manifest = producer ? { ...legacyManifest, producer } : legacyManifest;
  return {
    manifestBytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    ...(legacy ? { legacyManifest: legacy } : {}),
    parts: {
      enumeratorVersion: partsEnumerator.version,
      manifest: { path: manifestPath, sha256: jobHash(manifestBuf) },
      images: images.map(({ role, path, sha256 }) => ({ role, path, sha256 })),
    },
    partIds,
    closureFiles: sealedFiles(),
  };
}
