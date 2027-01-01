import { isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { CURRENT_KINDS, outputRoot } from './current.ts';
import type { RecordableKind } from './record-inputs.ts';
import { refuse, USAGE_EXIT } from './refusal.ts';

export const RECORD_HELP = `record:
  rig-create record parts [<dir>] --from <producer out> --config <rig config> [--ledger-report <file>] [--by <who>] [--json]
                 record the producer's parts output as current.parts and rename it into outputs/parts/ (the old tree is
                 deleted after). <producer out> must be a folder beside outputs/parts/ (normally outputs/parts.next) or
                 outputs/parts itself, holding the parts assemble output with run.json (rig-run/1) and check/parts-check.json
                 (rig-parts-parts-check/1 or /2). --config must be the config the run names by sha256. Supply a retained,
                 project-relative --ledger-report when the fix ledger has a live row or the current parts bind a report.
                 --by defaults to agent.
  rig-create record parts [<dir>] --from <producer out> --replacement-record <receipt> [--ledger-report <file>] [--by <who>] [--json]
                 record a derived Parts set under <producer out>/rig with its Parts replacement receipt and green check.
  rig-create record rig [<dir>] --from <producer out> --config <rig config> [--keypoints-receipt <file> --keypoints <file>] [--by <who>] [--json]
                 record the producer's rig output as current.rig and rename it into outputs/rig/ (the old tree is deleted
                 after). <producer out> must be a folder beside outputs/rig/ (normally outputs/rig.next) or outputs/rig itself,
                 holding the parts rig output with run.json (rig-run/1) or build-run.json (rig-run/2 or rig-run/3), check/check.json
                 (rig-parts-check/1), check/build/ with its run.json (rigc-run/1), and optional check/check-run.json (rig-run/2)
                 and render-run.json (rigc-run/2). --config must match the config path and sha256 in the Parts run.
                 To retain a keypoint-guided proposal, pass both the original propose-write-config.json and its keypoints
                 file from retained project paths outside the producer output. --by defaults to agent.
  rig-create record motion [<dir>] --from <render out> [--by <who>] [--json]
                 record rigc frames.json and its render tree beside outputs/motion/, with render-run.json when present.
  rig-create record direction [<dir>] --from <compose out> --direction specs/direction/direction.json [--by <who>] [--json]
                 record green rig-parts compose output beside outputs/direction/, with compose-run.json and check/check.json.
                 For each open numbered direction-review bounce, repeat --answers-feedback <N>:<K> or
                 --leaves-feedback '<N>:<K>=<owner|agent>:<reason>'. The leave value splits at the first = and the first : after it.
                 The rest is the verbatim reason (1–300 characters), which may contain : and =.
  rig-create record <kind> [<dir>] --adopt [--json]
                 record the latest live legacy version's bound output in place, when current.<kind> is absent.
                 For eligible adopted motion, also backfill its verified numbered provenance in place.`;

const usage = (why: string, kind: RecordableKind = 'rig'): never => refuse(
  'RECORD_USAGE',
  `record: ${why}; rig-create record ${kind} [<dir>] --from <producer out>${kind === 'motion' ? '' : kind === 'direction' ? ' --direction specs/direction/direction.json' : ' --config <rig config>'}${kind === 'parts' ? ' [--ledger-report <file>]' : ''} [--by <who>] [--json], or rig-create record ${kind} [<dir>] --adopt [--json]`,
  USAGE_EXIT,
);

function validPathText(value: string): boolean {
  return !value.includes('\0') && Buffer.from(value).toString('utf8') === value;
}

/** Check the original spelling before resolve can discard a malformed component. */
export function projectPath(dir: string, arg: string, flag: string, code: string, kind: RecordableKind): string {
  if (!validPathText(arg)) refuse(code, `record ${kind} ${flag}: supply a UTF-8 path without NUL characters`);
  const rel = relative(dir, resolve(dir, arg)).split(sep).join('/');
  if (!rel || isAbsolute(rel) || rel.split('/').some(part => part === '..' || part === '' || part === '.')) {
    refuse(code, `record ${kind} ${flag} ${arg}: name a path inside the project`);
  }
  return rel;
}

export function parseRecordOptions(args: string[]) {
  if (!Array.isArray(args)) return usage('expected a list of arguments');
  for (const arg of args) {
    if (typeof arg !== 'string') return usage('each argument must be a string');
  }
  const [rawKind, ...rest] = args;
  if (!(CURRENT_KINDS as readonly string[]).includes(rawKind ?? '')) return usage(`${JSON.stringify(rawKind ?? null)} is not a kind this release records; choose ${CURRENT_KINDS.join(', ')}`);
  const kind = rawKind as RecordableKind;
  const sourceFlag = kind === 'direction' ? '--direction' : kind === 'motion' ? undefined : '--config';
  const keypointFlags = ['--keypoints-receipt', '--keypoints'] as const;
  const valueFlags = ['--from', '--by', sourceFlag, ...(kind === 'parts' ? ['--ledger-report', '--replacement-record'] : []),
    ...(kind === 'rig' ? keypointFlags : [])];
  const positional: string[] = [];
  const options: Record<string, string> = {};
  const feedbackPairs: string[] = [];
  const feedbackLeaves: string[] = [];
  let adopt = false;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === '--json' && !json) json = true;
    else if (arg === '--adopt' && !adopt) adopt = true;
    else if (arg === '--answers-feedback' && kind === 'direction') {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--') || !value.trim()) usage(`${arg} needs one value`, kind);
      feedbackPairs.push(value!);
    }
    else if (arg === '--leaves-feedback' && kind === 'direction') {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--')) {
        refuse('DIRECTION_FEEDBACK_LEAVE_INVALID', "current.direction.leaves_feedback: supply --leaves-feedback '<N>:<K>=<owner|agent>:<reason>'");
      }
      feedbackLeaves.push(value);
    }
    else if (valueFlags.includes(arg) && options[arg] === undefined) {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--') || !value.trim()) usage(`${arg} needs one value`, kind);
      options[arg] = value!;
    } else if (arg.startsWith('-')) usage(`unexpected or repeated option ${arg}`, kind);
    else positional.push(arg);
  }
  if (adopt && (positional.length > 1 || Object.keys(options).length || feedbackPairs.length || feedbackLeaves.length)) {
    usage('pass --adopt with at most one project folder and optional --json', kind);
  }
  const replacementFlag = options['--replacement-record'];
  const [receiptArg, keypointsArg] = keypointFlags.map(flag => options[flag]);
  if ((receiptArg === undefined) !== (keypointsArg === undefined)) {
    usage('pass --keypoints-receipt and --keypoints together', kind);
  }
  if (replacementFlag && options['--config']) usage('omit --config when supplying a replacement receipt', kind);
  if (!adopt && (positional.length > 1 || !options['--from'] || (sourceFlag && !options[sourceFlag] && !replacementFlag))) {
    usage(`pass --from${sourceFlag ? ` and ${sourceFlag}` : ''}, and at most one project folder`, kind);
  }
  if (positional.length && !validPathText(positional[0]!)) usage('supply a UTF-8 project path without NUL characters', kind);
  const dir = resolve(positional[0] ?? process.cwd());
  const root = outputRoot(kind);
  const from = adopt ? root : projectPath(dir, options['--from']!, '--from', 'RECORD_FROM_INVALID', kind);
  const config = !adopt && !replacementFlag && sourceFlag === '--config'
    ? projectPath(dir, options[sourceFlag]!, sourceFlag, 'RECORD_CONFIG_MISMATCH', kind)
    : undefined;
  if (posix.dirname(from) !== posix.dirname(root) || (from !== root && CURRENT_KINDS.some(other => from === outputRoot(other)))) {
    refuse('RECORD_FROM_INVALID', `record ${kind} --from ${from}: name a folder beside ${root}/, normally ${root}.next, or ${root} itself`);
  }
  if (config && (config === from || config.startsWith(`${from}/`) || config.startsWith(`${root}/`))) {
    refuse('RECORD_CONFIG_MISMATCH', `record ${kind} --config ${config}: the config is a source, not part of the output; keep it under specs/rig/`);
  }
  const proposal = receiptArg && keypointsArg ? {
    receipt: projectPath(dir, receiptArg, '--keypoints-receipt (current.rig.keypoints_receipt.receipt)', 'RIG_KEYPOINTS_RECEIPT_INVALID', kind),
    keypoints: projectPath(dir, keypointsArg, '--keypoints (current.rig.keypoints_receipt.keypoints)', 'RIG_KEYPOINTS_RECEIPT_INVALID', kind),
  } : undefined;
  return { kind, dir, root, from, config, options, proposal, sourceFlag, replacementFlag, feedbackPairs, feedbackLeaves, adopt, json };
}
