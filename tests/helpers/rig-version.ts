import { afterEach } from 'bun:test';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { testClock } from '../clock.ts';
import type { JsonObject } from '../../src/templates.ts';
import { arr, fixture, obj } from '../fixtures.ts';
import { jobHash } from '../../src/job-outbox.ts';
import { seedRetainedRigVersion } from '../numbered-seed.ts';

const roots: string[] = [];
const frozen = join(import.meta.dir, '../fixtures/rig-registration');

export function registerCleanup(): void {
  afterEach(() => {
    testClock.reset();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
}

export function put(dir: string, path: string, value: unknown): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), typeof value === 'string' ? value : `${JSON.stringify(value)}\n`);
}
export function seedRig(args: string[]) {
  return seedRetainedRigVersion(args, testClock.now());
}
export function setup(review = false) {
  const dir = fixture(project => {
    project.stage = review ? 'rig-review' : 'interview';
    if (!review) project.signoffs = [];
    else project.signoffs = arr(project.signoffs).filter(s => !['rig-review', 'post-interview', 'direction-review'].includes(String(obj(s).stage)));
    project.versions = [];
    project.reopens = [];
    for (const step of obj(project.plan).steps as JsonObject[]) step.status = review && step.phase === 'rig' ? 'done' : 'pending';
  });
  roots.push(dirname(dir));
  testClock.set(new Date('2026-11-08T00:00:00Z'));
  for (const path of ['outputs', 'derived/review']) rmSync(join(dir, path), { recursive: true, force: true });
  cpSync(frozen, join(dir, 'source'), { recursive: true });
  put(dir, 'source/config.json', { key: 'synthetic', requirements: 'requirements.json' });
  put(dir, 'source/requirements.json', { spec: 'spine-parts-requirements/1', fps: 4, requirements: [], setup_painting: { required: true } });
  put(dir, 'source/adapter.json', []);
  const painting = readFileSync(join(dir, 'source/rig/images/rectangle.png'));
  put(dir, 'source/parts/parts.json', {
    rig_size: [8, 16], scale_rig_per_source: 1, ghost_px: {},
    painting_in_rig: { path: 'painting_in_rig.png', sha256: jobHash(painting), resample: 'lanczos3-rgb-opaque' },
    parts: [{
      name: 'rectangle', from: 'painting:rectangle', x: 0, y: 0, w: 8, h: 16,
      opaque_px: 128, projected_core_px: 128, source_px_taken: 128, refused_drift_px: 0, merged_px: 0, seam_override_px: 0,
    }],
  });
  writeFileSync(join(dir, 'source/parts/painting_in_rig.png'), painting);
  mkdirSync(join(dir, 'source/parts/parts'), { recursive: true });
  cpSync(join(dir, 'source/rig/images/rectangle.png'), join(dir, 'source/parts/parts/rectangle.png'));
  put(dir, 'source/run.json', {
    spec: 'rigc-run/1',
    package: { name: 'rig-c', version: '3.4.1' },
    command: 'build',
    started_at: '2026-11-06T20:44:40.000Z',
    finished_at: '2026-11-06T20:44:41.000Z',
    inputs: [
      { role: 'rig', path: '../rig/rig.json', sha256: '1'.repeat(64) },
      { role: 'motion', path: '../rig/motion.json', sha256: '2'.repeat(64) },
    ],
    outputs: [
      { path: '../compile-report.json', sha256: '3'.repeat(64) },
      { path: 'skeleton.model.json', sha256: '4'.repeat(64) },
    ],
  });
  const args = ['1', dir, '--parts', 'source/parts', '--rig', 'source/rig', '--build', 'source/build', '--idle', 'source/idle',
    '--config', 'source/config.json', '--path-adapter', 'source/adapter.json', '--compile-report', 'source/compile-report.json',
    '--toolchain-lock', 'source/package-lock.json', '--run-record', 'source/run.json', '--at-source', 'source/at-source.json', '--at-pointer', '/finished_at', '--by', 'registrant', '--json'];
  const load = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8'));
  return { dir, args, load };
}

/** A synthetic retained Review response and structure snapshot for the exact frozen parts. */
export function approveFrozenParts(dir: string, project: JsonObject, args: string[]): JsonObject {
  const bind = (path: string) => ({ path, sha256: jobHash(readFileSync(join(dir, path))) });
  const draftPath = 'derived/drafts/synthetic-frozen';
  const partsPath = `${draftPath}/parts`;
  mkdirSync(join(dir, draftPath), { recursive: true });
  cpSync(join(dir, 'source/parts'), join(dir, partsPath), { recursive: true });
  cpSync(join(dir, 'source/config.json'), join(dir, draftPath, 'config.json'));
  args[args.indexOf('--parts') + 1] = partsPath;
  const files = ['parts.json', 'painting_in_rig.png', ...readdirSync(join(dir, partsPath, 'parts')).map(file => `parts/${file}`)]
    .map(path => bind(`${partsPath}/${path}`));
  const config = bind(`${draftPath}/config.json`);
  const tool = { name: '@rig-c/review', version: '2.5.0' };
  const bytes = `${JSON.stringify({
    schema: 'rig-review-parts-verdict/2', tool, source: { sha256: 'a'.repeat(64), files },
    status: 'approved', parts: {},
  })}\n`;
  const path = `evidence/review-reads/${jobHash(bytes)}.json`;
  put(dir, path, bytes);
  const evidence = { ...bind(path), kind: 'parts-verdict', spec: 'rig-create/parts-verdict-cli@1' };
  const at = '2026-11-18T12:00:00.000Z';
  const draftId = 'synthetic-frozen';
  project.drafts = [{ id: draftId, config, parts: { path: partsPath, files } }];
  project.review_acts = [{
    kind: 'parts-verdict', schema: evidence.spec, route: 'cli', draft_id: draftId, by: 'user', at,
    argv: ['opaque/input', '--verdict', 'opaque/verdict.json'], evidence, tool, status: 'approved', flagged: [], noted: [],
  }];
  put(dir, 'evidence/frozen-structure.json', { schema: 'rig-create/structure-decisions@0', draft_id: draftId, config, entries: [] });
  project.signoffs = [{
    stage: 'parts-review', checkpoint: null, draft_id: draftId, by: 'user', at,
    verbatim: 'Approve the synthetic frozen parts.', evidence, structure: bind('evidence/frozen-structure.json'),
  }];
  put(dir, 'project.json', project);
  return { signoff_at: at, evidence };
}

export function depthSetup(layer = false) {
  const base = setup();
  const config = { key: 'synthetic', requirements: 'requirements.json', turn: { roles: { rectangle: 'surface' } }, ...(layer ? { depth: { full: { layers: { rectangle: { image: 'sheet.png', near: 'white', zScale: 30 } } } } } : {}) };
  put(base.dir, 'source/config.json', config);
  const art = readFileSync(join(base.dir, 'source/parts/parts/rectangle.png'));
  const sourceSha256 = jobHash(art), inputSha256 = 'c'.repeat(64), mapSha256 = 'd'.repeat(64);
  const reference = { image: 'rectangle_depth.png', near: 'white', zScale: 30, sources: [{ from: 'full:author:rectangle', image: 'rectangle.json', sha256: mapSha256, crop: [0, 0, 8, 16], reading: { orderingMedian: null, sheetMedian: 128, relation: 'indeterminate' } }] };
  const assembled = JSON.parse(readFileSync(join(base.dir, 'source/parts/parts.json'), 'utf8'));
  assembled.parts[0].from = 'full:author:rectangle';
  const partsSha256 = jobHash(Buffer.from(JSON.stringify(assembled)));
  assembled.parts[0].depth = reference;
  put(base.dir, 'source/parts/parts.json', assembled);
  writeFileSync(join(base.dir, 'source/parts/parts/rectangle_depth.png'), art);
  writeFileSync(join(base.dir, 'source/rig/images/rectangle_depth.png'), art);
  writeFileSync(join(base.dir, 'source/sheet.png'), art);
  put(base.dir, 'source/depth-citations.json', Object.fromEntries(['turn', ...(layer ? ['depth'] : [])].map(section => [section, [{ entry: 'synthetic historical depth choice', guide: 'motion', quote: 'Breath and blink.', asks: ['tracks'] }]])));
  put(base.dir, 'source/rig/depth_sheets.json', { spec: 'rig-parts-depth-sheets/1', parts: [{ part: 'rectangle', size: [8, 16], depth: reference }] });
  if (!layer) {
    put(base.dir, 'source/manifest.json', { spec: 'rig-parts-depth-inputs/1', partsSha256, recipeSha256: 'b'.repeat(64), parts: [{ part: 'rectangle', sourceSha256, inputSha256 }] });
    put(base.dir, 'source/parts/depth-report.json', { spec: 'rig-parts-depth-report/1', manifestSha256: jobHash(readFileSync(join(base.dir, 'source/manifest.json'))), partsSha256, recipeSha256: 'b'.repeat(64), rigConfigSha256: jobHash(readFileSync(join(base.dir, 'source/config.json'))), parts: [{ part: 'rectangle', sourceSha256, inputSha256, mapSha256, sheetSha256: jobHash(art), near: 'white', zScale: 30, levels: 30, clip: 0 }] });
  }
  return { ...base, args: [...base.args, '--citations', 'source/depth-citations.json', ...(!layer ? ['--depth-manifest', 'source/manifest.json'] : [])] };
}

export function boundDepthSetup() {
  const base = depthSetup();
  put(base.dir, 'source/rectangle.json.binding.json', { spec: 'rig-parts-depth-map-binding/1', part: 'rectangle', mapSha256: 'd'.repeat(64), inputSha256: 'c'.repeat(64) });
  return { ...base, args: [...base.args, '--depth-map-binding', 'source/rectangle.json.binding.json'] };
}
