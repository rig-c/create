import { literalFile } from './choices.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from './check-reads.ts';
import { recordedComposePlacement } from './scene-stage-compose.ts';
import { formatCompositionChoiceRef, type CompositionChoiceRef } from './direction-compose.ts';
import type { Item } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import type { Json } from './templates.ts';
import type { NextMove } from './next-report.ts';

export function producerHashMatches(dir: string, path: string, sha256: Json | undefined, size?: number): boolean {
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) return false;
  try {
    const bytes = readFileSync(literalFile(dir, path));
    return (size === undefined || bytes.length === size) && createHash('sha256').update(bytes).digest('hex') === sha256;
  }
  catch { return false; }
}

export function optionCommand(id: string, dir: string): string {
  return `rig-create interview-options ${shellWord(id)} ${shellWord(dir)} --file '<option-set.json>'`;
}

export function emptyPlacementMove(dir: string, item: Item, placement: NonNullable<ReturnType<typeof recordedComposePlacement>>,
  canvas?: { width: number; height: number }, choice?: CompositionChoiceRef, authoredCamera = false): NextMove {
  const size = canvas ? `${canvas.width}x${canvas.height} ` : '';
  const cameraRedraft = authoredCamera
    ? ' For the redraft, retain a fresh keyed Parts scene with the same offset and bind its path and SHA-256 in fragment.compose.camera_scene.'
    : '';
  return {
    role: 'agent', field: item.path, awaits: item.path,
    command: optionCommand(item.id, dir),
    act: `Parts reports an empty canvas placement${formatCompositionChoiceRef(choice)}: character ${JSON.stringify(placement.id)} bounds [${placement.bounds.join(', ')}] lie outside the ${size}canvas (clip: "empty"), so compose would fail. Draft a fresh ${item.id} option set with a fragment.compose.character.offset that keeps the bounds of the assembled part boxes in frame, register it, then run next to preview and relay the owner's pick in chat.${cameraRedraft}`,
  };
}

export const OWNER_CHAT_COMMAND_FLAGS = "--by '<owner>' --owner-chat '<words file>' --said-at '<ISO date>' --relayed-by '<operator>'";

export const OPEN_REVIEW_HOST = 'run the first open in the background and share its URL once; later opens publish into the running host and exit';

export const NEEDS_DIRECTION_PUBLICATION = Symbol('needs direction publication');
