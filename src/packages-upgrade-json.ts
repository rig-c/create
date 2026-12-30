import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export function checkNoDuplicateKeys(text: string): void {
  let at = 0;
  const ws = () => { while (/\s/.test(text[at] ?? '') && at < text.length) at++; };
  const string = () => { const start = at++; while (at < text.length) { if (text[at++] === '"') break; if (text[at - 1] === '\\') at++; } return JSON.parse(text.slice(start, at)) as string; };
  const value = () => {
    ws();
    if (text[at] === '{') {
      at++; ws(); const keys = new Set<string>();
      while (text[at] !== '}') {
        const key = string();
        if (keys.has(key)) refuse('PACKAGE_UPGRADE_INPUT', 'package.json/project.json: duplicate JSON keys; remove the ambiguity before packages upgrade');
        keys.add(key); ws(); at++; value(); ws();
        if (text[at] !== ',') break;
        at++; ws();
      }
      at++;
    } else if (text[at] === '[') {
      at++; ws();
      while (text[at] !== ']') { value(); ws(); if (text[at] !== ',') break; at++; ws(); }
      at++;
    } else if (text[at] === '"') string();
    else { while (at < text.length && !/[\s,\]}]/.test(text[at]!)) at++; }
  };
  value();
}

export function serializePackageJson(pkg: JsonObject, original: Buffer): string {
  const text = original.toString('utf8');
  const indent = text.match(/\n([ \t]+)"/)?.[1] ?? 2;
  const trailing = text.match(/\r?\n$/)?.[0] ?? '';
  return `${JSON.stringify(pkg, null, indent)}${trailing}`;
}
