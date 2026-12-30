import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { declaredPartsFiles, readPartsManifest } from '@rig-c/parts/src/parts.ts';
import { EXAMPLE_SOURCE_DATE_EPOCH } from '../scripts/example-time.ts';
import type { Finding } from '../src/check.ts';
import { currentRigRun, outputSetHash, sha256, treeFiles } from '../src/current.ts';
import { jobHash, publicationVersionHash } from '../src/job-outbox.ts';
import type { NextReport } from '../src/next.ts';
import { partsReplacementApi } from '../src/record-replacement.ts';
import { reviewedPartsAct } from '../src/review-act.ts';
import { type JsonObject } from '../src/templates.ts';
import { treeDigest } from './helpers.ts';
import { AT, PUBLISHED_AT, CODE, REPUBLISHED, BUILD_RUN, RIG_MANIFEST, PARTS_STAGE, RIG_STAGE, ASSEMBLE_CONFIG, read, write, invokeAt, invoke, membership, recordParts, setPreRenderStage, combinedBuildInputs, seedSplitReview, recordRigAt, expectMembershipRefusal, signPartsAt, prepareWords } from './rig-parts-membership-fixture.ts';

test('next withholds recording the mismatched staging rig and leaves the independent physics repair runnable', () => {
  const { dir, project } = seedSplitReview('pixels');
  setPreRenderStage(project, 'rigging');
  delete (project.current as JsonObject).rig;
  const constraints = ((project.plan as JsonObject).steps as JsonObject[]).find(step => step.id === 'constraints')!;
  // A compact constraints row without a recorded rig still needs the physics choice.
  delete constraints.physics_required;
  write(dir, 'project.json', project);
  cpSync(join(dir, 'outputs/rig'), join(dir, RIG_STAGE), { recursive: true });

  const next = invoke<NextReport>(dir, 'next');
  expect(next.moves.slice(0, 2).map(move => move.field)).toEqual(['current.parts', 'signoffs.parts-review.parts_publication']);
  expectMembershipRefusal(recordRigAt(dir, AT));
  expect(next.moves.some(move => move.command?.startsWith('rig-create record rig '))).toBe(false);
  expect(next.awaits).not.toContain('current.rig');
  expect(next.moves.filter(move => move.field === 'plan.steps[constraints].physics_required').map(move => move.command))
    .toEqual([
      expect.stringMatching(/^rig-create plan revise constraints .+ --physics-required$/),
      expect.stringMatching(/^rig-create plan revise constraints .+ --no-physics-required$/),
    ]);
});

test.each(['comment', 'served'] as const)('record parts keeps the %s display and record rig refuses a part renamed without pixel changes', evidence => {
  const { dir, project, publicationId, result, acknowledge, displayParts } = seedSplitReview('unchanged');
  setPreRenderStage(project, 'rigging');
  if (evidence === 'served') {
    delete project.comments;
    delete project.review_acts;
  }
  write(dir, 'project.json', project);
  const projectPath = join(dir, 'project.json');
  const partsRoot = 'outputs/parts/rig';
  const manifestPath = `${partsRoot}/parts.json`;
  const oldName = 'lantern';
  const newName = 'renamed_lantern';
  const oldImage = `parts/${oldName}.png`;
  const newImage = `parts/${newName}.png`;
  const imageBytes = readFileSync(join(dir, partsRoot, oldImage));
  const partNames = readPartsManifest(join(dir, manifestPath)).parts.map(part => part.name);
  const display = reviewedPartsAct(project, manifestPath);
  if (evidence === 'comment') {
    expect(display).toMatchObject({ publicationId, authority: { actor: 'human' }, source: { parts: {
      manifest: { path: manifestPath, sha256: sha256(readFileSync(join(dir, manifestPath))) },
      images: expect.arrayContaining([{ role: 'part', path: oldImage, sha256: sha256(imageBytes) }]),
    } } });
  } else {
    expect(display).toBeUndefined();
  }
  acknowledge(publicationId, 1, publicationVersionHash(readFileSync(projectPath), result), evidence === 'served' ? 'published' : undefined);
  const acknowledgmentRoot = join(dir, '.rig-create-review/acknowledged-publications');
  const acknowledgments = treeDigest(acknowledgmentRoot);

  const config = read(dir, ASSEMBLE_CONFIG);
  const plan = (config.assemble as JsonObject).plan as string[][];
  plan.find(row => row[0] === oldName)![0] = newName;
  const renamedConfig = 'specs/rig/assemble-rename.json';
  write(dir, renamedConfig, config);
  const modules = join(import.meta.dir, '../node_modules');
  const produce = (...args: string[]): void => {
    const run = Bun.spawnSync([process.execPath, join(modules, '@rig-c/parts/bin/rig-parts.cjs'), ...args], {
      cwd: dir, stdout: 'pipe', stderr: 'pipe',
      env: { ...process.env, PATH: `${join(modules, '.bin')}${delimiter}${process.env.PATH ?? ''}`, SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
    });
    expect(run.exitCode, run.stderr.toString() + run.stdout.toString()).toBe(0);
  };
  produce('assemble', '--source', 'inputs/painting.png', '--full', 'derived/layers', '--config', renamedConfig, '--out', PARTS_STAGE);
  produce('check-parts', '--parts', `${PARTS_STAGE}/rig`, '--out', `${PARTS_STAGE}/check`);
  recordParts(dir, renamedConfig);

  const recorded = read(dir, 'project.json');
  expect(recorded.review_acts).toEqual(project.review_acts);
  expect(recorded.comments).toEqual(project.comments);
  expect(recorded.signoffs).toEqual(project.signoffs);
  expect(reviewedPartsAct(recorded, manifestPath)).toEqual(display);
  expect(treeDigest(acknowledgmentRoot)).toEqual(acknowledgments);
  const renamed = readPartsManifest(join(dir, manifestPath));
  expect(renamed.parts.map(part => part.name)).toEqual(partNames.map(name => name === oldName ? newName : name));
  expect(readFileSync(join(dir, partsRoot, newImage))).toEqual(imageBytes);
  const beforeRig = invoke<{ warnings: Finding[] }>(dir, 'interview', '--check');
  expect(membership(beforeRig)).toEqual([]);

  // Model a green split producer candidate with the actual recorded Parts digest.
  cpSync(join(dir, 'outputs/rig'), join(dir, RIG_STAGE), { recursive: true });
  const digest = partsReplacementApi().replacementTreeDigest(join(dir, partsRoot));
  for (const path of [`${RIG_STAGE}/run.json`, `${RIG_STAGE}/check/check-run.json`]) {
    const receipt = read(dir, path);
    (receipt.parts_input as JsonObject).sha256 = digest;
    write(dir, path, receipt);
  }
  const before = readFileSync(projectPath);
  const outputs = treeDigest(join(dir, 'outputs'));
  const refused = recordRigAt(dir, AT);
  expectMembershipRefusal(refused);
  expect(refused.stderr.toString()).toContain(evidence === 'comment'
    ? `the owner saw Parts manifest ${display?.source.parts?.manifest.sha256}`
    : `the retained Parts publication ${publicationId} binds Parts manifest ${displayParts.manifest.sha256}`);
  const changes = `Added (1): ["${newName}"]. Removed (1): ["${oldName}"]. Changed pixels (0): [].`;
  const verb = evidence === 'comment' ? 'Reviewed' : 'Published';
  expect(refused.stderr.toString()).toContain(`${verb} ${partNames.length} parts; the rig consumed ${partNames.length}. ${changes}`);
  expect(readFileSync(projectPath)).toEqual(before);
  expect(treeDigest(join(dir, 'outputs'))).toEqual(outputs);
  if (evidence === 'served') {
    const olderReceipt = join(acknowledgmentRoot, jobHash(JSON.stringify(['synthetic-parts-review', publicationId])) + '.json');
    const olderBytes = readFileSync(olderReceipt);
    const renamedPublicationId = 'renamed-parts-display';
    acknowledge(renamedPublicationId, 2, publicationVersionHash(before, result), 'published', {
      at: AT,
      inventory: {
        ...displayParts,
        manifest: { path: manifestPath, sha256: sha256(readFileSync(join(dir, manifestPath))) },
        images: declaredPartsFiles(renamed).map(image => ({
          ...image, sha256: sha256(readFileSync(join(dir, partsRoot, image.path))),
        })),
      },
    });
    expectMembershipRefusal(recordRigAt(dir, AT));
    expect(readFileSync(projectPath)).toEqual(before);
    expect(treeDigest(join(dir, 'outputs'))).toEqual(outputs);
    prepareWords(dir);
    const signed = signPartsAt(dir, AT, renamedPublicationId);
    expect(signed.exitCode, signed.stderr.toString()).toBe(0);
    const cleared = recordRigAt(dir, AT);
    expect(cleared.exitCode, cleared.stderr.toString()).toBe(0);
    const next = invoke<NextReport>(dir, 'next');
    expect(membership(next)).toEqual([]);
    expect(next.warnings).toContainEqual(expect.objectContaining({
      code: REPUBLISHED, message: expect.stringContaining(changes),
    }));
    expect(readFileSync(olderReceipt)).toEqual(olderBytes);
  }
});

test('a combined rig cannot use an approval of different leaves under the same Parts manifest', () => {
  const { dir, project, publicationId, result, acknowledge, changedName } = seedSplitReview('pixels');
  setPreRenderStage(project, 'rigging');
  const root = 'outputs/rig';
  const partsRoot = 'outputs/parts/rig';
  const paths = declaredPartsFiles(readPartsManifest(join(dir, partsRoot, 'parts.json')))
    .filter(row => row.role === 'part' || row.role === 'alternate').map(row => row.path);
  cpSync(join(dir, partsRoot, 'parts'), join(dir, root, 'parts'), { recursive: true });
  cpSync(join(dir, partsRoot, 'parts.json'), join(dir, RIG_MANIFEST));
  mkdirSync(join(dir, root, 'rig'));
  cpSync(join(dir, root, 'rig.json'), join(dir, root, 'rig/rig.json'));
  const changedPath = `parts/${changedName}.png`;
  const recordedImage = sha256(readFileSync(join(dir, partsRoot, changedPath)));
  const differentImage = paths.find(path => sha256(readFileSync(join(dir, partsRoot, path))) !== recordedImage)!;
  cpSync(join(dir, partsRoot, differentImage), join(dir, root, changedPath));
  const { parts_input: _partsInput, outputs: _outputs, ...split } = read(dir, `${root}/run.json`);
  rmSync(join(dir, root, 'run.json'));
  const { bindings, ...inputReceipt } = combinedBuildInputs(dir);
  const run = write(dir, BUILD_RUN, { ...split, spec: 'rig-run/3', command: 'build', ...inputReceipt,
    outputs: ['parts.json', 'rig/rig.json', ...paths].sort().map(path => ({ path, sha256: sha256(readFileSync(join(dir, root, path))) })),
    argv: ['build', '--config', '../../specs/rig/config.json', '--source', '../../inputs/painting.png', '--out', '.'],
  });
  const rig = (project.current as Record<string, JsonObject>).rig!;
  const files = treeFiles(dir, root);
  rig.files = files;
  rig.files_sha256 = outputSetHash(files);
  rig.run = { path: BUILD_RUN, sha256: run };
  rig.built_from = [...bindings, ...(rig.built_from as JsonObject[]).filter(row => row.path !== 'outputs/parts')];
  rig.rebuild = { recorded: false, note: 'Synthetic combined receipt.' };
  write(dir, 'project.json', project);
  expect(currentRigRun(dir, project)?.record.spec).toBe('rig-run/3');

  acknowledge(publicationId, 1, sha256('older parts output version'));
  acknowledge('part-display-2', 2, publicationVersionHash(readFileSync(join(dir, 'project.json')), result), 'published');
  prepareWords(dir);
  const signed = signPartsAt(dir, PUBLISHED_AT, 'part-display-2');
  expect(signed.exitCode, signed.stderr.toString()).toBe(0);
  const next = invoke<NextReport>(dir, 'next');
  const mismatch = [...next.refusals, ...(next.warnings ?? [])].find(finding => finding.code === CODE);
  expect(mismatch?.message).toContain(`Changed pixels (1): ${JSON.stringify([changedName])}.`);
  expect(next.warnings?.map(finding => finding.code) ?? []).not.toContain(REPUBLISHED);
  expect(next.moves[0]).toMatchObject({ field: 'current.parts', command: null, act: expect.stringContaining('image hashes match') });
  const before = readFileSync(join(dir, 'project.json'));
  expectMembershipRefusal(invokeAt(dir, AT, 'advance', 'motion'));
  expect(readFileSync(join(dir, 'project.json'))).toEqual(before);
});
