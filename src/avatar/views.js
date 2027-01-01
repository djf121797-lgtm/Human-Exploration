// The four photo views and how a body point maps to a photo's pixels.
//
// Frame: metres, +y up (feet at 0), +z = the person's front, +x = the person's left.
// Photo conventions: "left" is a photo of the person's LEFT side (they face your
// left); "right" is a photo of their RIGHT side (they face your right).
// Photos are treated as orthographic (a distant camera), each scaled so the person's
// outline spans the height entered, and centred on the outline's centre of mass.

export const VIEWS = ['front', 'back', 'left', 'right'];
export const CAM = {
  front: { dir: [0, 0, 1], axis: 0, sign: 1 },  // image u → +x
  back: { dir: [0, 0, -1], axis: 0, sign: -1 }, // u → -x
  left: { dir: [1, 0, 0], axis: 2, sign: -1 },  // u → -z
  right: { dir: [-1, 0, 0], axis: 2, sign: 1 }, // u → +z
};

// Robust to stray specks left in a cut-out: the horizontal centre is the outline's
// centre of mass, and its top and bottom are the rows where 0.05% / 99.95% of its
// pixels have been passed, rather than the first and last pixel.
export function projector(seg, height) {
  const { mask, w, h } = seg, rows = new Float64Array(h);
  let n = 0, sx = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { rows[y]++; sx += x; n++; }
  let acc = 0, top = 0, foot = h - 1;
  for (let y = 0; y < h; y++) { acc += rows[y]; if (acc >= n * 0.0005) { top = y; break; } }
  acc = 0;
  for (let y = h - 1; y >= 0; y--) { acc += rows[y]; if (acc >= n * 0.0005) { foot = y; break; } }
  return { s: height / (foot - top + 1), uc: sx / n, foot, top };
}

// Body point → pixel (u, v) in the segmentation's pixel grid.
export function toPixel(view, P, p) {
  const c = CAM[view];
  return [P.uc + (c.sign * p[c.axis]) / P.s, P.foot - p[1] / P.s];
}
