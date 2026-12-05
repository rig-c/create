/** Generate a synthetic project through the current-path writers from init to acceptance. */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, relative, resolve } from 'node:path';
import { checkProject, collectItems, isObject } from '../src/check.ts';
import { optionContext, OPTIONS_SPEC, sha256 } from '../src/choices.ts';
import { main } from '../src/cli.ts';
import { boundComposeSeamFps } from '../src/current-direction.ts';
import { MOTION_SEAMS_REQUEST_SPEC } from '../src/direction-motion-seams.ts';
import { CURRENT_EXAMPLE_GENERATOR } from '../src/generator-provenance.ts';
import { initProject } from '../src/init.ts';
import { shellWord } from '../src/job-acts.ts';
import { jobHostStateRoot } from '../src/job-outbox.ts';
import { CURRENT_LIVE_MANIFEST } from '../src/job-publication.ts';
import { nextCommand, type NextReport } from '../src/next.ts';
import { projectCommandRenderer } from '../src/project-command.ts';
import { CURRENT_SCENE_PATH } from '../src/scene.ts';
import { STAGE_VALUES, type ProjectStage } from '../src/stages.ts';
import type { Json, JsonObject } from '../src/templates.ts';
import { withExampleReviewJob, withSeededExampleDirection } from './example-current-review.ts';
import { EXAMPLE_ANCHOR, EXAMPLE_SOURCE_DATE_EPOCH } from './example-time.ts';
import { EXAMPLE_BREATH_AMP } from './generate-example-draft.ts';
import { generateExampleParts } from './generate-example-parts.ts';
import { generatorArgs } from './generator-args.ts';

const repository = resolve(import.meta.dir, '..');
const installedExample = join(repository, 'templates/example-current');
const painting = 'inputs/painting.png';
const layers = 'derived/layers';
const layersEvidence = 'inputs/layers';
const assembleConfig = 'specs/rig/assemble.json';
const rigConfig = 'specs/rig/config.json';
const requirements = 'specs/rig/interview-requirements.json';
const partsRoot = 'outputs/parts/rig';
const partsCheck = 'evidence/parts-check.json';
const partsBin = '@rig-c/parts/bin/rig-parts.cjs';
const scenePath = 'specs/direction/compose-scene.json';
const seamBudget = { channel_delta: 8, pixels_above: 0, warmup_cap: 12 };
const seamFlags = ['--loop-seam-bar', `${seamBudget.channel_delta},${seamBudget.pixels_above}`, '--loop-seam-cap', String(seamBudget.warmup_cap)];
const compositionQuestion = 'post_composition';
const rigSteps = ['bones', 'meshes', 'constraints', 'motion'];
const partsSteps = ['seethrough', 'assemble'];
const relay = ['--by', 'owner', '--relayed-by', 'example-agent'];

function jsonBytes(value: Json): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function files(dir: string, root = dir): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    // The live manifest points to the pre-acceptance record. The completed
    // example retains its verified publication citation in project.json.
    if (dir === root && ['.git', 'scratch', CURRENT_LIVE_MANIFEST].includes(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) for (const [name, bytes] of files(path, root)) result.set(name, bytes);
    else result.set(relative(root, path), readFileSync(path));
  }
  return result;
}

interface ExampleReplay {
  recordedRig?: (dir: string) => void;
  beforeCompositionPick?: (dir: string, setId: string, at: number) => void;
}

interface ReviewPublication {
  output: 'rig' | 'direction';
  now: number;
}

export function generateExampleCurrent(
  destination: string, stopAfterOptions?: typeof compositionQuestion, replay?: ExampleReplay, withSignoffs = true,
): string {
  const result = walkExampleCurrent(destination, stopAfterOptions, replay, withSignoffs).next();
  if (!result.done) throw new Error('fixture generation must not request a live Review publication');
  return result.value;
}

function* walkExampleCurrent(
  destination: string, stopAfterOptions?: typeof compositionQuestion, replay?: ExampleReplay, withSignoffs = true,
  review: false | 'live' | 'seeded' = false,
): Generator<ReviewPublication, string> {
  const scratch = resolve(destination);
  if (existsSync(scratch)) throw new Error('current example needs a fresh directory');
  if (review) {
    mkdirSync(dirname(scratch), { recursive: true });
    mkdirSync(scratch, { mode: 0o700 });
  }
  const dir = join(scratch, 'example-current');
  const producer = join(scratch, 'producer');
  let now = EXAMPLE_ANCHOR;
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
  const nextOffers = (report: NextReport, words: readonly string[]): boolean => {
    const rendered = projectCommandRenderer(dir)(`rig-create ${words.map(shellWord).join(' ')} `);
    // A scoped prefix gets a closing subshell paren after the argument
    // separator. Keep the separator, but leave the scope open for more args.
    const prefix = rendered.startsWith('(cd ') && rendered.endsWith(' )') ? rendered.slice(0, -1) : rendered;
    return report.moves.some(move => move.command?.startsWith(prefix));
  };
  const write = (command: string[], offer: string[] = [], expectedGap = false) => {
    if (offer.length) {
      const report = JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
      const offered = nextOffers(report, offer);
      if (!offered && !expectedGap) {
        const summary = { refusals: report.refusals.map(({ code, field }) => [code, field]),
          moves: report.moves.map(({ field, command }) => [field, command]) };
        throw new Error(`next did not offer ${offer.join(' ')} at ${report.stage}: ${JSON.stringify(summary)}`);
      }
      if (!offered) {
        console.log(`next gap at ${report.stage}: ${offer.join(' ')}; moves ${JSON.stringify(report.moves.map(move => move.field))}`);
      }
    }
    now += 1000;
    const stdout = process.stdout.write;
    process.stdout.write = (() => true) as typeof process.stdout.write;
    try {
      const exit = main(command, now);
      if (exit !== 0) throw new Error(`rig-create ${command.slice(0, offer.length || 1).join(' ')} exited ${exit}`);
    } finally {
      process.stdout.write = stdout;
    }
  };
  const advance = (stage: ProjectStage, flags: string[] = []) => {
    const checked = checkProject(dir, undefined, { now, readOnly: true });
    if (!checked.ok) throw new Error(`check before ${stage}: ${JSON.stringify({ refusals: checked.refusals, holes: checked.holes })}`);
    write(['advance', stage, dir, ...flags], ['advance', stage]);
    if (project().stage !== stage) throw new Error(`advance did not record ${stage}`);
  };
  const reviewPublication = (output: ReviewPublication['output']): ReviewPublication => {
    const report = JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
    const command = projectCommandRenderer(dir)(
      `rig-create job open ${shellWord(dir)} --current ${output} --reviewer '<reviewer>' --role owner`,
    );
    if (!report.moves.some(move => move.field === `current.${output}` && move.command === command)) {
      const codes = report.refusals.map(({ code }) => code);
      throw new Error(`next did not offer job open --current ${output} at ${report.stage}; refusals: ${JSON.stringify(codes)}`);
    }
    now += 1000;
    return { output, now };
  };
  // Include optional relay evidence for readers that use the signed example.
  const sign = (stage: 'parts-review' | 'rig-review' | 'direction-review') => {
    if (!withSignoffs) return;
    const report = JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
    if (nextOffers(report, ['signoff', stage])) {
      throw new Error(`next prompted for optional signoff at ${stage}`);
    }
    const words = put('scratch/owner-words.txt', `I approve the synthetic ${stage} work as presented.\n`);
    write(['signoff', stage, dir, ...relay, '--owner-chat', words, '--said-at', new Date(now).toISOString()]);
  };
  const propose = (step: string, text: string) =>
    write(['plan', 'propose', step, dir, '--file', put(`plans/${step}.md`, text), '--by', 'agent'], ['plan', 'propose', step]);
  const decide = (question: string, value: Json, quote: string) =>
    write(['interview-decision', question, dir, '--by', 'agent', '--reasoning-file', put('scratch/reason.txt', 'Follow the proposed synthetic plan.\n'),
      '--value-file', put('scratch/value.json', jsonBytes(value)), '--plan-quote-file', put('scratch/quote.txt', quote)], ['interview-decision', question]);
  const plan = (step: string) => write(['plan', 'add', step, dir, '--by', 'agent',
    ...(step === 'constraints' ? ['--no-physics-required'] : [])], ['plan', 'add', step]);
  const record = (kind: string, flags: string[], gap = false) =>
    write(['record', kind, dir, '--from', `outputs/${kind}.next`, ...flags], ['record', kind], gap);
  const spawnProducer = (bin: string, ...args: string[]) =>
    Bun.spawnSync([process.execPath, join(repository, 'node_modules', bin), ...args], {
      cwd: dir,
      env: { ...process.env, PATH: `${join(repository, 'node_modules/.bin')}${delimiter}${process.env.PATH ?? ''}`,
        SOURCE_DATE_EPOCH: EXAMPLE_SOURCE_DATE_EPOCH },
      stdout: 'pipe', stderr: 'pipe',
    });
  const produce = (bin: string, ...args: string[]) => {
    const result = spawnProducer(bin, ...args);
    if (result.exitCode !== 0) throw new Error(`${args[0]} exited ${result.exitCode}\n${result.stdout}\n${result.stderr}`);
  };
  const parts = (...args: string[]) => produce(partsBin, ...args);

  generateExampleParts(producer);
  if (review === 'seeded') {
    initProject(dir, { install: false, now: now += 1000, ownerLanguage: 'en', generatorProvenance: CURRENT_EXAMPLE_GENERATOR,
      painting: { file: join(producer, 'painting.png'), origin: 'Synthetic geometric painting.', projectsRoot: scratch } });
  } else {
    write(['init', dir, '--no-install', '--owner-language', 'en', '--painting', join(producer, 'painting.png'),
      '--origin', 'Synthetic geometric painting.', '--projects-root', scratch]);
  }
  if (project().stage !== 'parts' || JSON.stringify(project().stage_values) !== JSON.stringify(STAGE_VALUES)) {
    throw new Error('init did not record the canonical parts cursor and stage_values');
  }
  // Init's fallback is for its first commit only. Give the disposable repository
  // an identity for the stage and output writers' own commits as well.
  for (const [key, value] of [['user.name', 'Synthetic example'], ['user.email', 'example@localhost']] as const) {
    const result = Bun.spawnSync(['git', 'config', '--local', key, value], { cwd: dir, stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`could not configure the synthetic project: ${result.stderr}`);
  }
  propose('parts', 'Build a standing idle character. Use core projection and keep the synthetic painted outlines.\n');
  decide('rig_type', 'character.idle', 'Build a standing idle character.');
  decide('assemble', { project: 'core' }, 'Use core projection and keep the synthetic painted outlines.');
  partsSteps.forEach(plan);
  copy(join(producer, 'config.json'), assembleConfig);
  copy(join(producer, 'layers'), layersEvidence);
  parts('layers', layersEvidence);
  write(['derived', 'add', dir, '--source', painting, '--file', layersEvidence], ['derived', 'add']);
  copy(join(dir, layersEvidence), layers);
  parts('assemble', '--source', painting, '--full', layers, '--config', assembleConfig, '--out', 'outputs/parts.next');
  parts('check-parts', '--parts', 'outputs/parts.next/rig', '--out', 'outputs/parts.next/check');
  record('parts', ['--config', assembleConfig]);
  write(['structure-snapshot', dir], ['structure-snapshot']);
  sign('parts-review');
  advance('rigging', ['--retain-parts-check', partsCheck]);
  propose('rigging', 'Keep the painted view. Keep the torso rigid.\n');
  propose('motion', 'Give the body a four-second breathing loop.\n');
  decide('turn', { mode: 'fixed' }, 'Keep the painted view.');
  decide('meshes', {}, 'Keep the torso rigid.');
  rigSteps.forEach(plan);
  advance('motion');
  const manifest = JSON.parse(readFileSync(join(dir, partsRoot, 'parts.json'), 'utf8')) as { parts: { name: string }[] };
  const assembly = JSON.parse(readFileSync(join(dir, assembleConfig), 'utf8')) as JsonObject;
  put(rigConfig, jsonBytes({ ...assembly, key: 'synthetic', requirements: 'interview-requirements.json',
    bones: [{ name: 'body', parent: 'root', at: [64, 64] }], meshes: {},
    regions: Object.fromEntries(manifest.parts.map(part => [part.name, 'body'])),
    motion: { duration: 4, tracks: [{ bone: 'body', prop: 'translatey', amp: EXAMPLE_BREATH_AMP, period: 4, phase: 0, base: 0 }] } }));
  copy(join(repository, 'templates/example-remesh/evidence/rig-check-requirements.json'), requirements);
  parts('rig', '--config', rigConfig, '--parts', partsRoot, '--out', 'outputs/rig.next');
  parts('check', '--rig', 'outputs/rig.next', '--parts', partsRoot, '--source', painting, '--requirements', requirements,
    '--out', 'outputs/rig.next/check', '--page-edges', 'free', '--pack-shape', 'polygon', '--no-extremes');
  record('rig', ['--config', rigConfig]);
  replay?.recordedRig?.(dir);
  if (review === 'live') yield reviewPublication('rig');
  sign('rig-review');
  put('specs/motion/loop-seam.json', jsonBytes(seamBudget));
  produce('@rig-c/core/bin/rigc.cjs', 'render', '--candidate', 'outputs/rig/check/build', '--out', 'outputs/motion.next',
    '--animation', 'idle', '--fps', '1', '--max', '32', '--poser', 'core', ...seamFlags);
  record('motion', []);
  advance('direction');
  propose('direction', 'Keep the camera fixed on the synthetic backdrop for one four-second loop.\n');
  const plate = 'inputs/background.png';
  copy(join(dir, partsRoot, 'parts/background.png'), plate);
  write(['input', 'add', plate, dir, '--origin', 'Synthetic backdrop from Parts assemble.'], ['input', 'add'], true);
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
    write(['interview-options', id, dir, '--file', path], ['interview-options', id]);
    if (id === stopAfterOptions) return dir;
    replay?.beforeCompositionPick?.(dir, setId, now);
    write(['interview-answer', id, dir, '--set', path, '--sha256', sha256(readFileSync(join(dir, path))), '--pick', `${id}=keep`, ...relay,
      '--owner-chat', put('scratch/owner-words.txt', words), '--said-at', new Date(now).toISOString()], ['interview-answer', id]);
  }
  plan('composition');
  const characterBuild = 'derived/compose-character';
  copy(join(dir, partsRoot), characterBuild);
  for (const path of ['rig.json', 'motion.json', 'images']) copy(join(dir, 'outputs/rig', path), `${characterBuild}/rig/${path}`);
  copy(join(dir, 'outputs/rig/check/check.json'), `${characterBuild}/check/check.json`);
  put(scenePath, jsonBytes({ spec: 'spine-parts-scene/1', canvas,
    plates: plates.map(value => ({ ...value, image: `../../${value.image}`, provenance: 'generated' })),
    characters: [{ id: 'actor', build: `../../${characterBuild}`, ...actor }], order, animations: { idle: { duration: 4, tracks: [] } } }));
  write(['scene', 'write', dir, '--compose-scene', scenePath], ['scene', 'write'], true);
  const cite = (guide: string): JsonObject => {
    const answer = collectItems(project(), { collection: null }).find(item => item.id === guide)?.raw;
    if (!isObject(answer) || typeof answer.verbatim !== 'string') throw new Error(`${guide}: missing the recorded owner pick`);
    return { guide, asks: [guide], quote: answer.verbatim };
  };
  const intent = 'specs/direction/intent.json';
  put(intent, jsonBytes({ take: { duration: 4, loop: true }, citations: {
    composition: cite(compositionQuestion),
  } }));
  write(['direction', 'write', dir, '--file', intent], ['direction', 'write'], true);
  const sealedScene = JSON.parse(readFileSync(join(dir, CURRENT_SCENE_PATH), 'utf8')) as {
    rig: { animation: { frames: { path: string; sha256: string } } };
  };
  const fps = boundComposeSeamFps(dir, sealedScene.rig.animation.frames);
  const stagedDirection = 'outputs/direction.next';
  const request = `${stagedDirection}.motion-seams-request.json`;
  const requestPath = put(request, jsonBytes({ spec: MOTION_SEAMS_REQUEST_SPEC, animation: 'idle', fps }));
  parts('compose', '--scene', scenePath, '--out', stagedDirection, ...seamFlags, '--motion-seams', request);
  const verification = spawnProducer(partsBin, 'compose', '--verify-motion-seams', stagedDirection, '--motion-seams', request);
  const verdict = /^bound motion seams: (PASS|SKIP) — (COMPLETE|NO_DECLARED_PAIRS|INCOMPLETE), \d+ verified frame\(s\); binding SHA-256 [a-f0-9]{64}$/u
    .exec(verification.stdout.toString().trim());
  const verifiedPass = verification.exitCode === 0 && verdict?.[1] === 'PASS' && verdict[2] === 'COMPLETE';
  const verifiedSkip = verification.exitCode === 1 && verdict?.[1] === 'SKIP' && verdict[2] !== 'COMPLETE';
  if (!verifiedPass && !verifiedSkip) {
    throw new Error(`compose --verify-motion-seams exited ${verification.exitCode}\n${verification.stdout}\n${verification.stderr}`);
  }
  rmSync(requestPath);
  record('direction', ['--direction', 'specs/direction/direction.json']);
  if (review) yield reviewPublication('direction');
  sign('direction-review');
  advance('accepted');
  const atAcceptance = JSON.parse(nextCommand([dir, '--json'], now).stdout) as NextReport;
  if (atAcceptance.moves.some(move => move.field === 'git.baseline')) {
    throw new Error('unexpected pending baseline move at acceptance');
  }
  const final = checkProject(dir, undefined, { now });
  if (review && !final.ok && final.holes?.length) {
    throw new Error(`check at accepted: ${JSON.stringify(final.holes.map(({ code, path }) => ({ code, path })))}`);
  }
  if (final.refusals.length || final.warnings.length) throw new Error(jsonBytes({ refusals: final.refusals, warnings: final.warnings } as unknown as Json));
  return dir;
}

/** Return the accepted project after closing Review. The caller owns the destination. */
export async function generateExampleCurrentLive(
  destination: string, { withSignoffs = true, replay }: { withSignoffs?: boolean; replay?: ExampleReplay } = {},
): Promise<string> {
  const dir = join(resolve(destination), 'example-current');
  const walk = walkExampleCurrent(destination, undefined, replay, withSignoffs, 'live');
  let hostState: string | undefined;
  try {
    await withExampleReviewJob(dir, async publish => {
      for (const { output, now } of walk) {
        hostState ??= jobHostStateRoot(dir);
        await publish(output, now);
      }
    });
    return dir;
  } finally {
    if (hostState !== undefined) rmSync(hostState, { recursive: true, force: true });
  }
}

/** Walk a fresh project through the public Review CLI, then dispose of the private tree. */
export async function verifyExampleCurrentLive(): Promise<void> {
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'rig-create-example-live-'));
  try {
    await generateExampleCurrentLive(join(scratch, 'generation'));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function installOrCheckExample(args: string[]): Promise<void> {
  const usage = 'usage: generate-example-current.ts <fresh dir> [--check] | generate-example-current.ts --verify-live';
  const { destination, check } = generatorArgs(import.meta.file, usage, args);
  const dir = join(resolve(destination), 'example-current');
  const walk = walkExampleCurrent(destination, undefined, undefined, true, 'seeded');
  const publication = walk.next();
  if (publication.done || publication.value.output !== 'direction') throw new Error('the example did not reach direction publication');
  await withSeededExampleDirection(dir, publication.value.now, () => {
    if (!walk.next().done) throw new Error('the seeded example did not finish at acceptance');
  });
  console.log('current example: accepted; 0 refusals, 0 warnings');
  const tree = files(dir);
  if (check) {
    const retained = files(installedExample);
    for (const [path, bytes] of tree) if (!retained.get(path)?.equals(bytes)) throw new Error(`${path}: current example differs`);
    for (const path of retained.keys()) if (!tree.has(path)) throw new Error(`${path}: unexpected retained current example file`);
    console.log(`current example: ${tree.size} files reproduce byte for byte`);
  } else {
    rmSync(installedExample, { recursive: true, force: true });
    for (const [path, bytes] of tree) {
      const target = join(installedExample, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--verify-live') {
    await verifyExampleCurrentLive();
    console.log('current example live: rig and direction published; accepted; 0 refusals, 0 warnings');
  } else {
    await installOrCheckExample(args);
  }
}
