import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentShapeFindings } from '../src/current-bindings.ts';
import { rigBuildWrapperPngCoverage } from '../src/current-coverage.ts';
import { literal, regularProjectFile, sha256 } from '../src/current-inventory.ts';
import { binding } from '../src/record-adopt-bindings.ts';
import { handoffCommand } from '../src/review-handoff.ts';
import { currentPartsApproval } from '../src/structure.ts';
import { pathExclusion } from '../src/structure-paths.ts';
import { IGNORED_DIRS } from '../src/ignored-dirs.ts';
import type { JsonObject } from '../src/templates.ts';

const dirs: string[] = [];
const makeTempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-create-waveB-'));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('Round 2 Wave B boundary hardening', () => {
  test('rigBuildWrapperPngCoverage fails closed on invalid or NaN recordedAt', () => {
    const receipt = {
      spec: 'rig-run/3',
      command: 'build',
      inputs: [{ role: 'full', path: 'wrapper/layers.json', sha256: 'a'.repeat(64) }],
    };
    const invalid = rigBuildWrapperPngCoverage(receipt, 'outputs/rig/build-run.json', 'not-a-date');
    expect(invalid?.refusal).toBe(true);
    const early = rigBuildWrapperPngCoverage(receipt, 'outputs/rig/build-run.json', '2026-12-01T00:00:00.000Z');
    expect(early?.refusal).toBe(false);
  });

  test('currentShapeFindings allows empty built_with {} but rejects unsafe key names', () => {
    const baseNode = (): JsonObject => ({
      at: '2026-12-01T00:00:00.000Z',
      built_by: 'agent',
      built_with: {},
      files: [{ path: 'outputs/parts/rig/parts.json', sha256: 'a'.repeat(64), bytes: 10 }],
      files_sha256: sha256(JSON.stringify([['outputs/parts/rig/parts.json', 'a'.repeat(64)]])),
      built_from: [],
    });
    expect(currentShapeFindings('parts', baseNode()).some(f => f.path === 'current.parts.built_with')).toBe(false);

    for (const key of ['', '__proto__', 'constructor', 'prototype']) {
      const bad = baseNode();
      const map: Record<string, string> = {};
      Object.defineProperty(map, key, { value: '1.0.0', enumerable: true });
      bad.built_with = map;
      const findings = currentShapeFindings('parts', bad);
      expect(findings.some(f => f.path === 'current.parts.built_with')).toBe(true);
    }
  });

  test('literal and regularProjectFile reject lone surrogates and traversal paths', () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, 'ok.txt'), 'ok');
    expect(literal('ok.txt')).toBe(true);
    expect(literal('a/\uD800b.txt')).toBe(false);
    expect(literal('../escape.txt')).toBe(false);
    expect(regularProjectFile(dir, 'ok.txt')).toBe(join(dir, 'ok.txt'));
    expect(regularProjectFile(dir, '../escape.txt')).toBeUndefined();
    expect(regularProjectFile(dir, '/etc/passwd')).toBeUndefined();
    expect(regularProjectFile(dir, 'bad\uD800.txt')).toBeUndefined();
  });

  test('record-adopt binding rejects lone surrogates in paths', () => {
    const digest = 'a'.repeat(64);
    expect(binding({ path: 'outputs/v1/out/rig/rig.json', sha256: digest })).toEqual({
      path: 'outputs/v1/out/rig/rig.json',
      sha256: digest,
    });
    expect(binding({ path: 'outputs/v1/out/\uD800rig.json', sha256: digest })).toBeUndefined();
  });

  test('currentPartsApproval checks own properties on target', () => {
    const target = Object.create({ subject: 'current.parts' });
    target.record_sha256 = 'a'.repeat(64);
    target.files_sha256 = 'b'.repeat(64);
    target.extra = 'x';
    const project: JsonObject = {
      signoffs: [{
        stage: 'parts-review',
        checkpoint: null,
        at: '2026-12-01T00:00:00.000Z',
        by: 'owner',
        target,
        structure: { path: 'evidence/structure.json', sha256: 'c'.repeat(64) },
      }],
    };
    expect(currentPartsApproval(project)).toBeUndefined();
  });

  test('pathExclusion returns structural reasons for outside symlink and non-literal paths', () => {
    const dir = makeTempDir();
    const outside = makeTempDir();
    const target = join(outside, 'secret.txt');
    writeFileSync(target, 'secret');
    symlinkSync(target, join(dir, 'link.txt'));
    expect(pathExclusion(IGNORED_DIRS, dir, '../outside.txt')).toBe('non-literal project-relative path');
    expect(pathExclusion(IGNORED_DIRS, dir, 'link.txt')).toBe('path outside project');
    expect(pathExclusion(IGNORED_DIRS, dir, 'bad\uD800name.txt')).toBe('non-literal project-relative path');
  });

  test('handoffCommand rejects non-canonical --rig arguments', () => {
    const dir = makeTempDir();
    for (const bad of ['0', '01', 'v0', 'v01', '1.0', '1e2', '0x1', ' 1', '+1']) {
      expect(() => handoffCommand([dir, '--rig', bad], Date.parse('2026-12-01T00:00:00.000Z'))).toThrow(
        expect.objectContaining({ code: 'HANDOFF_RIG_INVALID' }),
      );
    }
  });
});
