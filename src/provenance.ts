import { fixedNotApplicableCamera } from './direction-citation.ts';
import { matchesOwnerChatQuote } from './owner-chat.ts';
/**
 * Provenance per config section (docs/INTERVIEW.md § Provenance): every
 * section of the config a version was built from cites the guide sentence or
 * the delegation it rests on, in `versions[].provenance`. Run as part of
 * `interview --check`, over the same `Ctx`; the codes are in docs/CHECKS.md
 * § Provenance.
 *
 * Which sections a config has:
 * - The config file named in `provenance.config.path` is read when it is under
 *   the project folder and its sha256 matches `provenance.config.sha256`; its
 *   top-level keys are the sections, and each must be cited. A rig config's
 *   records (`x-…`) and annotations (`note`, `…_note`) are not sections.
 * - Otherwise (`derived/` is not kept, so this is the usual case) the sections
 *   `provenance.sections` lists are the ones checked, and the report says the
 *   config's own list could not be verified (`provenance[].config`).
 *
 * Which sections need a citation:
 * - `kind: "rig"`: the config is a `@rig-c/parts` config; a section placed
 *   `none` in src/waypoints.ts (`key`, `note`, `generation`, …) is not a
 *   direction call and needs none. Every other section does.
 * - `kind: "post"`: the config is the post tool's, whose sections are not
 *   parts sections and are not on the placement table; every one of them is a
 *   direction call and needs a citation, and it cites a post item (or a
 *   framing answer), never a rig waypoint.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from './check-reads.ts';
import { relative, resolve, sep } from 'node:path';

import { answered, asArray, asString, collectionQuestion, isDecision, isObject, itemFor, type Ctx, type Item } from './check.ts';
import type { PartsSections } from './parts-sections.ts';
import type { Json, JsonObject } from './templates.ts';
import { SECTION_PLACEMENT, WAYPOINT_ASKS } from './waypoints.ts';
import { currentStepPlan, planStepOfGuide } from './stages.ts';

/** A silent question its step plan covers rests on the plan: a delegated entry, or a quote of the plan's text. */
function stepPlanCites(ctx: Ctx, item: Item, delegated: boolean, quote: string | null): boolean {
  const plan = currentStepPlan(ctx.project, planStepOfGuide(item.id, item.kind === 'post'));
  if (plan === undefined) return false;
  if (delegated) return true;
  if (quote === null || quote === '' || typeof plan.path !== 'string') return false;
  try { return readFileSync(resolve(ctx.dir, plan.path), 'utf8').replace(/\s+/g, ' ').includes(quote.replace(/\s+/g, ' ')); } catch { return false; }
}

/** How the version's section list was obtained. */
export type ConfigRead =
  | 'verified' // the config file was read and its hash matched; its keys are the sections
  | 'absent' // no file at provenance.config.path under the project; the listed sections were checked
  | 'changed' // the file is there but its hash differs; the listed sections were checked
  | 'unreadable'; // the file is there but is not a JSON object, or the path leaves the project

export interface ProvenanceSummary {
  readonly version: string;
  readonly kind: 'rig' | 'post';
  readonly config_path: string | null;
  readonly config: ConfigRead;
  /** The sections checked: the config's keys when verified, else the ones provenance lists. */
  readonly sections: string[];
}

function versionLabel(v: JsonObject, index: number): string {
  return typeof v.n === 'number' ? `versions[v${v.n}]` : `versions[${index}]`;
}

function sha256(file: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return null; // a directory or an unreadable file: reported as `unreadable`, never a crash
  }
}

/**
 * A top-level key parts reads nothing from: a record (`x-` and at least one
 * character more, any JSON) or an annotation (`note` or `<name>_note`, holding
 * a string). Records are tested first, so `x-seed_note` is a record whatever it
 * holds. This mirrors `isRecordKey` and `isDoorKey` with the loader's string
 * test for annotations in @rig-c/parts `src/config.ts` (AUTHORING §3); `xstatus`,
 * `x_status`, `X-status` and a bare `x-` are not record names.
 */
function isAnnotationOrRecord(key: string, value: unknown): boolean {
  if (key.length > 2 && key.startsWith('x-')) return true;
  return (key === 'note' || key.endsWith('_note')) && typeof value === 'string';
}

/**
 * Reads the config's top-level keys when the file is the one the version was
 * built from, leaving out the keys `skip` is true for (a rig config's records
 * and annotations).
 */
function readConfigSections(
  dir: string,
  config: Json | undefined,
  skip: (key: string, value: unknown) => boolean = () => false,
): { read: ConfigRead; path: string | null; sections: string[] | null; document?: JsonObject } {
  const path = isObject(config) ? asString(config.path) : null;
  if (path === null) return { read: 'absent', path: null, sections: null };
  const file = resolve(dir, path);
  const rel = relative(dir, file);
  if (rel === '' || rel.startsWith('..') || rel.startsWith(sep)) return { read: 'unreadable', path, sections: null };
  if (!existsSync(file)) return { read: 'absent', path, sections: null };
  const expected = isObject(config) ? asString(config.sha256) : null;
  const actual = sha256(file);
  if (actual === null) return { read: 'unreadable', path, sections: null };
  if (expected === null || actual !== expected) return { read: 'changed', path, sections: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return { read: 'unreadable', path, sections: null };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { read: 'unreadable', path, sections: null };
  return { read: 'verified', path, document: parsed as JsonObject, sections: Object.entries(parsed).filter(([k, v]) => !skip(k, v)).map(([k]) => k) };
}

/**
 * The answers a citation may rest on: the current one, and every earlier one
 * in the question's `history[]` — a version built before an answer was
 * replaced was built from the answer as it was then (INTERVIEW.md § Answer
 * shape: a replaced answer moves whole into `history[]`).
 */
function locatedAnswers(item: Item, ctx: Pick<Ctx, 'collection'>): { answer: JsonObject; path: string }[] {
  const s = item.state;
  const current = s.state === 'user' || s.state === 'delegated' || s.state === 'not_applicable' ? s.answer : null;
  const recordPath = item.path.slice(0, item.path.lastIndexOf('.'));
  let currentPath = item.path;
  const history = asArray(item.record.history).flatMap((answer, index) =>
    isObject(answer) ? [{ answer, path: `${recordPath}.history[${index}]` }] : []);
  // An inherited answer's earlier versions live in the collection question's history, not the member's.
  if (isObject(item.raw) && item.raw.basis === 'inherited' && ctx.collection !== null && isObject(item.raw.from)) {
    const question = asString(item.raw.from.question);
    const source = question === null ? undefined : collectionQuestion(ctx.collection, question);
    if (source !== undefined) {
      const interview = isObject(ctx.collection.interview) ? ctx.collection.interview : {};
      const post = isObject(interview.post) ? interview.post : {};
      const lists = [
        [interview.questions, 'questions', 'answer'],
        [interview.framing, 'framing', 'answer'],
        [interview.waypoints, 'waypoints', 'guide'],
        [post.items, 'post.items', 'guide'],
      ] as const;
      const location = lists.find(([entries]) => asArray(entries).includes(source));
      if (location) {
        const [, list, field] = location;
        const sourcePath = `collection.json:interview.${list}[${question}]`;
        currentPath = `${sourcePath}.${field}`;
        asArray(source.history).forEach((answer, index) => {
          if (isObject(answer)) history.push({ answer, path: `${sourcePath}.history[${index}]` });
        });
      }
    }
  }
  return current === null ? history : [{ answer: current, path: currentPath }, ...history];
}

export function answersOf(item: Item, ctx: Pick<Ctx, 'collection'>): JsonObject[] {
  return locatedAnswers(item, ctx).map(({ answer }) => answer);
}

/** The stored sentences a quote may be taken from: each answer's `verbatim` and every `additions[].verbatim`. */
function sentences(item: Item, ctx: Pick<Ctx, 'collection'>): { text: string; path: string }[] {
  const out: { text: string; path: string }[] = [];
  for (const { answer, path } of locatedAnswers(item, ctx)) {
    const verbatim = asString(answer.verbatim);
    if (verbatim !== null) out.push({ text: verbatim, path: `${path}.verbatim` });
    asArray(answer.additions).forEach((addition, index) => {
      if (!isObject(addition)) return;
      const text = asString(addition.verbatim);
      if (text !== null) out.push({ text, path: `${path}.additions[${index}].verbatim` });
    });
  }
  return out;
}

const OUTER_MARKS = [
  ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"],
  ['“', '”'], ['‘', '’'], ['(', ')'], ['[', ']'],
] as const;

/** A delegation the citation can rest on: an answer that is delegated, or a user answer that left part open, with the agent's decision written. */
function delegationOf(item: Item, ctx: Pick<Ctx, 'collection'>): 'ok' | 'not-delegated' | 'undecided' {
  let undecided = false;
  for (const answer of answersOf(item, ctx)) {
    if (answer.delegated === true) {
      if (isDecision(answer.agent_decision)) return 'ok';
      undecided = true;
    } else if (answer.delegated === false && isDecision(answer.agent_decision)) {
      return 'ok';
    }
  }
  return undecided ? 'undecided' : 'not-delegated';
}

/** Answers that explicitly record this canonical ask. Keep each answer intact for evidence checks. */
export function askAnswers(item: Item, ctx: Pick<Ctx, 'collection'>, id: string): JsonObject[] {
  return answersOf(item, ctx).filter((answer) => asArray(answer.asks).some((entry) => isObject(entry) && entry.id === id));
}

function checkCitationAsks(ctx: Ctx, item: Item, raw: JsonObject, path: string): void {
  const answers = answersOf(item, ctx);
  if (!('asks' in raw)) {
    if (answers.some((answer) => Array.isArray(answer.asks))) {
      ctx.warnings.push({ code: 'CITATION_ASKS_MISSING', path, message: `${path}: guide '${item.id}' has per-ask coverage; add asks naming the recorded ask ids this citation rests on` });
    }
    return;
  }
  if (!Array.isArray(raw.asks) || raw.asks.length === 0 || raw.asks.some((id) => typeof id !== 'string' || id === '')
    || new Set(raw.asks).size !== raw.asks.length) {
    ctx.refusals.push({ code: 'CITATION_ASKS_MALFORMED', path, message: `${path}: guide '${item.id}' needs asks as a nonempty list of unique ask ids; name each recorded ask once` });
    return;
  }
  for (const id of raw.asks as string[]) {
    if (!(item.kind !== 'waypoint' && id === item.id) && !WAYPOINT_ASKS[item.id]?.some((ask) => ask.id === id)) {
      ctx.refusals.push({ code: 'CITATION_ASK_UNKNOWN', path, message: `${path}: guide '${item.id}' has no ask '${id}'; choose an id from its waypoint asks` });
      continue;
    }
    const recorded = askAnswers(item, ctx, id);
    if (recorded.length === 0) {
      ctx.refusals.push({ code: 'CITATION_ASK_UNRECORDED', path, message: `${path}: guide '${item.id}' does not record ask '${id}'; record its user answer or delegation before citing it` });
      continue;
    }
    const quote = asString(raw.quote);
    const valid = recorded.some((answer) => asArray(answer.asks).some((entry) => {
      if (!isObject(entry) || entry.id !== id) return false;
      if (entry.state === 'delegated') return raw.delegated === true && isDecision(answer.agent_decision);
      if (entry.state !== 'user' || raw.delegated === true || quote === null || quote === '') return false;
      return [answer.verbatim, ...asArray(answer.additions).filter(isObject).map((add) => add.verbatim)]
        .some((sentence) => typeof sentence === 'string' && sentence.includes(quote));
    }));
    if (!valid) ctx.refusals.push({ code: 'CITATION_ASK_STATE', path, message: `${path}: guide '${item.id}' ask '${id}' contradicts this citation; quote the user words for a user ask, or use delegated: true with a decided delegation on the same answer` });
  }
}

export function needsCitation(kind: 'rig' | 'post', section: string): boolean {
  if (kind === 'post') return true;
  return SECTION_PLACEMENT[section]?.kind !== 'none';
}

export function checkEntry(ctx: Ctx, kind: 'rig' | 'post', path: string, raw: Json): void {
  if (!isObject(raw)) {
    ctx.refusals.push({ code: 'ENTRY_UNCITED', path, message: `${path}: an entry is an object { entry, guide, quote | delegated: true }` });
    return;
  }
  const label = asString(raw.entry);
  const named = label === null ? path : `${path} ('${label}')`;
  const quote = asString(raw.quote);
  const delegated = raw.delegated === true;
  const guide = asString(raw.guide);
  if ((quote === null || quote === '') && !delegated) {
    ctx.refusals.push({ code: 'ENTRY_UNCITED', path, message: `${named}: neither a quote nor delegated: true; a decision nobody gave — find the sentence, ask for one, or remove the entry` });
    return;
  }
  if (guide === null) {
    ctx.refusals.push({ code: 'CITATION_GUIDE_UNKNOWN', path, message: `${named}: no guide id; name the answer it rests on` });
    return;
  }
  const item = itemFor(ctx, guide);
  if (item === undefined) {
    ctx.refusals.push({ code: 'CITATION_GUIDE_UNKNOWN', path, message: `${named}: cites '${guide}', which is no framing, waypoint or post item of this interview` });
    return;
  }
  if (!answered(item.state) && item.state.state === 'silent' && stepPlanCites(ctx, item, delegated, quote)) return;
  if (!answered(item.state)) {
    ctx.refusals.push({ code: 'CITATION_GUIDE_SILENT', path, message: `${named}: cites '${guide}', which has no answer (${item.path} is ${item.state.state})` });
    return;
  }
  if (kind === 'post' && item.kind === 'waypoint') {
    ctx.refusals.push({ code: 'CITATION_WRONG_PHASE', path, message: `${named}: a post version cites rig waypoint '${guide}'; a post config section rests on a post item (or a framing answer) — rig feedback makes a new rig version` });
    return;
  }
  checkCitationAsks(ctx, item, raw, path);
  if (quote !== null && quote !== '') {
    const candidates = sentences(item, ctx);
    if (!candidates.some(({ text }) => text.includes(quote))
      && !(item.id === 'post_composition' && answersOf(item, ctx).some(answer => matchesOwnerChatQuote(answer, quote)))) {
      const marks = quote.length >= 2
        ? OUTER_MARKS.find(([open, close]) => quote.startsWith(open) && quote.endsWith(close))
        : undefined;
      let detail = '';
      if (marks) {
        const inner = quote.slice(1, -1);
        const match = candidates.find(({ text }) => text === inner);
        if (match) detail = `\n  Removing the outer marks ${marks.join('')} would match ${match.path} exactly. Quote that field verbatim.`;
      }
      const ownerChat = item.id === 'post_composition' ? ' or complete owner_words' : '';
      ctx.refusals.push({ code: 'QUOTE_NOT_FOUND', path, message: `${named}: quote ${JSON.stringify(quote)} is in no verbatim or additions[]${ownerChat} of ${item.path} (current or history[]); a quote is an exact fragment of a stored sentence${detail}` });
    }
  } else {
    const d = delegationOf(item, ctx);
    if (d === 'not-delegated') {
      ctx.refusals.push({ code: 'DELEGATION_NOT_GIVEN', path, message: `${named}: cites '${guide}' as delegated, but no answer at ${item.path} (current or history[]) is a delegation or carries an agent_decision — the user did not hand this over` });
    } else if (d === 'undecided') {
      ctx.refusals.push({ code: 'DELEGATION_NOT_GIVEN', path, message: `${named}: cites the delegation at '${guide}', but ${item.path} has no agent_decision; the decision the section follows is not written` });
    }
  }
}

/** Checks every `versions[]` entry of kind `rig` or `post`; returns what was read, per version, for the report. */
export function checkProvenance(ctx: Ctx, parts: PartsSections | null): ProvenanceSummary[] {
  const summaries: ProvenanceSummary[] = [];
  const known = new Set([...Object.keys(SECTION_PLACEMENT), ...(parts?.sections ?? [])]);
  asArray(ctx.project.versions).forEach((v, index) => {
    if (!isObject(v) || v.pre_interview === true || (v.kind !== 'rig' && v.kind !== 'post')) return;
    const kind = v.kind;
    const label = versionLabel(v, index);
    const prov = v.provenance;
    if (!isObject(prov) || !isObject(prov.sections)) {
      ctx.refusals.push({ code: 'PROVENANCE_MISSING', path: `${label}.provenance`, message: `${label}.provenance has no sections{}; a version built from a config cites, per section, the guide it rests on` });
      return;
    }
    const cited = prov.sections;
    // A rig config's records and annotations are not sections and need no citation; a section parts or the table knows is kept.
    const read = readConfigSections(ctx.dir, prov.config, kind === 'rig' ? (k, val) => !known.has(k) && isAnnotationOrRecord(k, val) : undefined);
    const sections = kind === 'post' && isObject(prov.direction) ? ['camera', 'timing'] : read.sections ?? Object.keys(cited);
    summaries.push({ version: label, kind, config_path: read.path, config: read.read, sections });
    if (read.read === 'changed') {
      ctx.warnings.push({ code: 'PROVENANCE_CONFIG_CHANGED', path: `${label}.provenance.config`, message: `${label}.provenance.config: ${read.path} is present but its sha256 is not the recorded one; the sections listed were checked, not the file's` });
    }
    for (const section of sections) {
      const path = `${label}.provenance.sections[${section}]`;
      if (kind === 'rig' && !known.has(section)) {
        ctx.refusals.push({ code: 'SECTION_UNKNOWN', path, message: `${path}: '${section}' is no @rig-c/parts${parts === null ? '' : ` ${parts.version}`} section; a misspelt name leaves the real section uncited` });
        continue;
      }
      const entries = asArray(cited[section]);
      if (entries.length === 0) {
        if (needsCitation(kind, section)) {
          ctx.refusals.push({ code: 'SECTION_UNCITED', path, message: `${path}: the config has section '${section}' and nothing cites the guide or delegation it rests on` });
        }
        continue;
      }
      entries.forEach((e, i) => {
        const item = isObject(e) && typeof e.guide === 'string' ? itemFor(ctx, e.guide) : undefined;
        if (kind === 'post' && isObject(prov.direction) && fixedNotApplicableCamera(section, item, e, read.document)) return;
        checkEntry(ctx, kind, `${path}[${i}]`, e);
      });
    }
    // A citation under a key the config listing skipped (a record or annotation) is still no section.
    if (kind === 'rig') {
      for (const section of Object.keys(cited)) {
        if (known.has(section) || sections.includes(section)) continue;
        const path = `${label}.provenance.sections[${section}]`;
        ctx.refusals.push({ code: 'SECTION_UNKNOWN', path, message: `${path}: '${section}' is no @rig-c/parts${parts === null ? '' : ` ${parts.version}`} section; a misspelt name leaves the real section uncited` });
      }
    }
  });
  return summaries;
}

/** Lines for the human report: one per version whose config could not be read, so an unverified section list is said, not implied. */
export function formatProvenance(summaries: readonly ProvenanceSummary[]): string[] {
  const unverified = summaries.filter((s) => s.config !== 'verified');
  if (summaries.length === 0) return [];
  const head = `  provenance: ${summaries.length} version${summaries.length === 1 ? '' : 's'} checked`;
  if (unverified.length === 0) return [`${head}; every config read`];
  return [`${head}; config not read for ${unverified.map((s) => `${s.version} (${s.config})`).join(', ')} — the sections provenance lists were checked`];
}
