import { resolve } from 'node:path';
import { refuse, USAGE_EXIT } from './refusal.ts';

export const CORRECTION_HELP = `correction --adopt [<dir>]
correction record [<dir>] --id <id> --path described|made --stage <review-stage>
  [--parts-file <inventory JSON>]
  --by <human|agent> [--verbatim-file <UTF-8 file>] [--source <text>] [--resolves <id>]
  made: (--patch-file <review package> | --feedback-file <review package>) --item <id>
correction resolve <id> [<dir>]
  [--parts-file <inventory JSON>]
  --by agent --reasoning-file <file> [--applied-feedback <review package> --feedback-id <id>]
  described direction-review: omit --parts-file to bind current.direction.
  --json prints the recorded object. No command executes a patch or producer.
  Config patches come only from the selected applied item through Review feedback.
  For repaint, rebuild with assemble.edited_parts and use rig-create record parts --from <dir> --config <file>.`;
const common = ['--parts-file', '--by'];
export function usage(why: string): never { refuse('CORRECTION_USAGE', `corrections: ${why}; ${CORRECTION_HELP}`, USAGE_EXIT); }

export function parseCorrectionOptions(args: string[]) {
  if(args.some(arg=>arg==='--direction-patch-file'||arg.startsWith('--direction-patch-file=')))refuse('CORRECTION_DIRECTION_PATCH_FILE_REMOVED','project.json.corrections: --direction-patch-file was removed; numbered direction posts are read-only — write the current direction spec with rig-create direction write [<dir>] --file <intent.json> and record the compose output with rig-create record direction --from <compose out> --direction specs/direction/direction.json',USAGE_EXIT);
  const action=args[0];const opts:Record<string,string>={};const positional:string[]=[];let json=false;
  const allowed=action==='record'?[...common,'--id','--path','--stage','--verbatim-file','--source','--resolves','--patch-file','--feedback-file','--item']:action==='resolve'?[...common,'--reasoning-file','--applied-feedback','--feedback-id']:[];
  for(let i=1;i<args.length;i++) {const arg=args[i] as string;if(arg==='--json'){if(json)usage('duplicate --json');json=true;}else if(allowed.includes(arg)){const value=args[++i];if(!value||value.startsWith('--')||opts[arg]!==undefined)usage(`${arg} requires one value`);opts[arg]=value;}else if(arg.startsWith('-'))usage(`unknown ${arg}`);else positional.push(arg);}
  if(!['--adopt','record','resolve'].includes(action??'')||positional.length>(action==='resolve'?2:1))usage('invalid action or directory count');
  if(action==='resolve'&&!positional[0])usage('resolve requires correction id');
  const dir=resolve(positional[action==='resolve'?1:0]??process.cwd());
  return { action, opts, positional, json, dir };
}
