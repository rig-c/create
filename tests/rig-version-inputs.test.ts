import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import { checkProject } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { registerCleanup, put, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

function setupProvenancePointers() {
  const base = setup();
  const backdrop = readFileSync(join(base.dir, 'source/rig/images/rectangle.png'));
  writeFileSync(join(base.dir, 'source/backdrop.png'), backdrop);
  const requirements = {
    spec: 'spine-parts-requirements/1', fps: 4, requirements: [],
    setup_painting: {
      required: true,
      backdrop: { path: 'backdrop.png', sha256: jobHash(backdrop) },
      regions: Array.from({ length: 7 }, (_, index) => ({
        name: `region-${index}`, box: [0, 0, 1, 1], max_pixels: 0,
        'x-source': { json_pointer: `/METRICS/regions/${index}/pixel_count` },
      })),
    },
  };
  put(base.dir, 'source/requirements.json', requirements);
  return { ...base, requirements };
}

describe('frozen rig registration reader', () => {
  function setupEditedParts(nested = true, editedDir = nested ? '../../../inputs/edited' : '../inputs/edited') {
    const base = setup();
    const configPath = nested ? 'source/config/nested/config.json' : 'source/config.json';
    const imageBytes = [
      readFileSync(join(base.dir, 'source/rig/images/rectangle.png')),
      readFileSync(join(base.dir, 'source/idle/idle@4fps/f0001.png')),
    ];
    const names = ['rectangle.png', 'accent.png'];
    const assetDir = resolve(base.dir, dirname(configPath), editedDir);
    mkdirSync(assetDir, { recursive: true });
    imageBytes.forEach((image, index) => writeFileSync(join(assetDir, names[index]!), image));
    put(base.dir, configPath, {
      key: 'synthetic', requirements: nested ? '../../requirements.json' : 'requirements.json',
      assemble: {
        edited_parts: {
          dir: editedDir, receipts: names.map((file, index) => ({
            part: index === 0 ? 'rectangle' : 'accent', file,
            sha256: jobHash(imageBytes[index]!), from_sha256: jobHash(imageBytes[index]!), editor: 'synthetic editor',
          })),
        },
      },
    });
    put(base.dir, 'source/citations.json', { assemble: [{ entry: 'plan[lantern]', guide: 'assemble', quote: 'The lantern is its own part.', asks: ['emphasis'] }] });
    base.args[base.args.indexOf('--config') + 1] = configPath;
    return { ...base, args: [...base.args, '--citations', 'source/citations.json'], imageBytes, names, editedDir, configPath };
  }

  function assertEditedPartsAccepted(f: ReturnType<typeof setupEditedParts>) {
    const original = readFileSync(join(f.dir, f.configPath));
    expect(seedRig(f.args).exit).toBe(0);
    expect(readFileSync(join(f.dir, 'evidence/v1/registration/config-source.json'))).toEqual(original);
    const runtimeBytes = readFileSync(join(f.dir, 'evidence/v1/registration/config.json'));
    expect(readFileSync(join(f.dir, 'derived/review/v1/config.json'))).toEqual(runtimeBytes);
    const edited = obj(obj(JSON.parse(runtimeBytes.toString()).assemble).edited_parts);
    const rows = JSON.parse(readFileSync(join(f.dir, 'evidence/v1/registration/path-adapter.json'), 'utf8')) as JsonObject[];
    const receipts = arr(edited.receipts).map(obj);
    expect(receipts).toHaveLength(2);
    for (const [index, receipt] of receipts.entries()) {
      const row = rows.find(row => row.pointer === `/assemble/edited_parts/receipts/${index}/file`);
      const runtimePath = posix.join(String(edited.dir), String(receipt.file));
      expect(runtimePath).toBe(row ? String(row.after) : posix.join(f.editedDir, f.names[index]!));
      expect(runtimePath.split('/')).not.toContain('..');
      expect(receipt.sha256).toBe(jobHash(f.imageBytes[index]!));
      for (const root of ['evidence/v1/registration', 'derived/review/v1']) {
        expect(readFileSync(join(f.dir, root, runtimePath))).toEqual(f.imageBytes[index]!);
      }
    }
    expect(rigRegistrationFindings(f.dir, f.load())).toEqual([]);
    expect(checkProject(f.dir).refusals).toEqual([]);
    return f.load();
  }

  function rebindEditedPartsEvidence(dir: string, project: JsonObject, kind: 'config_source' | 'path_adapter', value: unknown) {
    const registration = obj(obj(arr(project.versions)[0]).registration);
    const binding = obj(registration[kind]);
    const bytes = Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
    writeFileSync(join(dir, String(binding.path)), bytes);
    binding.sha256 = jobHash(bytes);
    binding.bytes = bytes.length;
    for (const entry of arr(registration.files).map(obj)) {
      if (entry.path === binding.path) { entry.sha256 = jobHash(bytes); entry.bytes = bytes.length; }
    }
  }

  test.each([false, true])('#570 edited_parts relative dir and bare receipts validate (nested=%s)', nested => {
    assertEditedPartsAccepted(setupEditedParts(nested));
  });

  test.each(['joined', 'raw'] as const)('#570 edited_parts accepts explicit %s before with shared-dir sibling rebasing', spelling => {
    const f = setupEditedParts();
    put(f.dir, 'source/adapter.json', f.names.map((name, index) => ({
      doc: 'config', pointer: `/assemble/edited_parts/receipts/${index}/file`,
      before: spelling === 'raw' ? name : posix.join(f.editedDir, name),
      after: `inputs/selected-${index}/image.png`,
    })));
    assertEditedPartsAccepted(f);
  });

  test.each(['config_source', 'path_adapter'] as const)('#570 rejects rehashed edited_parts %s tampering with named adapter refusal', kind => {
    const f = setupEditedParts();
    const candidate = assertEditedPartsAccepted(f);
    const registration = obj(obj(arr(candidate.versions)[0]).registration);
    const value = JSON.parse(readFileSync(join(f.dir, String(obj(registration[kind]).path)), 'utf8'));
    if (kind === 'config_source') value.assemble.edited_parts.receipts[0].file = 'changed-receipt.png';
    else (value as JsonObject[]).find(row => row.pointer === '/assemble/edited_parts/receipts/0/file')!.before = 'neither-form.png';
    rebindEditedPartsEvidence(f.dir, candidate, kind, value);
    expect(rigRegistrationFindings(f.dir, candidate).map(finding => finding.code)).toContain('RIG_PATH_ADAPTER_INVALID');
    expect(checkProject(f.dir, candidate).refusals.map(finding => finding.code)).toContain('RIG_PATH_ADAPTER_INVALID');
  });

  function rebindRequirementsEvidence(dir: string, project: JsonObject, mutate: (requirements: JsonObject) => void) {
    const registration = obj(obj(arr(project.versions)[0]).registration);
    for (const key of ['requirements_source', 'requirements'] as const) {
      const binding = obj(registration[key]);
      const doc = JSON.parse(readFileSync(join(dir, String(binding.path)), 'utf8')) as JsonObject;
      mutate(doc);
      const bytes = Buffer.from(`${JSON.stringify(doc, null, 2)}\n`);
      writeFileSync(join(dir, String(binding.path)), bytes);
      binding.sha256 = jobHash(bytes);
      binding.bytes = bytes.length;
      for (const entry of arr(registration.files).map(obj)) {
        if (entry.path === binding.path) entry.sha256 = binding.sha256;
      }
    }
  }

  test('#409 seven requirements provenance JSON pointers validate in retained registration', () => {
    const { dir, args, load, requirements } = setupProvenancePointers();
    const originalConfig = readFileSync(join(dir, 'source/config.json'));
    const originalRequirements = readFileSync(join(dir, 'source/requirements.json'));
    expect(seedRig(args).exit).toBe(0);
    expect(readFileSync(join(dir, 'evidence/v1/registration/config-source.json'))).toEqual(originalConfig);
    expect(readFileSync(join(dir, 'evidence/v1/registration/requirements-source.json'))).toEqual(originalRequirements);
    const runtime = JSON.parse(readFileSync(join(dir, 'evidence/v1/registration/requirements.json'), 'utf8'));
    const packaged = JSON.parse(readFileSync(join(dir, 'derived/review/v1/requirements.json'), 'utf8'));
    expect(runtime.setup_painting.regions).toEqual(requirements.setup_painting.regions);
    expect(packaged).toEqual(runtime);
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
    expect(checkProject(dir).refusals).toEqual([]);
  });

  test.each(['/METRICS/a~1b/~0name', '/', '/METRICS//pixel_count', '/report.json', ''])('#409 provenance pointer syntax preserves %j', pointer => {
    const { dir, args, load, requirements } = setupProvenancePointers();
    requirements.setup_painting.regions[0]!['x-source'].json_pointer = pointer;
    put(dir, 'source/requirements.json', requirements);
    const original = readFileSync(join(dir, 'source/requirements.json'));
    expect(seedRig(args).exit).toBe(0);
    expect(readFileSync(join(dir, 'evidence/v1/registration/requirements-source.json'))).toEqual(original);
    const runtime = JSON.parse(readFileSync(join(dir, 'evidence/v1/registration/requirements.json'), 'utf8'));
    expect(runtime.setup_painting.regions[0]['x-source'].json_pointer).toBe(pointer);
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
  });

  test.each([
    ['declared asset', (requirements: JsonObject) => {
      obj(requirements.setup_painting).figure_mask = { path: '/foreign/mask.png', sha256: '1'.repeat(64) };
    }],
    ['undeclared field', (requirements: JsonObject) => {
      obj(requirements.setup_painting).unlisted = '/foreign/asset.png';
    }],
    ['other provenance field', (requirements: JsonObject) => {
      obj((obj(requirements.setup_painting).regions as JsonObject[])[0]!['x-source']).unlisted = '/foreign/asset.png';
    }],
    ['json_pointer outside x-source', (requirements: JsonObject) => {
      (obj(requirements.setup_painting).regions as JsonObject[])[0]!.json_pointer = '/METRICS/regions/0/pixel_count';
    }],
    ['json_pointer under another extension', (requirements: JsonObject) => {
      (obj(requirements.setup_painting).regions as JsonObject[])[0]!['x-other'] = { json_pointer: '/METRICS/regions/0/pixel_count' };
    }],
  ] as const)('#409 reader refuses a rehashed absolute value in %s', (_name, mutate) => {
    const { dir, args, load } = setupProvenancePointers();
    expect(seedRig(args).exit).toBe(0);
    const candidate = load();
    rebindRequirementsEvidence(dir, candidate, mutate);
    const finding = rigRegistrationFindings(dir, candidate).find(f => f.code === 'RIG_REGISTRATION_FILE_INVALID');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('evidence/v1/registration/requirements.json#/');
    expect(finding!.message).toContain('restore the retained registration inputs');
    expect(checkProject(dir, candidate).refusals.map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
  });

  test.each(['/METRICS/bad~2escape', '/METRICS/trailing~', 'C:\\foreign\\report.json'])('#409 reader refuses rehashed invalid provenance pointer %j', pointer => {
    const { dir, args, load } = setupProvenancePointers();
    expect(seedRig(args).exit).toBe(0);
    const candidate = load();
    rebindRequirementsEvidence(dir, candidate, requirements => {
      (obj(requirements.setup_painting).regions as JsonObject[])[0]!['x-source'] = { json_pointer: pointer };
    });
    const finding = rigRegistrationFindings(dir, candidate).find(f => f.code === 'RIG_REGISTRATION_FILE_INVALID');
    expect(finding).toBeDefined();
    expect(finding!.message).toContain('requirements.json#/setup_painting/regions/0/x-source/json_pointer');
    expect(finding!.message).toContain('RFC 6901');
    expect(checkProject(dir, candidate).refusals.map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
  });

  test('reads a retained Bun text lock with trailing commas', () => {
    const { dir, args } = setup();
    put(dir, 'bun.lock', `{
      "lockfileVersion": 2,
      "workspaces": { "": {}, },
      "packages": {
        "@rig-c/parts": ["@rig-c/parts@2.23.4", "", {}, "sha512-YQ=="],
        "@rig-c/core": ["@rig-c/core@3.4.1", "", {}, "sha512-Yg=="],
      },
    }`);
    args[args.indexOf('--toolchain-lock') + 1] = 'bun.lock';
    expect(seedRig(args).exit).toBe(0);
    const project = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
    const version = obj(arr(project.versions)[0]);
    expect(version.built_with).toEqual({ '@rig-c/parts': '2.23.4', '@rig-c/core': '3.4.1' });
    expect(rigRegistrationFindings(dir, project)).toEqual([]);
  });
});
