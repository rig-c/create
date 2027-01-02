import { PAUSED_STAGE } from './stages.ts';
import type { JsonObject } from './templates.ts';

export const CURRENT_PAUSE_SINCE = '2026-11-28T00:00:00Z';

export function isUnsignedCurrentPauseEntry(entry: JsonObject, currentPath: boolean): boolean {
  return currentPath && entry.stage === PAUSED_STAGE && entry.signoff === null
    && Date.parse(String(entry.at)) >= Date.parse(CURRENT_PAUSE_SINCE);
}
