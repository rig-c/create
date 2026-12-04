/** Core's compiler Rule 4 allows a last key one 60 Hz frame early. Its per-key
 * check allows a float32 step beyond the declaration (compile.ts and timelines.ts). */
export function matchesPackedDuration(declared: number, packed: number): boolean {
  const step = declared === 0 ? 0 : 2 ** (Math.floor(Math.log2(declared)) - 23);
  return packed >= declared - 1 / 60 - step && packed <= declared + step;
}
