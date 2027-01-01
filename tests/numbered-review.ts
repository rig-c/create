import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { asArray, isObject } from '../src/check.ts';
import { configInputReferences, DIRECTORY_INPUT_RECEIPT, plateReceiptSpec, receiptSpec } from '../src/config-inputs.ts';
import { refuse } from '../src/refusal.ts';
import { RIG_CHECK_REPORT_FILE } from '../src/rig-check-report.ts';
import type { JsonObject } from '../src/templates.ts';
import { sha, readProjectJson, writeProjectJson, walkFiles } from './numbered-io.ts';

/** Seed a retained `versions[n].review_package` and `derived/review/v<n>/` copy. */
export function seedRetainedReviewPackage(args: string[]): { stdout: string; exit: number } {
  const positional: string[] = [];
  const options: Record<string, string> = {};
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--json') json = true;
    else if (arg === '--config' || arg === '--from') options[arg] = args[++i]!;
    else positional.push(arg);
  }
  const n = Number(positional[0]!.replace(/^v/, ''));
  const dir = realpathSync(resolve(positional[1] ?? process.cwd()));
  const { project } = readProjectJson(dir);
  const version = asArray(project.versions).find((v): v is JsonObject => isObject(v) && v.n === n)!;
  const record = materializeReviewPackageOnVersion(dir, n, version, options['--config']!, options['--from']!);
  writeProjectJson(dir, project);
  const open = String(record.open);
  return { stdout: json ? JSON.stringify(record, null, 2) : `seeded-review-package: v${n}; ${open}`, exit: 0 };
}

export function materializeReviewPackageOnVersion(
  dir: string,
  n: number,
  version: JsonObject,
  configRelOpt: string,
  fromRelOpt: string,
  imagePaths?: readonly string[],
): JsonObject {
  const configAbs = realpathSync(resolve(dir, configRelOpt));
  const fromAbs = realpathSync(resolve(dir, fromRelOpt));
  const configBytes = readFileSync(configAbs);
  const configObj = JSON.parse(configBytes.toString('utf8')) as JsonObject;
  const named: { path: string; bytes: Buffer }[] = [];
  const directories = new Set<string>();
  for (const ref of configInputReferences(dir, configObj)) {
    const rel = relative(dirname(configAbs), resolve(dirname(configAbs), ref.value)).split(sep).join('/');
    const file = realpathSync(resolve(dirname(configAbs), ref.value));
    if (lstatSync(file).isDirectory()) {
      const receipt = join(file, DIRECTORY_INPUT_RECEIPT);
      const bytes = readFileSync(receipt);
      const spec = plateReceiptSpec(dir);
      if (receiptSpec(bytes) !== spec) throw new Error(`Invalid receipt spec at ${receipt}`);
      directories.add(rel);
      named.push({ path: `${rel}/${DIRECTORY_INPUT_RECEIPT}`, bytes });
    } else {
      named.push({ path: rel, bytes: readFileSync(file) });
    }
  }
  if (isObject(version.registration) && version.registration.kind === 'frozen-rig/1') {
    const configDir = relative(dir, dirname(configAbs)).split(sep).join('/');
    const prefix = `${configDir}/`;
    const runFiles = new Set(asArray(version.registration.runs).flatMap(r =>
      isObject(r) && isObject(r.source) && typeof r.source.path === 'string' ? [r.source.path] : []));
    const toolchain = version.registration.toolchain;
    const lockPath = isObject(toolchain) && isObject(toolchain.source) ? toolchain.source.path : undefined;
    const metadataNames = new Set([
      'at-source.json', 'compile-report.json', 'config-source.json', 'requirements-source.json',
      'config.json', 'package-lock.json', 'bun.lock', 'path-adapter.json', 'citations.json',
      'depth-manifest.json', 'depth-report.json', 'depth-source-parts.json', RIG_CHECK_REPORT_FILE,
    ]);
    for (const binding of asArray(version.registration.files)) {
      if (!isObject(binding) || typeof binding.path !== 'string' || !binding.path.startsWith(prefix)) continue;
      const rel = binding.path.slice(prefix.length);
      if (binding.path === lockPath || metadataNames.has(rel) || rel.startsWith('depth-map-bindings/') || runFiles.has(binding.path)) continue;
      if ([...directories].some(d => rel.startsWith(`${d}/`)) && !named.some(input => input.path === rel)) continue;
      const file = realpathSync(resolve(dir, binding.path));
      const path = relative(dirname(configAbs), file).split(sep).join('/');
      if (!named.some(input => input.path === path)) named.push({ path, bytes: readFileSync(file) });
    }
  }
  if (typeof configObj.requirements === 'string') {
    const reqRel = relative(dirname(configAbs), resolve(dirname(configAbs), configObj.requirements)).split(sep).join('/');
    const reqEntry = named.find(input => input.path === reqRel);
    if (reqEntry) {
      const reqDoc = JSON.parse(reqEntry.bytes.toString('utf8')) as JsonObject;
      const setup = isObject(reqDoc.setup_painting) ? reqDoc.setup_painting : {};
      const legacyUnadapted = isObject(version.registration) && version.registration.kind === 'frozen-rig/1'
        && version.registration.requirements_source === undefined;
      if (setup.figure_mask !== undefined) {
        const fm = setup.figure_mask;
        if (!isObject(fm) || typeof fm.path !== 'string' || !fm.path.trim()
          || typeof fm.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(fm.sha256)) {
          refuse('FIGURE_MASK_MISSING', `${reqRel}: declare setup_painting.figure_mask {path, sha256} before packaging`);
        }
        const fmAbs = resolve(dirname(configAbs), dirname(reqRel), fm.path);
        if (!existsSync(fmAbs) || !lstatSync(fmAbs).isFile() || sha(readFileSync(fmAbs)) !== fm.sha256) {
          refuse('FIGURE_MASK_CHANGED', `${fm.path}: restore the declared mask before packaging`);
        }
      }
      for (const key of ['figure_mask', 'backdrop'] as const) {
        if (key === 'backdrop' && legacyUnadapted) continue;
        const item = setup[key];
        if (!isObject(item) || typeof item.path !== 'string') continue;
        const assetAbs = resolve(dirname(configAbs), dirname(reqRel), item.path);
        const assetRel = relative(dirname(configAbs), assetAbs).split(sep).join('/');
        if (!named.some(input => input.path === assetRel)) {
          named.push({ path: assetRel, bytes: readFileSync(assetAbs) });
        }
      }
    }
  }

  const pkgRel = `derived/review/v${n}`;
  const pkgDir = join(dir, pkgRel);
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'config.json'), configBytes);
  for (const input of named) {
    const dest = join(pkgDir, input.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, input.bytes);
  }
  const required = ['parts.json', 'parts', 'rig', 'check/build'] as const;
  for (const entry of required) {
    const src = join(fromAbs, entry);
    const dst = join(pkgDir, 'out', entry);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, { recursive: true });
  }
  const recordedFiles = isObject(version.review_package) ? asArray(version.review_package.files) : [];
  const namedSet = new Set(named.map(i => i.path));
  const retainedImages = imagePaths ?? recordedFiles.filter(isObject).flatMap(f =>
    typeof f.path === 'string' && f.path.startsWith('out/') && !namedSet.has(f.path) ? [f.path.slice(4)] : []);
  for (const imgRel of retainedImages) {
    if (required.some(entry => entry !== 'parts.json' && imgRel.startsWith(`${entry}/`))) continue;
    const src = join(fromAbs, imgRel);
    if (existsSync(src) && lstatSync(src).isFile()) {
      const dst = join(pkgDir, 'out', imgRel);
      mkdirSync(dirname(dst), { recursive: true });
      writeFileSync(dst, readFileSync(src));
    }
  }
  const files = walkFiles(pkgDir)
    .map(({ path, sha256 }) => ({ path, sha256 }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const openWord = `'${`${pkgRel}/out`.replaceAll("'", "'\\''")}'`;
  const record: JsonObject = {
    config: { path: relative(dir, configAbs).split(sep).join('/'), sha256: sha(configBytes) },
    from: relative(dir, fromAbs).split(sep).join('/'),
    files,
    open: `rig-review open ${openWord}`,
  };
  version.review_package = record;
  return record;
}
