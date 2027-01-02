/** Bind externally produced figure support without decoding or measuring it. */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from './check-reads.ts';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { asArray, asString, isObject, type Ctx } from './check-context.ts';
import { readObject } from './cg-gates.ts';
import { EXTERNAL_RECEIPT_SPEC, maskReceiptSpec, MASK_RECEIPT_SPECS, verifyMaskReceipt } from './plate-receipt.ts';
import { checkReviewPackages, reviewConfigInputs } from './review-package.ts';
import { refuse } from './refusal.ts';
import type { JsonObject } from './templates.ts';

export const FIGURE_MASK_SINCE = '2026-11-06T00:00:00Z';

/** The busy-ground declaration's place after `<version>.provenance.config`. */
export const FIGURE_MASK_DECLARATION = 'requirements setup_painting.figure_mask';

export const FIGURE_MASK_INPUTS_SINCE = '2026-11-06T00:00:00Z';

export const FIGURE_MASK_MATTE_RECEIPT_SINCE = '2026-11-19T00:00:00Z';

type MaskContext = Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'>;
type MaskFindings = Pick<MaskContext, 'refusals' | 'warnings'>;

function figureMaskRequired(config: JsonObject): boolean {
  const assemble = isObject(config.assemble) ? config.assemble : {};
  return assemble.project === 'visible' && assemble.ground === 'busy';
}

function figureMaskFinding(ctx: MaskFindings, path: string, at: number, code: string, detail: string): void {
  const legacy = !Number.isFinite(at) || at < Date.parse(FIGURE_MASK_SINCE);
  (legacy ? ctx.warnings : ctx.refusals).push({
    code: legacy ? 'FIGURE_MASK_LEGACY' : code, path,
    message: `${path}: ${detail}${legacy ? ` (${code}; record predates ${FIGURE_MASK_SINCE} or has no readable date).` : ''}`,
  });
}

function checkFigureMaskDeclaration(
  config: JsonObject, configPath: string,
  readRequirements: (requirements: string) => ReturnType<typeof readObject> | undefined,
  missing: (detail: string) => void,
): { requirements: string; file: string; mask: { path: string; sha256: string } } | undefined {
  const requirements = asString(config.requirements);
  if (!requirements) {
    missing(`${configPath}: declare requirements with setup_painting.figure_mask`);
    return;
  }
  const req = readRequirements(requirements);
  if (req === undefined) return;
  if (!req.ok) {
    missing(`${requirements}: ${req.why}; retain readable requirements JSON with setup_painting.figure_mask`);
    return;
  }
  const setup = isObject(req.value.setup_painting) ? req.value.setup_painting : {};
  const mask = isObject(setup.figure_mask) ? setup.figure_mask : {};
  if (typeof mask.path !== 'string' || !mask.path.trim() || typeof mask.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(mask.sha256)) {
    missing(`${configPath}: declare setup_painting.figure_mask {path, sha256} in its requirements file, naming the externally produced figure PNG`);
    return;
  }
  return { requirements, file: req.file, mask: { path: mask.path, sha256: mask.sha256 } };
}

/** Check the source declaration and return its report path when applicable. */
export function checkSourceFigureMaskDeclaration(ctx: Pick<MaskContext, 'dir' | 'refusals' | 'warnings'>, version: JsonObject, label: string): string | undefined {
  const provenance = isObject(version.provenance) ? version.provenance : {};
  const binding = isObject(provenance.config) ? provenance.config : {};
  const configPath = asString(binding.path);
  if (!configPath || typeof binding.sha256 !== 'string') return;
  const config = readObject(ctx.dir, resolve(ctx.dir, configPath), binding.sha256);
  if (!config.ok || !figureMaskRequired(config.value)) return;
  const path = `${label}.provenance.config ${FIGURE_MASK_DECLARATION}`;
  const at = typeof version.at === 'string' ? Date.parse(version.at) : Number.NaN;
  checkFigureMaskDeclaration(config.value, configPath,
    requirements => readObject(ctx.dir, resolve(dirname(config.file), requirements), null),
    detail => figureMaskFinding(ctx, path, at, 'FIGURE_MASK_MISSING', detail));
  return path;
}

export function checkFigureMask(ctx: MaskContext): void {
  asArray(ctx.project.versions).forEach((version, index) => {
    if (!isObject(version) || version.kind !== 'rig' || version.pre_interview === true) return;
    const record = version.review_package;
    if (!isObject(record)) return;
    const root = join(ctx.dir, 'derived/review', `v${String(version.n)}`);
    if (!existsSync(root)) return;
    const packagePath = `versions[v${String(version.n)}].review_package`;
    if (ctx.refusals.some(f => f.path.startsWith(packagePath)
      && ['REVIEW_PACKAGE_CHANGED', 'REVIEW_PACKAGE_MALFORMED', 'REVIEW_PACKAGE_INPUT_INVALID'].includes(f.code))) return;
    const files = asArray(record.files).filter(isObject);
    const configEntry = files.find(f => f.path === 'config.json');
    if (typeof configEntry?.sha256 !== 'string') return;
    const provenance = isObject(version.provenance) ? version.provenance : {};
    const config = isObject(provenance.config) ? provenance.config : {};
    const configPath = asString(config.path);
    if (!configPath) return;
    const cfg = readObject(ctx.dir, join(root, 'config.json'), configEntry.sha256);
    if (!cfg.ok || !figureMaskRequired(cfg.value)) return;
    const label = typeof version.n === 'number' ? `versions[v${version.n}]` : `versions[${index}]`;
    const path = `${label}.provenance.config ${FIGURE_MASK_DECLARATION}`;
    const at = typeof version.at === 'string' ? Date.parse(version.at) : Number.NaN;
    const finding = (code: string, detail: string): void => figureMaskFinding(ctx, path, at, code, detail);
    const unbound = (detail: string): void => {
      const old = !Number.isFinite(at) || at < Date.parse(FIGURE_MASK_INPUTS_SINCE);
      (old ? ctx.warnings : ctx.refusals).push({
        code: old ? 'FIGURE_MASK_INPUTS_LEGACY' : 'FIGURE_MASK_INPUT_UNBOUND', path,
        message: `${path}: ${detail}; numbered review packages are read-only — preserve this historical package (or restore its frozen input bindings), and record new rig builds with rig-create record rig --from <dir> --config <file>`,
      });
    };
    const declaration = checkFigureMaskDeclaration(cfg.value, configPath, requirements => {
      let named: JsonObject[];
      let unavailable = false;
      try { named = reviewConfigInputs(record, ctx.dir, Number(version.n), () => {}, () => { unavailable = true; }); }
      catch { return; } // The package checker owns loader and config diagnostics.
      if (unavailable) return;
      const reqPath = relative(root, resolve(root, requirements)).split(sep).join('/');
      const reqEntry = named.find(f => f.path === reqPath);
      if (typeof reqEntry?.sha256 !== 'string') {
        unbound(`requirements ${requirements} has no frozen input binding`);
        return;
      }
      return readObject(ctx.dir, resolve(root, requirements), reqEntry.sha256);
    }, detail => finding('FIGURE_MASK_MISSING', detail));
    if (!declaration) return;
    const { requirements, mask } = declaration;
    const file = resolve(dirname(declaration.file), mask.path);
    const maskPath = relative(root, file).split(sep).join('/');
    const maskEntry = files.find(f => f.path === maskPath);
    if (typeof maskEntry?.sha256 !== 'string') {
      unbound(`figure mask ${mask.path} has no frozen input binding`);
      return;
    }
    let actual: string;
    try { actual = createHash('sha256').update(readFileSync(file)).digest('hex'); }
    catch {
      finding('FIGURE_MASK_CHANGED', `${mask.path}: cannot read the declared PNG; restore the file relative to ${requirements}`);
      return;
    }
    if (actual !== maskEntry.sha256) {
      ctx.refusals.push({ code: 'REVIEW_PACKAGE_CHANGED', path: packagePath, message: `${packagePath}: ${maskPath} differs from its frozen inventory hash; restore the recorded package` });
      return;
    }
    if (actual !== mask.sha256) {
      finding('FIGURE_MASK_CHANGED', `${mask.path}: bytes differ from the declaration; restore the recorded PNG or update its declaration and derived record`);
      return;
    }
    let original = resolve(dirname(resolve(ctx.dir, configPath)), requirements);
    let maskRel = mask.path;
    if (isObject(version.registration) && version.registration.kind === 'frozen-rig/1'
      && isObject(version.registration.path_adapter) && typeof version.registration.path_adapter.path === 'string') {
      const reqSource = version.registration.requirements_source;
      if (isObject(reqSource) && typeof reqSource.source_path === 'string') {
        original = resolve(ctx.dir, reqSource.source_path);
      }
      try {
        const rows = JSON.parse(readFileSync(resolve(ctx.dir, version.registration.path_adapter.path), 'utf8'));
        if (Array.isArray(rows)) {
          const maskRow = rows.find(r => isObject(r) && r.doc === 'requirements' && r.pointer === '/setup_painting/figure_mask/path' && typeof r.before === 'string' && r.after === mask.path);
          if (maskRow) maskRel = maskRow.before as string;
        }
      } catch { /* Handled by registration checks. */ }
    }
    const originalMask = resolve(dirname(original), maskRel);
    const recorded = asArray(ctx.project.derived).filter(isObject).filter(entry =>
      entry.kind === 'prepared-input' && typeof entry.path === 'string'
      && resolve(ctx.dir, entry.path) === originalMask && typeof entry.sha256 === 'string' && entry.sha256.toLowerCase() === mask.sha256);
    const remedy = `${relative(ctx.dir, originalMask)}: record this PNG and its painting with derived add --receipt using ${MASK_RECEIPT_SPECS}`;
    let invalid: { code: string; detail: string } | undefined;
    for (const entry of recorded) {
      const spec = maskReceiptSpec(entry.receipt);
      if (!spec) continue;
      try {
        verifyMaskReceipt(ctx.dir, entry, spec);
        return;
      } catch (error) {
        const code = spec === EXTERNAL_RECEIPT_SPEC ? 'FIGURE_MASK_EXTERNAL_RECEIPT_INVALID' : 'FIGURE_MASK_MATTE_RECEIPT_INVALID';
        invalid ??= { code, detail: (error as Error).message };
      }
    }
    if (invalid !== undefined) {
      ctx.refusals.push({ code: invalid.code, path, message: `${path}: ${invalid.detail}; ${remedy}` });
      return;
    }
    if (at >= Date.parse(FIGURE_MASK_MATTE_RECEIPT_SINCE)) {
      ctx.refusals.push({ code: 'FIGURE_MASK_MATTE_RECEIPT_MISSING', path, message: `${path}: ${remedy}` });
      return;
    }
    const operation = recorded.some(entry => {
      if (typeof entry.operation !== 'string' || !entry.operation.trim()) return false;
      const sources = entry.sources === undefined ? [entry.source] : asArray(entry.sources);
      return sources.length > 0 && sources.every((source) => isObject(source)
        && typeof source.path === 'string' && source.path.trim() !== ''
        && typeof source.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(source.sha256));
    });
    if (operation) {
      ctx.warnings.push({ code: 'FIGURE_MASK_MATTE_RECEIPT_LEGACY', path, message: `${path}: retained figure mask has only operation provenance before ${FIGURE_MASK_MATTE_RECEIPT_SINCE} or has no readable date; ${remedy}` });
    } else {
      finding('FIGURE_MASK_UNRECORDED', `${relative(ctx.dir, originalMask)}: record this PNG and hash with derived add and at least one source; operation names the matte model, alpha >= 128 threshold and foreground plane subtracted (or none)`);
    }
  });
}

/** Apply the same packaged gates at review writer and handoff boundaries. */
export function assertFigureMaskApproval(dir: string, project: JsonObject, version: number): void {
  const selected = { ...project, versions: asArray(project.versions).filter(v => isObject(v) && v.n === version) };
  const ctx: MaskContext = { dir, project: selected, refusals: [], warnings: [] };
  checkReviewPackages(ctx);
  checkFigureMask(ctx);
  const first = ctx.refusals.find(f => f.code.startsWith('FIGURE_MASK_')
    || ['RIG_VERSION_AT_INVALID', 'REVIEW_PACKAGE_CHANGED'].includes(f.code));
  if (first) refuse(first.code, first.message);
}
