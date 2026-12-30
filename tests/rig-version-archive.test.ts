import { describe, expect, test } from 'bun:test';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rigRegistrationFindings } from '../src/rig-version.ts';
import { checkProject as checkRecordProject } from '../src/check.ts';
import { checkProject, testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { readRecordPublished } from '../src/job-publication.ts';
import { seedRetainedReviewPackage } from './numbered-seed.ts';
import { registerCleanup, put, seedRig, setup } from './helpers/rig-version.ts';

registerCleanup();

describe('frozen rig registration reader', () => {
  test('validates registration.skipped receipt shape, remains valid after historical archival, and roundtrips through record publication retained root', () => {
    const { dir, args, load } = setup();
    const painting = Buffer.from('Synthetic immutable painting input');
    put(dir, 'inputs/painting.png', painting.toString('utf8'));
    const initial = load();
    initial.inputs = [{ ...(initial.inputs as JsonObject[])[0], path: 'inputs/painting.png', sha256: jobHash(painting), bytes: painting.length }];
    put(dir, 'project.json', initial);
    mkdirSync(join(dir, 'outputs/v1'), { recursive: true });
    seedRig(['2', ...args.slice(1)]);

    const root = realpathSync(dir);
    const record = { path: 'project.json' as const, sha256: jobHash(readFileSync(join(root, 'project.json'))) };
    const inventory = readRecordPublished({ root, record, result: { kind: 'plan' }, phase: 'inventory' }, testClock.now());
    const retainedRoot = join(realpathSync(dirname(dir)), 'retained');
    mkdirSync(retainedRoot);
    for (const file of inventory.files) {
      mkdirSync(dirname(join(retainedRoot, file.path)), { recursive: true });
      cpSync(join(root, file.path), join(retainedRoot, file.path));
    }
    expect(existsSync(join(root, 'outputs/v1'))).toBe(true);
    expect(existsSync(join(retainedRoot, 'outputs/v1'))).toBe(false);
    expect(checkProject(root).refusals).toEqual([]);
    expect(checkRecordProject(retainedRoot, undefined, { now: testClock.now(), readOnly: true, recordPublication: true }).refusals).toEqual([]);
    expect(readRecordPublished({
      root: retainedRoot, record, result: { kind: 'plan' }, phase: 'retained', parts: inventory.parts,
    }, testClock.now())).toEqual(inventory);

    rmSync(join(dir, 'outputs/v1'), { recursive: true });
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
    expect(checkProject(dir).refusals).toEqual([]);

    for (const badSkipped of [
      undefined,
      [],
      [{ n: 2, destinations: ['outputs/v2'] }],
      [{ n: 1, destinations: [] }],
      [{ n: 1, destinations: ['outputs/v99'] }],
      [{ n: 1, destinations: ['derived/review/v1', 'outputs/v1'] }],
      [{ n: 1, destinations: ['outputs/v1', 'outputs/v1'] }],
      [{ n: 1, destinations: ['outputs/v1'], extra: true }],
    ]) {
      const candidate = load();
      const reg = obj((candidate.versions as JsonObject[])[0]!.registration);
      if (badSkipped === undefined) delete reg.skipped;
      else reg.skipped = badSkipped as unknown as JsonObject[];
      expect(rigRegistrationFindings(dir, candidate).map(f => f.code)).toContain('RIG_REGISTRATION_INVALID');
      expect(checkProject(dir, candidate).refusals.map(f => f.code)).toContain('RIG_REGISTRATION_INVALID');
    }

    const { dir: dirNoSkip, args: argsNoSkip, load: loadNoSkip } = setup();
    seedRig(argsNoSkip);
    const unexpectedSkipped = loadNoSkip();
    obj((unexpectedSkipped.versions as JsonObject[])[0]!.registration).skipped = [{ n: 1, destinations: ['outputs/v1'] }];
    expect(rigRegistrationFindings(dirNoSkip, unexpectedSkipped).map(f => f.code)).toContain('RIG_REGISTRATION_INVALID');
  });

  test('checks a reconstructed pre-#394 frozen-rig/1 layout and roundtrips record publication while refusing unlisted mutations', () => {
    const { dir, args, load } = setup();
    const paintingBytes = Buffer.from('Synthetic immutable painting input');
    writeFileSync(join(dir, 'inputs/painting.png'), paintingBytes);
    const initial = load();
    initial.inputs = [{ ...(initial.inputs as JsonObject[])[0]!, path: 'inputs/painting.png', sha256: jobHash(paintingBytes), bytes: paintingBytes.length }];
    put(dir, 'project.json', initial);

    mkdirSync(join(dir, 'source/donor'), { recursive: true });
    mkdirSync(join(dir, 'empty-donor'), { recursive: true });
    put(dir, 'source/donor/layers.json', { layers: [] });
    put(dir, 'source/donor/source.png', 'synthetic source input');
    put(dir, 'source/donor/extra.png', 'synthetic extra input');
    const maskBytes = readFileSync(join(dir, 'source/rig/images/rectangle.png'));
    const maskHash = jobHash(maskBytes);
    writeFileSync(join(dir, 'mask.png'), maskBytes);
    writeFileSync(join(dir, 'backdrop-old.png'), maskBytes);

    const legacyConfigSource: JsonObject = {
      key: 'synthetic',
      requirements: '/runtime/requirements.json',
      assemble: {
        take: [
          { run: 'full', tags: ['piece'], run_dir: 'donor', st_input: 'donor/source.png', reference: { painting: 'donor/extra.png' } },
          { run: 'head', tags: ['piece'], run_dir: '../empty-donor' },
        ],
        editor_receipts: { receipts: [{ file: 'donor/source.png' }] },
      },
    };
    const legacyRequirements: JsonObject = {
      spec: 'spine-parts-requirements/1',
      fps: 4,
      requirements: [],
      setup_painting: {
        required: true,
        figure_mask: { path: '../mask.png', sha256: maskHash },
        backdrop: { path: '../backdrop-old.png', sha256: maskHash },
      },
    };
    const legacyAdapter = [
      { at: '.requirements', before: join(dir, 'source/requirements.json'), after: '/runtime/requirements.json', note: 'legacy extra key allowed' },
      { at: '.unused_abs', before: '/abs/unused-before.json', after: '/abs/unused-after.json', extra: true },
    ];
    put(dir, 'source/config.json', legacyConfigSource);
    put(dir, 'source/requirements.json', legacyRequirements);
    put(dir, 'source/adapter.json', legacyAdapter);
    put(dir, 'source/citations.json', { assemble: [{ entry: 'plan[lantern]', guide: 'assemble', quote: 'The lantern is its own part.', asks: ['emphasis'] }] });

    seedRig([...args, '--citations', 'source/citations.json']);

    const pre394PortableConfig: JsonObject = {
      key: 'synthetic',
      requirements: 'inputs/requirements',
      assemble: {
        take: [
          { run: 'full', tags: ['piece'], run_dir: 'inputs/assemble/take/0/run_dir', st_input: 'inputs/assemble/take/0/st_input', reference: { painting: 'donor/extra.png' } },
          { run: 'head', tags: ['piece'], run_dir: 'inputs/assemble/take/1/run_dir' },
        ],
        editor_receipts: { receipts: [{ file: 'inputs/assemble/editor_receipts/receipts/0/file' }] },
      },
    };
    writeFileSync(join(dir, 'evidence/v1/registration/config.json'), `${JSON.stringify(pre394PortableConfig, null, 2)}\n`);
    writeFileSync(join(dir, 'evidence/v1/registration/inputs/requirements'), `${JSON.stringify(legacyRequirements, null, 2)}\n`);
    writeFileSync(join(dir, 'evidence/v1/registration/mask.png'), maskBytes);
    writeFileSync(join(dir, 'evidence/v1/registration/path-adapter.json'), `${JSON.stringify(legacyAdapter, null, 2)}\n`);
    rmSync(join(dir, 'evidence/v1/registration/requirements-source.json'), { force: true });
    rmSync(join(dir, 'evidence/v1/registration/inputs/assemble/take/0/reference'), { recursive: true, force: true });
    rmSync(join(dir, 'evidence/v1/registration/inputs/setup_painting'), { recursive: true, force: true });

    const rebuildRetainedList = (rootRel: string): JsonObject[] => {
      const out: JsonObject[] = [];
      const scan = (r: string): void => {
        for (const name of readdirSync(join(dir, r)).sort()) {
          const p = `${r}/${name}`;
          if (lstatSync(join(dir, p)).isDirectory()) scan(p);
          else out.push({ path: p, sha256: jobHash(readFileSync(join(dir, p))) });
        }
      };
      scan(rootRel);
      return out;
    };

    const project = load();
    const v1 = (project.versions as JsonObject[])[0]!;
    const reg = obj(v1.registration);
    delete obj(reg.path_adapter).format;
    delete reg.requirements_source;
    delete reg.requirements;
    const cfgBytes = readFileSync(join(dir, 'evidence/v1/registration/config.json'));
    const adapterBytes = readFileSync(join(dir, 'evidence/v1/registration/path-adapter.json'));
    obj(v1.provenance).config = { path: 'evidence/v1/registration/config.json', sha256: jobHash(cfgBytes), bytes: cfgBytes.length };
    reg.path_adapter = { path: 'evidence/v1/registration/path-adapter.json', sha256: jobHash(adapterBytes), bytes: adapterBytes.length };
    reg.files = rebuildRetainedList('evidence/v1/registration');
    put(dir, 'project.json', project);

    rmSync(join(dir, 'derived/review/v1'), { recursive: true, force: true });
    seedRetainedReviewPackage(['1', dir, '--config', 'evidence/v1/registration/config.json', '--from', 'outputs/v1/out']);

    const pre394Project = load();
    expect(rigRegistrationFindings(dir, pre394Project)).toEqual([]);
    expect(checkProject(dir).refusals).toEqual([]);

    const root = realpathSync(dir);
    const record = { path: 'project.json' as const, sha256: jobHash(readFileSync(join(root, 'project.json'))) };
    const inventory = readRecordPublished({ root, record, result: { kind: 'plan' }, phase: 'inventory' }, testClock.now());
    const retainedRoot = join(realpathSync(dirname(dir)), 'retained-pre394');
    mkdirSync(retainedRoot);
    for (const file of inventory.files) {
      mkdirSync(dirname(join(retainedRoot, file.path)), { recursive: true });
      cpSync(join(root, file.path), join(retainedRoot, file.path));
    }
    expect(checkProject(root).refusals).toEqual([]);
    expect(checkRecordProject(retainedRoot, undefined, { now: testClock.now(), readOnly: true, recordPublication: true }).refusals).toEqual([]);
    expect(readRecordPublished({
      root: retainedRoot, record, result: { kind: 'plan' }, phase: 'retained', parts: inventory.parts,
    }, testClock.now())).toEqual(inventory);

    for (const mutateRuntime of [
      (cfg: JsonObject) => { cfg.key = 'tampered'; },
      (cfg: JsonObject) => { ((obj(obj(cfg.assemble).editor_receipts).receipts as JsonObject[])[0]!).file = 'donor/source.png'; },
    ]) {
      const candidate = structuredClone(pre394Project);
      const tamperedCfg = structuredClone(pre394PortableConfig);
      mutateRuntime(tamperedCfg);
      const tamperedBytes = Buffer.from(`${JSON.stringify(tamperedCfg, null, 2)}\n`);
      writeFileSync(join(dir, 'evidence/v1/registration/config.json'), tamperedBytes);
      const h = jobHash(tamperedBytes);
      const cv = (candidate.versions as JsonObject[])[0]!;
      obj(obj(cv.provenance).config).sha256 = h;
      for (const f of obj(cv.registration).files as JsonObject[]) {
        if (f.path === 'evidence/v1/registration/config.json') f.sha256 = h;
      }
      expect(rigRegistrationFindings(dir, candidate).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
      writeFileSync(join(dir, 'evidence/v1/registration/config.json'), cfgBytes);
    }
  });
});
