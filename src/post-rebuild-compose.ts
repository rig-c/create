import { spawnSync } from 'node:child_process';
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, posix } from 'node:path';
import { isDeepStrictEqual as equal, TextDecoder } from 'node:util';
import { readCandidateWindAttempt } from './candidate-wind-refusal.ts';
import { checkProject, collectItems, isObject, loadCollection, type Item } from './check.ts';
import { currentRigOptionContext, literalFile } from './choices.ts';
import { COMPOSE_CHECK_PATH, COMPOSE_RUN_PATH, CURRENT_DIRECTION_PATH, currentDirectionSource } from './current-direction.ts';
import { currentRigFileBinding, sha256, treeFiles } from './current.ts';
import { closed, directionJson, objects } from './direction.ts';
import { COMPOSE_MODEL_PATH } from './direction-loop-seam.ts';
import { tryJobDirectoryLock } from './job-outbox.ts';
import { readMotionLoopSeamPolicy } from './motion-loop-seam.ts';
import { activePostRebuild } from './post-rebuild.ts';
import { Refusal, refuse, USAGE_EXIT } from './refusal.ts';
import { sceneBinding, sceneBytes } from './scene.ts';
import { currentComposeBuildMatches } from './scene-stage-compose.ts';
import { SECTIONLESS_POST_ITEMS } from './waypoints.ts';
import type { JsonObject } from './templates.ts';

export const POST_REBUILD_COMPOSE_HELP = 'scene compose-rebuild <dir> --out <fresh output named by next>';
const CODE = 'POST_REBUILD_COMPOSE_INVALID';
const PROJECT = 'project.json';
export const DIRECTION_INTENT_PATH = 'specs/direction/intent.json';
const ATTEMPT = 'compose-attempt.json';
const STDOUT = 'compose.stdout';
const STDERR = 'compose.stderr';
const ATTEMPT_SPEC = 'rig-create/post-rebuild-compose-attempt@1';
const MAX_LOG_BYTES = 4 * 1024 * 1024;

export function hasPostRebuildAttempt(dir: string, from: string): boolean {
  return stat(join(dir, from, ATTEMPT)) !== undefined;
}

function refuseAttempt(path: string, why: string): never {
  return refuse(CODE, `${path}: ${why}; preserve any occupied output and run rig-create next against the current inputs`);
}

function stat(path: string) {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) { if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error; }
}

function stageIdentity(dir: string, from: string): string {
  const stage = join(dir, from);
  const info = stat(stage);
  if (!info?.isDirectory() || realpathSync(stage) !== stage) return refuseAttempt(from, 'expected a literal attempt directory');
  return `${info.dev}:${info.ino}`;
}

/** Recognize the full terminal Parts refusal, including its count and original diagnostic IDs. */
function refusalCodes(stdout: Buffer, stderr: Buffer, source: string, from: string): string[] {
  if (stderr.length) return [];
  let lines: string[];
  try { lines = new TextDecoder('utf-8', { fatal: true }).decode(stdout).trimEnd().split(/\r?\n/); }
  catch { return []; }
  if (!lines[0]?.startsWith(`rig-parts compose: ${source} -> ${from}, page edges `)) return [];
  const terminal = lines.at(-1);
  const stage = terminal === 'compose: stopped at compose; nothing was written' ? 'compose'
    : terminal === 'compose: stopped at check; nothing after the check was written' ? 'check' : undefined;
  const summary = lines.at(-2) ?? '';
  const refused = /^(\[compose\]|\[check\]) refused: ([1-9][0-9]*) problem\(s\)$/.exec(summary);
  const failedCheck = /^compose: stopped at check; ([1-9][0-9]*) bar\(s\) or requirement\(s\) not met \(the composed rig and scene\.json are written, as build writes its rig before its check\)$/.exec(terminal ?? '');
  const count = stage && refused?.[1] === `[${stage}]` ? Number(refused[2])
    : failedCheck && summary.startsWith('[check] check: FAIL — ') ? Number(failedCheck[1]) : 0;
  if (count < 1 || count > lines.length - 3) return [];
  const label = `[${stage ?? 'check'}]`;
  const codes = lines.slice(-2 - count, -2).map(line => {
    const match = /^\[(?:compose|check)\]   FAIL  ([A-Z][A-Z0-9_]*): .+ — .+ \(see rig-parts guide \1\)$/.exec(line);
    return line.startsWith(label) ? match?.[1] : undefined;
  });
  // These wrapper diagnostics can mask a failed or crashed Core child.
  if (codes.some(code => code === undefined || code === 'COMPOSE_RIGC_GREEN' || code === 'CHECK_RIGC_GREEN')) return [];
  return [...new Set(codes as string[])];
}

function currentInputs(dir: string, project: JsonObject, items: readonly Item[], from: string, now: number, record: Buffer) {
  const snapshots = new Map([[PROJECT, record]]);
  const read = (path: string) => sceneBytes(dir, path, CODE, snapshots);
  currentRigOptionContext(project, now, dir);
  for (const name of ['rig.json', 'motion.json']) {
    const binding = currentRigFileBinding(project, `rig/${name}`) ?? currentRigFileBinding(project, name);
    if (!binding || sha256(read(binding.path)) !== binding.sha256) {
      return refuseAttempt(binding?.path ?? 'current.rig.files', `expected the current bound ${name}`);
    }
  }
  const document = directionJson(read(CURRENT_DIRECTION_PATH), CURRENT_DIRECTION_PATH);
  const input = currentDirectionSource(dir, project, document, snapshots, now);
  const model = currentRigFileBinding(project, COMPOSE_MODEL_PATH);
  if (!model || !currentComposeBuildMatches(dir, project, input.build)) {
    return refuseAttempt(input.build, 'stage the exact recorded Parts and rig inputs before composing');
  }
  const check = directionJson(read(`${input.build}/${COMPOSE_CHECK_PATH}`), COMPOSE_CHECK_PATH);
  if (check.spec !== 'rig-parts-check/1' || !isObject(check.build) || check.build.model_sha256 !== model.sha256) {
    return refuseAttempt(input.build, 'the staged Parts check must bind the current rig model');
  }
  // The candidate reader binds the wind inputs when numeric clips are present.
  // The recorded staging verifier and full staged hashes also cover scenes without them.
  readCandidateWindAttempt(dir, { ...input, modelSha256: model.sha256, rigModelPath: model.path }, snapshots);
  for (const file of treeFiles(dir, input.build)) {
    if (sha256(read(file.path)) !== file.sha256) return refuseAttempt(file.path, 'the staged input changed while reading it');
  }

  for (const plate of objects(input.scene.plates)) {
    if (plate.editor_receipts === undefined) continue;
    const ledger = plate.editor_receipts;
    if (!isObject(ledger) || !Array.isArray(ledger.receipts) || objects(ledger.receipts).length !== ledger.receipts.length) {
      return refuseAttempt(input.source.path, 'expected bindable Parts editor receipts for the scene plates');
    }
    for (const receipt of objects(ledger.receipts)) {
      if (typeof receipt.file !== 'string' || posix.isAbsolute(receipt.file)) {
        return refuseAttempt(input.source.path, 'expected project-local Parts editor receipt paths');
      }
      read(posix.normalize(posix.join(posix.dirname(input.source.path), receipt.file)));
    }
  }

  const answers = items.filter(item => item.kind === 'post' && SECTIONLESS_POST_ITEMS.includes(item.id)).map(item => {
    const answer = 'answer' in item.state ? item.state.answer : undefined;
    if (isObject(answer?.choice)) {
      const binding = answer.choice.set;
      if (!sceneBinding(binding) || sha256(read(String(binding.path))) !== binding.sha256) {
        return refuseAttempt(item.path, 'the selected option set must match its recorded SHA-256');
      }
    }
    return { id: item.id, answer };
  });
  if (stat(join(dir, DIRECTION_INTENT_PATH))) read(DIRECTION_INTENT_PATH);
  const { policy, finding, binding } = readMotionLoopSeamPolicy(dir);
  if (finding) return refuseAttempt(finding.path, finding.message);
  if (binding && sha256(read(binding.path)) !== binding.sha256) return refuseAttempt(binding.path, 'the loop seam policy changed');
  const args = ['compose', '--scene', input.source.path, '--out', from];
  if (policy) args.push('--loop-seam-bar', `${policy.channel_delta},${policy.pixels_above}`, '--loop-seam-cap', String(policy.warmup_cap));

  const files = [...snapshots].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, bytes]) => {
    const info = lstatSync(literalFile(dir, path), { bigint: true });
    if (!read(path).equals(bytes)) return refuseAttempt(path, 'the input changed while reading it');
    const sha = sha256(bytes);
    return { path, sha256: sha, identity: [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(':') };
  });
  const current = isObject(project.current) ? project.current : {};
  const basis = sha256(JSON.stringify({ args, answers, parts: current.parts, rig: current.rig, motion: current.motion,
    files: files.filter(file => file.path !== PROJECT) }));
  return { args, source: input.source.path, basis, project: files.find(file => file.path === PROJECT) };
}

type ProducerResult = Pick<ReturnType<typeof runParts>, 'status' | 'signal' | 'stdout' | 'stderr' | 'error'>;
function runParts(dir: string, args: string[]) {
  const parts = fileURLToPath(import.meta.resolve('@rig-c/parts/cli.ts'));
  return spawnSync(process.execPath, [parts, ...args], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_LOG_BYTES });
}

/** Run once in the specific fresh stage offered by next. The project writers share these locks. */
export function composeRebuildCommand(args: string[], now: number, run: (dir: string, args: string[]) => ProducerResult = runParts): number {
  const [root, flag, from] = args;
  if (args.length !== 3 || !root || root.startsWith('-') || flag !== '--out' || !/^outputs\/direction\.next-[a-f0-9]{64}$/.test(from ?? '')) {
    return refuse(CODE, `${PROJECT}: use ${POST_REBUILD_COMPOSE_HELP}`, USAGE_EXIT);
  }
  let unlock: (() => void) | null = null;
  let lock: number | undefined;
  let lockPath: string | undefined;
  try {
    const dir = realpathSync(root);
    unlock = tryJobDirectoryLock(join(dir, 'project.json.record.lock'));
    if (!unlock) return refuseAttempt(PROJECT, 'another record writer is active');
    lockPath = join(dir, '.direction.lock');
    lock = openSync(lockPath, 'wx');
    const original = sceneBytes(dir, PROJECT, CODE);
    const project = directionJson(original, PROJECT);
    const items = collectItems(project, { collection: loadCollection(dir, project) });
    const report = checkProject(dir, project, { now, readOnly: true });
    const rebuild = activePostRebuild(dir, project, items, now, report);
    if (report.refusals.length || report.warnings.some(w => w.code === 'OUTPUT_STALE' && w.path === 'current.motion')
      || rebuild?.from !== from || [...rebuild.choices.values()].some(choice => choice.reask)) {
      return refuseAttempt(PROJECT, 'the requested attempt is no longer the pending post-rebuild compose');
    }
    const before = currentInputs(dir, project, items, from, now, original);
    const outputs = join(dir, 'outputs');
    if (!stat(outputs)?.isDirectory() || realpathSync(outputs) !== outputs) return refuseAttempt(from, 'expected a literal outputs directory');
    mkdirSync(join(dir, from), { mode: 0o700 });
    const stage = stageIdentity(dir, from);
    const result = run(dir, before.args);
    const stdout = result.stdout ?? Buffer.alloc(0);
    const stderr = result.stderr ?? Buffer.alloc(0);
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    if (stageIdentity(dir, from) !== stage) return refuseAttempt(from, 'the attempt output directory was replaced during compose');
    let unchanged = false;
    try {
      const after = currentInputs(dir, project, items, from, now, original);
      unchanged = before.basis === after.basis && equal(before.project, after.project);
    } catch { /* Diagnostics remain useful when a changed input prevents binding the refusal. */ }
    if (result.status === 0 && !result.error && unchanged) return 0;

    const save = (path: string, bytes: Buffer | string) => {
      if (stageIdentity(dir, from) !== stage) return refuseAttempt(from, 'the attempt directory changed before retaining evidence');
      writeFileSync(join(dir, from, path), bytes, { flag: 'wx', mode: 0o600 });
    };
    save(STDOUT, stdout);
    save(STDERR, stderr);
    save(ATTEMPT, JSON.stringify({
      spec: ATTEMPT_SPEC, stage, basis: unchanged ? before.basis : null, exit: result.status,
      signal: result.signal, capture_error: result.error ? (result.error as NodeJS.ErrnoException).code ?? 'unknown spawn error' : null,
      stdout_sha256: sha256(stdout), stderr_sha256: sha256(stderr),
    }) + '\n');
    if (!unchanged || result.error || result.signal || result.status === null) {
      return refuseAttempt(from, 'the Parts attempt could not be bound to unchanged inputs and a normal exit');
    }
    return result.status;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return refuseAttempt(from ?? PROJECT, error instanceof Error ? error.message : String(error));
  } finally {
    try {
      if (lock !== undefined && lockPath !== undefined) {
        closeSync(lock);
        unlinkSync(lockPath);
      }
    } finally { unlock?.(); }
  }
}

/** Replay only the exact refusal for the still-current staged inputs and attempt directory. */
export function readPostRebuildRefusal(dir: string, project: JsonObject, items: readonly Item[], from: string, now: number): string[] {
  try {
    const root = realpathSync(dir);
    const path = `${from}/${ATTEMPT}`;
    const info = stat(join(root, path));
    if (!info?.isFile() || info.size > 4096n || stat(join(root, from, COMPOSE_RUN_PATH))) return [];
    const stage = stageIdentity(root, from);
    const receipt = directionJson(sceneBytes(root, path, CODE), path);
    if (!closed(receipt, ['spec', 'stage', 'basis', 'exit', 'signal', 'capture_error', 'stdout_sha256', 'stderr_sha256'])
      || receipt.spec !== ATTEMPT_SPEC || receipt.stage !== stage || receipt.exit !== 1 || receipt.signal !== null
      || receipt.capture_error !== null || typeof receipt.basis !== 'string') return [];
    const record = sceneBytes(root, PROJECT, CODE);
    if (!equal(directionJson(record, PROJECT), project)) return [];
    const inputs = currentInputs(root, project, items, from, now, record);
    if (receipt.basis !== inputs.basis) return [];
    const log = (file: string) => {
      const path = `${from}/${file}`;
      const info = stat(join(root, path));
      return info?.isFile() && info.size <= BigInt(MAX_LOG_BYTES) ? sceneBytes(root, path, CODE) : undefined;
    };
    const stdout = log(STDOUT);
    const stderr = log(STDERR);
    if (!stdout || !stderr || receipt.stdout_sha256 !== sha256(stdout) || receipt.stderr_sha256 !== sha256(stderr)
      || stageIdentity(root, from) !== stage) return [];
    return refusalCodes(stdout, stderr, inputs.source, from);
  } catch {
    return []; // Invalid or unavailable evidence cannot support a re-ask.
  }
}
