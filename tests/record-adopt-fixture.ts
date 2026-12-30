import { expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkProject } from '../src/check.ts';
import { sha256, type CurrentKind } from '../src/current.ts';
import { recordCommand } from '../src/record.ts';
import { readTemplate, TEMPLATES_DIR, type JsonObject } from '../src/templates.ts';
import { tempDir } from './helpers.ts';
import { stageDraftRigOut } from './rig-producer-fixture.ts';

export const at = '2026-10-01T00:00:00.000Z';
export const now = Date.parse('2026-10-03T00:00:00.000Z');
export const outputs = 'outputs/v4';
export const build = `${outputs}/out/check/build`;
export const frame = `${outputs}/idle/frames.json`;
export const config = 'evidence/v4/registration/config-source.json';
const reportPath = 'evidence/v4/registration/check.json';

export function fixture() {
  const dir = tempDir('record-adopt-');
  const write = (path: string, body: string): { path: string; sha256: string; bytes: number } => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
    return { path, sha256: sha256(body), bytes: Buffer.byteLength(body) };
  };
  const project = readTemplate('project.json');
  const save = (): void => { write('project.json', JSON.stringify(project)); };
  const original = (): Buffer => readFileSync(join(dir, 'project.json'));
  const record = (kind: CurrentKind, extra = ['--adopt']): JsonObject =>
    JSON.parse(recordCommand([kind, dir, ...extra, '--json'], now).stdout!) as JsonObject;
  const version = { n: 4, kind: 'rig', at, built_by: 'synthetic-builder', built_with: { '@rig-c/parts': '2.57.0', '@rig-c/core': '3.8.1' },
    registration: { config_source: write(config, '{}'), check_report: { ...write(reportPath, '{"spec":"rig-parts-check/1"}'), spec: 'rig-parts-check/1' } },
    outputs: [
      write(`${build}/skeleton.model.json`, '{"spec":"rigc-compiled/3"}'),
      write(`${build}/run.json`, '{"spec":"rigc-run/1","command":"build"}'),
      write(`${outputs}/out/rig/run.json`, '{"spec":"rig-run/1","command":"rig"}'),
      write(`${outputs}/out/parts.json`, '{}'),
      write(`${outputs}/out/parts/body.png`, 'synthetic part'),
      write(frame, '{"spec":"rigc-frames/1","sets":[{"animation":"idle"}]}'),
    ],
  };
  project.versions = [version];
  save();
  return { dir, project, version, write, save, original, record };
}

export function acceptedLegacyFixture() {
  const f = fixture();
  const frames = f.write(frame, JSON.stringify({ spec: 'rigc-frames/1', sets: [{ animation: 'idle', dir: 'idle@1fps', fps: 1, written: 1 }] }));
  const png = f.write(`${outputs}/idle/idle@1fps/f0000.png`, 'synthetic frame');
  const receipt = f.write(`${outputs}/idle/render-run.json`, '{}');
  const registration = { ...f.version.registration, kind: 'frozen-rig/1', idle: { path: frames.path, sha256: frames.sha256 } };
  const verdicts = [{ by: 'synthetic-owner', at, review: 'rig-review', verdict: 'accepted', verbatim: 'Synthetic acceptance.', source: 'synthetic', on_items: [] }];
  const version = { ...f.version, registration, verdicts, outputs: [...f.version.outputs.slice(0, -1), frames, png, receipt] };
  f.project.versions = [version];
  f.save();
  const load = (): JsonObject => JSON.parse(f.original().toString()) as JsonObject;
  return { ...f, version, frames, png, receipt, load };
}

export function postVersion(f: ReturnType<typeof fixture>, rigVersion = 4) {
  return { n: 7, kind: 'post', rig_version: rigVersion, at, built_by: f.version.built_by, built_with: f.version.built_with,
    outputs: [f.write('outputs/v7/compose/check/build/skeleton.model.json', '{"spec":"rigc-compiled/3"}')] };
}

export function adoptDownstream() {
  const f = fixture();
  f.project.versions = [f.version, postVersion(f)];
  f.save();
  f.record('motion');
  f.record('direction');
  return f;
}

export function staleOutputs(dir: string) {
  const { refusals, warnings } = checkProject(dir, undefined, { now });
  expect(refusals.map(f => f.code)).not.toContain('CURRENT_MALFORMED');
  return warnings.filter(f => f.code === 'OUTPUT_STALE');
}

export function stagedRig(f: ReturnType<typeof fixture>) {
  const producer = join(TEMPLATES_DIR, 'example-draft');
  const from = 'outputs/rig.next';
  const canonicalConfig = 'specs/rig/config.json';
  stageDraftRigOut(join(f.dir, from), join(f.dir, canonicalConfig));
  const configData = JSON.parse(readFileSync(join(producer, 'config.json'), 'utf8')) as JsonObject;
  delete configData.requirements;
  const configBytes = JSON.stringify(configData);
  f.write(canonicalConfig, configBytes);
  const runPath = `${from}/run.json`;
  const run = JSON.parse(readFileSync(join(f.dir, runPath), 'utf8')) as { config: { sha256: string } };
  run.config.sha256 = sha256(configBytes);
  f.write(runPath, JSON.stringify(run));
  const model = readFileSync(join(f.dir, from, 'check/build/skeleton.model.json'), 'utf8');
  f.write(`${from}/check/check.json`, JSON.stringify({ spec: 'rig-parts-check/1', bar_outcomes: {}, build: { model_sha256: sha256(model) }, PASS: true }));
  return { from, configBytes, model, args: ['--from', from, '--config', canonicalConfig] };
}
