import { asArray, isObject, type Finding } from './check.ts';
import { OWNER_CHAT_USAGE, ownerChatAuthorityFinding } from './owner-chat.ts';
import { checkpointGeneration } from './plan-history.ts';
import { stepHash } from './step-hash.ts';
import { stageOfStep } from './stages.ts';
import { currentVisibleSway, evaluateVisibleSway, readVisibleSwayRule, type SwayOutput } from './visible-sway.ts';
import type { Json, JsonObject } from './templates.ts';

export const BAR_AMENDMENT_V1 = 'rig-create/bar-amendment@1';
export const BAR_AMENDMENT_V2 = 'rig-create/bar-amendment@2';
export const BAR_AMENDMENT_SUPERSEDES_INVALID = 'BAR_AMENDMENT_SUPERSEDES_INVALID';
export const BAR_AMENDMENT_CHRONOLOGY = 'BAR_AMENDMENT_CHRONOLOGY';
export const BAR_AMENDMENT_OWNER_CHAT_REQUIRED = 'BAR_AMENDMENT_OWNER_CHAT_REQUIRED';
export const BAR_AMENDMENT_CARRY_INVALID = 'BAR_AMENDMENT_CARRY_INVALID';
export const BAR_AMENDMENT_CONFLICT = 'BAR_AMENDMENT_CONFLICT';
export const BAR_AMENDMENT_SUBJECT_GONE = 'BAR_AMENDMENT_SUBJECT_GONE';
export const BAR_AMENDMENT_CARRY_MISSING = 'BAR_AMENDMENT_CARRY_MISSING';

const V1_KEYS = 'amended_bar,at,by,generation,reason,schema,sha256,step,verbatim';
const V2_KEYS = 'amended_bar,at,by,generation,reason,rule,schema,sha256,step,verbatim';
const OWNER_RELAY_KEYS = ['owner_chat_required', 'source', 'said_at', 'relayed_by'];
/**
 * `supersedes` always follows `rule` in a typed entry. It and a carry name one stored entry by its step, hash,
 * generation and recorded time: entries replaced within one generation share the first three.
 */
export const ENTRY_REFERENCE_KEYS = ['step', 'sha256', 'generation', 'at'] as const;
const CARRY_KEYS = ['step', 'sha256', 'generation', 'carries'] as const;

export type EntryReference = { step: string; sha256: string; generation: number; at: string };
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function entryReference(entry: JsonObject): EntryReference {
  return { step: String(isObject(entry.step) ? entry.step.id : ''), sha256: String(entry.sha256), generation: Number(entry.generation), at: String(entry.at) };
}

/** The command-line form of a reference: `<step>:<sha256>:<generation>:<at>`. */
export function referenceArgument(reference: EntryReference): string {
  return `${reference.step}:${reference.sha256}:${reference.generation}:${reference.at}`;
}

export function parseReferenceArgument(value: string): EntryReference | undefined {
  const named = /^(.+):([a-f0-9]{64}):(0|[1-9]\d*):(\d{4}-\d{2}-\d{2}T.+)$/.exec(value);
  if (!named || !Number.isSafeInteger(Number(named[3])) || !ISO_TIME.test(named[4]!)) return;
  return { step: named[1]!, sha256: named[2]!, generation: Number(named[3]), at: named[4]! };
}

function sameReference(a: Json | undefined, b: EntryReference): boolean {
  return isObject(a) && a.step === b.step && a.sha256 === b.sha256 && a.generation === b.generation && a.at === b.at;
}

function referenceShape(value: Json | undefined): value is JsonObject {
  return isObject(value) && Object.keys(value).join(',') === ENTRY_REFERENCE_KEYS.join(',')
    && typeof value.step === 'string' && !!value.step.trim() && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256)
    && Number.isSafeInteger(value.generation) && Number(value.generation) >= 0 && typeof value.at === 'string' && ISO_TIME.test(value.at);
}

/** The step a step id had at one replacement generation: a retained earlier version, or the current row. */
function stepAtGeneration(project: JsonObject, id: string, generation: number): JsonObject | undefined {
  const plan = isObject(project.plan) ? project.plan : {};
  const versions = asArray(plan.replaced).filter(entry => isObject(entry) && isObject(entry.step) && entry.step.id === id);
  const historical = versions[generation];
  if (isObject(historical)) return isObject(historical.step) ? historical.step : undefined;
  if (generation !== versions.length) return;
  const current = asArray(plan.steps).find(step => isObject(step) && step.id === id);
  return isObject(current) ? current : undefined;
}

/** The validated amendment journal, its carry references and each step id's owner-rule chain. */
export interface BarPolicy {
  entries: JsonObject[];
  carries: JsonObject[];
  /** The latest rule of each step id's chain that no later entry superseded. */
  heads: Map<string, JsonObject>;
  /** Each superseded entry and the entry that replaced or withdrew it. */
  superseded: Map<JsonObject, JsonObject>;
}

const EMPTY: BarPolicy = { entries: [], carries: [], heads: new Map(), superseded: new Map() };

export function barAmendmentOwnerChatRequired(path: string): Finding {
  return { code: BAR_AMENDMENT_OWNER_CHAT_REQUIRED, path,
    message: `${path}: replacing or withdrawing an owner rule needs the owner's exact words. Use rig-create plan bar-amend with ${OWNER_CHAT_USAGE}.` };
}

/** Policy amendments never change the authored step or its approval hash. */
export function readBarPolicy(project: JsonObject, refusals: Finding[], now = Date.now(), warnings?: Finding[]): BarPolicy {
  const plan = isObject(project.plan) ? project.plan : {};
  if (plan.bar_amendments === undefined && plan.bar_carries === undefined) return EMPTY;
  const start = refusals.length;
  const entries: JsonObject[] = [];
  const identities = new Map<string, JsonObject>();
  const references = new Set<string>();
  let previousAt = -Infinity;
  const fail = (path: string): void => {
    refusals.push({ code: 'BAR_AMENDMENT_INVALID', path,
      message: `${path}: restore the original step, hash, generation, amended bar, operator, date, reason and exact words; use plan bar-amend` });
  };
  const named = (code: string, path: string, detail: string): void => { refusals.push({ code, path, message: `${path}: ${detail}` }); };
  if (plan.bar_amendments !== undefined && !Array.isArray(plan.bar_amendments)) { fail('plan.bar_amendments'); return EMPTY; }
  for (const [index, raw] of asArray(plan.bar_amendments).entries()) {
    const path = `plan.bar_amendments[${index}]`;
    const typed = isObject(raw) && raw.schema === BAR_AMENDMENT_V2;
    const keys = isObject(raw) ? Object.keys(raw) : [];
    const superseding = typed && keys.includes('supersedes');
    if (!isObject(raw) || keys.filter(key => key !== 'supersedes' && !(superseding && OWNER_RELAY_KEYS.includes(key))).sort().join(',') !== (typed ? V2_KEYS : V1_KEYS)
      || (superseding && keys.indexOf('supersedes') !== keys.indexOf('rule') + 1)
      || (!typed && (raw.schema !== BAR_AMENDMENT_V1 || keys.includes('supersedes'))) || !isObject(raw.step)
      || typeof raw.step.id !== 'string' || !raw.step.id.trim() || !['rig', 'post'].includes(String(raw.step.phase))
      || typeof raw.step.bar !== 'string' || !raw.step.bar.trim() || raw.sha256 !== stepHash(raw.step)
      || !Number.isSafeInteger(raw.generation) || Number(raw.generation) < 0
      || Number(raw.generation) > checkpointGeneration(project, raw.step.id)
      || ['amended_bar', 'by', 'reason', 'verbatim'].some(key => typeof raw[key] !== 'string' || !String(raw[key]).trim())
      || typeof raw.at !== 'string' || !ISO_TIME.test(raw.at)
      || !Number.isFinite(Date.parse(raw.at)) || Date.parse(raw.at) > now) {
      fail(path); continue;
    }
    if (superseding && !referenceShape(raw.supersedes)) { fail(`${path}.supersedes`); continue; }
    // A withdrawal is the one typed entry without a rule, and it always names what it withdraws.
    if (typed && (raw.rule === null ? !superseding : !readVisibleSwayRule(raw.rule)) || (typed && !barRuleOutput(raw.step))) {
      fail(`${path}.rule`); continue;
    }
    const id = raw.step.id;
    const identity = JSON.stringify([id, raw.sha256, raw.generation]);
    const reference = JSON.stringify([id, raw.sha256, raw.generation, raw.at]);
    const at = Date.parse(raw.at);
    const shared = identities.get(identity);
    // One generation holds one amendment, except a chain: an entry naming what it supersedes, or a new rule after a withdrawal.
    const sharing = shared === undefined || superseding
      || (typed && raw.rule !== null && shared.schema === BAR_AMENDMENT_V2 && shared.rule === null);
    if (stepHash(stepAtGeneration(project, id, Number(raw.generation)) ?? {}) !== raw.sha256 || at < previousAt
      || !sharing || references.has(reference)) {
      fail(path); continue;
    }
    previousAt = at;
    identities.set(identity, raw);
    references.add(reference);
    entries.push(raw);
  }
  const carries: JsonObject[] = [];
  if (plan.bar_carries !== undefined && !Array.isArray(plan.bar_carries)) named(BAR_AMENDMENT_CARRY_INVALID, 'plan.bar_carries', 'must be a list of references written by plan revise; restore it');
  const carried = new Set<string>();
  for (const [index, raw] of asArray(plan.bar_carries).entries()) {
    const path = `plan.bar_carries[${index}]`;
    const key = isObject(raw) ? JSON.stringify([raw.step, raw.generation]) : '';
    if (!isObject(raw) || Object.keys(raw).join(',') !== CARRY_KEYS.join(',') || typeof raw.step !== 'string'
      || !Number.isSafeInteger(raw.generation) || Number(raw.generation) < 1 || !referenceShape(raw.carries) || raw.carries.step !== raw.step
      || Number(raw.carries.generation) >= Number(raw.generation) || carried.has(key)
      || stepHash(stepAtGeneration(project, raw.step, Number(raw.generation)) ?? {}) !== raw.sha256
      || !entries.some(entry => entry.schema === BAR_AMENDMENT_V2 && entry.rule !== null && sameReference(raw.carries, entryReference(entry)))) {
      named(BAR_AMENDMENT_CARRY_INVALID, path, 'a carry names one owner rule of the same step and the step at a later generation; restore the reference plan revise wrote');
      continue;
    }
    carried.add(key);
    carries.push(raw);
  }
  // A rule binds the generation it was written at, and every later generation a revise carried it to.
  const boundAt = (entry: JsonObject, generation: number): boolean => entry.generation === generation
    || carries.some(carry => carry.step === entryReference(entry).step && carry.generation === generation
      && sameReference(carry.carries, entryReference(entry)));
  const heads = new Map<string, JsonObject>();
  const superseded = new Map<JsonObject, JsonObject>();
  for (const entry of entries) {
    const path = `plan.bar_amendments[${asArray(plan.bar_amendments).indexOf(entry)}]`;
    const { step: id, generation } = entryReference(entry);
    const head = heads.get(id);
    const active = head !== undefined && boundAt(head, generation) ? head : undefined;
    if (entry.supersedes !== undefined) {
      if (!active || !sameReference(entry.supersedes, entryReference(active))) {
        named(BAR_AMENDMENT_SUPERSEDES_INVALID, `${path}.supersedes`, `names ${JSON.stringify(entry.supersedes)}, which is not the active owner rule of step ${id}; name the active rule's step, sha256, generation and at`);
        continue;
      }
      if (Date.parse(String(entry.at)) <= Date.parse(String(active.at))) {
        named(BAR_AMENDMENT_CHRONOLOGY, `${path}.at`, `the owner's words must be recorded after the rule they replace or withdraw (${String(active.at)}); record them with plan bar-amend after that time`);
        continue;
      }
      if (OWNER_RELAY_KEYS.some(key => Object.hasOwn(entry, key))) {
        if (entry.owner_chat_required !== true) {
          named('OWNER_CHAT_INVALID', `${path}.owner_chat_required`, 'restore the true stamp the writer recorded with the owner relay');
        } else {
          const authority = ownerChatAuthorityFinding({ ...entry, by: String(entry.by).trim() }, path, entry.verbatim);
          if (authority) {
            const finding = authority.code === 'OWNER_CHAT_REQUIRED' ? barAmendmentOwnerChatRequired(path) : authority;
            refusals.push({ ...finding, message: `${finding.message} Restore the original recorded owner relay.` });
          } else if (Date.parse(String(entry.said_at)) < Date.parse(String(active.at))) {
            named(BAR_AMENDMENT_CHRONOLOGY, `${path}.said_at`, `owner chat predates the superseded rule recorded at ${String(active.at)}. Restore the original relay. For a new change pass the actual time the owner spoke with --said-at.`);
          }
        }
      } else {
        warnings?.push({ ...barAmendmentOwnerChatRequired(path),
          message: `${path}: This ${entry.rule === null ? 'withdrawal' : 'replacement'} was written by an earlier release and has no recorded owner relay. Preserve the historical entry. For a new change use rig-create plan bar-amend with ${OWNER_CHAT_USAGE}.` });
      }
      superseded.set(active, entry);
      if (entry.rule === null) heads.delete(id); else heads.set(id, entry);
    } else if (active) {
      named(BAR_AMENDMENT_CONFLICT, path, `step ${id} already has an active owner rule; replace or withdraw it with plan bar-amend --supersedes`);
    } else if (entry.schema === BAR_AMENDMENT_V2) heads.set(id, entry);
  }
  for (const carry of carries) {
    // The carried rule was active when the revise left the previous generation.
    const before = Number(carry.generation) - 1;
    const activeThen = entries.some(row => sameReference(carry.carries, entryReference(row)) && row.schema === BAR_AMENDMENT_V2
      && row.rule !== null && boundAt(row, before)
      && ![...superseded.entries()].some(([old, by]) => old === row && Number(by.generation) <= before));
    if (!activeThen) {
      named(BAR_AMENDMENT_CARRY_INVALID, `plan.bar_carries[${asArray(plan.bar_carries).indexOf(carry)}]`, 'the carried rule was not the active owner rule when the step was revised; restore the reference plan revise wrote');
    }
  }
  // Only typed rules are carried, and plan revise always carries the active one: a rule left behind lost its carry.
  for (const [id, head] of heads) {
    const generation = checkpointGeneration(project, id);
    if (!boundAt(head, generation)) {
      named(BAR_AMENDMENT_CARRY_MISSING, `plan.bar_amendments[${asArray(plan.bar_amendments).indexOf(head)}]`,
        `the owner's rule for step ${id} is not carried to its generation ${generation}; restore the plan.bar_carries reference plan revise wrote`);
    }
  }
  return refusals.length === start ? { entries, carries, heads, superseded } : EMPTY;
}

export function collectBarAmendments(project: JsonObject, refusals: Finding[], now = Date.now(), warnings?: Finding[]): JsonObject[] {
  return readBarPolicy(project, refusals, now, warnings).entries;
}

/** The owner rule a step carries now: its chain's active head, bound at the step's current hash and generation. */
export function activeOwnerRule(project: JsonObject, step: JsonObject, now = Date.now(), policy = readBarPolicy(project, [], now)): JsonObject | undefined {
  const id = String(step.id);
  const head = policy.heads.get(id);
  if (!head) return;
  const sha = stepHash(step);
  const generation = checkpointGeneration(project, id);
  const own = entryReference(head);
  if (own.sha256 === sha && own.generation === generation) return head;
  if (policy.carries.some(carry => carry.step === id && carry.sha256 === sha && carry.generation === generation
    && sameReference(carry.carries, own))) return head;
}

/** A later revision, even one restoring identical text, does not inherit policy unless it carries an owner rule. */
export function effectiveBar(project: JsonObject, step: JsonObject, now = Date.now()): string {
  const entry = activeBarAmendment(project, step, now);
  return entry ? String(entry.amended_bar) : String(step.bar ?? '');
}

function activeBarAmendment(project: JsonObject, step: JsonObject, now: number): JsonObject | undefined {
  const policy = readBarPolicy(project, [], now);
  const rule = activeOwnerRule(project, step, now, policy);
  if (rule) return rule;
  const generation = checkpointGeneration(project, String(step.id));
  return policy.entries.findLast(entry => isObject(entry.step)
    && entry.step.id === step.id && entry.sha256 === stepHash(step) && entry.generation === generation);
}

export function barRuleOutput(step: JsonObject): SwayOutput | undefined {
  if (step.phase === 'post') return 'direction';
  if (step.phase === 'rig' && stageOfStep('rig', String(step.id)) !== 'parts') return 'rig';
}

export function producerBarFinding(dir: string, project: JsonObject, step: JsonObject, now: number): Finding | undefined {
  const entry = activeOwnerRule(project, step, now);
  const kind = barRuleOutput(step);
  const rule = readVisibleSwayRule(entry?.rule);
  if (!rule || !kind) return;
  const { reading, finding } = currentVisibleSway(dir, project, kind);
  return finding ?? evaluateVisibleSway(rule, reading, `plan.steps[${String(step.id)}].rule`);
}

/**
 * The owner rules an acceptance cites: each typed rule with its state. An active rule carries the producer's outcome
 * on its bound reading; a replaced or withdrawn one cites the superseding entry and its recorded relay.
 */
export function ownerRuleRows(dir: string, project: JsonObject, now: number): JsonObject[] {
  const policy = readBarPolicy(project, [], now);
  const steps = asArray(isObject(project.plan) ? project.plan.steps : undefined).filter(isObject);
  const cite = (entry: JsonObject): JsonObject => ({ ...entryReference(entry), at: String(entry.at) });
  return policy.entries.filter(entry => entry.schema === BAR_AMENDMENT_V2 && entry.rule !== null).map(entry => {
    const row = { step: entryReference(entry).step, rule: entry.rule!, entry: cite(entry), verbatim: String(entry.verbatim) };
    const by = policy.superseded.get(entry);
    if (by) {
      const relay: JsonObject = by.owner_chat_required === true ? { owner_chat: { source: by.source!,
        by: by.by!, at: by.at!, said_at: by.said_at!, relayed_by: by.relayed_by!, verbatim: by.verbatim! } } : {};
      return by.rule === null ? { ...row, state: 'withdrawn', withdrawn_by: cite(by), words: String(by.verbatim), ...relay }
        : { ...row, state: 'replaced', replaced_by: cite(by), ...relay };
    }
    const step = steps.find(candidate => candidate.id === row.step);
    const kind = step && barRuleOutput(step);
    const rule = readVisibleSwayRule(entry.rule);
    if (!step || !kind || !rule || activeOwnerRule(project, step, now, policy) !== entry) return { ...row, state: 'inactive' };
    const { reading, finding } = currentVisibleSway(dir, project, kind);
    const unmet = finding ?? evaluateVisibleSway(rule, reading, `plan.steps[${row.step}].rule`);
    const outcome = unmet === undefined ? 'PASS' : unmet.code === 'VISIBLE_SWAY_FAILED' ? 'FAIL' : unmet.code === 'VISIBLE_SWAY_UNMEASURED' ? 'SKIP' : undefined;
    return { ...row, state: 'active', ...(outcome ? { outcome } : { code: unmet!.code }) };
  });
}
