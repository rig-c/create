import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { readPartsManifest, PAINTING_IN_RIG_FILE, partsFileReferences } from '@rig-c/parts/src/parts.ts';
import { asArray, isObject } from '../src/check.ts';
import { parseFeedbackPair } from '../src/feedback.ts';
import { readOwnerChat } from '../src/owner-chat.ts';
import { decodeReviewAct, draftReviewStillEvidence, isDraftReviewVerdict, retainedActBy, reviewActVerdict } from '../src/review-act.ts';
import { validCarriedRigDraftVerdict } from '../src/rig-draft-verdict.ts';
import { parseRigCheckReport, RIG_CHECK_REPORT_FILE, SOURCE_EXPOSURE_ID } from '../src/rig-check-report.ts';
import { approvedStructureDelta } from '../src/structure.ts';
import type { JsonObject } from '../src/templates.ts';
import { seedPathAdapter } from './numbered-adapter.ts';
import { readProjectJson, writeProjectJson, walkFiles } from './numbered-io.ts';
import { materializeReviewPackageOnVersion } from './numbered-review.ts';
import { retainRigConfig } from './numbered-rig-config.ts';
import { createRigEvidence, retainBuildEvidence } from './numbered-rig-evidence.ts';
import { copyRigOutputs, retainRigDepth } from './numbered-rig-outputs.ts';

/** Seed a retained `versions[]` rig entry with `frozen-rig/1` registration and `review_package`. */
export function seedRetainedRigVersion(args: string[], now = Date.UTC(2026, 10, 7)): { stdout: string; exit: number } {
  if (args[0] === 'adapter') {
    const pos: string[] = [];
    const opts: Record<string, string> = {};
    for (let i = 1; i < args.length; i++) {
      const a = args[i]!;
      if (a === '--config' || a === '--out') opts[a] = args[++i]!;
      else pos.push(a);
    }
    const dir = pos[0] ?? process.cwd();
    const rows = seedPathAdapter(dir, opts['--config']!, opts['--out']);
    return { stdout: JSON.stringify(rows, null, 2), exit: 0 };
  }

  const positional: string[] = [];
  const options: Record<string, string> = {};
  const runRecords: string[] = [];
  const depthMapBindings: string[] = [];
  const answerValues: string[] = [];
  const acceptedBars: string[] = [];
  const acceptedLines: string[] = [];
  let acceptExposure = false;
  let carryDraftVerdict = true;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') json = true;
    else if (arg === '--no-draft-verdict') carryDraftVerdict = false;
    else if (arg === '--accept-check-exposure') acceptExposure = true;
    else if (arg === '--run-record') runRecords.push(args[++i]!);
    else if (arg === '--depth-map-binding') depthMapBindings.push(args[++i]!);
    else if (arg === '--answers') answerValues.push(args[++i]!);
    else if (arg === '--accept-check-bar') acceptedBars.push(args[++i]!);
    else if (arg === '--accept-check-line') acceptedLines.push(args[++i]!);
    else if ([
      '--parts', '--rig', '--build', '--idle', '--config', '--path-adapter', '--compile-report',
      '--toolchain-lock', '--at-source', '--at-pointer', '--by', '--citations', '--depth-manifest',
      '--check-report', '--check-accepted-by', '--owner-chat', '--said-at', '--relayed-by',
    ].includes(arg)) {
      options[arg] = args[++i]!;
    } else {
      positional.push(arg);
    }
  }
  const n = Number(positional[0]);
  const dir = realpathSync(resolve(positional[1] ?? process.cwd()));
  const { project } = readProjectJson(dir);
  const answersFeedback = answerValues.map(v => parseFeedbackPair(v)!);
  const regAt = new Date(now).toISOString();
  const checkAccepted = acceptedBars.length > 0 || acceptedLines.length > 0 || acceptExposure
    ? readOwnerChat(
        {
          ...(options['--owner-chat'] !== undefined ? { '--owner-chat': resolve(dir, options['--owner-chat']) } : {}),
          ...(options['--said-at'] !== undefined ? { '--said-at': options['--said-at'] } : {}),
          ...(options['--relayed-by'] !== undefined ? { '--relayed-by': options['--relayed-by'] } : {}),
        },
        options['--check-accepted-by'] ?? '',
        now,
        `versions[v${n}].registration.check_report`,
        true,
      )!
    : undefined;

  const out = `outputs/v${n}`;
  const evidence = `evidence/v${n}/registration`;
  const existingVersions = asArray(project.versions).filter(isObject);
  const prevMax = Math.max(0, ...existingVersions.map(v => typeof v.n === 'number' ? v.n : 0));
  const skipped: JsonObject[] = [];
  for (let k = prevMax + 1; k < n; k++) {
    const dests = [`outputs/v${k}`, `evidence/v${k}/registration`, `derived/review/v${k}`].filter(d => existsSync(join(dir, d)));
    if (dests.length) skipped.push({ n: k, destinations: dests });
  }

  const store = createRigEvidence(dir, evidence);
  const { evidenceFiles, retain } = store;
  const partsAbs = copyRigOutputs(dir, out, project, options);
  const { lockKind, builtWith, lockBinding, runs, compileBinding, at, atBinding } = retainBuildEvidence(store, options, runRecords);
  const {
    configAbs, configObj, configInputSources, configSourceBinding, configBinding,
    requirementsSourceBinding, requirementsRuntimeBinding, adapterBinding,
  } = retainRigConfig(store, options);

  let sections: JsonObject = {};
  let citationsBinding: JsonObject | undefined;
  if (options['--citations']) {
    const citBytes = readFileSync(resolve(dir, options['--citations']));
    sections = JSON.parse(citBytes.toString('utf8')) as JsonObject;
    citationsBinding = retain(`${evidence}/citations.json`, citBytes);
  }

  const outputs = walkFiles(join(dir, out)).map(f => ({ path: `${out}/${f.path}`, sha256: f.sha256, bytes: f.bytes }));
  const idleBinding = outputs.find(f => f.path === `${out}/idle/frames.json`)!;
  const depthRecord = retainRigDepth(store, { out, partsAbs, outputs, configObj, options, depthMapBindings, project, at });

  let checkReportBinding: JsonObject | undefined;
  if (options['--check-report']) {
    const crBytes = readFileSync(resolve(dir, options['--check-report']));
    const target = `${evidence}/${RIG_CHECK_REPORT_FILE}`;
    const retained = retain(target, crBytes, false);
    const parsed = parseRigCheckReport(crBytes);
    const acceptances: JsonObject[] = checkAccepted
      ? [
          ...acceptedBars.map(id => ({ kind: 'bar', id, ...checkAccepted, at: regAt })),
          ...acceptedLines.map(id => ({ kind: 'line', id, ...checkAccepted, at: regAt })),
          ...(acceptExposure ? [{ kind: 'exposure', id: SOURCE_EXPOSURE_ID, ...checkAccepted, at: regAt }] : []),
        ]
      : [];
    checkReportBinding = {
      ...retained,
      spec: parsed.spec ?? null,
      ...(acceptances.length ? { acceptances } : {}),
    };
  }

  const registration: JsonObject = {
    kind: 'frozen-rig/1',
    at: regAt,
    by: options['--by']!,
    ...(skipped.length ? { skipped } : {}),
    toolchain: { kind: lockKind, source: lockBinding },
    ...(runs.length ? { runs } : {}),
    compile: compileBinding,
    config_source: configSourceBinding,
    ...(requirementsSourceBinding ? { requirements_source: requirementsSourceBinding } : {}),
    ...(requirementsRuntimeBinding ? { requirements: requirementsRuntimeBinding } : {}),
    path_adapter: adapterBinding,
    ...(citationsBinding ? { citations: citationsBinding } : {}),
    ...(depthRecord ? { depth: depthRecord } : {}),
    ...(checkReportBinding ? { check_report: checkReportBinding } : {}),
    idle: { path: idleBinding.path, sha256: idleBinding.sha256 },
    files: evidenceFiles.sort((a, b) => String(a.path).localeCompare(String(b.path), 'en')),
    copied: { files: outputs.length, bytes: outputs.reduce((s, o) => s + o.bytes, 0) },
  };

  const version: JsonObject = {
    n,
    kind: 'rig',
    at,
    at_basis: 'not-after',
    at_source: { ...atBinding, pointer: options['--at-pointer']! },
    built_by: options['--by']!,
    built_with: builtWith,
    changed: `Frozen producer outputs registered at ${out}`,
    outputs,
    evidence: [],
    verdicts: [],
    answers_feedback: answersFeedback,
    review_origin: null,
    provenance: { config: configBinding, sections },
    registration,
  };
  const delta = approvedStructureDelta(dir, project, version, configObj);
  if (delta.length) (version.provenance as JsonObject).structure_delta = delta;

  const manifestDoc = readPartsManifest(join(dir, out, 'out/parts.json'));
  const partRefs = partsFileReferences(join(dir, out, 'out')).map(r => r.path);
  if (manifestDoc.painting_in_rig && !partRefs.includes(PAINTING_IN_RIG_FILE)) {
    partRefs.push(PAINTING_IN_RIG_FILE);
  }
  materializeReviewPackageOnVersion(dir, n, version, String(configBinding.path), `${out}/out`, partRefs);

  if (carryDraftVerdict) {
    const carried = findCarriedDraftVerdict(dir, project, version, configAbs, configInputSources, now);
    if (carried) {
      version.verdicts = [carried.verdict];
      if (carried.evidence) version.evidence = [carried.evidence];
    }
  }

  project.versions = [...asArray(project.versions), version];
  writeProjectJson(dir, project);
  return {
    stdout: json
      ? JSON.stringify(version, null, 2)
      : `seeded-rig-version: v${n}; ${String((version.review_package as JsonObject).open)}`,
    exit: 0,
  };
}

function findCarriedDraftVerdict(
  root: string,
  project: JsonObject,
  version: JsonObject,
  configAbs: string,
  copiedInputs: ReadonlyMap<string, string>,
  now: number,
): { verdict: JsonObject; evidence?: JsonObject } | undefined {
  const bySource = [...copiedInputs].map(([target, source]) => ({ target, relativePath: relative(dirname(configAbs), source) }));
  for (const receipt of [...asArray(project.review_acts)].reverse().filter(isObject)) {
    if (receipt.kind !== 'review-verdict' || typeof receipt.bytes !== 'string' || typeof receipt.draft_id !== 'string') continue;
    let act;
    try { act = decodeReviewAct(receipt.bytes); } catch { continue; }
    if (!isDraftReviewVerdict(act) || Date.parse(act.at) > now || act.value.verdict !== 'approved') continue;
    const draft = asArray(project.drafts).filter(isObject).find(d => d.id === receipt.draft_id);
    if (!draft || !isObject(draft.config)) continue;
    const configured = asArray(draft.config_inputs).filter(isObject);
    const draftConfigDir = dirname(resolve(root, String(draft.config.path)));
    const relIn = (p: unknown) => relative(draftConfigDir, resolve(root, String(p)));
    const mapped = configured.map(inp => bySource.find(r => r.relativePath === relIn(inp.path))?.target);
    if (mapped.some(m => m === undefined)) continue;
    const inputs = mapped as string[];
    const by = retainedActBy(act, isObject(receipt.verdict) ? receipt.verdict.by : undefined);
    const verdict: JsonObject = {
      ...reviewActVerdict(act, by),
      source: `carried from draft review act ${act.jobId}/${act.actId}`,
      carried_from_draft: { draft_id: act.source.selector.id, job_id: act.jobId, act_id: act.actId, config_inputs: inputs },
    };
    const still = receipt.evidence !== undefined ? draftReviewStillEvidence(act) : undefined;
    const candidateVersion: JsonObject = { ...version, verdicts: [verdict], ...(still ? { evidence: [still] } : {}) };
    if (!validCarriedRigDraftVerdict(root, project, candidateVersion, verdict)) continue;
    return { verdict, ...(still ? { evidence: still } : {}) };
  }
}
