// Builds a textured 3D person from four photos (front, back, left side, right side),
// entirely on this computer:
//   1. fit the body template (the scanned skin the game uses) to the four cut-outs:
//      proportions, pose, then shape (fit.js);
//   2. use the fitted body as a shape prior to refine each automatic cut-out, and fit
//      again (segment.js refineCut);
//   3. bake one texture that blends all four photos (bake.js).
import { VIEWS } from './views.js';
import { fitBody, priorMask } from './fit.js';
import { bake } from './bake.js';
export { segment } from './segment.js';
export { VIEWS };

const tick = () => new Promise((r) => setTimeout(r, 0));

// opts: { height (m), renderer (THREE.WebGLRenderer), refine?: async (view, priorAt) => updated seg }
export async function reconstruct(segs, opts, progress = () => {}) {
  const { height = 1.75, renderer, refine } = opts;
  progress('Fitting the body to the photos…'); await tick();
  let fit = await fitBody(segs, height, progress);
  if (refine) {
    for (const v of VIEWS) {
      progress(`Refining the ${v} cut-out with the fitted body…`); await tick();
      const seg = segs[v];
      const next = await refine(v, (k, w, h) => priorMask(fit, v, seg, k, w, h));
      if (next) segs = { ...segs, [v]: next };
    }
    progress('Fitting again to the refined cut-outs…'); await tick();
    fit = await fitBody(segs, height, progress);
  }
  progress('Blending the photos into one texture…'); await tick();
  const tex = await bake(fit, segs, renderer);
  return {
    ...tex,
    segs,
    stats: { triangles: fit.idx.length / 3, vertices: fit.pos.length / 3, overlap: fit.overlap, pose: fit.pose, genital: fit.genital },
  };
}
