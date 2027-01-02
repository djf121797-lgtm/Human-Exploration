// The camera views (four photos, or many video frames) and how a body point maps to
// an image's pixels.
//
// Frame: metres, +y up (feet at 0), +z = the person's front, +x = the person's left.
// Photo conventions: "left" is a photo of the person's LEFT side (they face your
// left); "right" is a photo of their RIGHT side (they face your right).
// Images are treated as orthographic (a distant camera), each scaled so the person's
// outline spans the height entered, and centred on the outline's centre of mass.

export const VIEWS = ['front', 'back', 'left', 'right'];
// yaw: where the camera stands, in degrees around the person, counter-clockwise seen
// from above starting in front (90 = at their left side).
export const YAW = { front: 0, left: 90, back: 180, right: 270 };
// dir: from the person toward the camera; u: the body direction that runs left to
// right across the image.
export function camera(yaw) {
  const a = (yaw * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a);
  return { yaw, dir: [s, 0, c], u: [c, 0, -s] };
}
export const CAM = Object.fromEntries(VIEWS.map((v) => [v, camera(YAW[v])]));
// the four photos as a list of views, the form the fitting and baking take
export const photoViews = (segs) => VIEWS.map((v) => ({ key: v, seg: segs[v], cam: CAM[v] }));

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
export function toPixel(cam, P, p) {
  return [P.uc + (cam.u[0] * p[0] + cam.u[2] * p[2]) / P.s, P.foot - p[1] / P.s];
}
