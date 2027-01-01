import { readFileSync } from 'node:fs';
import type { NextReport } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';

export function readJson(path: string): JsonObject {
  return JSON.parse(readFileSync(path, 'utf8')) as JsonObject;
}

export function commands(report: NextReport, prefix: string) {
  return report.moves.flatMap(move =>
    move.command?.split(' && ').some(command => command.startsWith(`${prefix} `)) ? [move.command] : []);
}
