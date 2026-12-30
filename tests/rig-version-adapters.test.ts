import { describe, expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import { checkProject } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { registerCleanup, put, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

describe('frozen rig registration reader', () => {
  test('legacy absolute adapter rows on relative values remain unused declarations', () => {
    const { dir, args, load } = setup();
    const config = {
      key: 'synthetic', requirements: 'requirements.json', assemble: {
        editor_receipts: { receipts: [{ file: 'rig/images/rectangle.png' }] },
      },
    };
    const adapter = [
      { at: '.requirements', before: join(dir, 'unused-requirements.json'), after: 'requirements.json' },
      { at: '.assemble.editor_receipts.receipts.0.file', before: join(dir, 'unused-receipt.png'), after: 'rig/images/rectangle.png' },
    ];
    put(dir, 'source/config.json', config);
    put(dir, 'source/adapter.json', adapter);
    put(dir, 'source/citations.json', { assemble: [{ entry: 'plan[lantern]', guide: 'assemble', quote: 'The lantern is its own part.', asks: ['emphasis'] }] });
    expect(seedRig([...args, '--citations', 'source/citations.json']).exit).toBe(0);
    const project = load();
    expect(rigRegistrationFindings(dir, project)).toEqual([]);
    expect(checkProject(dir).refusals).toEqual([]);
    const runtime = JSON.parse(readFileSync(join(dir, 'evidence/v1/registration/config.json'), 'utf8')) as JsonObject;
    expect(runtime.requirements).toBe('requirements.json');
    expect(((obj(obj(runtime.assemble).editor_receipts).receipts as JsonObject[])[0]!).file).toBe('inputs/assemble/editor_receipts/receipts/0/file');
    const retainedRows = JSON.parse(readFileSync(join(dir, 'evidence/v1/registration/path-adapter.json'), 'utf8')) as JsonObject[];
    expect(retainedRows.slice(0, 2)).toEqual(adapter);
    expect(retainedRows[2]!.doc).toBe('config');
  });

  test('accepts explicitly cited UTC microseconds and an escaped JSON pointer', () => {
    const { dir, args, load } = setup();
    put(dir, 'source/at-source.json', { 'event/date': { '~at': '2026-11-06T20:44:42.081669+00:00' } });
    args[args.indexOf('--at-pointer') + 1] = '/event~1date/~0at';
    expect(seedRig(args).exit).toBe(0);
    expect((load().versions as JsonObject[])[0]!.at).toBe('2026-11-06T20:44:42.081669+00:00');
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
    expect(checkProject(dir).refusals).toEqual([]);
  });

  test.each([false, true])('keeps the pointer contract after removing its sole adapter row (removeRequirementsBindings=%s)', removeRequirementsBindings => {
    const { dir, args, load } = setup();
    put(dir, 'source/donor/input.png', 'synthetic receipt');
    const config: JsonObject = {
      key: 'synthetic', requirements: 'requirements.json',
      assemble: { editor_receipts: { receipts: [{ file: 'donor/input.png' }] } },
    };
    put(dir, 'source/config.json', config);
    put(dir, 'source/citations.json', { assemble: [{ entry: 'plan[lantern]', guide: 'assemble', quote: 'The lantern is its own part.', asks: ['emphasis'] }] });
    expect(seedRig([...args, '--citations', 'source/citations.json']).exit).toBe(0);
    const project = load();
    const registration = obj((project.versions as JsonObject[])[0]!.registration);
    expect(obj(registration.path_adapter).format).toBe('json-pointer/1');
    expect(rigRegistrationFindings(dir, project)).toEqual([]);
    if (removeRequirementsBindings) {
      delete registration.requirements_source;
      delete registration.requirements;
    }
    const adapterPath = String(obj(registration.path_adapter).path);
    const rows = JSON.parse(readFileSync(join(dir, adapterPath), 'utf8')) as JsonObject[];
    expect(rows).toHaveLength(1);
    const emptyAdapter = Buffer.from('[]\n');
    writeFileSync(join(dir, adapterPath), emptyAdapter);
    obj(registration.path_adapter).sha256 = jobHash(emptyAdapter);
    obj(registration.path_adapter).bytes = emptyAdapter.length;
    for (const file of registration.files as JsonObject[]) {
      if (file.path === adapterPath) file.sha256 = jobHash(emptyAdapter);
    }
    expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
    expect(checkProject(dir, project).refusals.map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
  });

  test('pointer-adapted registration reader refuses rehashed runtime config/requirements edits, backdrop byte drift, and removed config pointer rows', () => {
    const { dir, args, load } = setup();
    const backdropBytes = readFileSync(join(dir, 'source/rig/images/rectangle.png'));
    writeFileSync(join(dir, 'source/backdrop.png'), backdropBytes);
    put(dir, 'source/donor/receipt.png', 'synthetic receipt bytes');
    put(dir, 'source/requirements.json', {
      spec: 'spine-parts-requirements/1', fps: 4, requirements: [],
      setup_painting: {
        required: true,
        backdrop: { path: 'backdrop.png', sha256: jobHash(backdropBytes) },
      },
    });
    put(dir, 'source/config.json', {
      key: 'synthetic', requirements: 'requirements.json',
      assemble: { editor_receipts: { receipts: [{ file: 'donor/receipt.png' }] } },
    });
    put(dir, 'source/citations.json', { assemble: [{ entry: 'plan[lantern]', guide: 'assemble', quote: 'The lantern is its own part.', asks: ['emphasis'] }] });
    expect(seedRig([...args, '--citations', 'source/citations.json']).exit).toBe(0);
    const cleanProject = load();
    expect(rigRegistrationFindings(dir, cleanProject)).toEqual([]);

    const rebindFile = (candidate: JsonObject, relPath: string, newBytes: Buffer) => {
      writeFileSync(join(dir, relPath), newBytes);
      const h = jobHash(newBytes);
      const ver = (candidate.versions as JsonObject[])[0]!;
      const reg = obj(ver.registration);
      for (const f of reg.files as JsonObject[]) {
        if (f.path === relPath) f.sha256 = h;
      }
      if (relPath === 'evidence/v1/registration/config.json') {
        obj(obj(ver.provenance).config).sha256 = h;
        obj(obj(ver.provenance).config).bytes = newBytes.length;
      }
      if (relPath === 'evidence/v1/registration/requirements.json') {
        obj(reg.requirements).sha256 = h;
        obj(reg.requirements).bytes = newBytes.length;
      }
      if (relPath === 'evidence/v1/registration/path-adapter.json') {
        obj(reg.path_adapter).sha256 = h;
        obj(reg.path_adapter).bytes = newBytes.length;
      }
    };

    {
      const saved = readFileSync(join(dir, 'evidence/v1/registration/config.json'));
      const candidate = structuredClone(cleanProject);
      const runtimeCfg = JSON.parse(saved.toString('utf8')) as JsonObject;
      runtimeCfg.key = 'tampered-key';
      rebindFile(candidate, 'evidence/v1/registration/config.json', Buffer.from(`${JSON.stringify(runtimeCfg, null, 2)}\n`));
      expect(rigRegistrationFindings(dir, candidate).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
      writeFileSync(join(dir, 'evidence/v1/registration/config.json'), saved);
    }
    {
      const saved = readFileSync(join(dir, 'evidence/v1/registration/requirements.json'));
      const candidate = structuredClone(cleanProject);
      const runtimeReq = JSON.parse(saved.toString('utf8')) as JsonObject;
      runtimeReq.fps = 99;
      rebindFile(candidate, 'evidence/v1/registration/requirements.json', Buffer.from(`${JSON.stringify(runtimeReq, null, 2)}\n`));
      expect(rigRegistrationFindings(dir, candidate).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
      writeFileSync(join(dir, 'evidence/v1/registration/requirements.json'), saved);
    }
    {
      const targetRel = 'evidence/v1/registration/inputs/setup_painting/backdrop/path';
      const saved = readFileSync(join(dir, targetRel));
      const candidate = structuredClone(cleanProject);
      rebindFile(candidate, targetRel, Buffer.from('tampered backdrop bytes'));
      expect(rigRegistrationFindings(dir, candidate).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
      writeFileSync(join(dir, targetRel), saved);
    }
    {
      const saved = readFileSync(join(dir, 'evidence/v1/registration/path-adapter.json'));
      const candidate = structuredClone(cleanProject);
      const rowsOnlyReq = (JSON.parse(saved.toString('utf8')) as JsonObject[]).filter(r => r.doc === 'requirements');
      rebindFile(candidate, 'evidence/v1/registration/path-adapter.json', Buffer.from(`${JSON.stringify(rowsOnlyReq, null, 2)}\n`));
      expect(rigRegistrationFindings(dir, candidate).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
      writeFileSync(join(dir, 'evidence/v1/registration/path-adapter.json'), saved);
    }
    expect(rigRegistrationFindings(dir, cleanProject)).toEqual([]);
  });
});
