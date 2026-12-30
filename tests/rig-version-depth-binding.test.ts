import { describe, expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEPTH_MAP_BINDING_SINCE, depthPlanMoves, rigRegistrationFindings } from '../src/rig-version.ts';
import { testClock } from './clock.ts';
import type { JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { jobHash } from '../src/job-outbox.ts';
import { registerCleanup, seedRig, approveFrozenParts, depthSetup, boundDepthSetup } from './helpers/rig-version.ts';

registerCleanup();

describe('#514 producer depth bindings in frozen registration reader', () => {
  test('#559 retained registration binds raw Parts receipt bytes, sha256 and spec independently of source files', () => {
    const { dir, args, load } = boundDepthSetup();
    const bytes = readFileSync(join(dir, 'source/rectangle.json.binding.json'));
    seedRig(args);
    const version = obj(arr(load().versions)[0]), registration = obj(version.registration);
    const binding = obj(arr(obj(registration.depth).map_bindings)[0]);
    expect(binding).toMatchObject({ part: 'rectangle', spec: 'rig-parts-depth-map-binding/1', sha256: jobHash(bytes) });
    expect(arr(registration.files)).toContainEqual({ path: binding.path, sha256: binding.sha256 });
    expect(readFileSync(join(dir, String(binding.path)))).toEqual(bytes);
    rmSync(join(dir, 'source'), { recursive: true });
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
  });

  test('#559 receipt absence warns for older registrations and refuses on the landing boundary, regardless of build date', () => {
    const { dir, args, load } = depthSetup();
    seedRig(args);
    const project = load(), version = obj(arr(project.versions)[0]), registration = obj(version.registration);
    expect(Date.parse(String(version.at))).toBeLessThan(Date.parse(DEPTH_MAP_BINDING_SINCE));
    for (const [at, count] of [['2026-11-18T23:59:59Z', 0], [DEPTH_MAP_BINDING_SINCE, 1]] as const) {
      registration.at = at;
      const warnings: import('../src/check.ts').Finding[] = [];
      const findings = rigRegistrationFindings(dir, project, warnings);
      expect(findings.filter(f => f.code === 'RIG_DEPTH_MAP_BINDING_MISSING')).toHaveLength(count);
      expect(warnings.filter(f => f.code === 'RIG_DEPTH_MAP_BINDING_MISSING')).toHaveLength(1 - count);
    }
  });

  test('#559 current bound registration passes and retained tampering refuses in every era', () => {
    const { dir, args, load } = boundDepthSetup();
    approveFrozenParts(dir, load(), args);
    testClock.set(new Date(DEPTH_MAP_BINDING_SINCE));
    seedRig(args);
    expect(rigRegistrationFindings(dir, load())).toEqual([]);
    const project = load(), version = obj(arr(project.versions)[0]), registration = obj(version.registration);
    expect(version.accepted_parts).toBeUndefined();
    const binding = obj(arr(obj(registration.depth).map_bindings)[0]);
    writeFileSync(join(dir, String(binding.path)), '{}\n');
    registration.at = '2026-11-18T23:59:59Z';
    expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RIG_REGISTRATION_FILE_INVALID');
  });

  test.each(['spec', 'part', 'mapSha256', 'inputSha256', 'extra', 'json', 'duplicate'] as const)('#559 reader refuses rehashed %s map-binding receipt tampering', kind => {
    const { dir, args, load } = boundDepthSetup();
    approveFrozenParts(dir, load(), args);
    testClock.set(new Date(DEPTH_MAP_BINDING_SINCE));
    expect(seedRig(args).exit).toBe(0);
    const project = load();
    const registration = obj(obj(arr(project.versions)[0]).registration);
    const bindings = arr(obj(registration.depth).map_bindings);
    const binding = obj(bindings[0]);
    const relPath = String(binding.path);
    const rebind = (bytes: Buffer) => {
      writeFileSync(join(dir, relPath), bytes);
      binding.sha256 = jobHash(bytes);
      binding.bytes = bytes.length;
      for (const file of arr(registration.files).map(obj)) {
        if (file.path === relPath) file.sha256 = binding.sha256;
      }
    };
    if (kind === 'json') {
      rebind(Buffer.from('{\n'));
    } else if (kind === 'duplicate') {
      bindings.push(structuredClone(binding));
    } else {
      const receipt = JSON.parse(readFileSync(join(dir, relPath), 'utf8')) as JsonObject;
      receipt[kind] = kind.endsWith('Sha256') ? 'e'.repeat(64) : 'wrong';
      if (kind === 'spec') binding.spec = 'wrong';
      rebind(Buffer.from(`${JSON.stringify(receipt)}\n`));
    }
    expect(rigRegistrationFindings(dir, project).map(f => f.code)).toContain('RIG_DEPTH_BINDING_INVALID');
  });

  test('#559 depth moves prescribe inference, bind, apply, registration and unchanged-input receipt reuse', () => {
    const project: JsonObject = { interview: { waypoints: [{ id: 'turn', guide: { delegated: false, value: { mode: 'depth' }, by: 'user', at: DEPTH_MAP_BINDING_SINCE, verbatim: 'Head turn.' } }] } };
    const moves = depthPlanMoves(project).map(move => move.act).join('\n');
    expect(moves.indexOf('depth-bind')).toBeLessThan(moves.indexOf('depth-apply'));
    expect(moves).toContain('inputSha256 is unchanged');
    expect(moves).toContain('never bind an old map');
    expect(moves).toContain('<map.binding.json>');
    expect(moves).toContain('rig-create record rig');
  });
});
