import { posix } from 'node:path';
import { isRunRecordFile, outputRoot, RUN_RECORD_NAME, type RebuildRunSpec } from './current-inventory.ts';
import {
  type FileHash, CHECK_DIR, CHECK_RUN_FILE, BUILD_RUN_FILE, RENDER_RUN_FILE, BUILD_DIR, REBUILD_NOTE,
  UNRECORDED_RENDER_NOTE, runAt, bindRunInputs,
} from './record-inputs.ts';
import { refuse } from './refusal.ts';
import { shellWord } from './shell-word.ts';
import type { JsonObject } from './templates.ts';

export function producerRuns(dir: string, from: string, kind: 'parts' | 'rig', byPath: Map<string, string>) {
  const root = outputRoot(kind);
  let hasBuildRun = false;
  let primaryRunRel = RUN_RECORD_NAME;
  let primaryRun: { record: JsonObject; outputs: Set<string> };
  let build: JsonObject | undefined;
  let checkRun: JsonObject | undefined;
  if (kind === 'parts') {
    primaryRun = runAt(dir, from, RUN_RECORD_NAME, 'rig-run/1', 'assemble', byPath, kind);
  } else {
    const hasRigRun = byPath.has(`${root}/${RUN_RECORD_NAME}`);
    hasBuildRun = byPath.has(`${root}/${BUILD_RUN_FILE}`);
    if (hasRigRun && hasBuildRun) {
      refuse('RECORD_RUN_INVALID', `${from}: holds both ${RUN_RECORD_NAME} and ${BUILD_RUN_FILE}; build into a clean folder and record again`);
    }
    primaryRunRel = hasBuildRun ? BUILD_RUN_FILE : RUN_RECORD_NAME;
    primaryRun = hasBuildRun
      ? runAt(dir, from, BUILD_RUN_FILE, ['rig-run/2', 'rig-run/3'], 'build', byPath, kind)
      : runAt(dir, from, RUN_RECORD_NAME, 'rig-run/1', 'rig', byPath, kind);
    const missingCheck = hasBuildRun ? undefined
      : `run rig-parts check --rig ${shellWord(from)} --out ${shellWord(`${from}/${CHECK_DIR}`)} from the project root with the original Parts, painting, requirements and check options, then record again`;
    build = runAt(dir, from, `${BUILD_DIR}/${RUN_RECORD_NAME}`, 'rigc-run/1', 'build', byPath, kind, missingCheck).record;

    if (byPath.has(`${root}/${CHECK_RUN_FILE}`)) {
      if (hasBuildRun) {
        refuse('RECORD_RUN_INVALID', `${from}: holds both ${BUILD_RUN_FILE} and ${CHECK_RUN_FILE}; run either rig-parts build or rig-parts rig + check into a clean folder and record again`);
      }
      checkRun = runAt(dir, from, CHECK_RUN_FILE, 'rig-run/2', 'check', byPath, kind).record;
    }
  }
  return { primaryRun, primaryRunRel, hasBuildRun, build, checkRun };
}

export function bindBuildAndRenders(
  dir: string, from: string, primaryRunRel: string, build: JsonObject,
  files: FileHash[], byPath: Map<string, string>, builtFrom: FileHash[],
) {
  const root = outputRoot('rig');
  const renderRuns: { rel: string; record: JsonObject; outputs: Set<string> }[] = [];
  bindRunInputs(dir, from, root, `${BUILD_DIR}/${RUN_RECORD_NAME}`, build.inputs as JsonObject[], byPath, builtFrom,
    `rebuild with rigc and run rig-parts check into ${from}, then record again`);
  // rig-parts build stamps nothing outside check/ but build-run.json (its rig stage writes no rig/run.json), so any other record mixes runs.
  for (const entry of files) {
    const rel = entry.path.slice(`${root}/`.length);
    if (rel === primaryRunRel || rel === `${CHECK_DIR}` || rel.startsWith(`${CHECK_DIR}/`) || !isRunRecordFile(rel)) continue;
    if (posix.basename(rel) !== RENDER_RUN_FILE) {
      refuse('RECORD_RUN_INVALID', `${from}/${rel}: unexpected run record outside ${CHECK_DIR}/; expected ${RENDER_RUN_FILE} (rigc-run/2)`);
    }
    const validatedRender = runAt(dir, from, rel, 'rigc-run/2', 'render', byPath, 'rig');
    bindRunInputs(dir, from, root, rel, validatedRender.record.inputs as JsonObject[], byPath, builtFrom,
      `re-render into ${from}/${posix.dirname(rel)} from the current build and record again`);
    renderRuns.push({ rel, record: validatedRender.record, outputs: validatedRender.outputs });
  }
  return renderRuns;
}

export function toolVersions(from: string, allRuns: JsonObject[]): JsonObject {
  const builtWith = new Map<string, string>();
  for (const r of allRuns) {
    const pkg = r.package as JsonObject;
    const name = String(pkg.name);
    const version = String(pkg.version);
    const prior = builtWith.get(name);
    if (prior !== undefined && prior !== version) {
      refuse('RECORD_RUN_INVALID', `${from}: run records disagree on ${name} version (${prior} vs ${version}); rebuild with one installed toolchain and record again`);
    }
    builtWith.set(name, version);
  }
  return Object.fromEntries(builtWith);
}

export function rigRebuild(
  runs: ReturnType<typeof producerRuns>, renderRuns: ReturnType<typeof bindBuildAndRenders>,
  files: FileHash[], byPath: Map<string, string>,
): JsonObject {
  const root = outputRoot('rig');
  const { primaryRun, hasBuildRun, checkRun } = runs;
  const run = primaryRun.record;
  const partsArgvEntry = hasBuildRun
    ? { rel: BUILD_RUN_FILE, spec: run.spec as RebuildRunSpec, argv: run.argv as string[] }
    : checkRun
      ? { rel: CHECK_RUN_FILE, spec: 'rig-run/2' as RebuildRunSpec, argv: checkRun.argv as string[] }
      : undefined;
  const coveredOutsideCheck = new Set<string>([...primaryRun.outputs]);
  for (const r of renderRuns) for (const outPath of r.outputs) coveredOutsideCheck.add(outPath);
  const hasUnrecordedExtraFiles = files.some(f => {
    if (isRunRecordFile(f.path)) return false;
    const rel = f.path.slice(`${root}/`.length);
    if (rel.startsWith(`${CHECK_DIR}/`)) return false;
    return !coveredOutsideCheck.has(f.path);
  });
  return partsArgvEntry && !hasUnrecordedExtraFiles
    ? {
        recorded: true,
        runs: [
          partsArgvEntry,
          ...renderRuns.map(r => ({ rel: r.rel, spec: 'rigc-run/2' as RebuildRunSpec, argv: r.record.argv as string[] })),
        ]
          .map(entry => ({
            path: `${root}/${entry.rel}`,
            sha256: byPath.get(`${root}/${entry.rel}`)!,
            spec: entry.spec,
            argv: entry.argv,
          }))
          .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
      }
    : {
        recorded: false,
        note: partsArgvEntry ? UNRECORDED_RENDER_NOTE : REBUILD_NOTE,
      };
}
