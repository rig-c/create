import { hex, text, time, finding, isObject, type LedgerFinding as Finding } from './fix-ledger-rows.ts';
import type { Json, JsonObject } from './templates.ts';

const DROPPED_ADDITION_KEYS = ['item', 'path', 'source', 'by', 'at', 'review_act', 'verbatim_sha256'];
const DROPPED_ADDITION_PATH = /^interview\.(?:framing\[(.+)\]\.(?:answer|history\[\d+\])|(?:waypoints|post\.items)\[(.+)\]\.(?:guide|history\[\d+\]))\.additions\[\d+\]$/;

function checkDroppedAdditions(value: Json, path: string, refusals: Finding[]): void {
  if (!Array.isArray(value)) {
    refusals.push(finding('RESTART_MALFORMED', path, 'expected a list of dropped additions; restore the entry restart wrote'));
    return;
  }
  for (const [index, row] of value.entries()) {
    const location = isObject(row) && typeof row.path === 'string' ? DROPPED_ADDITION_PATH.exec(row.path) : null;
    if (!isObject(row) || !text(row.item) || !location || (location[1] ?? location[2]) !== row.item
      || !(row.source === null || text(row.source)) || !(row.by === null || text(row.by))
      || !(row.at === null || Number.isFinite(time(row.at))) || !hex(row.verbatim_sha256)
      || (row.review_act !== undefined && !text(row.review_act))
      || Object.keys(row).some(key => !DROPPED_ADDITION_KEYS.includes(key))) {
      refusals.push(finding('RESTART_MALFORMED', `${path}[${index}]`,
        'expected item, answer addition path, source, by, at and verbatim_sha256 with an optional review_act; restore the entry restart wrote'));
    }
  }
}

export function checkRestarts(project: JsonObject, refusals: Finding[], warnings: Finding[],
  ownerChatAuthorityFinding: typeof import('./owner-chat.ts').ownerChatAuthorityFinding, requiredSince: string): void {
  if (project.restarts === undefined) return;
  if (!Array.isArray(project.restarts)) { refusals.push(finding('RESTART_MALFORMED', 'restarts', 'expected a list written by restart')); return; }
  for (const [index, raw] of project.restarts.entries()) {
    const path = `restarts[${index}]`;
    if (isObject(raw) && typeof raw.by === 'string' && raw.by.trim().toLowerCase() === 'agent') {
      refusals.push(finding('SIGNOFF_NOT_HUMAN', `${path}.by`, 'signed by agent; record the human who ordered the restart'));
      continue;
    }
    if (!isObject(raw) || !Number.isFinite(time(raw.at)) || !text(raw.by) || !text(raw.reason) || !hex(raw.previous_record_sha256)) {
      refusals.push(finding('RESTART_MALFORMED', path, 'needs { at, by, reason, previous_record_sha256 }; restore the entry restart wrote'));
      continue;
    }
    const authority = ownerChatAuthorityFinding(raw, path, raw.reason);
    if (authority) {
      (authority.code === 'OWNER_CHAT_REQUIRED' && time(raw.at) < Date.parse(requiredSince) ? warnings : refusals).push(authority);
    }
    if (raw.dropped_additions !== undefined) checkDroppedAdditions(raw.dropped_additions, `${path}.dropped_additions`, refusals);
  }
}
