import { posix } from 'node:path';
import { GUIDE_FILES } from './agent-guide.ts';
import { CURRENT_KINDS } from './current-inventory.ts';
import { CURRENT_DIRECTION_PATH } from './current-direction-contract.ts';
import { CURRENT_LIVE_MANIFEST } from './job-publication.ts';
import { CURRENT_SCENE_PATH } from './scene.ts';
import { BASELINE_PATHS, GITIGNORE_MIGRATION_LINE, isEligibleBoundPath } from './writer-commit-paths.ts';

const SPEC_PATHS = { scene: CURRENT_SCENE_PATH, direction: CURRENT_DIRECTION_PATH } as const;
export const LEGACY_PUBLISH = /^publish: current (?:parts|rig|motion|direction) [0-9a-f]{12}$/;

type StepScope = { paths: Set<string>; command?: string; operator?: string; baselineAssets?: Map<string, string> };

function changedPath(line: string): string | undefined {
  const path = /^changed: (.+) (?:[0-9a-f]{12}|removed)$/.exec(line)?.[1];
  if (!path?.startsWith('"')) return path;
  try {
    const parsed: unknown = JSON.parse(path);
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const PROJECT_WRITERS = new Set([
  'direction adopt',
  'input painting',
  'interview-decision',
  'job open',
  'ledger add',
  'ledger retire',
  'owner-language set',
  'pause',
  'plan add',
  'plan bar-amend',
  'plan checkpoint-withdraw',
  'plan feedback',
  'plan remove',
  'plan replace',
  'plan revise',
  ...CURRENT_KINDS.map(kind => `record ${kind} adopt`),
  'resume',
  'step-status',
]);
const BINDING_WRITERS = new Set([
  'advance',
  'amend',
  'checkpoint-evidence',
  'collection-binding',
  'comment close',
  'comment ingest',
  'correction',
  'derived add',
  'diff-classes',
  'feedback withdraw',
  'input add',
  'intake-report',
  'interview-answer',
  'interview-options',
  'job close',
  'job withdraw-act',
  'plan propose',
  'restart',
  'signoff',
]);
const SHARED_PATHS = new Set<string>(BASELINE_PATHS);
const PACKAGE_UPGRADE_PATHS = new Set<string>([...BASELINE_PATHS, ...GUIDE_FILES]);

function writerFlagValue(writer: string, flag: string): string | undefined {
  const escaped = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\s)${escaped}\\s+("(?:\\\\.|[^"\\\\])*"|\\S+)`).exec(writer);
  const raw = match?.[1];
  if (!raw) return undefined;
  if (!raw.startsWith('"')) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function specAllowedPath(specKind: string, writer: string): string | undefined {
  const flag = specKind === 'scene' ? '--compose-scene' : '--file';
  const primary = specKind === 'scene' ? CURRENT_SCENE_PATH : CURRENT_DIRECTION_PATH;
  const candidate = writerFlagValue(writer, flag);
  return candidate && isEligibleBoundPath(candidate) && candidate !== primary && !candidate.startsWith('outputs/')
    ? candidate
    : undefined;
}

function commandScope(command: string, subject: string, writer: string): ((path: string) => boolean) | undefined {
  if (command === 'publish current') return LEGACY_PUBLISH.test(subject) ? path => path === CURRENT_LIVE_MANIFEST : undefined;
  const kind = CURRENT_KINDS.find(kind => command === `record ${kind}`);
  if (kind) return subject.startsWith(`${kind}: `)
    ? path => path === 'project.json' || path === '.gitignore' || path.startsWith(`outputs/${kind}/`) || isEligibleBoundPath(path)
    : undefined;
  const spec = Object.entries(SPEC_PATHS).find(([kind]) => command === `${kind} write`);
  if (spec) {
    if (!subject.startsWith(`${spec[0]}: `)) return undefined;
    const extra = specAllowedPath(spec[0], writer);
    return path => path === spec[1] || path === extra;
  }
  if (!subject.startsWith(`${command}: `)) return;
  if (command === 'history baseline') return () => true;
  if (command === 'packages upgrade') return path => PACKAGE_UPGRADE_PATHS.has(path);
  if (command === 'structure-snapshot') return isEligibleBoundPath;
  if (PROJECT_WRITERS.has(command)) return path => path === 'project.json';
  if (BINDING_WRITERS.has(command)) return path => isEligibleBoundPath(path) || path === 'project.json';
}

/** Read the exact paths of new writes and the declared scope of older step messages. */
export function stepScope(message: string): StepScope | undefined {
  const [subject, blank, writer, ...body] = message.trimEnd().split('\n');
  const stale = body.at(-2);
  const create = body.at(-1);
  if (!subject || subject.length > 72 || blank !== '' || !writer?.startsWith('writer: rig-create ')
    || !stale || !/^stale: (?:none|(?:parts|rig|motion|direction)(?:, (?:parts|rig|motion|direction))*)$/.test(stale)
    || !create || !/^create: @rig-c\/create \d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(create)) return;

  const command = /^command: ([a-z][a-z0-9]*(?:[ -][a-z0-9]+)*)$/.exec(body[0] ?? '')?.[1];
  const baseline = command === 'history baseline';
  const operator = baseline ? /^operator: (.+)$/.exec(body[1] ?? '')?.[1] : undefined;
  const kind = CURRENT_KINDS.find(kind => subject.startsWith(`${kind}: `)
    && writer.startsWith(`writer: rig-create record ${kind} `));
  const specEntry = Object.entries(SPEC_PATHS).find(([command]) =>
    subject.startsWith(`${command}: `) && writer.startsWith(`writer: rig-create ${command} write `));
  const spec = specEntry?.[1];
  const legacySpecExtra = specEntry ? specAllowedPath(specEntry[0], writer) : undefined;
  const allows = command ? commandScope(command, subject, writer) : undefined;
  if (command) {
    if (!allows) return;
    const identity = `writer: rig-create ${command}`;
    if (writer !== identity && !writer.startsWith(`${identity} `)) return;
    if (baseline && (!operator || subject !== 'history baseline: attribution unverified')) return;
  } else if (!kind && !spec) return;

  const paths = new Set<string>();
  const baselineAssets = baseline ? new Map<string, string>() : undefined;
  const migratedGitignore = body.at(-3) === GITIGNORE_MIGRATION_LINE;
  for (const line of body.slice(baseline ? 2 : command ? 1 : 0, migratedGitignore ? -3 : -2)) {
    const path = changedPath(line);
    if (!path || posix.normalize(path) !== path || path.split('/').some(part => !part || ['.', '..', '.git'].includes(part.toLowerCase())) || paths.has(path)) return;
    if (allows && !allows(path)) return;
    if (!command && (kind ? path !== 'project.json' && path !== '.gitignore' && !path.startsWith(`outputs/${kind}/`) : path !== spec && path !== legacySpecExtra)) return;
    if (baselineAssets && !SHARED_PATHS.has(path)) {
      const digest = / ([0-9a-f]{12})$/.exec(line)?.[1];
      if (!digest) return;
      baselineAssets.set(path, digest);
    }
    paths.add(path);
  }
  if (migratedGitignore && (!kind || command !== `record ${kind}` || !paths.has('.gitignore'))) return;
  return paths.size ? { paths, command, operator, baselineAssets } : undefined;
}
