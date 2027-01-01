import { posix, relative, resolve, sep } from 'node:path';
import { readFileSync } from './check-reads.ts';
import { asArray, isObject } from './check-context.ts';
import { literalFile } from './choices-files.ts';
import { configInputBinding, configInputReferences } from './config-inputs.ts';
import { hex64, literal, sha256 } from './current-inventory.ts';
import { decodeRecordObject } from './record-json.ts';
import { RIG_CHECK_REPORT_FILE, RIG_CHECK_REPORT_SPEC } from './rig-check-report.ts';
import type { Json, JsonObject } from './templates.ts';

export function decodeBuildObject(bytes: Buffer, path: string, objectError = `${path} must be a JSON object.`): JsonObject {
  try {
    return decodeRecordObject(bytes);
  } catch (error) {
    if (error instanceof Error && error.message === 'expected a JSON object') throw new Error(objectError);
    throw new Error(`${path}: expected valid UTF-8 JSON`);
  }
}

export function buildInputBindings(value: Json | undefined): Map<string, string> {
  const invalid = () => new Error('Restore the bound rig inputs and resolve any recorded Parts dependency before replaying a combined build.');
  if (!Array.isArray(value)) throw invalid();
  const bindings = new Map<string, string>();
  for (const row of value) {
    if (!isObject(row) || !literal(row.path) || !hex64(row.sha256)) throw invalid();
    const previous = bindings.get(row.path);
    if (previous !== undefined && previous !== row.sha256) throw invalid();
    bindings.set(row.path, row.sha256);
  }
  return bindings;
}

export function retainedRigBuildSpelling(root: string, rigRoot: string, node: JsonObject, run: JsonObject, config: string, configDigest: Json | undefined) {
  const rel = `check/${RIG_CHECK_REPORT_FILE}`;
  const path = `${rigRoot}/${rel}`;
  const binding = node.report;
  if (!isObject(binding) || binding.path !== path || typeof binding.sha256 !== 'string'
    || !asArray(node.files).some(file => isObject(file) && file.path === path && file.sha256 === binding.sha256)
    || !asArray(run.outputs).some(file => isObject(file) && file.path === rel && file.sha256 === binding.sha256)) {
    throw new Error(`${path}: the check report is not bound by current.rig.report, the rig inventory and build-run.json.`);
  }
  const bytes = readFileSync(literalFile(root, path));
  if (sha256(bytes) !== binding.sha256) throw new Error(`${path}: the check report differs from its bound SHA-256.`);
  const report = decodeBuildObject(bytes, path, 'expected a Parts check report object');
  if (report.spec !== RIG_CHECK_REPORT_SPEC || !isObject(report.config) || report.config.sha256 !== configDigest
    || typeof report.config.path !== 'string') {
    throw new Error(`${path}: the check report has no original --config spelling for the bound rig config.`);
  }

  // Parts' build report keeps raw --config. Its build argv stores paths from --out.
  const argv = run.argv as string[];
  const configIndex = argv.indexOf('--config') + 1;
  const spelling = report.config.path;
  const evidence = { path, sha256: binding.sha256 };
  if (spelling === argv[configIndex]) return { evidence };
  if (spelling.startsWith('--') || /[\\:\0]/.test(spelling) || spelling.split('/').includes('..')
    || posix.normalize(spelling) !== config) {
    throw new Error(`${path}: the original --config spelling does not identify the bound config from the project root or output directory.`);
  }
  return { evidence, rootConfig: { index: configIndex, spelling } };
}

export function verifyBuildConfigInputs(root: string, config: string, explicitRequirements: string | undefined,
  bindings: ReadonlyMap<string, string>): void {
  const configSpec = decodeBuildObject(readFileSync(literalFile(root, config)), config);
  let requirements = explicitRequirements;
  const check = (ref: { at: string; value: string }): void => {
    const input = configInputBinding(root, config, ref);
    const declared = relative(root, resolve(root, posix.dirname(config), ref.value)).split(sep).join('/');
    if ((input.directory ?? input.path) !== declared || bindings.get(input.path) !== input.sha256) {
      throw new Error(`Recover the exact recorded binding for config.${ref.at} (${declared}).`);
    }
    if (ref.at === 'requirements') {
      if (explicitRequirements !== undefined && sha256(readFileSync(literalFile(root, explicitRequirements))) !== input.sha256) {
        throw new Error('--requirements differs from config.requirements, which Parts reads when both are given.');
      }
      // Build uses the config-relative requirements file when both names agree.
      requirements = input.path;
    }
  };
  for (const ref of configInputReferences(root, configSpec)) check(ref);

  const assemble = isObject(configSpec.assemble) ? configSpec.assemble : {};
  // The build receipt stamps only CLI alternate tuples. A config alternate
  // can supply an independent wrapper, so its decoded leaves cannot be
  // attested by the same argv replay.
  const hasUnder = (cuts: Json | undefined): boolean =>
    asArray(cuts).some(cut => isObject(cut) && cut.under !== undefined);
  for (const [i, alt] of asArray(assemble.alternates).entries()) {
    if (isObject(alt) && (['source', 'full', 'head', 'skeleton'].some(key => alt[key] !== undefined) || hasUnder(alt.cuts))) {
      throw new Error(`config.assemble.alternates[${i}] declares additional build inputs outside the CLI receipt inventory.`);
    }
  }
  const unverified = [
    ['assemble.take', asArray(assemble.take).length > 0],
    ['assemble.cuts[].under', hasUnder(assemble.cuts)],
    ['depth.full/head', isObject(configSpec.depth) && (configSpec.depth.full !== undefined || configSpec.depth.head !== undefined)],
    ['limbs.*.segments[].cap', isObject(configSpec.limbs) && Object.values(configSpec.limbs).some(limb => isObject(limb)
      && asArray(limb.segments).some(segment => isObject(segment) && segment.cap !== undefined))],
    ['assemble.editor_receipts', isObject(assemble.editor_receipts) && asArray(assemble.editor_receipts.receipts).length > 0],
  ].find(([, present]) => present);
  if (unverified) throw new Error(`config.${unverified[0]} needs an independently verified build input closure.`);
  if (requirements === undefined) return;
  const req = decodeBuildObject(readFileSync(literalFile(root, requirements)), requirements);
  if (!isObject(req.setup_painting)) return;
  for (const name of ['figure_mask', 'backdrop']) {
    const image = req.setup_painting[name];
    if (!isObject(image) || typeof image.path !== 'string') continue;
    const file = relative(root, resolve(root, posix.dirname(requirements), image.path)).split(sep).join('/');
    check({ at: `requirements.setup_painting.${name}.path`, value: posix.relative(posix.dirname(config), file) });
  }
}
