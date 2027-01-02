// Builds a textured 3D person from four photos (front, back, left side, right side) or
// from frames of a video of the person turning around, entirely on this computer:
//   1. fit the body template (the scanned skin the game uses) to the cut-outs:
//      proportions, pose, then shape (fit.js); for video, first work out which way
//      the person faces in each frame;
//   2. use the fitted body as a shape prior to refine each automatic cut-out, and fit
//      again (segment.js refineCut);
//   3. bake one texture that blends the photos or frames (bake.js).
import { VIEWS, photoViews } from './views.js';
import { fitBody, priorMask } from './fit.js';
import { bake } from './bake.js';
export { segment } from './segment.js';
export { VIEWS, photoViews };

const tick = () => new Promise((r) => setTimeout(r, 0));

// views: [{ key, seg, cam? }]
// opts: { height (m), renderer (THREE.WebGLRenderer), video?: true when the views are
//   frames with unknown angles, refine?: async (index, priorAt) => updated seg | null }
export async function reconstruct(views, opts, progress = () => {}) {
  const { height = 1.75, renderer, refine, video = false } = opts;
  progress(video ? 'Fitting the body to the frames…' : 'Fitting the body to the photos…'); await tick();
  let fit = await fitBody(views, height, progress, { solveYaw: video, refineYaw: video });
  if (refine) {
    const next = fit.views.map((v) => ({ ...v }));
    for (let i = 0; i < next.length; i++) {
      if (next[i].dropped) continue;
      progress(video ? `Refining cut-outs with the fitted body… ${i + 1} of ${next.length}` : `Refining the ${next[i].key} cut-out with the fitted body…`); await tick();
      const seg = await refine(i, (k, w, h) => priorMask(fit, i, k, w, h), fit);
      if (seg) next[i].seg = seg;
    }
    progress('Fitting again to the refined cut-outs…'); await tick();
    fit = await fitBody(next.map(({ dropped, fit: _f, ...v }) => v), height, progress, { refineYaw: video, solveYaw: video, yawMesh: video ? fit.prior : null });
  }
  progress('Blending the photos into one texture…'); await tick();
  const tex = await bake(fit, renderer);
  const used = fit.views.filter((v) => !v.dropped).length;
  return {
    ...tex,
    views: fit.views,
    stats: { nonSkin: tex.nonSkin, triangles: fit.idx.length / 3, vertices: fit.pos.length / 3, overlap: fit.overlap, pose: fit.pose, genital: fit.genital, frames: video ? { total: fit.views.length, used, textured: tex.views } : null },
  };
}
