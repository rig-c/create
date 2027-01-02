/** Bind the producer's published receipt bytes, without repeating its measurements. */
import { dirname, posix, resolve } from 'node:path';
import { asArray, isObject, type Ctx } from './check-context.ts';
import { hash, hex, lowercaseHash, parseReceipt, receiptBytes, relativePath, type ReceiptFile } from './plate-receipt-files.ts';
import { EXTERNAL_RECEIPT_SPEC, KNOWN_SPECS, MATTE_RECEIPT_SPEC, PLATE_SPEC, verifyExternalReport, verifyMatteReport, verifyPlateReport, type MaskReceiptSpec } from './plate-receipt-reports.ts';
import type { Json, JsonObject } from './templates.ts';

export { EXTERNAL_RECEIPT_SPEC, MASK_RECEIPT_SPECS, MATTE_RECEIPT_SPEC } from './plate-receipt-reports.ts';

export const PLATE_RECEIPT_SINCE = '2026-11-08T00:00:00Z';

const RECEIPTS = {
  [PLATE_SPEC]: {
    verify: verifyPlateReport,
    code: 'PLATE_RECEIPT_INVALID',
    remedy: 'restore the producer receipt and record its painting, mask and output with derived add --receipt',
  },
  [MATTE_RECEIPT_SPEC]: {
    verify: verifyMatteReport,
    code: 'MATTE_RECEIPT_INVALID',
    remedy: 'restore the producer receipt and its painting, raw mask and output, then record with derived add --receipt',
  },
  [EXTERNAL_RECEIPT_SPEC]: {
    verify: verifyExternalReport,
    code: 'EXTERNAL_RECEIPT_INVALID',
    remedy: 'restore the producer receipt, painting and mask, then record with derived add --receipt',
  },
};
type ReceiptSpec = keyof typeof RECEIPTS;
const knownSpec = (spec: unknown): spec is ReceiptSpec => typeof spec === 'string' && Object.hasOwn(RECEIPTS, spec);

/** Read once by spec, and bind the original JSON bytes. Also used by the derived writer. */
export function readDerivedReceipt(dir: string, path: string) {
  const bytes = receiptBytes(dir, path);
  const value = parseReceipt(bytes);
  if (!isObject(value) || !knownSpec(value.spec)) throw Error(`receipt spec must be ${KNOWN_SPECS}`);
  return { binding: { path, sha256: hash(bytes), spec: value.spec }, report: value };
}

function verifyReceipt(dir: string, entry: JsonObject, spec: ReceiptSpec): void {
  const record = entry.receipt;
  if (!isObject(record) || typeof record.path !== 'string' || !hex(record.sha256)) {
    throw Error('receipt needs path, sha256 and spec');
  }
  if (record.spec !== spec) throw Error(`receipt needs ${spec}; accepted derived receipt specs are ${KNOWN_SPECS}`);
  const { binding, report } = readDerivedReceipt(dir, record.path);
  if (binding.spec !== record.spec) throw Error(`receipt file spec ${binding.spec} differs from the bound ${record.spec}`);
  if (binding.sha256 !== record.sha256.toLowerCase()) throw Error('receipt bytes differ from the recorded sha256');
  RECEIPTS[spec].verify({ asArray, isObject }, dir, entry, dirname(resolve(dir, record.path)), report);
}

function checkReceipt(ctx: Pick<Ctx, 'dir' | 'refusals'>, entry: JsonObject, at: string, spec: ReceiptSpec): void {
  if (entry.receipt === undefined) return;
  try { verifyReceipt(ctx.dir, entry, spec); }
  catch (error) {
    const { code, remedy } = RECEIPTS[spec];
    const path = `${at}.receipt`;
    ctx.refusals.push({ code, path, message: `${path}: ${(error as Error).message}; ${remedy}` });
  }
}

export function checkDerivedReceipt(ctx: Pick<Ctx, 'dir' | 'refusals'>, entry: JsonObject, at: string): void {
  const spec = isObject(entry.receipt) ? entry.receipt.spec : undefined;
  checkReceipt(ctx, entry, at, knownSpec(spec) ? spec : PLATE_SPEC);
}

/** Scene plate callers continue to require a plate receipt. */
export function checkPlateReceipt(ctx: Pick<Ctx, 'dir' | 'refusals'>, entry: JsonObject, at: string): void {
  checkReceipt(ctx, entry, at, PLATE_SPEC);
}

export function maskReceiptSpec(receipt: Json | undefined): MaskReceiptSpec | undefined {
  const spec = isObject(receipt) ? receipt.spec : undefined;
  return spec === MATTE_RECEIPT_SPEC || spec === EXTERNAL_RECEIPT_SPEC ? spec : undefined;
}

export function verifyMaskReceipt(dir: string, entry: JsonObject, spec: MaskReceiptSpec): void {
  verifyReceipt(dir, entry, spec);
}

/** Sibling files sealed by a derived receipt (such as matte's raw_output) that are not already top-level entry fields. */
export function derivedReceiptExtraBindings(entry: JsonObject, report: JsonObject | undefined): ReceiptFile[] {
  const receipt = entry.receipt;
  if (!isObject(receipt) || typeof receipt.path !== 'string' || !relativePath(receipt.path)) return [];
  if (report?.spec !== MATTE_RECEIPT_SPEC || !isObject(report.raw_output)) return [];
  const raw = report.raw_output;
  if (!relativePath(raw.path) || !lowercaseHash(raw.sha256)) return [];
  const base = posix.dirname(receipt.path);
  const resolved = posix.normalize(base === '.' ? raw.path : `${base}/${raw.path}`);
  if (!resolved || resolved === '.' || resolved === '..' || resolved.startsWith('../') || posix.isAbsolute(resolved)) return [];
  return [{ path: resolved, sha256: raw.sha256 }];
}

/** Scene plate registrations are the recorded discriminator. Earliest registration dates the rule. */
export function checkPlateRegistrations(ctx: Pick<Ctx, 'dir' | 'project' | 'refusals' | 'warnings'>): void {
  const earliest = new Map<number, number>();
  for (const scene of asArray(ctx.project.scenes)) {
    if (!isObject(scene) || typeof scene.path !== 'string' || !hex(scene.sha256) || typeof scene.at !== 'string' || !Number.isFinite(Date.parse(scene.at))) continue;
    let doc: JsonObject;
    try {
      const bytes = receiptBytes(ctx.dir, scene.path);
      if (hash(bytes) !== scene.sha256.toLowerCase()) continue;
      const value = JSON.parse(bytes.toString('utf8')) as Json;
      if (!isObject(value)) continue;
      doc = value;
    } catch { continue; } // The scene checker reports missing or changed scene documents.
    for (const plate of asArray(doc.plates)) {
      if (!isObject(plate) || !isObject(plate.registered) || plate.registered.kind !== 'derived' || typeof plate.registered.ref !== 'string') continue;
      const match = /^derived\[(\d+)\]$/.exec(plate.registered.ref);
      if (!match) continue;
      const index = Number(match[1]);
      const entry = asArray(ctx.project.derived)[index];
      if (!isObject(entry) || plate.path !== entry.path || plate.sha256 !== entry.sha256) continue;
      earliest.set(index, Math.min(earliest.get(index) ?? Infinity, Date.parse(scene.at)));
    }
  }
  for (const [index, first] of earliest) {
    const entry = asArray(ctx.project.derived)[index] as JsonObject;
    if (entry.receipt !== undefined) {
      if (maskReceiptSpec(entry.receipt)) checkPlateReceipt(ctx, entry, `derived[${index}]`);
      continue;
    }
    const path = `derived[${index}].receipt`;
    const findings = first < Date.parse(PLATE_RECEIPT_SINCE) ? ctx.warnings : ctx.refusals;
    findings.push({ code: 'PLATE_RECEIPT_MISSING', path, message: `${path}: scene-registered derived plate has no producer receipt; record the plate with derived add --receipt` });
  }
}
