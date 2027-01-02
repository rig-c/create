import { CURRENT_DIRECTION_PATH } from './current-direction.ts';
import { shellWord } from './job-acts.ts';
import { CURRENT_POST_QUESTION } from './waypoints.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import { POST_CONTEXT_REMEDY_SOURCE, POST_RIG_REASK_PREFIX, SCENE_OPTIONS_REPAIR_ACT } from './next-derive.ts';
import { type NextCollectionReport, type NextReport } from './next-report.ts';

export const ROUTED_ANSWER_COMMENT_PATH = /^review_acts\[(\d+)\]\.feedback_route\.comments\[(\d+)\]$/;
export function formatNext(report: NextReport | NextCollectionReport, renderCommand?: (command: string) => string, projectDir?: string): string {
  if ('kind' in report) {
    const lines: string[] = [
      `next (collection): ${report.collection_dir} — stage: ${report.stage ?? '(unknown)'}${
        report.effective_stage !== report.stage ? ` (effective: ${report.effective_stage})` : ''
      }`,
    ];
    if (report.refusals.length > 0) {
      lines.push(`refusals (${report.refusals.length}):`);
      for (const r of report.refusals) {
        lines.push(`  [${r.code}] ${r.path}: ${r.message}`);
        lines.push(`    remedy: ${r.remedy}`);
      }
    }
    if (report.members.length === 0) {
      lines.push('members (0): none');
    } else {
      lines.push(`members (${report.members.length}):`);
      for (const member of report.members) {
        lines.push(`  ${member.name}: ${member.runnable_command ?? member.command}`);
      }
    }
    for (const move of report.moves ?? []) {
      lines.push(`  [${move.role}] (${move.field}) ${move.runnable_command ?? move.command ?? move.act}`);
      if (move.command !== null) lines.push(`    ${move.act}`);
    }
    return lines.join('\n');
  }
  const lines: string[] = [];
  lines.push(
    `next: ${report.project_id || '(unnamed)'} — stage: ${report.stage}${
      report.effective_stage !== report.stage ? ` (effective: ${report.effective_stage})` : ''
    }`,
  );
  for (const w of report.warnings ?? []) lines.push(`  WARN [${w.code}]: ${w.message}`);
  for (const c of report.comments ?? []) {
    if (!c.closed) lines.push(`  comment comments[${c.comment}] [${c.status}]: ${c.comments.length} comment(s)`);
  }
  for (const command of report.bust_landmark_runnable_commands ?? report.bust_landmark_commands ?? []) lines.push(command);
  // Historical post-interview and post cursors are reported as motion, but
  // only a report checked at or past post-interview carries the clip list.
  if ((report.stage === 'direction' || report.stage === 'motion') && report.post_composition_physics_clips?.length) {
    const clips = report.post_composition_physics_clips.map(clip =>
      `${JSON.stringify(clip.name)} (${clip.duration} s, constraints ${JSON.stringify(clip.constraints)})`).join(', ');
    lines.push(`  post_composition: Parts physics-only clips: ${clips}. Each composition option states which clips it plays.`);
    if (report.post_composition_physics_guidance) lines.push(`  ${report.post_composition_physics_guidance}`);
  }
  if (report.post_timing_guidance) lines.push(`  ${report.post_timing_guidance}`);
  let needsPostContext = report.post_option_context !== undefined && report.moves.some(move =>
    move.command?.startsWith(`rig-create interview-options ${CURRENT_POST_QUESTION} `));
  if (report.refusals.length > 0) {
    lines.push(`refusals (${report.refusals.length}):`);
    for (const r of report.refusals) {
      lines.push(`  [${r.code}] ${r.field}: ${r.message}`);
      const postContextRepair = r.code === 'INTERVIEW_OPTIONS_STALE' && r.fix.includes(POST_CONTEXT_REMEDY_SOURCE);
      if (postContextRepair) needsPostContext = true;
      lines.push(`    fix: ${postContextRepair ? r.fix.replace(POST_CONTEXT_REMEDY_SOURCE, '') : r.fix}`);
    }
  }
  if (needsPostContext) {
    const command = `rig-create next${projectDir === undefined ? '' : ` ${shellWord(projectDir)}`} --json`;
    lines.push('  For the new option set, copy post_option_context from the JSON report into context.', `    ${renderCommand?.(command) ?? command}`);
  }
  if (report.accepted && report.moves.length === 0 && report.refusals.length === 0 && !report.direction_intent_follow_up) {
    lines.push('no remaining move (project is accepted)');
    return lines.join('\n');
  }
  if (report.awaits.length > 0) {
    lines.push(`awaits: ${report.awaits.join(', ')}`);
  }
  if (report.moves.length === 0) {
    if (report.refusals.length > 0) lines.push('no forward move (resolve refusals first)');
  } else {
    lines.push(`moves (${report.moves.length}):`);
  }
  const appendMoveNote = (act: string, layers = false): void => {
    // A command at the end of the note can span physical lines inside a quoted path.
    const followUp = renderCommand ? /(?:^|\n)( *)((?:rig-create |rig-parts propose )[\s\S]+)$/.exec(act) : null;
    const note = followUp ? act.slice(0, followUp.index) : act;
    if (note) lines.push(...note.split('\n').map(line => `    ${line}`));
    if (!followUp) return;
    const commands = followUp[2]!;
    const registrationEnd = " --origin '<origin>'\n";
    const splitAt = layers ? commands.indexOf(registrationEnd) : -1;
    if (splitAt === -1) {
      lines.push(`    ${followUp[1]}${renderCommand!(commands)}`);
    } else {
      const end = splitAt + registrationEnd.length;
      lines.push(`    ${renderCommand!(commands.slice(0, end - 1))}`, `    ${renderCommand!(commands.slice(end))}`);
    }
  };
  for (const move of report.moves) {
    const command = move.runnable_command ?? move.command;
    const label = command ?? move.act;
    lines.push(`  [${move.role}] (${move.field} -> ${move.awaits}) ${label}`);
    const layers = move.role === 'producer' && move.field === 'plan.steps[seethrough]'
      && move.command?.includes('rig-parts layers --export ') === true;
    if (command !== null && (layers || /<[^<>\r\n]+>/.test(command)
      || ROUTED_ANSWER_COMMENT_PATH.test(move.field) || move.field.startsWith('comments[')
      || move.field.startsWith('current.') || move.field === CURRENT_SCENE_PATH || move.field === CURRENT_DIRECTION_PATH
      || move.act === SCENE_OPTIONS_REPAIR_ACT || move.act.startsWith(POST_RIG_REASK_PREFIX)
      || move.command?.startsWith('rig-create job open ')
      || move.command?.startsWith(`rig-create interview-answer ${CURRENT_POST_QUESTION} `)
      || move.field === 'git.baseline')) {
      appendMoveNote(move.act, layers);
    }
    if (move.value_shape !== undefined) lines.push(`    Accepted value for <value.json> — ${move.value_shape}.`);
    if (move.unanswered_by_record) {
      lines.push(`    unanswered by record: ${move.unanswered_by_record}`);
    }
    if (move.lapse) {
      lines.push(`    lapse [${move.lapse.code}]: ${move.lapse.source_field} -> ${move.lapse.target_field}`);
    }
  }
  if (report.direction_intent_follow_up) {
    const { act, command, runnable_command } = report.direction_intent_follow_up;
    lines.push('  Direction intent after the prerequisite moves', `    ${act}`, `    ${runnable_command ?? command}`);
  }
  return lines.join('\n');
}

export function withRunnableNextCommands(report: NextReport | NextCollectionReport,
  render: (command: string) => string): NextReport | NextCollectionReport {
  const runnable = <T extends { command?: string | null; runnable_command?: string }>(entry: T): T => {
    if (entry.runnable_command !== undefined) return entry;
    const source = entry.command;
    if (source == null) return entry;
    const command = render(source);
    return command === entry.command ? entry : { ...entry, runnable_command: command };
  };

  if ('kind' in report) {
    return {
      ...report,
      members: report.members.map(runnable),
      ...(report.moves === undefined ? {} : { moves: report.moves.map(runnable) }),
    };
  }
  const landmarks = report.bust_landmark_commands?.map(render);
  return {
    ...report,
    moves: report.moves.map(runnable),
    ...(report.answers === undefined ? {} : { answers: report.answers.map(runnable) }),
    ...(landmarks?.some((command, i) => command !== report.bust_landmark_commands?.[i])
      ? { bust_landmark_runnable_commands: landmarks } : {}),
    ...(report.direction_intent_follow_up === undefined ? {} : { direction_intent_follow_up: runnable(report.direction_intent_follow_up) }),
  };
}
