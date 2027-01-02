import { declaredPartImages } from './edited-part-inputs.ts';
import { isObject, type Finding } from './check-context.ts';
import { collectReopens, reopenTime } from './reopen.ts';
import type { JsonObject } from './templates.ts';
import { partNamePattern, hex, text, id, date, closed, CorrectionError, fail, correctionFile, correctionJson, draftRecord, bindings } from './corrections-identity.ts';
import { createRequire } from 'node:module';

const requireCore = createRequire(import.meta.url);
const { assertPng } = requireCore('@rig-c/core/png') as { assertPng: (bytes: Uint8Array, label: string) => void };
const { decodePng } = requireCore('@rig-c/core/plate') as { decodePng: (bytes: Uint8Array) => { width: number; height: number; data: Uint8Array } };

function decodePartPng(bytes: Uint8Array, label: string): { width: number; height: number; data: Uint8Array } {
  try {
    assertPng(bytes, label);
    return decodePng(bytes);
  } catch (e) {
    return fail('CORRECTION_PART_IMAGE_MASK_SIZE', `${label}: invalid PNG (${e instanceof Error ? e.message : String(e)})`);
  }
}

export function draftPartBinding(draft: JsonObject, part: string): JsonObject | null {
  if (!isObject(draft.parts) || typeof draft.parts.path !== 'string' || !Array.isArray(draft.parts.files)) return null;
  const expectedPath = `${draft.parts.path}/parts/${part}.png`;
  const match = bindings(draft.parts.files).find(f => f.path === expectedPath && hex(f.sha256));
  return match ?? null;
}

export function validatePartImageArtifact(dir: string, project: JsonObject, record: JsonObject, art: JsonObject, on: JsonObject): number {
  if (record.stage !== 'parts-review' || on.kind !== 'draft') fail('CORRECTION_MALFORMED', 'part-image requires parts-review and a parent draft');
  if (!closed(art, ['kind', 'draft', 'part', 'before', 'after', 'mask', 'tool'], ['added_alpha_texels']) || !id(art.draft) || typeof art.part !== 'string' || !partNamePattern.test(art.part) || !text(art.tool)) {
    fail('CORRECTION_MALFORMED', 'part-image requires {kind,draft,part,before,after,mask,tool}');
  }
  if (art.draft !== on.id) fail('CORRECTION_PART_IMAGE_BEFORE', `artifact.draft ${String(art.draft)} differs from parent draft ${String(on.id)}`);
  const parentDraft = draftRecord(project, on.id);
  const expectedBefore = draftPartBinding(parentDraft, art.part);
  if (!expectedBefore) fail('CORRECTION_PART_IMAGE_BEFORE', `parent draft ${String(on.id)} has no bound part ${art.part}`);
  if (!isObject(art.before) || !closed(art.before, ['path', 'sha256']) || !text(art.before.path) || !hex(art.before.sha256)) {
    fail('CORRECTION_MALFORMED', 'before requires file {path,sha256}');
  }
  const beforeBytes = correctionFile(dir, art.before);
  if (art.before.path !== expectedBefore.path || art.before.sha256 !== expectedBefore.sha256) {
    fail('CORRECTION_PART_IMAGE_BEFORE', `before ${String(art.before.path)} is not parent draft ${String(on.id)}'s bound ${String(expectedBefore.path)}`);
  }
  const afterBytes = correctionFile(dir, art.after);
  const maskBytes = correctionFile(dir, art.mask);
  const beforePng = decodePartPng(beforeBytes, String(art.before.path));
  const afterPng = decodePartPng(afterBytes, String((art.after as JsonObject).path));
  const maskPng = decodePartPng(maskBytes, String((art.mask as JsonObject).path));
  if (maskPng.width !== beforePng.width || maskPng.height !== beforePng.height) {
    fail('CORRECTION_PART_IMAGE_MASK_SIZE', `mask ${String((art.mask as JsonObject).path)} (${maskPng.width}x${maskPng.height}) differs from part ${String(art.before.path)} (${beforePng.width}x${beforePng.height})`);
  }
  if (afterPng.width !== beforePng.width || afterPng.height !== beforePng.height) {
    fail('CORRECTION_PART_IMAGE_MASK_SIZE', `after ${String((art.after as JsonObject).path)} (${afterPng.width}x${afterPng.height}) differs from before ${String(art.before.path)} (${beforePng.width}x${beforePng.height})`);
  }
  const maskData = maskPng.data;
  let hasAlphaVariation = false;
  let hasNonZeroRgb = false;
  for (let i = 0; i < maskData.length; i += 4) {
    const a = maskData[i + 3]!;
    if (a < 255) hasAlphaVariation = true;
    if (a > 0 && (maskData[i]! > 0 || maskData[i + 1]! > 0 || maskData[i + 2]! > 0)) hasNonZeroRgb = true;
  }
  const insideMask = (offset: number): boolean => {
    const a = maskData[offset + 3]!;
    if (a === 0) return false;
    if (hasNonZeroRgb) return maskData[offset]! > 0 || maskData[offset + 1]! > 0 || maskData[offset + 2]! > 0;
    return hasAlphaVariation;
  };
  const beforeData = beforePng.data;
  const afterData = afterPng.data;
  let changedPixels = 0;
  let outsideAt: { x: number; y: number } | null = null;
  let addedAlphaTexels = 0;
  let outsideAlphaTexels = 0;
  for (let y = 0; y < beforePng.height; y++) {
    for (let x = 0; x < beforePng.width; x++) {
      const offset = (y * beforePng.width + x) * 4;
      const bR = beforeData[offset]!, bG = beforeData[offset + 1]!, bB = beforeData[offset + 2]!, bA = beforeData[offset + 3]!;
      const aR = afterData[offset]!, aG = afterData[offset + 1]!, aB = afterData[offset + 2]!, aA = afterData[offset + 3]!;
      if (bR === aR && bG === aG && bB === aB && bA === aA) continue;
      changedPixels++;
      const inside = insideMask(offset);
      if (!inside && outsideAt === null) outsideAt = { x, y };
      if (aA > bA) {
        addedAlphaTexels++;
        if (!inside) outsideAlphaTexels++;
      }
    }
  }
  if (outsideAlphaTexels > 0) {
    fail('CORRECTION_PART_IMAGE_ADDED_ALPHA', `after ${String((art.after as JsonObject).path)} increases alpha at ${outsideAlphaTexels} texel(s) outside mask ${String((art.mask as JsonObject).path)}; keep alpha increases inside the mask`);
  }
  if (outsideAt !== null) {
    fail('CORRECTION_PART_IMAGE_OUTSIDE_MASK', `after ${String((art.after as JsonObject).path)} differs from before ${String(art.before.path)} outside mask ${String((art.mask as JsonObject).path)} at (${outsideAt.x},${outsideAt.y})`);
  }
  if (changedPixels === 0) {
    fail('CORRECTION_PART_IMAGE_BEFORE', `after ${String((art.after as JsonObject).path)} has no pixel changes from before ${String(art.before.path)}`);
  }
  if (art.added_alpha_texels !== undefined && art.added_alpha_texels !== addedAlphaTexels) {
    fail('CORRECTION_PART_IMAGE_ALPHA_COUNT', `artifact.added_alpha_texels for ${String((art.after as JsonObject).path)} must equal ${addedAlphaTexels}; retain the original bytes and record the masked edit again`);
  }
  return addedAlphaTexels;
}

export function partImageResolvingDraft(project: JsonObject, record: JsonObject): JsonObject | null {
  if (!isObject(record.artifact) || record.artifact.kind !== 'part-image' || record.verdict === 'withdrawn') return null;
  const art = record.artifact;
  if (!id(art.draft) || typeof art.part !== 'string' || !isObject(art.after) || !hex(art.after.sha256)) return null;
  const drafts = bindings(project.drafts);
  if (isObject(record.outcome)) {
    if (record.outcome.kind !== 'draft' || record.outcome.id === art.draft) return null;
    const target = drafts.find(d => d.id === (record.outcome as JsonObject).id);
    if (!target) return null;
    const partBinding = draftPartBinding(target, art.part);
    return partBinding && partBinding.sha256 === art.after.sha256 ? target : null;
  }
  const parentIdx = drafts.findIndex(d => d.id === art.draft);
  const candidates = (parentIdx >= 0 ? drafts.slice(parentIdx + 1) : drafts).filter(d =>
    d.id !== art.draft && Number.isFinite(date(d.at)) && date(d.at) >= date(record.at)
  );
  for (let i = candidates.length - 1; i >= 0; i--) {
    const candidate = candidates[i]!;
    const partBinding = draftPartBinding(candidate, art.part);
    if (partBinding && partBinding.sha256 === art.after.sha256) return candidate;
  }
  return null;
}

export function checkUnrecordedPartRepaints(dir: string, project: JsonObject, refusals: Finding[], warnings: Finding[] = []): void {
  if (!Array.isArray(project.drafts)) return;
  const drafts = bindings(project.drafts);
  const corrections = bindings(project.corrections);
  const allPartImage = corrections.filter(c =>
    isObject(c.artifact) && c.artifact.kind === 'part-image'
    && isObject(c.artifact.before) && isObject(c.artifact.after)
    && hex(c.artifact.after.sha256) && c.artifact.before.sha256 !== c.artifact.after.sha256
  );
  const reopens = collectReopens(project, []);
  const firstResolutionTime = (c: JsonObject): number => {
    const art = c.artifact as JsonObject;
    const parentIdx = drafts.findIndex(d => d.id === art.draft);
    for (const d of parentIdx >= 0 ? drafts.slice(parentIdx + 1) : drafts) {
      if (d.id === art.draft || !(date(d.at) >= date(c.at))) continue;
      const pb = draftPartBinding(d, String(art.part));
      if (pb && pb.sha256 === (art.after as JsonObject).sha256) return date(d.at);
    }
    return Infinity;
  };
  const isWithdrawnAt = (c: JsonObject, draftAt: number): boolean =>
    c.verdict === 'withdrawn' && (!Number.isFinite(date(c.withdrawn_at)) || date(c.withdrawn_at) <= draftAt);
  const isSupersededAt = (c: JsonObject, draftAt: number): boolean => {
    const checkUntil = Math.min(draftAt, firstResolutionTime(c));
    const reopenByThen = reopenTime(reopens.filter(r => r.at <= checkUntil), String(c.stage));
    if (date(c.at) <= reopenByThen) return true;
    return corrections.some(r => r.resolves === c.id && r.verdict !== 'withdrawn' && date(r.at) <= draftAt);
  };
  for (const [index, draft] of drafts.entries()) {
    if (!isObject(draft.parts) || typeof draft.parts.path !== 'string' || !Array.isArray(draft.parts.files)) continue;
    const manifestPath = `${draft.parts.path}/parts.json`;
    const manifestBinding = bindings(draft.parts.files).find(f => f.path === manifestPath);
    let declarations: ReturnType<typeof declaredPartImages>;
    try {
      // Never interpret changed, missing or escaping producer bytes. Draft checks
      // already own the corresponding file findings.
      declarations = declaredPartImages(correctionJson(correctionFile(dir, manifestBinding)));
    } catch (error) {
      if (!(error instanceof CorrectionError)) throw error;
      continue;
    }
    for (const { name: partName, edited } of declarations) {
      if (!partNamePattern.test(partName)) continue;
      const pf = draftPartBinding(draft, partName);
      if (!pf) continue;
      const matchingRepaints = allPartImage.filter(c => ((c.artifact as JsonObject).after as JsonObject).sha256 === pf.sha256);
      const draftAt = date(draft.at);
      const covered = matchingRepaints.some(c => {
        if (c.stage !== 'parts-review' || c.path !== 'made' || isWithdrawnAt(c, draftAt) || isSupersededAt(c, draftAt)) return false;
        if (!(date(c.at) <= draftAt)) return false;
        const art = c.artifact as JsonObject;
        if (art.part !== partName || art.draft === draft.id) return false;
        const parent = drafts.slice(0, index).find(prev => prev.id === art.draft);
        if (!parent) return false;
        const parentPf = draftPartBinding(parent, partName);
        return parentPf !== null && isObject(art.before) && art.before.sha256 === parentPf.sha256;
      });
      if (!covered && matchingRepaints.length > 0) {
        const ref = matchingRepaints[0]!;
        const refArt = ref.artifact as JsonObject;
        const parentId = typeof refArt.draft === 'string' ? refArt.draft : '<draft-id>';
        const path = `drafts[${index}].parts.files`;
        if (!refusals.some(r => r.code === 'DRAFT_PART_REPAINT_UNRECORDED' && r.path === path)) {
          refusals.push({
            code: 'DRAFT_PART_REPAINT_UNRECORDED',
            path,
            message: `${path}: part ${partName} (${String(pf.path)}) binds part-image after bytes (${String(pf.sha256)}) from correction ${String(ref.id)} without a live covering part-image correction record; drafts[] is read-only — restore the live masked repaint correction record covering draft ${parentId}, or record new edited parts through assemble.edited_parts with rig-create record parts --from <dir> --config <file>`,
          });
        }
      }
      // Drafts are append-only; the immediately preceding draft is the parent
      // for an unrecorded transition. Compare bound bytes, never producer pixels.
      const parent = drafts[index - 1];
      const before = parent ? draftPartBinding(parent, partName) : null;
      if (!edited || !before || before.sha256 === pf.sha256) continue;
      const exactCoverage = matchingRepaints.some(c => {
        const art = c.artifact as JsonObject;
        return c.stage === 'parts-review' && c.path === 'made'
          && !isWithdrawnAt(c, draftAt) && !isSupersededAt(c, draftAt)
          && date(c.at) <= draftAt && date(c.at) >= date(parent!.at)
          && art.draft === parent!.id && art.part === partName
          && isObject(art.before) && art.before.path === before.path && art.before.sha256 === before.sha256;
      });
      const path = `drafts[${index}].parts.files`;
      // Keep existing known-repaint refusals; the newly detected omission only WARNs.
      if (!exactCoverage && !refusals.some(f => f.code === 'DRAFT_PART_REPAINT_UNRECORDED' && f.path === path)) {
        const finding = {
          code: 'DRAFT_PART_REPAINT_UNRECORDED', path,
          message: `${path}: part ${partName} changed from parent draft ${String(parent!.id)} (${String(before.path)}, ${String(before.sha256)}) to draft ${String(draft.id)} (${String(pf.path)}, ${String(pf.sha256)}) with producer-declared provenance.edited_part but without a live correction covering this exact before/after pair; this warning remains the record of the historical gap, which cannot be corrected retroactively because postdated correction records refuse; preserve history; drafts[] is read-only, so record future edited parts through assemble.edited_parts with rig-create record parts --from <dir> --config <file>`,
        };
        if (!warnings.some(f => f.code === finding.code && f.path === path && f.message === finding.message)) warnings.push(finding);
      }
    }
  }
}
