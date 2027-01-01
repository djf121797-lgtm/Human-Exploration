// Builds a textured 3D person from four photos (front, back, left side, right side)
// with no external services: each photo is cut out from its background, the four
// silhouettes are carved into a voxel volume (shape from silhouette), a smooth
// surface is extracted (surface nets + Taubin smoothing), and every triangle is
// textured from the photo that sees it most directly and without occlusion.
//
// Frame: metres, +y up (feet at 0), +z = the person's front, +x = the person's left.
// Photo conventions: "left" is a photo of the person's LEFT side (they face your
// left); "right" is a photo of their RIGHT side (they face your right).

export const VIEWS = ['front', 'back', 'left', 'right'];
// Direction from the body toward each camera, and how image u maps onto the body.
const CAM = {
  front: { dir: [0, 0, 1], axis: 0, sign: 1 },  // u → +x
  back: { dir: [0, 0, -1], axis: 0, sign: -1 }, // u → -x
  left: { dir: [1, 0, 0], axis: 2, sign: -1 },  // u → -z (they face your left)
  right: { dir: [-1, 0, 0], axis: 2, sign: 1 }, // u → +z
};

const tick = () => new Promise((r) => setTimeout(r, 0));

import { segment, morph } from './segment.js';
export { segment };

// ------------------------------------------------------------------ reconstruction
// Maps a body point to pixel coordinates of one segmented view.
// Robust to stray specks left in a cut-out: the horizontal centre is the outline's
// centre of mass, and its top and bottom are the rows where 0.05% / 99.95% of its
// pixels have been passed, rather than the first and last pixel.
function projector(seg, height) {
  const { mask, w, h } = seg, rows = new Float64Array(h);
  let n = 0, sx = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { rows[y]++; sx += x; n++; }
  let acc = 0, top = 0, foot = h - 1;
  for (let y = 0; y < h; y++) { acc += rows[y]; if (acc >= n * 0.0005) { top = y; break; } }
  acc = 0;
  for (let y = h - 1; y >= 0; y--) { acc += rows[y]; if (acc >= n * 0.0005) { foot = y; break; } }
  return { s: height / (foot - top + 1), uc: sx / n, foot };
}
function toPixel(view, P, p) {
  const c = CAM[view];
  const u = P.uc + (c.sign * p[c.axis]) / P.s;
  const v = P.foot - p[1] / P.s;
  return [u, v];
}

export async function reconstruct(segs, opts, progress = () => {}) {
  const { height = 1.75, res = 240, smoothing = 20 } = opts;
  const P = Object.fromEntries(VIEWS.map((v) => [v, projector(segs[v], height)]));
  const half = (v) => (Math.max(P[v].uc - segs[v].bbox.x0, segs[v].bbox.x1 - P[v].uc) + 3) * P[v].s;
  const hx = Math.max(half('front'), half('back')), hz = Math.max(half('left'), half('right'));
  const vs = height / res; // voxel size
  const nx = Math.ceil((2 * hx) / vs) + 4, ny = res + 6, nz = Math.ceil((2 * hz) / vs) + 4;
  const ox = -nx * vs / 2, oy = -2 * vs, oz = -nz * vs / 2;
  progress(`Carving ${nx}×${ny}×${nz} voxels from the four silhouettes…`); await tick();

  // Four silhouettes alone give a "visual hull" whose slices are rectangles: at chest
  // height the arms lie over the torso in the side photos, so each arm would get the
  // whole chest depth (a slab) and show the side photo's torso on its outer face.
  // Instead each horizontal slice is built from body-shaped cross-sections:
  //   - the front and back photos give the pieces across the body at that height
  //     (torso, arms, legs) as runs of x;
  //   - the side photos give the depth range (z) and the profile;
  //   - every piece becomes a rounded cross-section (superellipse). The torso (a piece
  //     clearly wider than any other, or the only one) takes the full depth from the
  //     side photos; limbs get a depth about equal to their width, centred in the profile.
  // A voxel must also stay inside all four (slightly dilated) silhouettes.
  const masks = Object.fromEntries(VIEWS.map((v) => [v, morph(segs[v].mask, segs[v].w, segs[v].h, 1)]));
  const inMask = (v, p) => {
    const [u, w] = toPixel(v, P[v], p), S = segs[v], ui = Math.round(u), wi = Math.round(w);
    return ui >= 0 && wi >= 0 && ui < S.w && wi < S.h && masks[v][wi * S.w + ui] === 1;
  };
  const occ = new Uint8Array(nx * ny * nz);
  const at = (i, j, k) => (k * ny + j) * nx + i;
  const xin = new Uint8Array(nx), zin = new Uint8Array(nz), p = [0, 0, 0], EXP = 2.4;
  const maxGap = Math.round(0.04 * height / vs); // about 7 cm
  // In a slice, 1 = both photos of a pair see body, 2 = only one does. The two photos
  // of a pair should agree, so a 2 means one cut-out is wrong:
  //   - a narrow run between two agreed parts is a shadow one cut-out missed: filled;
  //   - a run with no agreed part beside it is a whole part one cut-out lost (say the
  //     back of a dark-haired head): kept;
  //   - a run along the edge of an agreed part is a small disagreement: dropped.
  // A real gap (between the legs, beside an arm) is missing from both and stays.
  const bridge = (row, max) => {
    for (let i = 0; i < row.length; i++) {
      if (row[i] !== 2) { if (row[i] !== 1) row[i] = 0; continue; }
      let e = i; while (e + 1 < row.length && row[e + 1] === 2) e++;
      const l = i > 0 && row[i - 1] === 1, r = e + 1 < row.length && row[e + 1] === 1;
      const ok = (l && r && e - i + 1 <= max) || (!l && !r && e - i + 1 >= 2);
      for (let q = i; q <= e; q++) row[q] = ok ? 1 : 0;
      i = e;
    }
  };
  for (let j = 0; j < ny; j++) {
    p[1] = oy + (j + 0.5) * vs;
    p[2] = 0; for (let i = 0; i < nx; i++) { p[0] = ox + (i + 0.5) * vs; const a0 = inMask('front', p), b0 = inMask('back', p); xin[i] = a0 && b0 ? 1 : a0 || b0 ? 2 : 0; }
    p[0] = 0; for (let k = 0; k < nz; k++) { p[2] = oz + (k + 0.5) * vs; const a0 = inMask('left', p), b0 = inMask('right', p); zin[k] = a0 && b0 ? 1 : a0 || b0 ? 2 : 0; }
    bridge(xin, maxGap); bridge(zin, maxGap);
    let k0 = -1, k1 = -1;
    for (let k = 0; k < nz; k++) if (zin[k]) { if (k0 < 0) k0 = k; k1 = k; }
    if (k0 < 0) continue;
    const pieces = [];
    for (let i = 0; i < nx; i++) if (xin[i]) { const a0 = i; while (i + 1 < nx && xin[i + 1]) i++; pieces.push([a0, i]); }
    if (!pieces.length) continue;
    const widths = pieces.map(([a0, a1]) => a1 - a0 + 1).sort((x, y) => y - x);
    const cz = (k0 + k1) / 2, rzS = (k1 - k0 + 1) / 2;
    for (const [a0, a1] of pieces) {
      const wdt = a1 - a0 + 1, cx = (a0 + a1) / 2, rx = wdt / 2 + 0.5;
      const torso = pieces.length === 1 || (wdt === widths[0] && wdt >= 1.6 * widths[1]);
      const rz = (torso ? rzS : Math.min(rzS, rx * 1.05)) + 0.5;
      for (let i = a0; i <= a1; i++) {
        const dx = Math.abs(i - cx) / rx;
        for (let k = k0; k <= k1; k++) {
          if (!zin[k]) continue;
          if (dx ** EXP + (Math.abs(k - cz) / rz) ** EXP <= 1) occ[at(i, j, k)] = 1;
        }
      }
    }
    if (j % 24 === 0) { progress(`Building the body… ${Math.round((100 * j) / ny)}%`); await tick(); }
  }

  keepLargest(occ, nx, ny, nz);

  // Soften the blocky volume so the surface comes out smooth.
  progress('Smoothing the volume…'); await tick();
  let f = Float32Array.from(occ);
  for (let pass = 0; pass < 3; pass++) f = blur3(f, nx, ny, nz);

  progress('Extracting the surface…'); await tick();
  const mesh = surfaceNets(f, nx, ny, nz, 0.5, [ox, oy, oz], vs);
  if (!mesh.idx.length) throw new Error('The silhouettes do not overlap. Check that all four photos show the whole person, head to feet.');
  progress(`Relaxing ${mesh.idx.length / 3} triangles…`); await tick();
  taubin(mesh, smoothing);
  const nrm = vertexNormals(mesh);

  progress('Projecting the photos onto the surface…'); await tick();
  const tex = await texture(mesh, nrm, segs, P, { occ, nx, ny, nz, ox, oy, oz, vs });
  return { ...tex, stats: { voxels: [nx, ny, nz], triangles: mesh.idx.length / 3, vertices: mesh.pos.length / 3 } };
}

// Keeps the largest 6-connected piece of the volume, so stray bits that happened to
// line up in all four silhouettes don't float around the model.
function keepLargest(occ, nx, ny, nz) {
  const lab = new Int32Array(occ.length), stack = [];
  let id = 0, best = 0, bestN = 0;
  const sxy = nx * ny;
  for (let s = 0; s < occ.length; s++) {
    if (!occ[s] || lab[s]) continue;
    id++; let n = 0; lab[s] = id; stack.push(s);
    while (stack.length) {
      const p = stack.pop(); n++;
      const i = p % nx, j = ((p / nx) | 0) % ny, k = (p / sxy) | 0;
      const nb = [i > 0 ? p - 1 : -1, i < nx - 1 ? p + 1 : -1, j > 0 ? p - nx : -1, j < ny - 1 ? p + nx : -1, k > 0 ? p - sxy : -1, k < nz - 1 ? p + sxy : -1];
      for (const q of nb) if (q >= 0 && occ[q] && !lab[q]) { lab[q] = id; stack.push(q); }
    }
    if (n > bestN) { bestN = n; best = id; }
  }
  for (let p = 0; p < occ.length; p++) if (lab[p] !== best) occ[p] = 0;
}

function blur3(f, nx, ny, nz) {
  const a = new Float32Array(f.length), b = new Float32Array(f.length);
  const at = (i, j, k) => (k * ny + j) * nx + i;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    a[at(i, j, k)] = (f[at(Math.max(0, i - 1), j, k)] + f[at(i, j, k)] + f[at(Math.min(nx - 1, i + 1), j, k)]) / 3;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    b[at(i, j, k)] = (a[at(i, Math.max(0, j - 1), k)] + a[at(i, j, k)] + a[at(i, Math.min(ny - 1, j + 1), k)]) / 3;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++)
    a[at(i, j, k)] = (b[at(i, j, Math.max(0, k - 1))] + b[at(i, j, k)] + b[at(i, j, Math.min(nz - 1, k + 1))]) / 3;
  return a;
}

// Naive surface nets: one vertex per cell that straddles the iso level, placed at
// the average of its edge crossings; one quad per grid edge that crosses the level.
export function surfaceNets(f, nx, ny, nz, iso, o, vs) {
  const at = (i, j, k) => (k * ny + j) * nx + i;
  const vid = new Int32Array((nx - 1) * (ny - 1) * (nz - 1)).fill(-1);
  const cid = (i, j, k) => (k * (ny - 1) + j) * (nx - 1) + i;
  const pos = [];
  const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
  const edgesC = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const val = new Float32Array(8);
  for (let k = 0; k < nz - 1; k++) for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    let inside = 0;
    for (let c = 0; c < 8; c++) { val[c] = f[at(i + corners[c][0], j + corners[c][1], k + corners[c][2])] - iso; if (val[c] > 0) inside++; }
    if (inside === 0 || inside === 8) continue;
    let sx = 0, sy = 0, sz = 0, n = 0;
    for (const [a, b] of edgesC) {
      if ((val[a] > 0) === (val[b] > 0)) continue;
      const t = val[a] / (val[a] - val[b]);
      sx += corners[a][0] + t * (corners[b][0] - corners[a][0]);
      sy += corners[a][1] + t * (corners[b][1] - corners[a][1]);
      sz += corners[a][2] + t * (corners[b][2] - corners[a][2]); n++;
    }
    vid[cid(i, j, k)] = pos.length / 3;
    pos.push(o[0] + (i + 0.5 + sx / n) * vs, o[1] + (j + 0.5 + sy / n) * vs, o[2] + (k + 0.5 + sz / n) * vs);
  }
  const idx = [];
  const quad = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) idx.push(a, b, c, a, c, d); else idx.push(a, c, b, a, d, c); };
  for (let k = 1; k < nz - 1; k++) for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const s0 = f[at(i, j, k)] > iso;
    if (i < nx - 1 && s0 !== f[at(i + 1, j, k)] > iso) // x edge: cells around it in y,z
      quad(vid[cid(i, j - 1, k - 1)], vid[cid(i, j, k - 1)], vid[cid(i, j, k)], vid[cid(i, j - 1, k)], s0);
    if (j < ny - 1 && s0 !== f[at(i, j + 1, k)] > iso)
      quad(vid[cid(i - 1, j, k - 1)], vid[cid(i - 1, j, k)], vid[cid(i, j, k)], vid[cid(i, j, k - 1)], s0);
    if (k < nz - 1 && s0 !== f[at(i, j, k + 1)] > iso)
      quad(vid[cid(i - 1, j - 1, k)], vid[cid(i, j - 1, k)], vid[cid(i, j, k)], vid[cid(i - 1, j, k)], s0);
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}

// Taubin smoothing (shrink-free Laplacian relaxation).
export function taubin({ pos, idx }, iters) {
  const n = pos.length / 3, nb = Array.from({ length: n }, () => new Set());
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { const a = idx[t + e], b = idx[t + ((e + 1) % 3)]; nb[a].add(b); nb[b].add(a); }
  const lists = nb.map((s) => [...s]), tmp = new Float32Array(pos.length);
  const step = (lam) => {
    tmp.set(pos);
    for (let v = 0; v < n; v++) {
      const L = lists[v]; if (!L.length) continue;
      let x = 0, y = 0, z = 0;
      for (const u of L) { x += tmp[u * 3]; y += tmp[u * 3 + 1]; z += tmp[u * 3 + 2]; }
      pos[v * 3] += lam * (x / L.length - tmp[v * 3]);
      pos[v * 3 + 1] += lam * (y / L.length - tmp[v * 3 + 1]);
      pos[v * 3 + 2] += lam * (z / L.length - tmp[v * 3 + 2]);
    }
  };
  for (let i = 0; i < iters; i++) { step(0.5); step(-0.53); }
}

export function vertexNormals({ pos, idx }) {
  const n = new Float32Array(pos.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const wx = pos[c] - pos[a], wy = pos[c + 1] - pos[a + 1], wz = pos[c + 2] - pos[a + 2];
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    for (const v of [a, b, c]) { n[v] += cx; n[v + 1] += cy; n[v + 2] += cz; }
  }
  for (let v = 0; v < n.length; v += 3) { const l = Math.hypot(n[v], n[v + 1], n[v + 2]) || 1; n[v] /= l; n[v + 1] /= l; n[v + 2] /= l; }
  return n;
}

// ------------------------------------------------------------------ texturing
// The photo crop with the background replaced by the person's own edge colours,
// pushed outward in rings, so texels that land just outside the silhouette stay on-colour.
function bleed(S, sx0, sy0, sw, sh, dw, dh) {
  dw = Math.round(dw); dh = Math.round(dh);
  const m = new OffscreenCanvas(S.w, S.h), mg = m.getContext('2d');
  const md = new ImageData(S.w, S.h);
  for (let p = 0; p < S.mask.length; p++) md.data[p * 4 + 3] = S.mask[p] ? 255 : 0;
  mg.putImageData(md, 0, 0);
  const cut = new OffscreenCanvas(dw, dh), cg = cut.getContext('2d');
  cg.drawImage(S.img, sx0, sy0, sw, sh, 0, 0, dw, dh);
  cg.globalCompositeOperation = 'destination-in';
  cg.drawImage(m, sx0 * S.k, sy0 * S.k, sw * S.k, sh * S.k, 0, 0, dw, dh);
  const out = new OffscreenCanvas(dw, dh), og = out.getContext('2d');
  og.drawImage(cut, 0, 0);
  og.globalCompositeOperation = 'destination-over';
  for (let r = 2; r <= 48; r *= 1.5) for (let a = 0; a < 8; a++) og.drawImage(cut, Math.round(r * Math.cos(a * Math.PI / 4)), Math.round(r * Math.sin(a * Math.PI / 4)));
  og.fillStyle = '#808080'; og.fillRect(0, 0, dw, dh);
  return out;
}

// ------------------------------------------------------------------ texturing (atlas)
// The texture atlas holds the four photos side by side at full resolution (cropped
// to the person). Each triangle takes its colour from the best camera that can see it.
async function texture(mesh, nrm, segs, P, grid) {
  const colW = 1024, H = 2048;
  const atlas = new OffscreenCanvas(colW * 4, H), g = atlas.getContext('2d');
  g.fillStyle = '#808080'; g.fillRect(0, 0, atlas.width, H);
  const place = {};
  VIEWS.forEach((v, n) => {
    const S = segs[v], b = S.bbox, pad = 0.03 * (b.y1 - b.y0);
    const sx0 = (b.x0 - pad) / S.k, sy0 = (b.y0 - pad) / S.k, sw = (b.x1 - b.x0 + 2 * pad) / S.k, sh = (b.y1 - b.y0 + 2 * pad) / S.k;
    const sc = Math.min(colW / sw, H / sh), dw = sw * sc, dh = sh * sc, dx = n * colW + (colW - dw) / 2, dy = (H - dh) / 2;
    g.drawImage(bleed(S, sx0, sy0, sw, sh, dw, dh), dx, dy);
    // working-pixel (u, v) → atlas pixel
    place[v] = (u, w) => [dx + ((u / S.k - sx0) * sc), dy + ((w / S.k - sy0) * sc)];
  });

  const { pos, idx } = mesh, T = idx.length / 3;
  const out = new Float32Array(T * 9), nout = new Float32Array(T * 9), uv = new Float32Array(T * 6);
  const { occ, nx, ny, nz, ox, oy, oz, vs } = grid;
  const occAt = (x, y, z) => {
    const i = Math.floor((x - ox) / vs), j = Math.floor((y - oy) / vs), k = Math.floor((z - oz) / vs);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
    return occ[(k * ny + j) * nx + i];
  };
  const visible = (c, d) => { // march from just outside the surface toward the camera
    let x = c[0] + d[0] * vs * 2.5, y = c[1], z = c[2] + d[2] * vs * 2.5;
    for (;;) { const o = occAt(x, y, z); if (o < 0) return true; if (o === 1) return false; x += d[0] * vs; z += d[2] * vs; }
  };
  for (let t = 0; t < T; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const cx = (pos[a * 3] + pos[b * 3] + pos[c * 3]) / 3, cy = (pos[a * 3 + 1] + pos[b * 3 + 1] + pos[c * 3 + 1]) / 3, cz = (pos[a * 3 + 2] + pos[b * 3 + 2] + pos[c * 3 + 2]) / 3;
    const fx = nrm[a * 3] + nrm[b * 3] + nrm[c * 3], fz = nrm[a * 3 + 2] + nrm[b * 3 + 2] + nrm[c * 3 + 2];
    const ranked = VIEWS.map((v) => [v, CAM[v].dir[0] * fx + CAM[v].dir[2] * fz]).sort((p, q) => q[1] - p[1]);
    let view = ranked[0][0];
    for (const [v] of ranked.slice(0, 3)) if (visible([cx, cy, cz], CAM[v].dir)) { view = v; break; }
    const S = segs[view];
    [a, b, c].forEach((vi, e) => {
      const p = [pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]];
      const [u, w] = toPixel(view, P[view], p);
      const [ax, ay] = place[view](u, w);
      out.set(p, t * 9 + e * 3);
      nout.set([nrm[vi * 3], nrm[vi * 3 + 1], nrm[vi * 3 + 2]], t * 9 + e * 3);
      uv[t * 6 + e * 2] = ax / atlas.width; uv[t * 6 + e * 2 + 1] = 1 - ay / H;
    });
    void S;
    if (t % 40000 === 0) await tick();
  }
  return { positions: out, normals: nout, uvs: uv, atlas };
}
