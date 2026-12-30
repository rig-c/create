import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import { checkProject } from './clock.ts';
import { plateReceiptSpec } from '../src/config-inputs.ts';
import type { JsonObject } from '../src/templates.ts';
import { obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { registerCleanup, put, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

function setupSharedAssets() {
  const base = setup();
  const imageBytes = readFileSync(join(base.dir, 'source/rig/images/rectangle.png'));
  const receiptBytes = `${JSON.stringify({ spec: plateReceiptSpec(base.dir), synthetic: 'occluder plate receipt' })}\n`;
  put(base.dir, 'source/inputs/plate/receipt.json', receiptBytes);
  writeFileSync(join(base.dir, 'source/inputs/plate/plate.png'), imageBytes);
  writeFileSync(join(base.dir, 'source/inputs/other.png'), imageBytes);
  put(base.dir, 'source/inputs/plate/mask.png', 'unreferenced sibling mask');
  put(base.dir, 'source/inputs/different.png', 'different image bytes');
  put(base.dir, 'source/citations.json', { assemble: [{ entry: 'plan[lantern]', guide: 'assemble', quote: 'The lantern is its own part.', asks: ['emphasis'] }] });
  return { ...base, args: [...base.args, '--citations', 'source/citations.json'], imageBytes, receiptBytes };
}

describe('frozen rig registration reader', () => {
  test('strict shared-target checking rejects a plate rebound to a retained file', () => {
    const { dir, args, load } = setupSharedAssets();
    put(dir, 'source/config.json', {
      key: 'synthetic', requirements: 'requirements.json', assemble: {
        occluders: [{ image: 'inputs/plate/plate.png', plate: 'inputs/plate' }],
      },
    });
    put(dir, 'source/adapter.json', [
      { doc: 'config', pointer: '/assemble/occluders/0/image', before: 'inputs/plate/plate.png', after: 'runtime/plate/plate.png' },
      { doc: 'config', pointer: '/assemble/occluders/0/plate', before: 'inputs/plate', after: 'runtime/plate' },
    ]);
    expect(seedRig(args).exit).toBe(0);
    const candidate = load();
    const version = (candidate.versions as JsonObject[])[0]!;
    const registration = obj(version.registration);
    const saved = new Map<string, Buffer>();
    const replaceRetained = (binding: JsonObject, raw: unknown): void => {
      const path = String(binding.path);
      saved.set(path, readFileSync(join(dir, path)));
      const bytes = Buffer.from(`${JSON.stringify(raw)}\n`);
      writeFileSync(join(dir, path), bytes);
      binding.sha256 = jobHash(bytes);
      binding.bytes = bytes.length;
      for (const file of registration.files as JsonObject[]) if (file.path === path) file.sha256 = binding.sha256;
    };
    try {
      const configBinding = obj(obj(version.provenance).config);
      const runtime = JSON.parse(readFileSync(join(dir, String(configBinding.path)), 'utf8')) as JsonObject;
      ((obj(runtime.assemble).occluders as JsonObject[])[0]!).plate = 'runtime/plate/plate.png';
      replaceRetained(configBinding, runtime);
      const adapterBinding = obj(registration.path_adapter);
      const rows = JSON.parse(readFileSync(join(dir, String(adapterBinding.path)), 'utf8')) as JsonObject[];
      rows[1]!.after = 'runtime/plate/plate.png';
      replaceRetained(adapterBinding, rows);
      expect(rigRegistrationFindings(dir, candidate).map(finding => finding.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
    } finally {
      for (const [path, bytes] of saved) writeFileSync(join(dir, path), bytes);
    }
    expect(checkProject(dir).refusals).toEqual([]);
  });

  test.each(['built_with', 'at_source', 'outputs', 'config_source', 'copied', 'added-frame'])('check observes planted %s drift through the shared validator', field => {
    const { dir, args, load } = setup();
    seedRig(args);
    const project = load();
    const version = (project.versions as JsonObject[])[0]!;
    if (field === 'built_with') obj(version.built_with)['@rig-c/core'] = '0.0.0';
    if (field === 'at_source') obj(version.at_source).pointer = '/missing';
    if (field === 'outputs') writeFileSync(join(dir, 'outputs/v1/idle/idle@4fps/f0000.png'), 'changed bytes');
    if (field === 'config_source') obj(obj(version.registration).config_source).sha256 = 'a'.repeat(64);
    if (field === 'copied') obj(obj(version.registration).copied).files = 1;
    if (field === 'added-frame') writeFileSync(join(dir, 'outputs/v1/idle/idle@4fps/f9999.png'), 'new frame');
    const code = field === 'built_with' ? 'RIG_TOOLCHAIN_MISMATCH' : field === 'at_source' ? 'RIG_AT_SOURCE_INVALID' : 'RIG_REGISTRATION_FILE_INVALID';
    expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain(code);
    expect(checkProject(dir, project).refusals.map(f => f.code)).toContain(code);
  });
});
