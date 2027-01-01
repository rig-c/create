import { expect } from 'bun:test';
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_NOW } from '../scripts/example-time.ts';
import { sha256 } from '../src/current.ts';
import { nextCommand } from '../src/next.ts';
import type { JsonObject } from '../src/templates.ts';
import { gitEnv, run, tempDir } from './helpers.ts';
import { json, PARTS, record } from './record-replacement-fixtures.ts';
import { stageDepthReplacement } from './record-replacement-producers.ts';

const PLATE_MASK_FILES = [`${PARTS}/run.json`, `${PARTS}/rig/parts.json`, `${PARTS}/rig/figure_rig.png`];
const MASK_ASSEMBLE_FALLBACK = 'run rig-parts assemble with config.scene in a separate output directory and use --mask-from figure-mask:<assemble-out>/rig';

export function runSuccessfully(args: string[], dir: string): string {
  const result = run(args, dir, gitEnv());
  expect(result.code, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`).toBe(0);
  return result.stdout.trim();
}

export function printedDirection(dir: string): string {
  const next = nextCommand([dir], EXAMPLE_NOW + 1_000);
  expect(next.exit, next.stderr).toBe(0);
  expect(next.stdout).toMatch(/^next: .+ — stage: direction$/m);
  expect(next.stdout).toContain("input add '<background-image>'");
  return next.stdout;
}

export function expectRestoredMask(directionPlateProject: () => string): void {
  const dir = join(tempDir('record-depth-plate-mask-'), 'project');
  cpSync(directionPlateProject(), dir, { recursive: true });
  const plainCommit = runSuccessfully(['git', 'rev-parse', 'HEAD'], dir);
  const plain = (json(join(dir, 'project.json')).current as JsonObject).parts as JsonObject;
  const bindings = (plain.files as { path: string; sha256: string }[]).filter(row => PLATE_MASK_FILES.includes(row.path));
  expect(bindings.map(row => row.path).sort()).toEqual([...PLATE_MASK_FILES].sort());
  const { receipt } = stageDepthReplacement(dir);
  expect(record(dir, receipt).exit).toBe(0);
  const replacement = runSuccessfully(['git', 'log', '-1', '--format=%B'], dir);
  expect(replacement).toContain('command: record parts');
  expect(replacement).toContain(`--replacement-record ${receipt}`);
  expect(existsSync(join(dir, PARTS, 'run.json'))).toBe(false);

  const printed = printedDirection(dir);
  const archive = printed.split('\n').map(line => line.trim()).find(line => line.startsWith('scratch=$(mktemp -d)'));
  expect(archive).toBeDefined();
  expect(archive).toContain(` ${plainCommit}:./outputs/parts `);
  expect(printed).toContain('--mask-from "figure-mask:$scratch/outputs/parts/rig"');
  const scratch = runSuccessfully(['/bin/sh', '-c', `${archive} && printf '%s\\n' "$scratch"`], dir);
  try {
    for (const binding of bindings) {
      expect(sha256(readFileSync(join(scratch, binding.path)))).toBe(binding.sha256);
    }
  } finally {
    // The scratch folder belongs to the printed command, outside the test project.
    rmSync(scratch, { recursive: true });
  }

  const shallow = join(tempDir('record-shallow-plate-mask-'), 'project');
  runSuccessfully(['git', 'clone', '--no-local', '--depth=1', dir, shallow], dir);
  expect(run(['git', 'cat-file', '-e', plainCommit], shallow, gitEnv()).code).not.toBe(0);
  const noHistory = printedDirection(shallow);
  expect(noHistory).toContain(MASK_ASSEMBLE_FALLBACK);
  expect(noHistory).not.toContain('git --no-replace-objects archive');
}
