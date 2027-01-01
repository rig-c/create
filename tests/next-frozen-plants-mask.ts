/** Binary draft mask with an opaque white top half and opaque black bottom half. */
export function figureMask() {
  const W = 128;
  const H = 128;
  const figureRgba = new Uint8Array(W * H * 4);
  const expectedInside = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) {
    const inside = p < (W * H) / 2 ? 1 : 0;
    expectedInside[p] = inside;
    const v = inside === 1 ? 255 : 0;
    figureRgba[p * 4] = v;
    figureRgba[p * 4 + 1] = v;
    figureRgba[p * 4 + 2] = v;
    figureRgba[p * 4 + 3] = 255;
  }
  return { W, H, figureRgba, expectedInside };
}
