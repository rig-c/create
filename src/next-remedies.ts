import { join } from 'node:path';
import { readFileSync } from './check-reads.ts';

let cachedRemedies: Map<string, string> | null = null;

function splitTableCells(row: string): string[] {
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (ch === '\\' && row[i + 1] === '|') {
      current += '\\|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells.slice(1, -1);
}

function loadCheckRemedies(): Map<string, string> {
  if (cachedRemedies !== null) return cachedRemedies;
  const live = new Map<string, string>();
  const fallback = new Map<string, string>();
  try {
    const text = readFileSync(join(import.meta.dir, '../docs/CHECKS.md'), 'utf8');
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('| `')) continue;
      const cells = splitTableCells(trimmed);
      if (cells.length < 2) continue;
      const codeMatch = /^`([A-Z0-9_]+)`$/.exec(cells[0]!);
      if (!codeMatch) continue;
      const code = codeMatch[1]!;
      const remedy = cells[cells.length - 1]!;
      if (remedy.length === 0) continue;
      const isRetired = /^Retired\b/i.test(cells[1] ?? '');
      if (cells.length >= 3 && !isRetired) {
        if (!live.has(code)) live.set(code, remedy);
      } else if (!fallback.has(code)) {
        fallback.set(code, remedy);
      }
    }
    const merged = new Map<string, string>(fallback);
    for (const [code, remedy] of live) merged.set(code, remedy);
    cachedRemedies = merged;
    return merged;
  } catch {
    // Fallback to message remedy extraction if docs/CHECKS.md is unavailable; do not cache failure.
    return new Map<string, string>();
  }
}

export function remedyForFinding(code: string, message: string): string {
  const fromDoc = loadCheckRemedies().get(code);
  if (fromDoc !== undefined) return fromDoc;
  const semi = message.lastIndexOf('; ');
  return semi >= 0 ? message.slice(semi + 2).trim() : message;
}
