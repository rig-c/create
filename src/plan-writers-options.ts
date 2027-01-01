import { refuse, USAGE_EXIT } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export const FIELDS = ['phase', 'order', 'does', 'produces', 'rests_on', 'bar'];
const AUTHORED_TEXT_FLAGS = new Set(['--by', '--does', '--produces', '--bar', '--reason']);
const UNFILLED_PLACEHOLDER = /^<[^<>]+>$/;

const ACTIONS = ['add', 'revise', 'remove', 'replace', 'bar-amend'] as const;
type PlanAction = typeof ACTIONS[number];

function isPlanAction(action: string | undefined): action is PlanAction {
  return ACTIONS.some(value => value === action);
}

export function usage(why: string): never {
  return refuse('PLAN_OPTION_INVALID', `plan.steps: ${why}; see plan help`, USAGE_EXIT);
}

export function readPlanOptions(args: string[]) {
  const action = args[0];
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  let json = false;
  let physicsRequired: boolean | undefined;
  let withdraw = false;
  if (action === 'checkpoint-withdraw') usage('checkpoint-withdraw was removed; continue the step with step-status');
  if (!isPlanAction(action)) usage('expected propose, feedback, add, revise, remove, replace or bar-amend');
  const flags = ['--by', '--reason', '--reason-file', '--quote-file', '--bar-file', '--rule-file', '--supersedes', ...FIELDS.map(field => `--${field.replaceAll('_', '-')}`)];
  for (let index = 1; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === '--checkpoint-proposed' || arg.startsWith('--checkpoint-proposed=')) {
      usage('--checkpoint-proposed was removed; author the plan row without a checkpoint flag and record progress with step-status');
    }
    if (arg === '--json') json = true;
    else if (arg === '--withdraw') {
      if (withdraw) usage('--withdraw is given once');
      withdraw = true;
    } else if (arg === '--physics-required' || arg === '--no-physics-required') {
      if (physicsRequired !== undefined) usage('supply one physics requirement flag at most');
      physicsRequired = arg === '--physics-required';
    } else if (flags.includes(arg)) {
      const value = args[++index];
      if (opts[arg] !== undefined || value === undefined || !value.trim() || value.startsWith('--')) usage(`${arg} needs one nonempty value`);
      if ((action === 'replace' || action === 'revise') && AUTHORED_TEXT_FLAGS.has(arg) && UNFILLED_PLACEHOLDER.test(value.trim())) {
        usage(`${arg} needs authored text, not placeholder ${value}`);
      }
      opts[arg] = value;
    } else if (arg.startsWith('-')) usage(`unsupported option ${arg}`);
    else positional.push(arg);
  }
  const id = positional[0];
  if (!id?.trim() || positional.length > 2 || !opts['--by']) usage('supply an id, --by and one optional project directory');
  const patch: JsonObject = {};
  for (const field of FIELDS) {
    const value = opts[`--${field.replaceAll('_', '-')}`];
    if (value !== undefined) patch[field] = value;
  }
  return { action, id, projectDir: positional[1], opts, json, physicsRequired, withdraw, patch };
}
