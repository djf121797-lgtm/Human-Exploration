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

// ------------------------------------------------------------------ segmentation
// Cut the person out: transparent pixels are background; otherwise pixels close to
// the colour of the image border are background. Keeps the largest blob and fills holes.
export function segment(img, threshold = 38, workH = 720) {
  const k = Math.min(1, workH / img.height);
  const w = Math.round(img.width * k), h = Math.round(img.height * k);
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  let hasAlpha = false;
  for (let i = 3; i < d.length; i += 4 * 97) if (d[i] < 250) { hasAlpha = true; break; }

  // background colour: median of the border pixels
  const rs = [], gs = [], bs = [];
  const bw = Math.max(2, Math.round(Math.min(w, h) * 0.02));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x >= bw && x < w - bw && y >= bw && y < h - bw) continue;
    if ((x + y) % 3) continue;
    const i = (y * w + x) * 4; rs.push(d[i]); gs.push(d[i + 1]); bs.push(d[i + 2]);
  }
  const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  const bg = [med(rs), med(gs), med(bs)];

  let m = new Uint8Array(w * h);
  for (let p = 0, i = 0; p < m.length; p++, i += 4) {
    if (hasAlpha) { m[p] = d[i + 3] > 127 ? 1 : 0; continue; }
    const dr = d[i] - bg[0], dg = d[i + 1] - bg[1], db = d[i + 2] - bg[2];
    m[p] = Math.sqrt(0.3 * dr * dr + 0.59 * dg * dg + 0.11 * db * db) > threshold ? 1 : 0;
  }
  m = morph(morph(m, w, h, 0), w, h, 1); // open: remove speckles
  m = largestBlob(m, w, h);
  m = fillHoles(m, w, h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) throw new Error('No person found in the photo. Try a plainer background or change the background sensitivity.');
  return { mask: m, w, h, k, img, bbox: { x0, y0, x1, y1 }, bg };
}
function morph(m, w, h, dilate) {
  const o = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = dilate ? 0 : 1;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      const s = xx < 0 || yy < 0 || xx >= w || yy >= h ? 0 : m[yy * w + xx];
      if (dilate) v |= s; else v &= s;
    }
    o[y * w + x] = v;
  }
  return o;
}
function largestBlob(m, w, h) {
  const lab = new Int32Array(m.length), stack = [];
  let best = 0, bestN = 0, id = 0;
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || lab[s]) continue;
    id++; let n = 0; stack.push(s); lab[s] = id;
    while (stack.length) {
      const p = stack.pop(); n++;
      const x = p % w, y = (p / w) | 0;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1])
        if (q >= 0 && m[q] && !lab[q]) { lab[q] = id; stack.push(q); }
    }
    if (n > bestN) { bestN = n; best = id; }
  }
  const o = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) o[p] = lab[p] === best ? 1 : 0;
  return o;
}
function fillHoles(m, w, h) {
  const out = new Uint8Array(m.length).fill(1), stack = [];
  const seed = (p) => { if (!m[p] && out[p]) { out[p] = 0; stack.push(p); } };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  while (stack.length) {
    const p = stack.pop(), x = p % w, y = (p / w) | 0;
    if (x > 0) seed(p - 1); if (x < w - 1) seed(p + 1); if (y > 0) seed(p - w); if (y < h - 1) seed(p + w);
  }
  return out;
}

// ------------------------------------------------------------------ reconstruction
// Maps a body point to pixel coordinates of one segmented view.
function projector(seg, height) {
  const { bbox } = seg, s = height / (bbox.y1 - bbox.y0 + 1); // metres per pixel
  const uc = (bbox.x0 + bbox.x1) / 2;
  return { s, uc, foot: bbox.y1 };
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
  const half = (v) => ((segs[v].bbox.x1 - segs[v].bbox.x0) / 2 + 3) * P[v].s;
  const hx = Math.max(half('front'), half('back')), hz = Math.max(half('left'), half('right'));
  const vs = height / res; // voxel size
  const nx = Math.ceil((2 * hx) / vs) + 4, ny = res + 6, nz = Math.ceil((2 * hz) / vs) + 4;
  const ox = -nx * vs / 2, oy = -2 * vs, oz = -nz * vs / 2;
  progress(`Carving ${nx}×${ny}×${nz} voxels from the four silhouettes…`); await tick();

  // A voxel is kept only if it falls inside all four silhouettes (masks are dilated
  // a little so small scale differences between the photos don't eat the body).
  const masks = Object.fromEntries(VIEWS.map((v) => [v, morph(segs[v].mask, segs[v].w, segs[v].h, 1)]));
  const occ = new Uint8Array(nx * ny * nz);
  const at = (i, j, k) => (k * ny + j) * nx + i;
  const p = [0, 0, 0];
  for (let k = 0; k < nz; k++) {
    p[2] = oz + (k + 0.5) * vs;
    for (let j = 0; j < ny; j++) {
      p[1] = oy + (j + 0.5) * vs;
      for (let i = 0; i < nx; i++) {
        p[0] = ox + (i + 0.5) * vs;
        let inside = 1;
        for (const v of VIEWS) {
          const [u, w] = toPixel(v, P[v], p), S = segs[v];
          const ui = Math.round(u), wi = Math.round(w);
          if (ui < 0 || wi < 0 || ui >= S.w || wi >= S.h || !masks[v][wi * S.w + ui]) { inside = 0; break; }
        }
        occ[at(i, j, k)] = inside;
      }
    }
    if (k % 8 === 0) { progress(`Carving voxels… ${Math.round((100 * k) / nz)}%`); await tick(); }
  }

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
