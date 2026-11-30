import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { consumerOnlyTest } from './consumer-only.ts';
import { gitEnv, tempDir } from './helpers.ts';

const REPO = join(import.meta.dir, '..');
const AGENTS_DOC = join(REPO, 'AGENTS.md');
const HEADING = '## Generator and fixture checks';
const FRESH_DIR_TOKEN = '<fresh dir>';
const FRESH_SENTINEL = '\0FRESH_DIR\0';

/**
 * Checks sibling git checkout tag ancestry in source-linked CI rather than
 * committed fixture bytes; covered by tests/source-pin-ancestry.test.ts.
 */
const NON_BYTE_CHECK_SCRIPTS = new Set(['check-source-pins.ts']);

/** Non-prefixed checker under scripts/ that verifies committed checkpoint seals. */
const EXTRA_BYTE_CHECK_SCRIPTS = ['verify-example-seals.ts'] as const;

interface TableRow {
  readonly script: string;
  readonly commands: readonly string[];
  readonly verifies: string;
}

interface CoverageReport {
  readonly missingRows: string[];
  readonly duplicateRows: string[];
  readonly unknownScripts: string[];
}

function parseGeneratorCheckTable(markdown: string): TableRow[] {
  const start = markdown.indexOf(HEADING);
  if (start < 0) throw new Error(`GENERATOR_TABLE_MISSING: ${HEADING} not found in AGENTS.md`);
  const afterHeading = markdown.slice(start + HEADING.length);
  const nextHeading = afterHeading.search(/\n##\s/);
  const section = nextHeading < 0 ? afterHeading : afterHeading.slice(0, nextHeading);

  const tableLines = section
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('|'));

  if (tableLines.length < 3) {
    throw new Error('GENERATOR_TABLE_MALFORMED: expected header, separator and at least one row');
  }
  const headerCells = splitRow(tableLines[0]!);
  expect(headerCells).toEqual(['Script', 'Exact check invocation', 'What it verifies']);
  const separatorCells = splitRow(tableLines[1]!);
  expect(separatorCells.every(cell => /^:?-+:?$/.test(cell))).toBe(true);

  return tableLines.slice(2).map((line, index) => {
    const cells = splitRow(line);
    if (cells.length !== 3) {
      throw new Error(`GENERATOR_TABLE_MALFORMED: row ${index + 1} has ${cells.length} cells, expected 3`);
    }
    const [scriptCell, invocationCell, verifiesCell] = cells as [string, string, string];
    const scriptMatch = /^`(scripts\/[A-Za-z0-9._-]+\.ts)`$/.exec(scriptCell);
    if (!scriptMatch?.[1]) {
      throw new Error(`GENERATOR_TABLE_MALFORMED: row ${index + 1} invalid script cell ${JSON.stringify(scriptCell)}`);
    }
    const script = scriptMatch[1];
    const commands = invocationCell.split(';').map(part => {
      const trimmed = part.trim();
      const commandMatch = /^`(bun scripts\/[^`]+)`$/.exec(trimmed);
      if (!commandMatch?.[1]) {
        throw new Error(`GENERATOR_TABLE_MALFORMED: ${script} invalid invocation ${JSON.stringify(trimmed)}`);
      }
      return commandMatch[1];
    });
    if (commands.length === 0) {
      throw new Error(`GENERATOR_TABLE_MALFORMED: ${script} lists no invocation`);
    }
    for (const command of commands) {
      const tokens = tokenizeCommand(command);
      if (tokens[0] !== 'bun' || tokens[1] !== script) {
        throw new Error(`GENERATOR_TABLE_MALFORMED: ${script} invocation ${JSON.stringify(command)} must start with "bun ${script}"`);
      }
    }
    if (!verifiesCell) {
      throw new Error(`GENERATOR_TABLE_MALFORMED: ${script} has an empty verification column`);
    }
    return { script, commands, verifies: verifiesCell };
  });
}

function splitRow(line: string): string[] {
  if (!line.startsWith('|') || !line.endsWith('|')) {
    throw new Error(`GENERATOR_TABLE_MALFORMED: row is missing outer pipes: ${line}`);
  }
  return line
    .slice(1, -1)
    .split('|')
    .map(cell => cell.trim());
}

function tokenizeCommand(command: string): string[] {
  return command
    .replaceAll(FRESH_DIR_TOKEN, FRESH_SENTINEL)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(token => (token === FRESH_SENTINEL ? FRESH_DIR_TOKEN : token));
}

function evaluateCoverage(rows: readonly TableRow[], scriptDirEntries: readonly string[]): CoverageReport {
  const required = new Set<string>();
  for (const name of scriptDirEntries) {
    if (!name.endsWith('.ts')) continue;
    if (name.startsWith('generate-') || (name.startsWith('check-') && !NON_BYTE_CHECK_SCRIPTS.has(name))) {
      required.add(`scripts/${name}`);
    }
  }
  for (const name of EXTRA_BYTE_CHECK_SCRIPTS) {
    if (scriptDirEntries.includes(name)) required.add(`scripts/${name}`);
  }

  const seen = new Set<string>();
  const duplicateRows: string[] = [];
  const unknownScripts: string[] = [];
  for (const row of rows) {
    if (seen.has(row.script)) duplicateRows.push(row.script);
    seen.add(row.script);
    if (!scriptDirEntries.includes(row.script.slice('scripts/'.length))) {
      unknownScripts.push(row.script);
    }
  }
  const missingRows = [...required].filter(script => !seen.has(script)).sort();
  return {
    missingRows,
    duplicateRows: duplicateRows.sort(),
    unknownScripts: unknownScripts.sort(),
  };
}

const markdown = readFileSync(AGENTS_DOC, 'utf8');
const rows = parseGeneratorCheckTable(markdown);
const scriptEntries = readdirSync(join(REPO, 'scripts')).sort();

describe('AGENTS.md generator and fixture check table', () => {
  test('every scripts/generate-*.ts, committed-bytes scripts/check-*.ts and seal verifier has exactly one row', () => {
    for (const excluded of NON_BYTE_CHECK_SCRIPTS) {
      expect(scriptEntries).toContain(excluded);
    }
    for (const extra of EXTRA_BYTE_CHECK_SCRIPTS) {
      expect(scriptEntries).toContain(extra);
    }
    expect(evaluateCoverage(rows, scriptEntries)).toEqual({
      missingRows: [],
      duplicateRows: [],
      unknownScripts: [],
    });
    for (const row of rows) {
      expect(existsSync(join(REPO, row.script))).toBe(true);
    }
  });

  test('fails on a planted missing row or an unlisted generate-*/check-* script', () => {
    const withoutGenerator = parseGeneratorCheckTable(
      markdown.split('\n').filter(line => !line.includes('`scripts/generate-invariants-example.ts`')).join('\n'),
    );
    expect(evaluateCoverage(withoutGenerator, scriptEntries).missingRows).toEqual([
      'scripts/generate-invariants-example.ts',
    ]);

    const withoutChecker = parseGeneratorCheckTable(
      markdown.split('\n').filter(line => !line.includes('`scripts/check-direction-fixture-hashes.ts`')).join('\n'),
    );
    expect(evaluateCoverage(withoutChecker, scriptEntries).missingRows).toEqual([
      'scripts/check-direction-fixture-hashes.ts',
    ]);

    expect(
      evaluateCoverage(rows, [...scriptEntries, 'generate-unlisted-fixture.ts', 'check-unlisted-fixture.ts']).missingRows,
    ).toEqual([
      'scripts/check-unlisted-fixture.ts',
      'scripts/generate-unlisted-fixture.ts',
    ]);
  });

  const invocations = rows.flatMap(row =>
    row.commands.map(command => ({ script: row.script, command })),
  );

  for (const { script, command } of invocations) {
    const name = `${command} exits 0 in a fresh temp dir`;
    let timeoutMs = 25_000;
    if (script === 'scripts/generate-composed-direction-fixture.ts') timeoutMs = 90_000;
    if (script === 'scripts/generate-example-current.ts') timeoutMs = 125_000;
    if (script === 'scripts/generate-adopted-animations-fixture.ts') timeoutMs = 150_000;
    // #1211 measured a post-change maximum of 85.94 s (Apple M4, registry dependencies).
    // Round up to 90 s and allow 30 s for registry and hosted runner variation.
    if (script === 'scripts/generate-historical-review-fixture.ts') timeoutMs = 120_000;
    const runInvocation = () => {
      const scratch = realpathSync(tempDir('rig-create-test-gen-table-'));
      const freshDir = join(scratch, 'fresh');
      const env = gitEnv();
      const tokens = tokenizeCommand(command);
      const args = tokens.slice(2).map(token => (token === FRESH_DIR_TOKEN ? freshDir : token));
      const result = Bun.spawnSync([process.execPath, join(REPO, script), ...args], {
        cwd: scratch,
        env,
        stdout: 'pipe',
        stderr: 'pipe',
        timeout: timeoutMs,
      });
      expect(
        { command, exitCode: result.exitCode },
        `${command}\nstdout:\n${result.stdout.toString()}\nstderr:\n${result.stderr.toString()}`,
      ).toEqual({ command, exitCode: 0 });
    };
    if (script === 'scripts/generate-example-current.ts' || script === 'scripts/generate-example-draft.ts') {
      consumerOnlyTest('tests/generator-check-table.test.ts', name, runInvocation, timeoutMs + 5_000);
    } else {
      test(name, runInvocation, timeoutMs + 5_000);
    }
  }
});
