import type { JobPublishedChestLandmark } from '@rig-c/review/job-host';
import { lstatSync, readFileSync, realpathSync } from './check-reads.ts';
import { dirname, join, posix } from 'node:path';
import { shellWord } from './job-acts.ts';
import { jobHash } from './job-outbox.ts';
import { isPublicationPath, partsEnumerator, publicationFile, publicationFilePath, publishedSourcePainting } from './job-publication.ts';
import { Refusal, refuse } from './refusal.ts';
import { asArray, isObject } from './check-context.ts';
import { currentFileBinding, currentRigConfigBinding, currentRigRun } from './current.ts';
import { partsReplacementApi } from './record-replacement.ts';
import type { JsonObject } from './templates.ts';
import type { ChestReviewVerdictAct } from './review-act.ts';

export type BustWorkingConfig = { path: string; sha256: string };

export function frozenBustConfigHash(version: JsonObject): string | undefined {
  const registration = version.registration;
  const binding = isObject(registration) ? registration.config_source : undefined;
  return isObject(binding) && typeof binding.sha256 === 'string' ? binding.sha256 : undefined;
}

/** A numbered rig can still be live after that exact output has been adopted. */
export function currentUsesBustVersion(project: JsonObject, version: number): boolean {
  const rig = isObject(project.current) ? project.current.rig : undefined;
  return rig === undefined || isObject(rig) && isObject(rig.adopted) && rig.adopted.version === version;
}

export function bustConfigPath(path: unknown): path is string {
  return typeof path === 'string' && isPublicationPath(path)
    && !/^(?:evidence|derived|project\.json|\.rig-create-review|\.input\.lock)(?:\/|$)/i.test(path);
}

export function editableBustConfigPath(path: unknown): path is string {
  return bustConfigPath(path) && !/^outputs(?:\/|$)/i.test(path);
}

function bustConfigFile(root: string, path: string, recorded = false): string {
  const unsafe = () => refuse('JOB_PUBLICATION_INVALID',
    `project.json.review_acts: --config ${JSON.stringify(path)} must name a project-relative working file outside evidence/, derived/ and outputs/ with no symlinks or hardlinks; ${recorded ? 'restore the recorded file or rebuild and record the rig with an editable config' : 'choose an independent working copy'}`);
  // Keep the receipt path syntax accepted by the ledger for earlier acts.
  if (!editableBustConfigPath(path)) return unsafe();
  let absolute: string;
  try { absolute = publicationFilePath(root, path); }
  catch (error) {
    if (error instanceof Refusal && error.code === 'JOB_PUBLICATION_INVALID') return unsafe();
    throw error;
  }
  if (lstatSync(absolute).nlink !== 1) return unsafe();
  return absolute;
}

export function prepareBustConfig(
  root: string, version: JsonObject, act: {
    source: { selector: { version: number } };
    value: Pick<ChestReviewVerdictAct['value'], 'chestLandmarks'>;
  }, path: string,
  seeds: readonly JobPublishedChestLandmark[],
): BustWorkingConfig {
  const at = `versions[v${act.source.selector.version}]`;
  const retained = isObject(version.review_package) ? version.review_package : null;
  const config = asArray(retained?.files).filter(isObject).filter(row => row.path === 'config.json');
  const configHash = config.length === 1 ? config[0]?.sha256 : undefined;
  assertBustSeeds(`${at}.review_package.files`, configHash, act.value.chestLandmarks, seeds);
  const sha256 = jobHash(readFileSync(bustConfigFile(root, path)));
  if (sha256 !== frozenBustConfigHash(version)) {
    refuse('REVIEW_ACT_BUST_SOURCE_CHANGED',
      `${at}.registration.config_source: --config ${JSON.stringify(path)} differs from the registered source SHA-256; restore the matching working config or rebuild and register a new version`);
  }
  return { path, sha256 };
}

function assertBustSeeds(
  at: string, configHash: unknown, edits: ChestReviewVerdictAct['value']['chestLandmarks'],
  seeds: readonly JobPublishedChestLandmark[],
): void {
  if (typeof configHash !== 'string' || !/^[a-f0-9]{64}$/.test(configHash)
    || edits.some(({ edit }) => {
      const seed = seeds.find(row => row.skin === edit.skin && row.slot === edit.slot && row.attachment === edit.attachment);
      return seed?.source.configHash !== configHash;
    })) {
    refuse('REVIEW_ACT_BUST_CONFIG_STALE',
      `${at}: the act's original Review publication has missing or mismatched chest seeds for the recorded config SHA-256; publish the current rig and request a new edit`);
  }
}

export function prepareCurrentBustConfig(
  root: string, project: JsonObject, path: string | undefined,
  edits: ChestReviewVerdictAct['value']['chestLandmarks'],
  seeds: () => readonly JobPublishedChestLandmark[],
): BustWorkingConfig {
  const at = 'project.json.current.rig.built_from';
  const config = currentRigConfigBinding(root, project);
  if (!config) refuse('REVIEW_ACT_SOURCE_STALE', `${at}: the rig has no verifiable working config binding; rebuild, record and publish the current rig`);
  if (path !== undefined && path !== config.path) {
    refuse('REVIEW_ACT_BUST_CONFIG_MISMATCH', `${at}: --config ${JSON.stringify(path)} differs from the recorded path; omit --config or pass ${JSON.stringify(config.path)}`);
  }
  if (jobHash(readFileSync(bustConfigFile(root, config.path, true))) !== config.sha256) {
    refuse('REVIEW_ACT_BUST_CONFIG_MISMATCH', `${at}: ${JSON.stringify(config.path)} differs from the recorded SHA-256; restore that config or rebuild, record and publish the current rig`);
  }
  assertBustSeeds(at, config.sha256, edits, seeds());
  return config;
}

export function retainedRigActPath(version: number, sha256: string): string {
  return `evidence/v${version}/${sha256}.act.json`;
}

export function retainedCurrentRigActPath(sha256: string): string {
  return `evidence/current-rig/${sha256}.act.json`;
}

export function currentBustLandmarkCommands(
  root: string, project: JsonObject, config: string, sha256: string, retained = false,
): [string, string] {
  root = realpathSync(root);
  const at = 'project.json.current.rig.run';
  const stale = (): never => refuse('REVIEW_ACT_SOURCE_STALE',
    `${at}: the Parts input for the current rig is missing or changed; rebuild, record and publish the current rig`);
  const run = currentRigRun(root, project);
  if (!run) return stale();
  const rigRoot = posix.dirname(run.path);
  let parts: string;
  try {
    if (run.record.command === 'build') {
      parts = rigRoot;
      const bound = (path: string): boolean => {
        const file = currentFileBinding(project, 'rig', path);
        return file !== undefined && jobHash(publicationFile(root, path)) === file.sha256;
      };
      if (!bound(`${parts}/parts.json`) || partsEnumerator.enumerate(join(root, parts))
        .some(file => !bound(posix.join(parts, file.path)))) return stale();
    } else {
      const input = run.record.parts_input;
      if (!isObject(input) || typeof input.path !== 'string') return stale();
      parts = posix.normalize(posix.join(rigRoot, input.path));
      const manifest = publicationFilePath(root, `${parts}/parts.json`);
      if (partsReplacementApi().replacementTreeDigest(dirname(manifest)) !== input.sha256) return stale();
    }
  } catch { return stale(); }
  return commandsForBustConfig(root, project, at, parts, config, sha256, retainedCurrentRigActPath(sha256), retained);
}

export function bustLandmarkCommands(
  root: string, project: JsonObject, version: JsonObject, config: string, sha256: string, retained = false,
): [string, string] {
  root = realpathSync(root);
  const n = Number(version.n);
  const at = `versions[v${n}].review_package.from`;
  const parts = isObject(version.review_package) ? version.review_package.from : undefined;
  if (typeof parts !== 'string') refuse('JOB_PUBLICATION_INVALID', `${at}: restore the recorded parts directory before applying the chest edit`);
  return commandsForBustConfig(root, project, at, parts, config, sha256, retainedRigActPath(n, sha256), retained);
}

function commandsForBustConfig(
  root: string, project: JsonObject, at: string, parts: string, config: string, sha256: string, act: string, retained: boolean,
): [string, string] {
  publicationFilePath(root, `${parts}/parts.json`);
  bustConfigFile(root, config);
  const source = publishedSourcePainting(root, project, at).path;
  if (retained && jobHash(publicationFile(root, act)) !== sha256) {
    refuse('REVIEW_ACT_LEDGER_INVALID', `${act}: retained chest act bytes differ from the recorded SHA-256; restore the original act file`);
  }
  const base = act.slice(0, -'.act.json'.length);
  const landmarks = `${base}.bust-landmarks.json`;
  const proposal = `${base}.bust-proposal`;
  const partsPath = parts.toLowerCase();
  if ([act, landmarks, proposal].some(path => path.toLowerCase() === partsPath || path.toLowerCase().startsWith(`${partsPath}/`))
    || partsPath.startsWith(`${proposal}/`)) {
    refuse('JOB_PUBLICATION_INVALID', `${at}: keep the Parts directory separate from the chest edit evidence and proposal output`);
  }
  for (const [path, directory] of [
    ['evidence', true], [posix.dirname(act), true], [act, false],
    [landmarks, false], [`${landmarks}.provenance.json`, false], [proposal, true],
  ] as const) {
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    if (stat && (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
      refuse('JOB_PUBLICATION_INVALID', `${path}: restore a regular project evidence destination with no links before applying the chest edit`);
    }
  }
  const word = (path: string) => shellWord(path.startsWith('-') ? `./${path}` : path);
  return [
    `rig-parts bust-landmarks --from-act ${word(act)} --parts ${word(parts)} --config ${word(config)} --out ${word(landmarks)} --write-config`,
    `rig-parts propose --parts ${word(parts)} --source ${word(source)} --out ${word(proposal)} --write-config ${word(config)} --bust-landmarks ${word(landmarks)}`,
  ];
}
