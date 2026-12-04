/**
 * One-time registry replay for the frozen post-cutoff Create 3.0.0 fixtures.
 * The walk follows the v3.0.0 worked-example scaffold and calls the installed writers.
 * Usage: bun scripts/record-frozen-create-3.ts <fresh output directory>
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import type { Json, JsonObject } from '../src/templates.ts';

const versions = {
  '@rig-c/create': '3.0.0', '@rig-c/core': '3.12.0', '@rig-c/parts': '2.72.0', '@rig-c/review': '5.3.1',
};
const clock = '2026-12-04T20:00:00Z';
const readerClock = '2026-12-04T20:05:00Z';
const painting = 'inputs/painting.png';
const layers = 'derived/layers';
const assembleConfig = 'specs/rig/assemble.json';
const rigConfig = 'specs/rig/config.json';
const requirements = 'specs/rig/interview-requirements.json';
const partsRoot = 'outputs/parts/rig';
const partsCheck = 'evidence/parts-check.json';
const scenePath = 'specs/direction/compose-scene.json';
const seamBudget = { channel_delta: 8, pixels_above: 0, warmup_cap: 12 };
const seamFlags = ['--loop-seam-bar', '8,0', '--loop-seam-cap', '12'];
const compositionQuestion = 'post_composition';
const rigSteps = ['bones', 'meshes', 'constraints', 'motion'];
const partsSteps = ['seethrough', 'assemble'];
const relay = ['--by', 'owner', '--relayed-by', 'example-agent'];
const jsonBytes = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const quiet = (() => true) as typeof process.stdout.write;

function snapshot(source: string, target: string): void {
  const excluded = new Set(['.git', 'scratch']);
  cpSync(source, target, { recursive: true, filter: file => !excluded.has(relative(source, file)) });
}

function seal(dir: string): Record<string, string> {
  const visit = (folder: string): string[] => readdirSync(join(dir, folder), { withFileTypes: true }).flatMap(entry => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return visit(path);
    if (!entry.isFile()) throw new Error(`unexpected fixture entry: ${path}`);
    return [path];
  });
  return Object.fromEntries(visit('').sort().map(path => [path, sha256(readFileSync(join(dir, path)))]));
}

async function generate(output: string, scratch: string): Promise<void> {
  const lock = readFileSync(join(import.meta.dir, '../tests/fixtures/create-3.0.0/producer-lock.json'));
  writeFileSync(join(scratch, 'package-lock.json'), lock);
  const { name } = JSON.parse(lock.toString()) as { name: string };
  writeFileSync(join(scratch, 'package.json'), jsonBytes({ name, private: true, dependencies: versions }));
  const install = Bun.spawnSync(['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund',
    '--registry', 'https://registry.npmjs.org'], { cwd: scratch, stdout: 'inherit', stderr: 'inherit' });
  if (install.exitCode !== 0) throw new Error(`registry install exited ${install.exitCode}`);
  const modules = join(scratch, 'node_modules');
  const installed = join(modules, '@rig-c/create');
  const seed = join(installed, 'templates/example-current');
  const { main } = await import(join(installed, 'src/cli.ts')) as typeof import('../src/cli.ts');
  const { collectItems, isObject } = await import(join(installed, 'src/check.ts')) as typeof import('../src/check.ts');
  const { optionContext, OPTIONS_SPEC } = await import(join(installed, 'src/choices.ts')) as typeof import('../src/choices.ts');
  // The release's ingress function has an optional transport adapter.
  const { ingestReviewComment } = await import(join(installed, 'src/comment-act.ts')) as typeof import('../src/comment-act.ts');
  const load = createRequire(join(installed, 'package.json'));
  const { decodePng, encodePng } = load('@rig-c/core/plate') as {
    decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array };
    encodePng: (width: number, height: number, rgba: Uint8Array) => Uint8Array;
  };
  const { JOB_COMMENT_ONLY_ACT_SCHEMA } = await import(
    Bun.resolveSync('@rig-c/review/job-host', installed)
  ) as typeof import('@rig-c/review/job-host');
  const dir = join(scratch, 'example-current');
  let now = Date.parse(clock);
  const project = (): JsonObject => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as JsonObject;
  const put = (path: string, text: string) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  const copy = (source: string, target: string) => {
    const file = join(dir, target);
    mkdirSync(dirname(file), { recursive: true });
    cpSync(source, file, { recursive: true });
  };
  const write = (args: string[]): void => {
    now += 1000;
    const stdout = process.stdout.write;
    process.stdout.write = quiet;
    try {
      if (main(args, now) !== 0) throw new Error(`Create 3.0.0 writer failed: ${args.slice(0, 2).join(' ')}`);
    } finally {
      process.stdout.write = stdout;
    }
  };
  const advance = (stage: string, flags: string[] = []) => write(['advance', stage, dir, ...flags]);
  const propose = (step: string, text: string) =>
    write(['plan', 'propose', step, dir, '--file', put(`plans/${step}.md`, text), '--by', 'agent']);
  const decide = (question: string, value: Json, quote: string) =>
    write(['interview-decision', question, dir, '--by', 'agent', '--reasoning-file', put('scratch/reason.txt', 'Follow the proposed synthetic plan.\n'),
      '--value-file', put('scratch/value.json', jsonBytes(value)), '--plan-quote-file', put('scratch/quote.txt', quote)]);
  const plan = (step: string, guide: string, phase: string, order: number) =>
    write(['plan', 'add', step, dir, '--by', 'agent', '--phase', phase, '--order', String(order), '--does', `Prepare synthetic ${step}.`,
      '--produces', `Synthetic ${step} evidence.`, '--rests-on', guide, '--bar', 'Retain the proposed synthetic result.']);
  const status = (steps: readonly string[], value: string) => {
    for (const step of steps) write(['step-status', step, value, dir, '--by', 'agent']);
  };
  const record = (kind: string, flags: string[]) =>
    write(['record', kind, dir, '--from', `outputs/${kind}.next`, ...flags]);
  const produce = (bin: string, ...args: string[]) => {
    const result = Bun.spawnSync([process.execPath, join(modules, bin), ...args], {
      cwd: dir,
      env: { ...process.env, PATH: `${join(modules, '.bin')}${delimiter}${process.env.PATH ?? ''}`,
        SOURCE_DATE_EPOCH: String(Date.parse(clock) / 1000) },
      stdout: 'pipe', stderr: 'pipe',
    });
    if (result.exitCode !== 0) throw new Error(`${args[0]} exited ${result.exitCode}\n${result.stdout}\n${result.stderr}`);
  };
  function binding(path: string) { return { path, sha256: sha256(readFileSync(join(dir, path))) }; }
  function ingest(id: string, kind: 'parts' | 'rig', words: string, source: JsonObject): string {
    now += 1000;
    const jobId = 'synthetic-frozen-create-3';
    const projectHash = binding('project.json').sha256;
    const act = {
      schema: JOB_COMMENT_ONLY_ACT_SCHEMA, actId: id, jobId, publicationId: `synthetic-${id}`,
      kind: 'comments', at: new Date(now).toISOString(),
      authority: { actor: 'human', channel: 'review-ui', reviewer: { id: 'synthetic-owner', role: 'owner' } },
      source: { sourceHash: sha256(id), projectHash,
        package: { id: 'synthetic', revision: 'one' }, selector: { kind: 'current', output: kind, record: projectHash },
        model: null, direction: null, parts: null, optionSet: null, appliedResult: null, plan: null, ...source },
      value: { comments: [{ text: words }] },
    };
    const bytes = JSON.stringify(act);
    // Only replace transport. The registry writer decodes, validates, and retains the actual act bytes.
    const result = ingestReviewComment(dir, { actId: id, json: true }, now, { fetch: () => ({ bytes }) }, {
      transport: () => ({ origin: 'http://127.0.0.1', jobId, actId: id, fetchCapability: 'synthetic' }),
      verify: () => {},
    });
    if (result.exit !== 0) throw new Error(`could not ingest ${id}`);
    return sha256(bytes);
  }
  function close(index: number, act: string, path: string, reason: string): void {
    write(['comment', '--close', String(index), dir, '--act-sha256', act, '--after',
      `${path}=${binding(path).sha256}`, '--reason', reason]);
  }
  const parts = (...args: string[]) => produce('@rig-c/parts/bin/rig-parts.cjs', ...args);

  write(['init', dir, '--no-install', '--owner-language', 'en', '--painting', join(seed, 'inputs/painting.png'),
    '--origin', 'Synthetic geometric painting.', '--projects-root', scratch]);
  // Init's fallback is for its first commit only. Give the disposable repository
  // an identity for the stage and output writers' own commits as well.
  for (const [key, value] of [['user.name', 'Synthetic example'], ['user.email', 'example@localhost']] as const) {
    const result = Bun.spawnSync(['git', 'config', '--local', key, value], { cwd: dir, stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`could not configure the synthetic project: ${result.stderr}`);
  }
  propose('parts', 'Build a standing idle character. Use core projection and keep the synthetic painted outlines.\n');
  decide('rig_type', 'character.idle', 'Build a standing idle character.');
  decide('assemble', { project: 'core' }, 'Use core projection and keep the synthetic painted outlines.');
  partsSteps.forEach((step, i) => plan(step, step, 'rig', i + 1));
  status(partsSteps, 'in-progress');
  copy(join(seed, 'specs/rig/assemble.json'), assembleConfig);
  copy(join(seed, layers), layers);
  const assemble = () => {
    parts('assemble', '--source', painting, '--full', layers, '--config', assembleConfig, '--out', 'outputs/parts.next');
    parts('check-parts', '--parts', 'outputs/parts.next/rig', '--out', 'outputs/parts.next/check');
  };
  assemble();
  status(partsSteps, 'done');
  record('parts', ['--config', assembleConfig]);
  const part = `${partsRoot}/parts/lantern.png`;
  const before = binding(part).sha256;
  const partsSeen = join(partsRoot, 'parts.json');
  const request = ingest('adjust-lantern', 'parts', 'Please darken one pixel on the lantern edge.', {
    parts: {
      enumeratorVersion: versions['@rig-c/parts'], manifest: binding(partsSeen),
      images: readdirSync(join(dir, partsRoot, 'parts')).filter(name => name.endsWith('.png')).map(name => ({
        role: 'part', path: `parts/${name}`, sha256: binding(`${partsRoot}/parts/${name}`).sha256,
      })),
    },
  });
  // Modify the synthetic layer input and have the same Parts producer assemble again.
  const painted = join(dir, layers, 'lantern.png');
  const image = decodePng(readFileSync(painted));
  image.data[0] = Math.max(0, image.data[0]! - 8);
  writeFileSync(painted, encodePng(image.width, image.height, image.data));
  assemble();
  record('parts', ['--config', assembleConfig]);
  if (binding(part).sha256 === before) throw new Error('the requested Parts change did not reach the producer output');
  close(0, request, part, 'Darkened one edge pixel and rebuilt the Parts.');
  parts('check-parts', '--parts', partsRoot, '--out', dirname(partsCheck));
  write(['structure-snapshot', dir]);
  advance('rigging', ['--parts-check', partsCheck, '--parts', partsRoot]);
  propose('rigging', 'Keep the painted view. Keep the torso rigid.\n');
  propose('motion', 'Give the body a four-second breathing loop.\n');
  decide('turn', { mode: 'fixed' }, 'Keep the painted view.');
  decide('meshes', {}, 'Keep the torso rigid.');
  rigSteps.forEach((step, i) => plan(step, step, 'rig', i + 3));
  advance('motion');
  status(rigSteps, 'in-progress');
  const manifest = JSON.parse(readFileSync(join(dir, partsRoot, 'parts.json'), 'utf8')) as { parts: { name: string }[] };
  const assembly = JSON.parse(readFileSync(join(dir, assembleConfig), 'utf8')) as JsonObject;
  put(rigConfig, jsonBytes({ ...assembly, key: 'synthetic', requirements: 'interview-requirements.json',
    bones: [{ name: 'body', parent: 'root', at: [64, 64] }], meshes: {},
    regions: Object.fromEntries(manifest.parts.map(part => [part.name, 'body'])),
    motion: { duration: 4, tracks: [{ bone: 'body', prop: 'translatey', amp: 0.9, period: 4, phase: 0, base: 0 }] } }));
  copy(join(installed, 'templates/example-remesh/evidence/rig-check-requirements.json'), requirements);
  parts('rig', '--config', rigConfig, '--parts', partsRoot, '--out', 'outputs/rig.next');
  parts('check', '--rig', 'outputs/rig.next', '--parts', partsRoot, '--source', painting, '--requirements', requirements,
    '--out', 'outputs/rig.next/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  record('rig', ['--config', rigConfig]);
  status(rigSteps, 'done');
  const unchanged = ingest('keep-rig', 'rig', 'Please confirm this silhouette. Keep it if it matches the painting.', {
    model: binding('outputs/rig/check/build/skeleton.model.json'),
  });
  const note = 'evidence/comments/keep-rig.txt';
  put(note, 'The synthetic silhouette matches the painting. The rig was kept.\n');
  close(1, unchanged, note, 'Kept the rig and attached the response note.');
  put('specs/motion/loop-seam.json', jsonBytes(seamBudget));
  produce('@rig-c/core/bin/rigc.cjs', 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags);
  record('motion', []);
  const motion = join(scratch, 'motion-source');
  cpSync(dir, motion, { recursive: true });
  ingest('open-motion', 'rig', 'Please review this pose before continuing to direction.', {
    model: binding('outputs/rig/check/build/skeleton.model.json'),
  });
  snapshot(dir, join(output, 'motion-open'));
  // The accepted branch continues from the same released writes before the open comment.
  renameSync(dir, join(scratch, 'open-source'));
  renameSync(motion, dir);
  advance('direction');
  propose('direction', 'Keep the camera fixed on the synthetic backdrop for one four-second loop.\n');
  const plate = 'inputs/background.png';
  copy(join(dir, partsRoot, 'parts/background.png'), plate);
  write(['input', 'add', plate, dir, '--origin', 'Synthetic backdrop from Parts assemble.']);
  const canvas = { width: 128, height: 128 };
  const plates = [{ name: 'backdrop', image: plate, at: [0, 0], opaque_backdrop: true }];
  const actor = { offset: [0, 0] };
  const order = ['backdrop', 'actor'];
  const composition = { canvas, plates, order, character: actor, idle_tracks: [] };
  {
    const id = compositionQuestion;
    const setId = 'current-post-composition';
    const fragment = { compose: composition };
    const alternative = { compose: { ...composition, character: { offset: [4, 0] } } };
    const words = 'Choose the centered synthetic take.';
    const path = `evidence/interview/${id}.json`;
    const set = jsonBytes({ schema: OPTIONS_SPEC, id: setId, question: id, stage: 'post-interview',
      drafted_by: 'agent', drafted_at: new Date(now).toISOString(), context: optionContext(project(), 'post-interview', now, dir),
      assembly: { rule: 'single' }, asks: [{ id, prompt: `Choose the synthetic ${id}.`, options: [
        { id: 'keep', kind: 'value', label: `Keep the proposed ${id}`, effect: 'Use the proposed value.', fragment,
          recommended: true, reason: 'Matches the synthetic rig.' },
        { id: 'alternative', kind: 'value', label: `Change the proposed ${id}`, effect: 'Use a different value.',
          fragment: alternative, recommended: false },
        { id: 'other', kind: 'other', label: 'Other', effect: 'Supply different words.', recommended: false },
        { id: 'auto', kind: 'auto', label: 'Delegate', effect: 'Ask the agent to decide.', recommended: false },
      ] }] });
    put(path, set);
    write(['interview-options', id, dir, '--file', path]);
    write(['interview-answer', id, dir, '--set', path, '--sha256', sha256(readFileSync(join(dir, path))), '--pick', `${id}=keep`, ...relay,
      '--owner-chat', put('scratch/owner-words.txt', words), '--said-at', new Date(now).toISOString()]);
  }
  plan('composition', compositionQuestion, 'post', 7);
  const postIds = ['composition'];
  status(postIds, 'in-progress');
  const characterBuild = 'derived/compose-character';
  copy(join(dir, partsRoot), characterBuild);
  for (const path of ['rig.json', 'motion.json', 'images']) copy(join(dir, 'outputs/rig', path), `${characterBuild}/rig/${path}`);
  copy(join(dir, 'outputs/rig/check/check.json'), `${characterBuild}/check/check.json`);
  put(scenePath, jsonBytes({ spec: 'spine-parts-scene/1', canvas,
    plates: plates.map(value => ({ ...value, image: `../../${value.image}`, provenance: 'generated' })),
    characters: [{ id: 'actor', build: `../../${characterBuild}`, ...actor }], order, animations: { idle: { duration: 4, tracks: [] } } }));
  write(['scene', 'write', dir, '--compose-scene', scenePath]);
  const cite = (guide: string): JsonObject => {
    const answer = collectItems(project(), { collection: null }).find(item => item.id === guide)?.raw;
    if (!isObject(answer) || typeof answer.verbatim !== 'string') throw new Error(`${guide}: missing the recorded owner pick`);
    return { guide, asks: [guide], quote: answer.verbatim };
  };
  const intent = 'specs/direction/intent.json';
  put(intent, jsonBytes({ take: { duration: 4, loop: true }, citations: {
    composition: cite(compositionQuestion),
  } }));
  write(['direction', 'write', dir, '--file', intent]);
  parts('compose', '--scene', scenePath, '--out', 'outputs/direction.next', ...seamFlags);
  record('direction', ['--direction', 'specs/direction/direction.json']);
  status(postIds, 'done');
  advance('accepted');
  if (project().stage !== 'accepted') throw new Error('the released writer did not reach accepted');
  snapshot(dir, join(output, 'accepted'));

  const findings = (value: unknown): unknown[] => Array.isArray(value) ? value.map(({ code, path }) => ({ code, path })) : [];
  const replay = (target: string, flags: string[]) => {
    const result = Bun.spawnSync([process.execPath, '--preload', join(scratch, 'clock.ts'),
      join(installed, 'src/cli.ts'), ...flags, target, '--json'], { cwd: scratch, stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`released ${flags[0]} exited ${result.exitCode}: ${result.stderr}`);
    const report = JSON.parse(result.stdout.toString()) as Record<string, unknown>;
    return { exit: result.exitCode, refusals: findings(report.refusals), warnings: findings(report.warnings) };
  };
  writeFileSync(join(scratch, 'clock.ts'), `Date.now = () => Date.parse(${JSON.stringify(readerClock)});\n`);
  const snapshots = Object.fromEntries(['accepted', 'motion-open'].map(name => {
    const target = join(output, name);
    return [name, { files: seal(target), released: {
      check: replay(target, ['interview', '--check']),
      handoff: replay(target, ['handoff']),
      next: replay(target, ['next']),
    } }];
  }));
  writeFileSync(join(output, 'manifest.json'), jsonBytes({
    schema: 'rig-create/frozen-3.0.0@1', clock, readerClock, versions, producerLockSha256: sha256(lock), snapshots,
  }));
}

const [raw, ...extra] = process.argv.slice(2);
if (!raw || extra.length || existsSync(raw)) throw new Error('supply one fresh output directory');
const output = resolve(raw);
mkdirSync(output, { recursive: true });
await generate(output, mkdtempSync(join(dirname(output), 'create-3-producer-')));
