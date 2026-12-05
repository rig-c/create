import { DIRECTION_SCENE_SINCE } from '../src/direction.ts';
import { DIFF_MAP_AGENT_SINCE } from '../src/diff-map.ts';
import { furthestStageSignoff, isSignoffIdentity, matchesSignoff, signoffIdentity, STEP_STATUS_SCHEMA } from '../src/stage-progress.ts';
import { approvalStageOfStep, hasStageOrder, HISTORICAL_STAGE_VALUES, LEGACY_STAGE_VALUES, LEGACY_STAGES, PARTS_REVIEW_SINCE, STAGES, stageIndex, stageOfStep } from '../src/stages.ts';
import { selectAnswerHashes } from '../src/signoff-answers.ts';
import { asArray, collectItems, collectSignoffs, isObject, loadCollection, postNotPassed, type CheckReport } from '../src/check.ts';
import { partsCheckRecord } from '../src/parts-check.ts';
import { collectReopens, liveSignoff } from '../src/reopen.ts';
import { acceptedReviewVerdict } from '../src/review.ts';
import { currentRecordHash, sha256 } from '../src/current.ts';
import { outputsHash, reviewPackageHash } from '../src/signoff-target.ts';
import { OWNER_CHAT_SOURCE } from '../src/owner-chat.ts';
import { inputCommand } from '../src/inputs.ts';
/**
 * Project fixtures for `interview --check` tests: the filled example (or any
 * template) written to a fresh folder under the OS temp dir, mutated in place
 * first. Nothing is copied into the repository.
 */
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isLiveMemberRoot } from '../src/collection-binding-reader.ts';
import { writePackageJson } from '../src/init.ts';
import { stepHash } from '../src/step-hash.ts';
import { readTemplate, TEMPLATES_DIR, type Json, type JsonObject } from '../src/templates.ts';
import { currentQuestionSet } from '../scripts/check-example-numbered.ts';
import { tempDir, type TempDirScope } from './helpers.ts';
import { EXAMPLE_VERDICT, partsPackage } from './parts-package.ts';
import { EXAMPLE_PARTS_CHECK, newOrderExampleFiles } from './draft-fixture.ts';
import { PARTS_CHECK_ROOT, partsCheckBytes, withPartsCheck } from './parts-check-fixture.ts';
import { preparedExampleFiles } from './prepared-fixture.ts';
import { alignLegacyBuilds, materializeLegacyPartPackages, reviewExampleFiles } from './review-fixture.ts';
import { signoffCommand, checkProject, testClock } from './clock.ts';

export type Mutate = (project: JsonObject) => void;

/** Reuse unchanged example files and overlay the three-answer record and its bound receipts from 9f8af03d. */
export function copyLegacyCurrentExample(dir: string): void {
  cpSync(join(TEMPLATES_DIR, 'example-current'), dir, { recursive: true });
  // The historical direction inventory predates the producer bundle.
  rmSync(join(dir, 'outputs/direction/motion-seams'), { recursive: true, force: true });
  cpSync(join(import.meta.dir, 'fixtures/legacy-current-example'), dir, { recursive: true });
  // The advance and current Parts record bind the same historical report bytes.
  cpSync(join(dir, 'evidence/parts-check.json'), join(dir, 'outputs/parts/check/parts-check.json'));
  unlinkSync(join(dir, 'plans/direction.md'));
}

/**
 * Store a See-through completion as Create 3.0.0's step-status writer stored it:
 * the plain status entry, with no `bound_layers_required` stamp. Setup for tests
 * that build an earlier-release project state; it does not exercise the writer.
 */
export function completeSeethroughAsEarlierRelease(dir: string, now: number, by = 'agent'): void {
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const row = step(project, 'seethrough');
  const entry = { schema: STEP_STATUS_SCHEMA, from_status: row.status ?? 'pending', status: 'done', by, at: new Date(now).toISOString() };
  row.status_history = [...asArray(row.status_history), entry];
  row.status = 'done';
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
}

/** Change the stamp in a scratch current example and rebind its synthetic rig signoff and displayed options. */
export function setRigPartsPublicationStamp(dir: string, project: JsonObject, stamped: boolean): void {
  const rig = obj(obj(project.current).rig);
  if (stamped) rig.parts_publication_required = true;
  else delete rig.parts_publication_required;
  const signature = arr(project.signoffs).map(obj).find(row => row.stage === 'rig-review')!;
  const target = obj(signature.target);
  const digest = currentRecordHash(rig);
  if (target.record_sha256 === digest) return;
  target.record_sha256 = digest;

  const post = obj(obj(project.interview).post);
  const item = arr(post.items).map(obj).find(row => row.id === 'post_composition')!;
  const binding = obj(obj(obj(item.guide).choice).set);
  const path = join(dir, String(binding.path));
  const options = JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
  obj(obj(options.context).target).record_sha256 = digest;
  const bytes = `${JSON.stringify(options, null, 2)}\n`;
  writeFileSync(path, bytes);
  binding.sha256 = sha256(bytes);
}

/** Plant the persisted state of a historical reopen for an existing fixture. */
export function plantLegacyReopen(dir: string, stage: string,
  { by = 'owner', wordsFile, at = testClock.iso() }: { by?: string; wordsFile?: string; at?: string } = {}): void {
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const affected = arr(obj(project.plan).steps).filter(isObject).filter(step =>
    stageIndex(stageOfStep(step.phase as 'rig' | 'post', String(step.id))) >= stageIndex(stage));
  const stepsBefore = affected.map(step => ({ id: step.id!, status: step.status }));
  project.reopens = [...arr(project.reopens ?? []), {
    stage, from_stage: project.stage!, by, at,
    verbatim: wordsFile === undefined ? 'Revisit the synthetic stage.\n' : readFileSync(wordsFile, 'utf8'),
    source: OWNER_CHAT_SOURCE, said_at: at, relayed_by: 'synthetic-relay', steps_before: stepsBefore,
  }];
  for (const step of affected) step.status = 'pending';
  project.stage = stage;
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
}

/**
 * What a reopen of the filled example to parts-review voids (#220), as [code, path]: the latest
 * sign-off of each approval from parts-review on, and the rig-review and direction-review acceptances.
 */
export const PARTS_REVIEW_LAPSES: string[][] = [
  ...['signoffs[3]', 'signoffs[5]', 'signoffs[7]', 'signoffs[8]', 'signoffs[9]', 'signoffs[10]'].map(path => ['REOPEN_SIGNOFF_LAPSED', path]),
  ['REOPEN_VERDICT_LAPSED', 'versions[v2].verdicts[0]'],
  ['REOPEN_VERDICT_LAPSED', 'versions[v4].verdicts[0]'],
];

/**
 * A project folder holding `template` (default: the legacy example) after
 * `mutate`; `files` are written under it (path → content). The legacy example
 * gets its synthetic assembled parts and approved verdict unless `files` replaces them.
 */
export function fixture(mutate: Mutate = () => {}, template = 'legacy-example-project.json', files: Record<string, string | Uint8Array> = {}, rawLegacy = false, options?: { scope?: TempDirScope }): string {
  return materializeFixture(join(tempDir('rig-create-test-', options), 'project'), mutate, template, files, rawLegacy);
}

/** Materialize the full current example by default, or a specific retained fixture. */
export function materializeFixture(dir: string, mutate: Mutate = () => {}, template = 'example-current/project.json', files: Record<string, string | Uint8Array> = {}, rawLegacy = false, bindAnswers = true): string {
  const numbered = template === 'example-numbered/example-project.json';
  const current = template === 'example-current/project.json';
  const liveMember = isLiveMemberRoot(dir);
  const suppliedFiles = files;
  const legacyFiles = template === 'legacy-example-project.json'
    ? { ...preparedExampleFiles(), ...reviewExampleFiles(), ...partsPackage({ verdict: EXAMPLE_VERDICT }).files, [EXAMPLE_PARTS_CHECK]: partsCheckBytes() } : null;
  if (legacyFiles) files = { ...legacyFiles, ...suppliedFiles };
  if (numbered) files = { ...newOrderExampleFiles(), ...files };
  mkdirSync(dir);
  if (current) {
    const source = dirname(join(TEMPLATES_DIR, template));
    for (const name of readdirSync(source)) {
      if (name === 'project.json' || (liveMember && name === 'package.json')) continue;
      cpSync(join(source, name), join(dir, name), { recursive: true });
    }
  }
  const project = readTemplate(template);
  if (numbered && isObject(project.interview) && typeof project.interview.question_set === 'string') {
    project.interview.question_set = currentQuestionSet(project.interview.question_set);
  }
  if (!rawLegacy && !numbered && !current && project.owner === undefined) {
    project.owner = { language: 'en' };
  }
  // Keep the synthetic legacy cohort before scene adoption. Preserve the sealed raw template.
  if (template === 'legacy-example-project.json' && !rawLegacy) retimeFixture(project, Date.parse(DIRECTION_SCENE_SINCE), false);
  if ((legacyFiles || numbered) && !rawLegacy && bindAnswers) bindFixtureAnswers(project, dir);
  if (legacyFiles && !rawLegacy && bindAnswers) {
    materializeLegacyPartPackages(dir, project, legacyFiles);
    files = { ...legacyFiles, ...suppliedFiles };
  }
  if (template === 'legacy-example-project.json' && !rawLegacy && !buildingLegacyAdvances) project.advances = structuredClone(legacySetupAdvances());
  mutate(project);
  if (!rawLegacy && !current) {
    retainSignoffs(project, () => true);
    trimStatusHistory(project);
    if (template === 'legacy-example-project.json' && Array.isArray(project.advances)) {
      project.advances = project.advances.filter(raw => !isObject(raw) || stageIndex(String(raw.stage)) <= stageIndex(String(project.stage)));
      // Re-signatures each cache a move; keep the earliest surviving move per transition so the history links.
      const seen = new Set<string>();
      project.advances = project.advances.filter(raw => {
        if (!isObject(raw)) return true;
        const key = `${String(raw.from_stage)}>${String(raw.stage)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
  }
  if (template === 'legacy-example-project.json' && !rawLegacy) alignLegacyBuilds(project, files);
  if (template === 'legacy-example-project.json' && !rawLegacy) bindFixtureSignoffs(project);
  writeFileSync(join(dir, 'project.json'), `${JSON.stringify(project, null, 2)}\n`);
  if (!current && !(legacyFiles && rawLegacy) && !liveMember && files['package.json'] === undefined) {
    writePackageJson(dir, typeof project.name === 'string' && project.name ? project.name : 'example');
  }
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** Plant a synthetic move in the historical writer's receipt shape and stage order. */
export function plantHistoricalAdvance(dir: string, project: JsonObject, stage: string, now: number): JsonObject {
  const from = String(project.stage);
  const signoffs = collectSignoffs(project, []);
  const reopens = collectReopens(project, []);
  const latest = furthestStageSignoff(signoffs.filter(s => liveSignoff(reopens, s.stage, s.at) && Number.isFinite(s.at)));
  const split = hasStageOrder(project);
  const preParts = !split && stageIndex(from) > stageIndex('parts-review')
    && signoffs.some(s => s.stage === 'plan-approved' && s.checkpoint === null && s.at < Date.parse(PARTS_REVIEW_SINCE));
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const entry: JsonObject = {
    stage, from_stage: from, at: new Date(now).toISOString(),
    post_not_passed: postNotPassed({ items: collectItems(project, { collection: loadCollection(dir) }) }),
    order: preParts ? 'pre-parts' : split ? 'split' : 'legacy',
    signoffs_before: asArray(project.signoffs).filter(isObject).map(signoffIdentity).filter(isSignoffIdentity),
    signoff: latest === undefined ? null : signoffIdentity(latest.record),
    steps_before: steps.map(s => ({ id: s.id ?? null, phase: s.phase ?? null, ...(s.status === undefined ? {} : { status: s.status }) })),
  };
  const advances = asArray(project.advances);
  if (from === 'parts' && stage === 'parts-review') {
    const report = partsCheckRecord(dir, EXAMPLE_PARTS_CHECK, PARTS_CHECK_ROOT, `advances[${advances.length}].parts_check`);
    if ('refusal' in report) throw new Error(`Historical fixture Parts receipt: ${report.refusal.code} ${report.refusal.message}`);
    entry.parts_check = report.record;
  }
  project.advances = [...advances, entry];
  project.stage = stage;
  project.stage_values = [...(split ? HISTORICAL_STAGE_VALUES : LEGACY_STAGE_VALUES)];
  return entry;
}

// Cache each original stage-level approval variant so fixture pruning can retain its matching move.
let buildingLegacyAdvances = false;
let legacyAdvances: Json[] | undefined;
function legacySetupAdvances(): Json[] {
  if (legacyAdvances !== undefined) return legacyAdvances;
  buildingLegacyAdvances = true;
  try {
    const dir = fixture();
    try {
      const file = join(dir, 'project.json');
      const original = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
      withPartsCheck(dir);
      const result: Json[] = [];
      // One move per transition forms the chain each later move links to.
      const chain: Json[] = [];
      for (const target of LEGACY_STAGES.slice(1)) {
        const from = LEGACY_STAGES[LEGACY_STAGES.indexOf(target) - 1]!;
        const owner = LEGACY_STAGES.slice(0, LEGACY_STAGES.indexOf(target)).filter(s => s.closed_by === 'signoff').at(-1)!;
        for (const approval of asArray(original.signoffs).filter(isObject).filter(s => s.stage === owner.id && s.checkpoint === null)) {
          const project = structuredClone(original);
          project.stage = from.id;
          project.advances = structuredClone(chain);
          project.signoffs = asArray(project.signoffs).filter(isObject).filter(s => stageIndex(String(s.stage)) <= stageIndex(from.id)
            && (s.stage !== owner.id || Date.parse(String(s.at)) <= Date.parse(String(approval.at))));
          for (const raw of asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)) {
            if ((raw.phase === 'rig' || raw.phase === 'post') && stageIndex(stageOfStep(raw.phase, String(raw.id))) >= stageIndex(target.id)) raw.status = 'pending';
          }
          const at = Math.max(...asArray(project.signoffs).filter(isObject).map(s => Date.parse(String(s.at)))) + LEGACY_STAGES.indexOf(target) + 1;
          result.push(plantHistoricalAdvance(dir, project, target.id, at));
        }
        const first = result.find(raw => isObject(raw) && raw.stage === target.id);
        if (first !== undefined) chain.push(first);
      }
      legacyAdvances = result;
      return result;
    } finally {
      rmSync(dirname(dir), { recursive: true, force: true });
    }
  } finally { buildingLegacyAdvances = false; }
}

/** Retain synthetic event ordering and stable identities inside a specific creation cohort. */
export function retimeFixture(project: JsonObject, before: number, bindAnswers = true): void {
  const timestamp = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g;
  const text = JSON.stringify(project);
  const instants = [...new Set([...text.matchAll(timestamp)].map(match => Date.parse(match[0])))].sort((a, b) => a - b);
  Object.assign(project, JSON.parse(text.replace(timestamp, value =>
    new Date(before - (instants.length - instants.indexOf(Date.parse(value))) * 1000).toISOString())));
  rehashSignoffs(project);
  for (const raw of asArray(project.signoffs).filter(isObject)) {
    delete raw.answer_hashes;
    if (
      raw.stage === 'parts-review' &&
      isObject(raw.diff_map) &&
      typeof raw.at === 'string' &&
      Date.parse(raw.at) >= Date.parse(DIFF_MAP_AGENT_SINCE)
    ) {
      if (project.diff_map === undefined) {
        project.diff_map = { by: 'agent', at: raw.at, ...raw.diff_map };
      }
      delete raw.diff_map;
    }
  }
  if (bindAnswers) bindFixtureAnswers(project);
}

/** Pre-contract source records have no answer binding field, including before any mutation. */
export function historicalFixture(mutate: Mutate = () => {}, template = 'legacy-example-project.json', files: Record<string, string | Uint8Array> = {}): string {
  return materializeFixture(join(tempDir(), 'project'), mutate, template, files, false, false);
}

// Typed access into the record, so a mutation names the object it changes.
export function obj(v: Json | undefined): JsonObject {
  if (v === null || v === undefined || typeof v !== 'object' || Array.isArray(v)) throw new Error('expected an object');
  return v;
}
export function arr(v: Json | undefined): Json[] {
  if (!Array.isArray(v)) throw new Error('expected an array');
  return v;
}
export function byId(list: Json[], id: string): JsonObject {
  const found = list.find((x) => obj(x).id === id);
  if (found === undefined) throw new Error(`no item ${id}`);
  return obj(found);
}
export const waypoint = (p: JsonObject, id: string): JsonObject => byId(arr(obj(p.interview).waypoints), id);
export const framing = (p: JsonObject, id: string): JsonObject => byId(arr(obj(p.interview).framing), id);
export const step = (p: JsonObject, id: string): JsonObject => byId(arr(obj(p.plan).steps), id);
/** The `versions[]` entry numbered `n`. */
export function version(p: JsonObject, n: number): JsonObject {
  const found = arr(p.versions).find((v) => obj(v).n === n);
  if (found === undefined) throw new Error(`no version ${n}`);
  return obj(found);
}
/** `versions[n].provenance.sections`. */
export const citedSections = (p: JsonObject, n: number): JsonObject => obj(obj(version(p, n).provenance).sections);

export const codes = (r: CheckReport): string[] => r.refusals.map((f) => f.code);
export const withCode = (r: CheckReport, code: string) => r.refusals.filter((f) => f.code === code);

/** Replaces an answer the way the record does (INTERVIEW.md § Answer shape): the old one moves whole into `history[]`, so versions built from it still cite it. */
export function supersede(record: JsonObject, field: 'guide' | 'answer', next: Json): void {
  const old = record[field];
  if (old !== null && old !== undefined) record.history = [...(Array.isArray(record.history) ? record.history : []), old];
  record[field] = next;
}

/** Synthetic setup removals also remove only the audit entries that rely on those approvals. */
export function retainSignoffs(project: JsonObject, keep: (signature: JsonObject) => boolean): void {
  if (!Array.isArray(project.signoffs)) return;
  project.signoffs = project.signoffs.filter(raw => !isObject(raw) || keep(raw));
  const signatures = project.signoffs.filter(isObject);
  const retained = (identity: Json | undefined): boolean => !isSignoffIdentity(identity)
    || signatures.some(signature => matchesSignoff(identity, signature) && typeof signature.by === 'string' && signature.by.toLowerCase() !== 'agent');
  if (Array.isArray(project.advances)) {
    project.advances = project.advances.filter(raw => !isObject(raw) || retained(raw.signoff));
    for (const entry of project.advances.filter(isObject)) {
      if (Array.isArray(entry.signoffs_before)) entry.signoffs_before = entry.signoffs_before.filter(retained);
    }
  }
  for (const step of asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)) {
    if (Array.isArray(step.status_history)) step.status_history = step.status_history.filter(raw => !isObject(raw) || retained(raw.signoff));
  }
}

/**
 * Withdraw a stage's stage-level signatures for a writer to record again. Each one's `at` and every stable identity
 * naming it are re-expressed as the clock writes them, so re-signing at the returned instant restores the identity
 * its recorded moves name instead of leaving them unlinked.
 */
export function withdrawSignature(dir: string, stage: string): string {
  const file = join(dir, 'project.json');
  const project = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const withdrawn = asArray(project.signoffs).filter(isObject).filter(s => s.stage === stage && (s.checkpoint ?? null) === null);
  const identities = [
    ...asArray(project.advances).filter(isObject).flatMap(entry => [entry.signoff, ...asArray(entry.signoffs_before)]),
    ...asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject).flatMap(step => asArray(step.status_history).filter(isObject).map(entry => entry.signoff)),
  ].filter(isObject);
  for (const signature of withdrawn) {
    const at = new Date(String(signature.at)).toISOString();
    for (const identity of identities.filter(identity => matchesSignoff(identity, signature))) identity.at = at;
    signature.at = at;
  }
  project.signoffs = asArray(project.signoffs).filter(s => !withdrawn.includes(s as JsonObject));
  writeFileSync(file, `${JSON.stringify(project, null, 2)}\n`);
  return String(withdrawn[0]?.at);
}

/**
 * A setup that hand-resets a step never ran its later transitions: drop history past the current status.
 * A recorded reopen or amendment reset after the last entry is history, not a setup edit, and keeps it.
 */
export function trimStatusHistory(project: JsonObject): void {
  for (const step of asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject)) {
    if (!Array.isArray(step.status_history) || (step.phase !== 'rig' && step.phase !== 'post')) continue;
    const current = step.status ?? 'pending';
    const last = Date.parse(String(obj(step.status_history.at(-1) ?? {}).at));
    const stage = stageIndex(stageOfStep(step.phase, String(step.id)));
    const reset = [
      ...asArray(project.reopens).filter(isObject).filter(r => asArray(r.steps_before).some(s => isObject(s) && s.id === step.id)),
      ...asArray(project.amendments).filter(isObject).filter(a => isObject(a.target) && stage >= stageIndex(String(a.target.stage))),
    ].some(event => Date.parse(String(event.at)) >= last);
    if (current === 'pending' && reset) continue;
    while (step.status_history.length > 0 && !(isObject(step.status_history.at(-1)) && obj(step.status_history.at(-1)).status === current)) step.status_history.pop();
  }
}

/** Rebuild existing synthetic approval hashes after setup edits that precede the tested operation. */
export function rehashSignoffs(project: JsonObject): void {
  for (const raw of arr(project.signoffs)) {
    const signoff = obj(raw);
    if (signoff.step_hashes === undefined) continue;
    const hashes = obj(signoff.step_hashes);
    for (const id of Object.keys(hashes)) hashes[id] = stepHash(step(project, id));
  }
}

/** Bind unmodified synthetic source approvals before any mutation; never used for raw history. */
export function bindFixtureAnswers(project: JsonObject, dir = '.'): void {
  for (const signoff of asArray(project.signoffs).filter(isObject)) {
    if (signoff.answer_hashes !== undefined) continue;
    const hashes = selectAnswerHashes(dir, project, signoff);
    if (hashes !== undefined) signoff.answer_hashes = hashes;
  }
}

/** Prepare synthetic review targets after version setup, as the review fixtures require. */
export function bindFixtureSignoffs(project: JsonObject): void {
  const versions = asArray(project.versions);
  for (const signoff of asArray(project.signoffs).filter(isObject)) {
    if (signoff.target !== undefined || !['rig-review', 'direction-review'].includes(String(signoff.stage))) continue;
    const index = versions.findIndex(v => isObject(v) && acceptedReviewVerdict(v, String(signoff.stage)) >= 0);
    if (index < 0) continue;
    const version = versions[index] as JsonObject;
    const verdict = acceptedReviewVerdict(version, String(signoff.stage));
    if (signoff.stage === 'rig-review' && version.pre_interview === true) {
      if (version.outputs_lost !== undefined || !Array.isArray(version.outputs) || !version.outputs.length) continue;
      signoff.target = { version: version.n, verdict: `versions[${index}].verdicts[${verdict}]`, outputs: { path: `versions[${index}].outputs`, sha256: outputsHash(version.outputs) } };
      continue;
    }
    if (signoff.stage === 'rig-review' && !isObject(version.review_package)) continue;
    if (signoff.stage === 'direction-review' && !isObject(version.provenance)) continue;
    signoff.target = { version: version.n, verdict: `versions[${index}].verdicts[${verdict}]`, ...(signoff.stage === 'rig-review'
      ? { review_package: { path: `versions[${index}].review_package`, sha256: reviewPackageHash(version.review_package as JsonObject) } }
      : { post_config: (version.provenance as JsonObject).config! }) };
  }
}


/** Append real approvals for changed synthetic answers, preserving all old signatures. */
export function resignAfterChange(dir: string, eventAt = '2030-01-01T00:00:00Z'): string {
  const file = join(dir, 'project.json');
  const before = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  const affected = new Map<string, Set<string>>();
  const steps = asArray(isObject(before.plan) ? before.plan.steps : undefined).filter(isObject);
  const signoffs = asArray(before.signoffs).filter(isObject);
  for (const finding of checkProject(dir).refusals) {
    if (finding.code !== 'SIGNOFF_ANSWERS_STALE') continue;
    const match = /^signoffs\[(\d+)\]\.answer_hashes\[(.+)\]$/.exec(finding.path);
    if (!match) throw new Error(`Unexpected stale binding path ${finding.path}`);
    const signature = signoffs[Number(match[1])];
    if (!signature || signature.stage === 'interview') continue;
    const stage = String(signature.stage);
    const ids = affected.get(stage) ?? new Set<string>();
    for (const step of steps) {
      const covered = Array.isArray(signature.steps) ? signature.steps.includes(step.id as Json)
        : step.phase === (stage === 'post-interview' ? 'post' : 'rig');
      if (covered && asArray(step.rests_on).includes(match[2]!)) ids.add(String(step.id));
    }
    affected.set(stage, ids);
  }
  if (steps.every(step => step.phase !== 'post') && postNotPassed({ items: collectItems(before, { collection: loadCollection(dir) }) })) affected.set('post-interview', new Set<string>());
  const at = Date.parse(eventAt);
  const dates = [...JSON.stringify(before).matchAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g)].map(match => Date.parse(match[0]));
  if (dates.some(date => date >= at)) throw new Error('Synthetic re-approval clock must follow every existing dated record');
  const words = join(dir, 'reapproval.txt');
  writeFileSync(words, 'Approve the changed synthetic answers at this new event.\n');
  const clock = testClock.now();
  try {
    testClock.set(new Date(at));
    signoffCommand(['interview', dir, '--by', 'user', '--verbatim-file', words]);
    let tick = 1;
    for (const stage of ['plan-approved', 'rigging-interview', 'post-interview']) {
      const ids = affected.get(stage);
      if (!ids) continue;
      if (!ids.size && stage !== 'post-interview') {
        testClock.set(new Date(at + tick++));
        plantLegacyReopen(dir, stage, { by: 'user', wordsFile: words });
        const phase = stage === 'post-interview' ? 'post' : 'rig';
        for (const step of steps) {
          if (step.phase === phase && approvalStageOfStep(phase, String(step.id), hasStageOrder(before)) === stage) ids.add(String(step.id));
        }
      }
      testClock.set(new Date(at + tick++));
      signoffCommand([stage, dir, ...(ids.size ? ['--steps', [...ids].join(',')] : []), '--by', 'user', '--verbatim-file', words]);
      const signed = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
      if (signed.stage === stage) {
        const order = hasStageOrder(signed) ? STAGES : LEGACY_STAGES;
        const noPost = stage === 'post-interview' && postNotPassed({ items: collectItems(signed, { collection: loadCollection(dir) }) });
        const target = noPost ? 'accepted' : order[order.findIndex(s => s.id === stage) + 1]!.id;
        plantHistoricalAdvance(dir, signed, target, testClock.now());
        writeFileSync(file, `${JSON.stringify(signed, null, 2)}\n`);
      }
    }
  } finally { testClock.set(new Date(clock)); }
  const after = JSON.parse(readFileSync(file, 'utf8')) as JsonObject;
  if (JSON.stringify(asArray(after.signoffs).slice(0, asArray(before.signoffs).length)) !== JSON.stringify(before.signoffs)) throw new Error('Re-approval rewrote historical signatures');
  return dir;
}

/**
 * Register the example chain's background plate, which its post_composition
 * option sets offer, through `input add` (#1487: a relayed pick needs a record
 * time for every input the set names).
 */
export function registerChainBackground(root: string, now: number): void {
  const path = 'inputs/background.png';
  const project = JSON.parse(readFileSync(join(root, 'project.json'), 'utf8')) as JsonObject;
  if (asArray(project.inputs).some(input => isObject(input) && input.path === path)) return;
  mkdirSync(join(root, 'inputs'), { recursive: true });
  cpSync(join(TEMPLATES_DIR, 'example-chain', path), join(root, path));
  const result = inputCommand(['add', path, root, '--origin', 'synthetic background plate'], now);
  if (result.exit !== 0) throw new Error(`input add ${path} exited ${result.exit}: ${result.stderr ?? ''}`);
}
