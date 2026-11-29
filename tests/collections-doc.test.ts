import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { CLI_COMMAND_NAMES, JOB_SUBCOMMANDS, RETIRED_NUMBERED_COMMANDS } from '../src/cli.ts';
import { COLLECTION_STAGE_VALUES } from '../src/collection.ts';
import { STAGE_VALUES } from '../src/stages.ts';
import { cli, gitEnv, tempDir } from './helpers.ts';

const REPO = join(import.meta.dir, '..');
const DOC_PATH = join(REPO, 'docs', 'COLLECTIONS.md');
const CHECKS_PATH = join(REPO, 'docs', 'CHECKS.md');

const CODE_PATTERN = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;

function inlineCodeSpans(markdown: string): string[] {
  const withoutFences = markdown.replace(/```[\s\S]*?```/g, '');
  return [...withoutFences.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);
}

function fencedCodeBlocks(markdown: string): string[] {
  return [...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]!);
}

function rigCreateInvocations(markdown: string): string[] {
  const results: string[] = [];
  for (const span of inlineCodeSpans(markdown)) {
    const trimmed = span.trim();
    if (trimmed.startsWith('rig-create ')) results.push(trimmed.slice('rig-create '.length).trim());
  }
  for (const block of fencedCodeBlocks(markdown)) {
    const lines = block.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!.trim();
      if (!line.startsWith('rig-create ')) continue;
      let combined = line.slice('rig-create '.length).trim();
      while (i + 1 < lines.length && /^(?:--|\[\s*--|\(\s*--)/.test(lines[i + 1]!.trim())) {
        combined += ` ${lines[++i]!.trim()}`;
      }
      results.push(combined);
    }
  }
  return results;
}

function flagsOf(text: string): string[] {
  return [...new Set(text.match(/--[a-z][a-z0-9-]*/g) ?? [])].sort();
}

function parseChecksCatalogue(checksMarkdown: string): {
  liveRows: Set<string>;
  retiredRows: Set<string>;
  contractDates: Set<string>;
} {
  const liveRows = new Set<string>();
  const retiredRows = new Set<string>();
  const contractDates = new Set<string>();
  for (const line of checksMarkdown.split('\n')) {
    if (/^\s*\|/.test(line)) {
      const [, cell, finding] = line.split('|', 4);
      for (const [, code] of (cell ?? '').matchAll(/`([A-Z][A-Z0-9_]+)`/g)) {
        if (/^\s*Retired\b/.test(finding ?? '')) retiredRows.add(code!);
        else liveRows.add(code!);
      }
    }
    if (line.startsWith('Contract dates (')) {
      for (const [, code] of line.matchAll(/`([A-Z][A-Z0-9_]+_SINCE)`/g)) {
        contractDates.add(code!);
      }
    }
  }
  return { liveRows, retiredRows, contractDates };
}

function tableWalkViolations(
  markdown: string,
  catalogue: ReturnType<typeof parseChecksCatalogue>,
): string[] {
  const violations: string[] = [];
  const spans = inlineCodeSpans(markdown);
  const blocks = fencedCodeBlocks(markdown);

  // 1. Every `rig-create <cmd>` invocation names a live CLI command or job subcommand.
  for (const source of [...spans, ...blocks]) {
    for (const match of source.matchAll(/\brig-create[ \t]+([a-z][a-z0-9-]*)(?:[ \t]+([a-z][a-z0-9-]*))?/g)) {
      const first = match[1]!;
      const second = match[2];
      if (first === 'job') {
        if (!second || !JOB_SUBCOMMANDS.includes(second as (typeof JOB_SUBCOMMANDS)[number])) {
          violations.push(`unknown job subcommand: rig-create job ${second ?? '<missing>'}`);
        }
      } else if (first in RETIRED_NUMBERED_COMMANDS) {
        violations.push(`retired command: rig-create ${first}`);
      } else if (!CLI_COMMAND_NAMES.includes(first)) {
        violations.push(`unknown command: rig-create ${first}`);
      }
    }
  }

  // 2. No retired numbered command is named in prose or code spans (#1122 pattern).
  const stageNames = new Set<string>([...STAGE_VALUES, ...COLLECTION_STAGE_VALUES]);
  for (const name of Object.keys(RETIRED_NUMBERED_COMMANDS)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rigCreateForm = new RegExp(`\\brig-create[ \\t]+${escaped}(?![A-Za-z0-9_-])`);
    if (rigCreateForm.test(markdown)) {
      violations.push(`retired command: rig-create ${name}`);
    }
    for (const span of spans) {
      const trimmed = span.trim();
      const isCommandSpan = stageNames.has(name)
        ? trimmed.startsWith(`${name} `)
        : trimmed === name || trimmed.startsWith(`${name} `);
      if (isCommandSpan) {
        violations.push(`retired command span: \`${trimmed}\``);
      }
    }
  }

  // 3. Every SCREAMING_SNAKE code in code spans or fenced blocks has a live row in CHECKS.md
  //    (or, for *_SINCE constants, is listed in the Contract dates sentence of CHECKS.md).
  for (const source of [...spans, ...blocks]) {
    for (const match of source.matchAll(CODE_PATTERN)) {
      const code = match[1]!;
      if (code.endsWith('_SINCE')) {
        if (!catalogue.contractDates.has(code)) {
          violations.push(`unlisted contract date: ${code}`);
        }
      } else if (catalogue.retiredRows.has(code) && !catalogue.liveRows.has(code)) {
        violations.push(`retired check code: ${code}`);
      } else if (!catalogue.liveRows.has(code)) {
        violations.push(`missing CHECKS.md row: ${code}`);
      }
    }
  }

  return violations;
}

const ownerChat = [
  '--by',
  'owner',
  '--owner-chat',
  'words.txt',
  '--said-at',
  '2026-11-27T00:00:00Z',
  '--relayed-by',
  'agent',
];

const collectionsCommandProbes: ReadonlyArray<{
  args: string[];
  code?: string;
  exit?: number;
}> = [
  { args: ['init', '--collection', 'harbour', '--no-install'], exit: 0 },
  { args: ['init', '--member', '.', 'keeper', '--owner-language', 'en'], code: 'INIT_NOT_A_COLLECTION' },
  { args: ['owner-language', 'set', 'en', '.'], code: 'PROJECT_JSON_MISSING' },
  { args: ['collection-binding', '.', '--out', 'evidence/collection-binding.json'], code: 'PROJECT_JSON_MISSING' },
  {
    args: ['collection', 'answer', 'composition', '.', '--by', 'owner', '--defer-until', 'post-interview', '--reason-file', 'reason.txt'],
    code: 'COLLECTION_JSON_INVALID',
  },
  {
    args: ['collection', 'answer', 'composition', '.', '--by', 'owner', '--value-file', 'answer.json'],
    code: 'COLLECTION_JSON_INVALID',
  },
  { args: ['interview-options', 'constraints', '.', '--file', 'options.json'], code: 'PROJECT_JSON_MISSING' },
  {
    args: [
      'interview-answer',
      'constraints',
      '.',
      '--set',
      'options.json',
      '--sha256',
      'a'.repeat(64),
      '--pick',
      'constraints=skirt',
      ...ownerChat,
      '--why-file',
      'why.txt',
    ],
    code: 'VERBATIM_UNREADABLE',
  },
  { args: ['record', 'rig', '.', '--from', 'outputs/rig.next', '--config', 'specs/rig/config.json'], code: 'PROJECT_JSON_MISSING' },
  { args: ['collection', 'pin', '.', '--changed', 'first lineup'], code: 'COLLECTION_JSON_MISSING' },
  { args: ['collection', 'pin', '.', '--changed', 'first lineup', '--member', 'first=1'], code: 'COLLECTION_JSON_MISSING' },
  { args: ['collection', '--check', '.', '--json'], code: 'COLLECTION_JSON_MISSING' },
  { args: ['interview', '--check', '.', '--json'], code: 'PROJECT_JSON_MISSING' },
  { args: ['interview', '--check', '.'], code: 'PROJECT_JSON_MISSING' },
  { args: ['next', '.', '--json'], code: 'PROJECT_JSON_MISSING' },
];

const currentPathRules: ReadonlyArray<{
  name: string;
  status: 'present' | 'absent';
  pattern: RegExp;
}> = [
  {
    name: 'approval gate requiring human signoffs[] to move or pass stages',
    status: 'absent',
    pattern:
      /a stage moves only on a human `signoffs\[\]` entry|every `signoff` stage passed is signed|in parallel once their interviews are signed|The user signs `\{\s*"stage":/i,
  },
  {
    name: 'unqualified --member <name>=<version> as sole collection pin signature without current-rig path',
    status: 'absent',
    pattern: /```\nrig-create collection pin \[<dir>\] \[--changed <sentence>\] \[--member <name>=<version>\]\.\.\.\n```/,
  },
  {
    name: 'current-member --member refusal with PIN_SELECTION_INVALID and current.rig default',
    status: 'present',
    pattern:
      /--member[\s\S]{0,260}(?:current(?:-data)? member|current\.rig)[\s\S]{0,260}`PIN_SELECTION_INVALID`|`PIN_SELECTION_INVALID`[\s\S]{0,260}(?:current(?:-data)? member|current\.rig)/,
  },
  {
    name: 'current-rig pin shape (kind: "current-rig", record.path/sha256/commit, rig.files_sha256)',
    status: 'present',
    pattern: /"kind":\s*"current-rig"[\s\S]*?"record":\s*\{[\s\S]*?"commit":[\s\S]*?"rig":\s*\{\s*"files_sha256":/,
  },
  {
    name: 'collection-binding --out command and default path',
    status: 'present',
    pattern: /rig-create collection-binding \[<member dir>\] \[--out <[^>]+>\][\s\S]*?`evidence\/collection-binding\.json`/,
  },
  {
    name: 'member --owner-language flag on init --member',
    status: 'present',
    pattern: /rig-create init --member <collection dir> <name> \[--owner-language <tag>\]/,
  },
  {
    name: 'PIN_MEMBER_COMMIT_UNVERIFIED documented',
    status: 'present',
    pattern: /`PIN_MEMBER_COMMIT_UNVERIFIED`/,
  },
  {
    name: 'PIN_MEMBER_EARLIER documented with both live-rig comparison conditions',
    status: 'present',
    pattern: /`PIN_MEMBER_EARLIER`[\s\S]{0,320}no live rig/,
  },
];

function markdownLinks(text: string): string[] {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
}

function anchorsOf(markdown: string): Set<string> {
  const anchors = new Set<string>();
  for (const line of markdown.split('\n')) {
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (!heading) continue;
    const slug = heading[1]!
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    anchors.add(slug);
  }
  return anchors;
}

describe('#1133 docs/COLLECTIONS.md table-walking verification', () => {
  const collectionsDoc = readFileSync(DOC_PATH, 'utf8');
  const checksCatalogue = parseChecksCatalogue(readFileSync(CHECKS_PATH, 'utf8'));

  test('every command, retired-command check and SCREAMING_SNAKE code in COLLECTIONS.md matches main and CHECKS.md', () => {
    expect(checksCatalogue.liveRows.size).toBeGreaterThan(100);
    expect(checksCatalogue.contractDates.has('OVERRIDDEN_ANSWERS_SINCE')).toBe(true);
    expect(tableWalkViolations(collectionsDoc, checksCatalogue)).toEqual([]);

    // Planted negative cases prove each detector fires.
    expect(tableWalkViolations('Run `rig-create no-such-command`.', checksCatalogue)).toEqual([
      'unknown command: rig-create no-such-command',
    ]);
    expect(tableWalkViolations('Run `rig-create job bogus`.', checksCatalogue)).toEqual([
      'unknown job subcommand: rig-create job bogus',
    ]);
    expect(tableWalkViolations('Run `rig-create rig-version --depth-manifest x`.', checksCatalogue)).toContain(
      'retired command: rig-create rig-version',
    );
    expect(tableWalkViolations('Use `parts-review --from-review act@1`.', checksCatalogue)).toEqual([
      'retired command span: `parts-review --from-review act@1`',
    ]);
    expect(tableWalkViolations('Refuses with `NO_SUCH_COLLECTION_CODE`.', checksCatalogue)).toEqual([
      'missing CHECKS.md row: NO_SUCH_COLLECTION_CODE',
    ]);
  });

  for (const { args, code, exit = 1 } of collectionsCommandProbes) {
    test(`CLI probe: rig-create ${args.join(' ')}`, () => {
      const dir = tempDir();
      const env = gitEnv();
      const result = cli(args, dir, env);
      const output = result.stdout + result.stderr;
      expect(result.code, output).toBe(exit);
      expect(output).not.toContain('UNKNOWN_COMMAND');
      expect(output).not.toContain('UNKNOWN_OPTION');
      if (code !== undefined) {
        expect(output).toMatch(new RegExp(`\\b${code}\\b`));
      }
    }, 15_000);
  }

  test('every rig-create invocation and --flag in COLLECTIONS.md is covered by a verified CLI probe', () => {
    const invocations = rigCreateInvocations(collectionsDoc);
    expect(invocations.length).toBeGreaterThanOrEqual(7);
    for (const command of invocations) {
      const prefix = command
        .split(/\s+(?=[<[]|--)/, 1)[0]!
        .trim()
        .split(/\s+/);
      const docFlags = flagsOf(command);
      const matched = collectionsCommandProbes.some(
        ({ args }) =>
          prefix.every((word, index) => args[index] === word) &&
          docFlags.every((flag) => flagsOf(args.join(' ')).includes(flag)),
      );
      expect(matched, `unprobed invocation in COLLECTIONS.md: rig-create ${command}`).toBe(true);
    }

    const invocationFlags = [...new Set(invocations.flatMap(flagsOf))].sort();
    const spanFlags = [
      ...new Set(
        inlineCodeSpans(collectionsDoc)
          .filter((span) => !span.trim().startsWith('bun '))
          .flatMap(flagsOf),
      ),
    ].sort();
    const allDocFlags = [...new Set([...invocationFlags, ...spanFlags])].sort();
    expect(allDocFlags).toEqual(invocationFlags);
  });

  test('COLLECTIONS.md documents the current path and drops stale approval gates and current-member version selectors', () => {
    const failures: string[] = [];
    for (const rule of currentPathRules) {
      const matched = rule.pattern.test(collectionsDoc);
      if (rule.status === 'present' && !matched) failures.push(`missing: ${rule.name}`);
      if (rule.status === 'absent' && matched) failures.push(`stale: ${rule.name}`);
    }
    expect(failures).toEqual([]);
  });

  test('links in docs/COLLECTIONS.md and incoming anchors from sibling docs resolve', () => {
    for (const href of markdownLinks(collectionsDoc).filter((h) => !/^[a-z]+:/i.test(h))) {
      const [relPath, anchor] = href.split('#') as [string, string | undefined];
      const file = relPath === '' ? DOC_PATH : resolve(dirname(DOC_PATH), relPath);
      expect(existsSync(file), `COLLECTIONS.md -> ${href} exists`).toBe(true);
      if (anchor !== undefined) {
        expect(anchorsOf(readFileSync(file, 'utf8')).has(anchor), `COLLECTIONS.md -> ${href} has anchor`).toBe(true);
      }
    }

    const ownAnchors = anchorsOf(collectionsDoc);
    for (const sibling of ['docs/PROJECT.md', 'docs/INTERVIEW.md', 'docs/CHECKS.md']) {
      const text = readFileSync(join(REPO, sibling), 'utf8');
      for (const href of markdownLinks(text)) {
        if (!href.startsWith('COLLECTIONS.md#')) continue;
        const anchor = href.slice('COLLECTIONS.md#'.length);
        expect(ownAnchors.has(anchor), `${sibling} -> ${href} resolves in COLLECTIONS.md`).toBe(true);
      }
    }
  });
});
