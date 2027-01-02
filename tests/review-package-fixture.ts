import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { checkReviewPackages } from '../src/review-package.ts';
import type { JsonObject } from '../src/templates.ts';
import { seedRetainedReviewPackage } from './numbered-seed.ts';

export const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
export const BUILD_AT = '2026-11-06T00:00:00Z';
export const config = '{"key":"synthetic","bones":[{"name":"root"}]}\n';
export const model = JSON.stringify({ spec: 'rigc-compiled/3', referenceScale: 100, stage: { x: 0, y: 0, width: 10, height: 10 }, bones: [{ name: 'root' }], slots: [], skins: [], constraints: [], events: [], animations: [], pages: [] });

export function put(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

export function createReviewPackageRoots() {
  const roots: string[] = [];
  function cleanup(): void {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  }
  function fixture(): string {
    const dir = mkdtempSync(join(tmpdir(), 'review-package-'));
    roots.push(dir);
    put(dir, 'project.json', JSON.stringify({ schema: 'rig-create/project@0', stage: 'interview', versions: [{ n: 1, kind: 'rig', at: BUILD_AT, outputs: [], verdicts: [] }] }));
    put(dir, 'frozen/config.json', config);
    put(dir, 'build/parts.json', '{"parts":[]}');
    put(dir, 'build/parts/piece.png', 'synthetic part');
    put(dir, 'build/rig/rig.json', '{"bones":[{"name":"root"}]}');
    put(dir, 'build/rig/motion.json', '{}');
    put(dir, 'build/rig/mesh_report.json', '{}');
    put(dir, 'build/check/build/skeleton.model.json', model);
    return dir;
  }
  return { roots, cleanup, fixture };
}

export function write(dir: string): JsonObject {
  return JSON.parse(seedRetainedReviewPackage(['1', dir, '--config', 'frozen/config.json', '--from', 'build', '--json']).stdout) as JsonObject;
}

export function checked(dir: string) {
  const ctx = { dir, project: JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject, refusals: [] as { code: string; message: string }[], warnings: [] as { code: string; message: string }[] };
  checkReviewPackages(ctx as Parameters<typeof checkReviewPackages>[0]);
  return ctx;
}
