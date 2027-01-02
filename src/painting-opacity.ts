import { createRequire } from 'node:module';
import type { Finding } from './check-context.ts';
import { shellWord } from './job-acts.ts';
import { refuse } from './refusal.ts';

export const INPUT_PAINTING_BORDER_TRANSPARENT = 'INPUT_PAINTING_BORDER_TRANSPARENT';
export const INPUT_PAINTING_BORDER_SINCE = '2026-12-03T00:00:00Z';
export const FLATTEN_PAINTING = 'flatten-painting';

export interface CanvasSize { width: number; height: number }
interface PaintingPng extends CanvasSize { data: Uint8Array }

const requireCore = createRequire(import.meta.url);
const { assertPng } = requireCore('@rig-c/core/png') as { assertPng: (bytes: Uint8Array, label: string) => void };
const { decodePng, PNG_SIGNATURE } = requireCore('@rig-c/core/plate') as {
  decodePng: (bytes: Uint8Array) => PaintingPng;
  PNG_SIGNATURE: Uint8Array;
};

function readPaintingPng(bytes: Uint8Array): PaintingPng | undefined {
  try {
    // Core's decoder expects a PNG; validate its container before decoding.
    assertPng(bytes, 'painting');
    return decodePng(bytes);
  } catch {
    return undefined;
  }
}

export function transparentPaintingBorder(bytes: Uint8Array): CanvasSize | undefined {
  const png = readPaintingPng(bytes);
  if (!png) return;
  const { width, height, data } = png;
  const transparentAt = (x: number, y: number) => data[(y * width + x) * 4 + 3]! < 255;
  for (let x = 0; x < width; x++) {
    if (transparentAt(x, 0) || transparentAt(x, height - 1)) return { width, height };
  }
  for (let y = 1; y < height - 1; y++) {
    if (transparentAt(0, y) || transparentAt(width - 1, y)) return { width, height };
  }
}

export function opaquePaintingCanvas(bytes: Uint8Array): CanvasSize | undefined {
  const png = readPaintingPng(bytes);
  if (!png) return;
  const { width, height, data } = png;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) return;
  }
  return { width, height };
}

export function paintingBorderWarning(dir: string, painting: string): Finding {
  const copy = painting === 'inputs/painting-opaque.png' ? 'inputs/painting-flattened.png' : 'inputs/painting-opaque.png';
  const source = painting.startsWith('-') ? `./${painting}` : painting;
  const command = `rig-create derived add ${shellWord(dir)} --source ${shellWord(source)} --file ${copy} --operation ${FLATTEN_PAINTING}`;
  return { code: INPUT_PAINTING_BORDER_TRANSPARENT, path: 'painting',
    message: `painting: ${shellWord(painting)} has transparent or translucent edge pixels. Keep the original unchanged. Flatten a copy onto a plain light background without changing the canvas size. Save it at a path the project can commit, such as ${copy}; if that name is occupied, choose an unused path and update --file. Then record the fully opaque PNG with: ${command}` };
}

/** Require the PNG signature and apply the border cutoff for new painting declarations. */
export function paintingRegistrationNotice(dir: string, painting: string, bytes: Uint8Array, now: number, registeredAt?: string): string | undefined {
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    refuse('INPUT_PAINTING_NOT_PNG', `painting: ${shellWord(painting)} is missing the PNG signature. Register a flattened PNG as the painting and register the PSD as the layered input.`);
  }
  if (!transparentPaintingBorder(bytes)) return;
  const cutoff = Date.parse(INPUT_PAINTING_BORDER_SINCE);
  const registeredBeforeCutoff = registeredAt !== undefined && Date.parse(registeredAt) < cutoff;
  if (now >= cutoff && !registeredBeforeCutoff) {
    refuse('INPUT_PAINTING_BORDER_NOT_OPAQUE', `painting: ${shellWord(painting)} has transparent or translucent edge pixels. Flatten a copy onto a plain light background without changing the canvas size, then register the flattened file under a new source name with init --painting or input add --painting.`);
  }
  const { code, message } = paintingBorderWarning(dir, painting);
  return `WARN ${code}: ${message}`;
}
