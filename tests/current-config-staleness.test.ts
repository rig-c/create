import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXAMPLE_NOW, EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { sha256 } from '../src/current.ts';
import { interviewCommand } from '../src/interview.ts';
import { nextCommand } from '../src/next.ts';
import { recordCommand } from '../src/record.ts';

const example = join(import.meta.dir, '../templates/example-current');
const partsBin = join(import.meta.dir, '../node_modules/@rig-c/parts/bin/rig-parts.cjs');
const partsConfig = 'specs/rig/assemble.json';
const rigConfig = 'specs/rig/config.json';
const allOutputs = ['current.parts', 'current.rig', 'current.motion', 'current.direction'];

function fixture(run: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'create-config-staleness-'));
  try {
    cpSync(example, dir, { recursive: true });
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function reports(dir: string, refusals: string[]) {
  const check = interviewCommand(['--check', dir, '--json'], EXAMPLE_NOW);
  const next = nextCommand([dir, '--json'], EXAMPLE_NOW);
  const checked = JSON.parse(check.stdout) as { warnings: Finding[]; refusals: Finding[] };
  expect(checked.refusals.map(finding => finding.code)).toEqual(refusals);
  expect(check.exit).toBe(refusals.length ? 1 : 0);
  expect(next.exit).toBe(0);
  return [checked.warnings, (JSON.parse(next.stdout) as { warnings?: Finding[] }).warnings ?? []];
}

function expectConfigFindings(dir: string, edited: string, stale: string[], unaffected: string[], refusals: string[] = []) {
  const warningsByCommand = reports(dir, refusals);
  for (const warnings of warningsByCommand) {
    expect(warnings.filter(w => w.code === 'OUTPUT_STALE').map(w => w.path)).toEqual(stale);
    const kept = warnings.filter(w => w.code === 'OUTPUT_CONFIG_UNAFFECTED');
    expect(kept.map(w => w.path)).toEqual(unaffected);
    for (const finding of kept) {
      expect(finding.message).toContain(edited);
      expect(finding.message).toContain('does not affect this output');
    }
  }
  return warningsByCommand;
}

function assembleWithSharedConfig(dir: string): string {
  const stage = 'outputs/parts.next';
  const env = { ...process.env, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH };
  for (const args of [
    ['assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers', '--config', rigConfig, '--out', stage],
    ['check-parts', '--parts', `${stage}/rig`, '--out', `${stage}/check`],
  ]) {
    const result = Bun.spawnSync([process.execPath, partsBin, ...args], { cwd: dir, env, stdout: 'pipe', stderr: 'pipe' });
    expect(result.exitCode, `${result.stderr.toString()}\n${result.stdout.toString()}`).toBe(0);
  }
  const recorded = recordCommand(['parts', dir, '--from', stage, '--config', rigConfig], EXAMPLE_NOW);
  expect(recorded.exit, recorded.stdout).toBe(0);
  const run = JSON.parse(readFileSync(join(dir, 'outputs/parts/run.json'), 'utf8')) as { config: { sha256: string } };
  expect(run.config.sha256).toBe(sha256(readFileSync(join(dir, rigConfig))));
  return run.config.sha256;
}

test('#1448 shared config edits follow the recorded assembly and rig inputs', () => {
  fixture(dir => {
    const originalHash = assembleWithSharedConfig(dir);
    const file = join(dir, rigConfig);
    const original = readFileSync(file, 'utf8');
    const config = JSON.parse(original) as { bones: { at: number[] }[]; seethrough: { resolution: number } };
    config.bones[0]!.at[0] = config.bones[0]!.at[0]! + 1;
    writeFileSync(file, JSON.stringify(config));
    expect(sha256(readFileSync(file))).not.toBe(originalHash);
    expectConfigFindings(dir, rigConfig, allOutputs.slice(1), ['current.parts']);

    const inside = JSON.parse(original) as typeof config;
    inside.seethrough.resolution *= 2;
    writeFileSync(file, JSON.stringify(inside));
    for (const warnings of expectConfigFindings(dir, rigConfig, allOutputs, [])) {
      expect(warnings).toContainEqual(expect.objectContaining({
        code: 'OUTPUT_STALE', path: 'current.parts', message: expect.stringContaining('seethrough.resolution'),
      }));
    }
  });
});

test('#1448 split configs compare each recorded path to its own digest', () => {
  fixture(dir => {
    const file = join(dir, rigConfig);
    const original = readFileSync(file, 'utf8');
    expectConfigFindings(dir, rigConfig, [], []);

    const rig = JSON.parse(original) as { bones: { at: number[] }[] };
    rig.bones[0]!.at[0] = rig.bones[0]!.at[0]! + 1;
    writeFileSync(file, JSON.stringify(rig));
    expectConfigFindings(dir, rigConfig, allOutputs.slice(1), ['current.parts']);

    writeFileSync(file, original);
    const assemble = join(dir, partsConfig);
    const assembly = JSON.parse(readFileSync(assemble, 'utf8')) as { bones?: typeof rig.bones };
    assembly.bones = rig.bones;
    writeFileSync(assemble, JSON.stringify(assembly));
    // The example's historical Parts signoff independently seals this config's bytes.
    expectConfigFindings(dir, partsConfig, [], allOutputs, ['STRUCTURE_DECISIONS_INVALID']);
  });
});
