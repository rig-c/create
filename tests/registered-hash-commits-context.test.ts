import { expect, test } from 'bun:test';
import { cpSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EXAMPLE_ANCHOR } from '../scripts/example-time.ts';
import { OPTIONS_SPEC, optionContext, sha256 } from '../src/choices.ts';
import { GITIGNORE } from '../src/init.ts';
import { type JsonObject } from '../src/templates.ts';
import { arr, obj } from './fixtures.ts';
import { gitEnv, tempDir } from './helpers.ts';
import { newRaster, encodePngBytes, MATTE_GRAPH_ID, MATTE_MODEL, MATTE_NODE, matteGraph, matteGraphHash, matteParams, publishMatte, PROJECT, OPERATOR, type Repo, success, git, cli, bytes, json, put, putJson, head, committedPaths, commitFault, interruptedCommit } from './registered-hash-commits-fixture.ts';

test('#1180 interview-options commits unsigned current-parts context.structure and derived add commits trackable matte raw_output (+ baseline)', () => {
  const dir = join(tempDir(), 'unsigned-parts');
  cpSync(join(import.meta.dir, '../templates/example-current'), dir, { recursive: true });
  const repo: Repo = { dir, env: gitEnv({ name: 'Hash Census', email: 'census@example.test' }) };
  const project = json(repo, PROJECT);
  project.stage = 'rigging-interview';
  // Drop parts-review and later signoffs so rigging-interview uses unsigned current-parts structure snapshot.
  project.signoffs = arr(project.signoffs).filter(s => ['interview', 'plan-approved'].includes(String(obj(s).stage)));
  project.advances = arr(project.advances).slice(0, 4);
  delete obj(project.current).rig;
  delete obj(project.current).motion;
  delete obj(project.current).direction;
  for (const item of arr(obj(obj(project.interview).post).items).map(obj)) item.guide = null;
  for (const wp of arr(obj(project.interview).waypoints).map(obj)) {
    if (['turn', 'meshes'].includes(String(wp.id))) wp.guide = null;
  }
  obj(project.interview).step_plans = arr(obj(project.interview).step_plans).filter(p => obj(p).step === 'parts');
  obj(project.plan).steps = arr(obj(project.plan).steps).filter(s => ['seethrough', 'assemble'].includes(String(obj(s).id)));
  put(repo, '.gitignore', GITIGNORE);
  putJson(repo, PROJECT, project);

  const structureRel = readdirSync(join(dir, 'evidence/structure/current-parts'))
    .map(name => `evidence/structure/current-parts/${name}`)[0]!;
  const structureSaved = bytes(repo, structureRel);

  git(repo, 'init', '-q');
  git(repo, 'config', '--local', 'user.name', 'Hash Census');
  git(repo, 'config', '--local', 'user.email', 'census@example.test');
  git(repo, 'add', '--', '.');
  git(repo, 'rm', '-f', '--cached', '--', structureRel);
  git(repo, 'commit', '-qm', 'Seed unsigned rigging-interview project');
  put(repo, structureRel, structureSaved);

  let t = EXAMPLE_ANCHOR + 10 * 60_000;
  const turnSetPath = 'evidence/interview/turn-001.json';
  const turnSet: JsonObject = {
    schema: OPTIONS_SPEC,
    id: 'turn-unsigned-001',
    question: 'turn',
    stage: 'rigging-interview',
    drafted_by: 'agent',
    drafted_at: new Date(t).toISOString(),
    context: optionContext(json(repo, PROJECT), 'rigging-interview', t, repo.dir),
    assembly: { rule: 'single' },
    asks: [{
      id: 'view',
      prompt: 'Choose view mode.',
      options: [
        { id: 'fixed', kind: 'value', label: 'Fixed', effect: 'Keep painted view.', fragment: { mode: 'fixed' }, recommended: true, reason: 'Simple.' },
        { id: 'depth', kind: 'value', label: 'Depth', effect: 'Turn with depth.', fragment: { mode: '2.5d', groups: ['head'] }, recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Other.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Auto', effect: 'Delegate.', recommended: false },
      ],
    }],
  };
  putJson(repo, turnSetPath, turnSet);

  // Faulted commit rolls back project.json; interrupted commit then baseline recovers project.json + option file + unsigned structure snapshot.
  const seedHead = head(repo);
  const seedProjectBytes = bytes(repo, PROJECT);
  const faulted = cli(commitFault(repo, 'interview-options'), (t += 1000), 'interview-options', 'turn', repo.dir, '--file', turnSetPath);
  expect(faulted.code).toBe(1);
  expect(faulted.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(bytes(repo, PROJECT)).toEqual(seedProjectBytes);
  expect(head(repo)).toBe(seedHead);

  interruptedCommit(repo, 'interview-options', (t += 1000), 'interview-options', 'turn', repo.dir, '--file', turnSetPath);
  success(cli(repo, (t += 1000), 'history', 'baseline', repo.dir, '--by', OPERATOR));
  expect(committedPaths(repo)).toEqual([PROJECT, structureRel, turnSetPath].sort());

  // Direct commit on redraft when structure snapshot is untracked also commits structureRel.
  git(repo, 'reset', '--hard', seedHead);
  put(repo, structureRel, structureSaved);
  putJson(repo, turnSetPath, turnSet);
  success(cli(repo, (t += 1000), 'interview-options', 'turn', repo.dir, '--file', turnSetPath));
  expect(committedPaths(repo)).toEqual([PROJECT, structureRel, turnSetPath].sort());

  // 3c: derived add with trackable matte receipt commits source (if changed), output mask, receipt, AND raw_output (model-mask.png).
  const paintingBytes = bytes(repo, 'inputs/painting.png');
  const modelMask = newRaster(128, 128);
  for (let i = 0; i < modelMask.data.length; i += 4) {
    const shade = i < modelMask.data.length / 2 ? 0 : 200;
    modelMask.data[i] = shade;
    modelMask.data[i + 1] = shade;
    modelMask.data[i + 2] = shade;
    modelMask.data[i + 3] = 255;
  }
  const matteDir = join(dir, 'evidence/figure-mask');
  const graph = matteGraph('painting.png', 'synthetic');
  publishMatte(matteDir, join(dir, 'inputs/painting.png'), paintingBytes, encodePngBytes(modelMask), {
    model: { node: MATTE_NODE, name: MATTE_MODEL, checkpoint_sha256: 'a'.repeat(64), checkpoint_sha256_from: 'declared' },
    params: matteParams(64, 10),
    graph: { id: MATTE_GRAPH_ID, api: graph, sha256: matteGraphHash(graph) },
    gpu: 'synthetic',
    input_transform: null,
    input_sha256: sha256(paintingBytes),
  });
  const matteOut = 'evidence/figure-mask/mask.png';
  const matteRaw = 'evidence/figure-mask/model-mask.png';
  const matteReceipt = 'evidence/figure-mask/receipt.json';
  const beforeMatte = head(repo);
  const beforeMatteBytes = bytes(repo, PROJECT);
  const matteFault = cli(
    commitFault(repo, 'derived add'), (t += 1000),
    'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', matteOut, '--receipt', matteReceipt,
  );
  expect(matteFault.code).toBe(1);
  expect(matteFault.stderr).toMatch(/PROJECT_COMMIT_FAILED:.*synthetic scoped commit failure/);
  expect(bytes(repo, PROJECT)).toEqual(beforeMatteBytes);
  expect(head(repo)).toBe(beforeMatte);

  interruptedCommit(
    repo, 'derived add', (t += 1000),
    'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', matteOut, '--receipt', matteReceipt,
  );
  success(cli(repo, (t += 1000), 'history', 'baseline', repo.dir, '--by', OPERATOR));
  expect(committedPaths(repo)).toEqual([PROJECT, matteOut, matteRaw, matteReceipt].sort());

  // Direct commit of trackable matte receipt also commits model-mask.png.
  git(repo, 'reset', '--hard', beforeMatte);
  publishMatte(matteDir, join(dir, 'inputs/painting.png'), paintingBytes, encodePngBytes(modelMask), {
    model: { node: MATTE_NODE, name: MATTE_MODEL, checkpoint_sha256: 'a'.repeat(64), checkpoint_sha256_from: 'declared' },
    params: matteParams(64, 10),
    graph: { id: MATTE_GRAPH_ID, api: graph, sha256: matteGraphHash(graph) },
    gpu: 'synthetic',
    input_transform: null,
    input_sha256: sha256(paintingBytes),
  });
  success(cli(repo, (t += 1000), 'derived', 'add', repo.dir, '--source', 'inputs/painting.png', '--file', matteOut, '--receipt', matteReceipt));
  expect(committedPaths(repo)).toEqual([PROJECT, matteOut, matteRaw, matteReceipt].sort());
}, 30_000);
