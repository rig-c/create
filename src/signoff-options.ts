import { refuseNumberedWriter } from './numbered-retirement.ts';
import { OWNER_CHAT_FLAGS, OWNER_CHAT_USAGE } from './owner-chat.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';
import { HISTORICAL_STAGE_VALUES, PARTS_REVIEW } from './stages.ts';

function splitEqFlag(arg: string, names: readonly string[]): [string, string] | null {
  for (const name of names) {
    if (arg.startsWith(`${name}=`)) return [name, arg.slice(name.length + 1)];
  }
  return null;
}

export function signoffOptions(args: string[]) {
  if (args.some(arg => arg === '--evidence' || arg.startsWith('--evidence='))) refuse('PARTS_VERDICT_FILE_ROUTE_REMOVED', 'project.json.signoffs.evidence: --evidence was removed; record current.parts and relay any owner chat signoff with --owner-chat', USAGE_EXIT);
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  let json = false;
  let hasDiffFlag = false;
  let hasVersionFlag = false;
  let hasDraftFlag = false;
  let hasFromReviewFlag = false;
  let hasCheckpointFlag = false;
  const eqFlags = ['--version', '--draft', '--from-review'] as const;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--checkpoint' || arg.startsWith('--checkpoint=')) {
      hasCheckpointFlag = true;
      if (arg === '--checkpoint' && args[i + 1] && !args[i + 1]!.startsWith('-')) i++;
      continue;
    }
    const eq = splitEqFlag(arg, eqFlags);
    if (eq) {
      const [name, value] = eq;
      if (name === '--version') hasVersionFlag = true;
      else if (name === '--draft') hasDraftFlag = true;
      else if (name === '--from-review') hasFromReviewFlag = true;
      if (value !== '' && !(name in opts)) opts[name] = value;
      continue;
    }
    if (arg === '--json') json = true;
    else if (arg === '--from-picks') {
      if (arg in opts) refuse('SIGNOFF_OPTION_INVALID', '--from-picks can only be supplied once', USAGE_EXIT);
      opts[arg] = 'true';
    }
    else if (arg === '--component' || arg === '--diff-report' || arg === '--triage-file') {
      hasDiffFlag = true;
      i++;
    } else if (arg.startsWith('--component=') || arg.startsWith('--diff-report=') || arg.startsWith('--triage-file=')) {
      hasDiffFlag = true;
    } else if (arg === '--version' || arg === '--draft' || arg === '--from-review') {
      if (arg === '--version') hasVersionFlag = true;
      else if (arg === '--draft') hasDraftFlag = true;
      else hasFromReviewFlag = true;
      const value = args[i + 1];
      if (value !== undefined && !value.startsWith('-')) {
        opts[arg] = value;
        i++;
      }
    } else if (['--structure-file', '--parts-publication', '--by', '--verbatim-file', '--steps', ...OWNER_CHAT_FLAGS].includes(arg)) {
      const value = args[++i];
      if (arg in opts || value === undefined || value === '') refuse('SIGNOFF_OPTION_INVALID', `${arg} needs one non-empty value`, USAGE_EXIT);
      opts[arg] = value;
    } else if (arg.startsWith('-')) refuse('UNKNOWN_OPTION', `signoff does not take ${arg}`, USAGE_EXIT);
    else positional.push(arg);
  }
  const stageArg = positional[0];
  if (hasFromReviewFlag) {
    const stageLabel = stageArg && HISTORICAL_STAGE_VALUES.includes(stageArg) ? stageArg : '<stage>';
    refuse('SIGNOFF_FROM_REVIEW_REMOVED', `project.json.signoffs: signoff ${stageLabel} --from-review was removed; use signoff ${stageLabel} ${OWNER_CHAT_USAGE}`, USAGE_EXIT);
  }
  if (hasCheckpointFlag) {
    refuse('SIGNOFF_CHECKPOINT_REMOVED', 'project.json.signoffs: --checkpoint was removed; record progress with step-status or relay an optional stage signoff with --owner-chat', USAGE_EXIT);
  }
  if (hasVersionFlag) {
    const stageLabel = stageArg === 'rig-review' || stageArg === 'direction-review' ? stageArg : '<stage>';
    refuseNumberedWriter('signoff --version', `record the current output and relay any owner chat signoff with rig-create signoff ${stageLabel} ${OWNER_CHAT_USAGE}`);
  }
  if (hasDraftFlag) {
    refuseNumberedWriter('signoff --draft', `record current.parts and relay any owner chat signoff with rig-create signoff parts-review ${OWNER_CHAT_USAGE} [--structure-file <path>]`);
  }
  const stage = stageArg;
  if (positional.length > 2 || stage === undefined || !HISTORICAL_STAGE_VALUES.includes(stage)) refuse('SIGNOFF_OPTION_INVALID', 'signoff takes a known stage and one optional project folder', USAGE_EXIT);
  if (hasDiffFlag) {
    if (stage !== PARTS_REVIEW) refuse('SIGNOFF_OPTION_INVALID', '--diff-report, --triage-file and --component are not accepted on signoff', USAGE_EXIT);
    refuse(
      'SIGNOFF_DIFF_MAP_REMOVED',
      "project.json.signoffs.diff_map: --diff-report, --triage-file and --component were removed from signoff; component classification is agent-authored — record it with 'rig-create diff-classes --diff-report <path> --triage-file <file> --by agent' (or '--component <id>=<status>:<why> --by agent')",
      USAGE_EXIT,
    );
  }
  if (opts['--from-picks'] && Object.keys(opts).length !== 1) {
    refuse('SIGNOFF_OPTION_INVALID', '--from-picks supplies the signing evidence and cannot be combined with other signoff options', USAGE_EXIT);
  }
  return { stage, positional, opts, json };
}
