// Order output repairs upstream first and withhold moves that depend on stale products.

import { asArray, isObject, type Finding } from './check-context.ts';
import { CURRENT_KINDS, outputRoot, supersededByPartsReplacement, type CurrentKind } from './current.ts';
import type { NextMove, NextReport } from './next-report.ts';
import type { JsonObject } from './templates.ts';
import { type ShellWord, RIG_PARTS, currentOutputMove, adoptedOutputPath } from './next-stale-output.ts';
import { recordConfig } from './next-stale-receipts.ts';
import { amendedRigConfigBinding, migratedConfigMove, rigInputAssemblyChanges } from './next-stale-config.ts';
import { adoptedPartsReplacementMove, splitRigWarningMove, canonicalSplitRigMove } from './next-stale-rig-split.ts';
import { canonicalAssembleMove, stagedAdoptedPartsMove } from './next-stale-parts.ts';
import { stagedEditedRigMove } from './next-stale-rig-stage.ts';
import { stagedMotionAttestationMove } from './next-stale-motion.ts';
import { rebuildMove } from './next-stale-rebuild.ts';
import { rigBuildCoverageMove } from './next-stale-rig-build.ts';

const CANONICAL_INPUTS: Readonly<Record<CurrentKind, readonly CurrentKind[]>> = {
  parts: [], rig: [], motion: ['rig'], direction: ['rig', 'motion'],
};

/** Optional coverage repairs leave the stage and unblocked forward moves in place. */
function inputCoverageRepairMove(dir: string, project: JsonObject, node: JsonObject, finding: Finding,
  quote: ShellWord, now: number, partsStale: boolean): NextMove | undefined {
  const split = splitRigWarningMove(dir, project, node, finding, quote, partsStale);
  if (split) return split;
  const build = rigBuildCoverageMove(dir, node, finding, quote);
  if (build) return build;
  const motion = stagedMotionAttestationMove(dir, project, node, finding, quote, now);
  if (motion) return motion;
  if (finding.code !== 'ADOPTED_OUTPUT_INPUTS_UNBOUND') return;
  if (finding.path === 'current.parts') return stagedAdoptedPartsMove(dir, project, node, quote, now);
  if (finding.path === 'current.rig') {
    return { role: 'agent', field: finding.path, awaits: finding.path, command: null,
      act: 'REBUILD_ARGS_UNRECORDED: current.rig needs a producer-backed Parts basis and the matching build and check recipes. The numbered rig config and product inventory alone do not establish those recipes.' };
  }
  if (finding.path === 'current.direction') {
    return { role: 'agent', field: finding.path, awaits: finding.path, command: null,
      act: 'REBUILD_ARGS_UNRECORDED: current.direction needs a current scene and direction binding and a compose result attesting the current rig and motion. A numbered compose inventory alone does not bind those inputs.' };
  }
}

const STAGE_OUTPUT: Readonly<Partial<Record<string, CurrentKind>>> = {
  parts: 'parts', 'parts-review': 'parts', 'rigging-interview': 'parts', rigging: 'rig', 'rig-review': 'rig',
  'post-interview': 'rig', post: 'direction', 'direction-review': 'direction', motion: 'motion', direction: 'direction',
};

const POST_GUIDE = /^interview\.post\.items\[[^\]]+\]\.guide$/;

function readsPostOptionContext(move: NextMove): boolean {
  // A grouped Review publication awaits the comma-separated guide paths of its option sets.
  if (move.field === 'interview') return move.awaits.split(', ').every(field => POST_GUIDE.test(field));
  if (!POST_GUIDE.test(move.awaits)) return false;
  // Single-set Review commands and the owner-chat route carry the same targets as the human pick.
  return move.field === move.awaits.replace(/\.guide$/, '.pending_options')
    || (move.field === move.awaits && move.command?.startsWith('rig-create interview-options ') === true);
}

/** Identify the output a forward move consumes from its targets, command or review metadata. */
function forwardOutput(move: NextMove, next: NextReport): CurrentKind | undefined {
  for (const target of [move.field, move.awaits]) {
    const kind = CURRENT_KINDS.find(kind => target === `current.${kind}` || target.startsWith(`current.${kind}.`)
      || target === outputRoot(kind) || target.startsWith(`${outputRoot(kind)}/`));
    if (kind !== undefined) return kind;
  }
  if (move.field === 'stage') {
    const target = /^rig-create advance (\S+) /.exec(move.command ?? '')?.[1];
    if (target === 'rigging') return 'parts';
    if (target === 'direction') return 'motion';
    return STAGE_OUTPUT[next.effective_stage];
  }
  if (move.field === 'scenes' || move.awaits.startsWith('scenes[') || move.command?.startsWith('rig-create scene write ')) return 'motion';
  if (move.awaits.startsWith('review_acts[kind=parts-verdict,')) return 'parts';
  const review = /\[review=(rig-review|direction-review)\]/.exec(move.awaits)?.[1];
  if (review) return STAGE_OUTPUT[review];
  const approval = /^signoffs\[stage=(parts-review|rig-review|direction-review)\]$/.exec(move.awaits)?.[1];
  if (approval) return STAGE_OUTPUT[approval];
  if (move.review_act?.kind === 'review-verdict') return STAGE_OUTPUT[move.review_act.stage];
  if (move.command?.startsWith('rig-create rig-version ')) return 'rig';
  if (move.command?.startsWith('rig-create direction write ')) return 'direction';
  const record = CURRENT_KINDS.find(kind => move.command?.startsWith(`rig-create record ${kind} `));
  if (record !== undefined) return record;
  if (move.field === 'versions') return STAGE_OUTPUT[next.effective_stage];
}

export function withStaleOutputs(dir: string, current: JsonObject, warnings: Finding[], next: NextReport, quote: ShellWord,
  missing: ReadonlyMap<CurrentKind, { adoption?: NextMove; producer: NextMove; usesAdoptedInputs?: boolean }>,
  project: JsonObject, deferAmendedMotion: boolean, now: number,
  { rigInputConfig, rigRepair, motionMove }: { rigInputConfig?: string; rigRepair?: NextMove; motionMove?: NextMove | null }): NextReport {
  const replayWarnings: Finding[] = [];
  const rigNode = isObject(current.rig) ? current.rig : undefined;
  const amendment = amendedRigConfigBinding(dir, project, rigNode);
  let rigInput: { config: string; changes: string[] } | undefined;
  if (rigInputConfig !== undefined && !warnings.some(warning => warning.code === 'OUTPUT_STALE' && warning.path === 'current.parts')) {
    const changes = rigInputAssemblyChanges(dir, current.parts, rigInputConfig);
    if (changes.length > 0) {
      rigInput = { config: rigInputConfig, changes };
      replayWarnings.push({ code: 'OUTPUT_STALE', path: 'current.parts',
        message: `current.parts: ${rigInputConfig} changes the assembly config (${changes.join(', ')}); rebuild it upstream-first and record it with rig-create record parts` });
    }
  }
  const staleFinding = (kind: CurrentKind) => [...warnings, ...replayWarnings]
    .find(warning => warning.code === 'OUTPUT_STALE' && warning.path === `current.${kind}`);
  const partsStale = staleFinding('parts') !== undefined;
  const waitForRig = deferAmendedMotion && (partsStale || staleFinding('rig') !== undefined);
  const preparingRig = rigRepair?.command != null && !partsStale && isObject(current.parts)
    && current.parts.adopted === undefined && staleFinding('rig') !== undefined;
  const stale = new Map(CURRENT_KINDS.flatMap(kind => {
    if (kind === 'motion' && waitForRig) return [];
    if (preparingRig && (kind === 'motion' || kind === 'direction')) return [];
    const finding = staleFinding(kind);
    const node = current[kind];
    if (finding && kind === 'motion' && motionMove !== undefined) {
      if (partsStale || staleFinding('rig')) return [];
      const move: NextMove = motionMove ?? { role: 'agent', field: finding.path, awaits: finding.path, command: null,
        act: 'Restore the recorded rig and its compiled model, then run next for the planned render.' };
      return [[kind, move]] as const;
    }
    if (finding && kind === 'parts' && isObject(node) && node.replacement === undefined) {
      const assemble = canonicalAssembleMove(dir, project, node, finding, quote, now, rigInput);
      if (assemble) return [[kind, assemble]] as const;
    }
    if (finding && kind === 'rig' && isObject(node) && isObject(current.parts)) {
      const replaced = supersededByPartsReplacement(current.parts, kind, node);
      if (!partsStale && !replaced && !amendment && rigRepair === undefined) {
        const staged = stagedEditedRigMove(dir, project, node, current.parts, quote, now);
        if (staged) return [[kind, staged]] as const;
      }
      const split = canonicalSplitRigMove(dir, project, node, current.parts, finding, quote, amendment, partsStale, replaced, replayWarnings, preparingRig, now);
      if (preparingRig && rigRepair && !replaced && !split?.command) return [[kind, rigRepair]] as const;
      if (split) return [[kind, split]] as const;
      if (replaced) {
        const retained = adoptedOutputPath(kind, node);
        if (retained) return [[kind, adoptedPartsReplacementMove(dir, project, node, current.parts, retained, quote, amendment, partsStale)]] as const;
        const adoptedConfig = isObject(node.adopted) ? asArray(node.built_from).find(isObject)?.path : undefined;
        const config = amendment?.path ?? (typeof adoptedConfig === 'string' ? adoptedConfig : recordConfig(dir, kind, node));
        const move = currentOutputMove(dir, kind, quote, config ?? '<rig-config.json>');
        const act = `The recorded Parts replacement superseded this rig. Run rig-parts rig and rig-parts check with --parts ${RIG_PARTS}; stage the rig in outputs/rig.next and its check in outputs/rig.next/check. Use the recorded rig configuration or obtain the missing arguments from the operator. Then run ${move.command}.`;
        return [[kind, { ...move, command: null, act }]] as const;
      }
    }
    return finding && isObject(node)
      ? [[kind, rebuildMove(dir, kind, node, finding, quote, replayWarnings, now,
        !partsStale && !amendment && isObject(current.parts) ? current.parts : undefined)]] as const : [];
  }));

  const firstStale = stale.keys().next().value;
  const earliest = firstStale === undefined ? CURRENT_KINDS.length : CURRENT_KINDS.indexOf(firstStale);
  const blocked = (kind: CurrentKind | undefined): boolean => kind !== undefined && CURRENT_KINDS.indexOf(kind) >= earliest;
  const offered = new Map([...missing].filter(([kind]) => !blocked(kind)));
  const adopted = (input: CurrentKind): boolean => {
    const node = current[input];
    return isObject(node) && isObject(node.adopted);
  };
  // An adopted output lives under outputs/vN. Keep its replacement in the upstream
  // sequence when a canonical writer needs it, without inventing an OUTPUT_STALE warning.
  const directionUsesAdoptedInputs = missing.get('direction')?.usesAdoptedInputs === true;
  const needsCanonical = (kind: CurrentKind) => missing.get(kind)?.usesAdoptedInputs === true
    || (kind === 'motion' && directionUsesAdoptedInputs) ? [] : CANONICAL_INPUTS[kind].filter(adopted);
  const replacements = new Set([...stale.keys(), ...offered.keys()].flatMap(needsCanonical));
  const migrated = CURRENT_KINDS.some(adopted);
  const outputs = CURRENT_KINDS.flatMap(kind => {
    const rebuild = stale.get(kind);
    if (rebuild) return [rebuild];
    const waitsFor = needsCanonical(kind);
    if (replacements.has(kind)) {
      const node = current[kind];
      const move = kind === 'rig' && isObject(node) ? migratedConfigMove(dir, kind, quote, node, amendment) : currentOutputMove(dir, kind, quote);
      const act = `Rebuild the adopted ${kind} as a canonical output under ${outputRoot(kind)}/. Record the replacement before recording dependent producer outputs. ${move.act}`;
      if (waitsFor.length === 0) return [{ ...move, act }];
      const upstream = waitsFor.map(input => `current.${input}`).join(' and ');
      return [{ ...move, command: null, act: `Rebuild ${upstream} first. ${act} Then run ${move.command}.` }];
    }
    const offer = offered.get(kind);
    if (!offer) return [];
    const producer = migrated && (kind === 'parts' || kind === 'rig') ? migratedConfigMove(dir, kind, quote, undefined, amendment) : offer.producer;
    return [...(offer.adoption ? [offer.adoption] : []), ...(waitsFor.length === 0 ? [producer] : [])];
  });

  const blockPostOptions = blocked('rig');
  const blockedReviews = new Set(next.moves.filter(move => move.review_act?.kind === 'review-verdict'
    && blocked(STAGE_OUTPUT[move.review_act.stage])).map(move => move.awaits));
  const removed = new Set<string>();
  const forward = next.moves.filter(move => {
    const reviewCommand = blockedReviews.has(move.awaits) && /^rig-create (?:job (?:open|acts)|review) /.test(move.command ?? '');
    if (!reviewCommand && !blocked(forwardOutput(move, next)) && !(blockPostOptions && readsPostOptionContext(move))) return true;
    removed.add(move.awaits);
    return false;
  });
  const retained = new Set(forward.map(move => move.awaits));
  const awaits = next.awaits.filter(target => !removed.has(target) || retained.has(target));
  const moves = [...outputs, ...forward];
  // An existing writer or staged producer owns that output. Read-only moves
  // such as the accepted handoff can coexist with an optional repair.
  const occupied = new Set(CURRENT_KINDS.filter(kind => {
    const stage = `${outputRoot(kind)}.next`;
    return moves.some(({ field, command }) => command?.includes(`rig-create record ${kind} `)
      || (field === `current.${kind}` && command?.includes(stage)));
  }));
  const coverageBlockers = new Map<Finding, string>();
  for (const finding of warnings) {
    const kind = CURRENT_KINDS.find(kind => finding.path === `current.${kind}` || finding.path.startsWith(`current.${kind}.`));
    const node = kind && current[kind];
    if (!kind || blocked(kind) || !isObject(node)) continue;
    const repair = inputCoverageRepairMove(dir, project, node, finding, quote, now, partsStale);
    if (!repair) continue;
    if (repair.command === null) {
      coverageBlockers.set(finding, repair.act);
      continue;
    }
    if (occupied.has(kind)) continue;
    occupied.add(kind);
    moves.push(repair);
  }
  const reportWarnings = coverageBlockers.size || replayWarnings.length ? { warnings: [
    ...(next.warnings ?? []).map(warning => {
      const blocker = coverageBlockers.get(warning);
      return blocker === undefined ? warning : { ...warning, message: `${warning.message} ${blocker}` };
    }),
    ...replayWarnings,
  ] } : {};
  // The answer view can also offer option preparation for already recorded picks.
  const answerView = blockPostOptions && next.effective_stage === 'post-interview' && next.answers
    ? { answers: next.answers.map(answer => {
        if (!POST_GUIDE.test(answer.field)) return answer;
        const { command: _command, ...recorded } = answer;
        return recorded;
      }) }
    : {};
  return { ...next, ...answerView, ...reportWarnings,
    moves, awaits: [...new Set([...outputs.map(move => move.awaits), ...awaits])] };
}
