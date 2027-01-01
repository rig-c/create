import { isObject, memberPath, nonempty } from './prepared-inputs-run.ts';
import { decodeRecordObject } from './record-json.ts';

const validPathText = (value: string): boolean => !value.includes('\0')
  && Buffer.from(value, 'utf8').toString('utf8') === value;

/** Check the wrapper and the retained names. Parts owns interpretation of the layer data. */
export function validLayerReport(bytes: Buffer, members: ReadonlyMap<unknown, unknown>): boolean {
  const { width, height, layers } = decodeRecordObject(bytes);
  return typeof width === 'number' && Number.isSafeInteger(width) && width > 0
    && typeof height === 'number' && Number.isSafeInteger(height) && height > 0
    && Array.isArray(layers) && layers.length > 0 && layers.every(layer => isObject(layer)
      && nonempty(layer.name) && validPathText(layer.name)
      && memberPath(layer.filename) && validPathText(layer.filename)
      && (members.has(layer.filename) || members.has(`parts/${layer.name}.png`)));
}
