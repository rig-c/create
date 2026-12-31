import type { ActV3 } from '@rig-c/review/job-host';
import type { Json } from './templates.ts';

export interface PendingJobAct {
  actId: string;
  publicationId?: string;
  kind: ActV3['kind'];
  subject: string;
  at: string;
  value?: ActV3['value'];
  args: string[] | null;
  command: string | null;
  runnable_command?: string;
  preconditions?: { command: string | null; act: string }[];
  unavailable?: { code: 'JOB_ACTS_WRITER_UNAVAILABLE' | 'REOPEN_ACT_RETIRED' | 'NUMBERED_ACT_RETIRED' | 'SIGNOFF_FROM_REVIEW_REMOVED'; message: string };
  /** A grouped interview page whose other sets have not all submitted: no ingest command yet. */
  waiting?: { received: number; total: number };
}

/** What the agent does with a pending act: its command, the grouped page it waits on, or why it has none. */
export function pendingActRemedy(act: PendingJobAct): string {
  if (act.command) return act.command;
  if (act.waiting) return `waiting for ${act.waiting.received}/${act.waiting.total} sets on this page; ingest after the remaining submissions with job acts --wait`;
  return `${act.unavailable!.code}: ${act.unavailable!.message}`;
}

/** The act can be acted on now: it is not part of a grouped page that is still waiting for its other sets. */
export function actionablePendingAct(act: PendingJobAct): boolean {
  return act.waiting === undefined;
}

/** An act on a current ask that project.json already holds; it needs no ingest. */
export interface IngestedJobAct {
  askId: string;
  actId: string;
  kind: ActV3['kind'];
  question?: string;
  stage?: string;
  subject: string;
  at: string;
  /** Where the act's value sits in project.json now (a superseded answer points at its history row). */
  recorded: string;
}

/** Count ingested acts on the current publication, or report that no asks were issued. */
export function ingestedSummary(result: { ingested?: readonly IngestedJobAct[]; asked?: number }): string {
  if (!result.asked) return 'none asked on the current publication';
  return `${result.ingested?.length ?? 0} already ingested for ${result.asked} current ask(s)`;
}

function actContentLines(value: PendingJobAct['value']): string[] {
  if (!value || typeof value !== 'object') return [];
  const lines: string[] = [];
  if ('verdict' in value && typeof value.verdict === 'string') lines.push(`  verdict: ${value.verdict}`);
  if ('comments' in value && Array.isArray(value.comments)) {
    for (const comment of value.comments) {
      if (comment && typeof comment === 'object' && 'text' in comment && typeof comment.text === 'string') {
        lines.push(`  comment: ${comment.text}`);
      }
    }
  } else if ('words' in value && typeof value.words === 'string') {
    lines.push(`  words: ${value.words}`);
  }
  return lines;
}

/** Project only the CLI output. Crop paths refer to the authorized Review job. */
export function jobActsJson(result: { acts: readonly PendingJobAct[] }, omitImages = false): string {
  if (!omitImages) return JSON.stringify(result);
  return JSON.stringify(result, (key, value: Json | undefined) => {
    if ((key !== 'crop' && key !== 'nativeCrop') || value === null || typeof value !== 'object' || Array.isArray(value)
      || typeof value.png !== 'string' || !value.png.startsWith('data:image/png;base64,')
      || !Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height)) return value;
    const { png: _png, ...metadata } = value;
    return { ...metadata, png_omitted: true };
  });
}

export function jobActsText(result: { acts: readonly PendingJobAct[]; ingested?: readonly IngestedJobAct[]; asked?: number }, render?: (command: string) => string): string {
  if (!result.acts.length) return `job: no un-ingested acts; ${ingestedSummary(result)}`;
  const printed = new Set<string>();
  const ready = result.acts.map(act => {
    const intro = [`${act.actId} ${act.kind} ${act.subject} at ${act.at}`, ...actContentLines(act.value)].join('\n');
    const preconditions = (act.preconditions ?? []).map(step => `  first: ${(step.command && render ? render(step.command) : step.command) ?? step.act}\n`).join('');
    const command = act.runnable_command ?? act.command;
    if (!command) return `${intro}\n${act.waiting ? '' : preconditions}  ${pendingActRemedy(act)}`;
    if (printed.has(command)) return `${intro}\n  included in the batch command above`;
    printed.add(command);
    return `${intro}\n${preconditions}  ${command}`;
  });
  if (result.ingested?.length) ready.push(`job: ${ingestedSummary(result)}`);
  return ready.join('\n');
}
