// Cuts a person out of a photo with an ordinary (even busy) background, locally.
//
// GrabCut-style: colour models (Gaussian mixtures) are fitted for the person and for
// the background, each pixel gets a cost for being either, and an edge-aware smoothing
// step (mean-field on a contrast-sensitive Potts model) pulls neighbouring pixels of
// similar colour to the same answer while letting strong image edges separate them.
// The fit and the labelling alternate a few times.
//
// Guidance, all in fractions of the image size:
//   rect    {x0,y0,x1,y1}: everything outside is background for certain. Changing it
//           re-runs the automatic cut-out.
//   strokes [{mode:'keep'|'remove', r, pts:[[x,y],...], smart}]: paint applied on top
//           of the automatic result, only where brushed (the automatic cut-out is
//           cached per box, so brushing never re-runs it). A smart stroke paints only
//           the pixels under the brush that match the colour under its centre and
//           aren't across a strong edge, so a big brush can be dragged along an edge.
// Photos with real transparency skip all this and use their alpha channel.

export const DEFAULT_RECT = { x0: 0.08, y0: 0.005, x1: 0.92, y1: 0.995 };
const K = 5;

export function segment(img, { rect = DEFAULT_RECT, strokes = [], workH = 600, paintH = 2400, cache = {} } = {}) {
  const key = JSON.stringify(rect) + workH + '/' + paintH;
  if (cache.img !== img || cache.key !== key) Object.assign(cache, { img, key, auto: upscale(autoCut(img, rect, workH), img, paintH) });
  const { w, h, k } = cache.auto, m = cache.auto.mask.slice(), N = w * h;
  if (strokes.some((st) => st.smart) && (!cache.pix || cache.pix.w !== w)) {
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h); cache.pix = { w, d: g.getImageData(0, 0, w, h).data };
  }
  const T = paint(w, h, strokes, cache.pix?.d);
  for (let p = 0; p < N; p++) if (T[p] === 1) m[p] = 1; else if (T[p] === 3) m[p] = 0;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) throw new Error('No person found. Open "Edit cut-out" and draw a box around the person.');
  return { mask: m, w, h, k, img, bbox: { x0, y0, x1, y1 }, rect, strokes };
}

// The automatic cut-out runs at a modest size for speed; brushing needs finer pixels
// when zoomed in, so its mask is scaled up smoothly (edges interpolated, then cut at 50%).
function upscale(a, img, paintH) {
  const k = Math.min(1, paintH / img.height);
  const w = Math.max(8, Math.round(img.width * k)), h = Math.max(8, Math.round(img.height * k));
  if (h <= a.h) return a;
  const src = new OffscreenCanvas(a.w, a.h), sg = src.getContext('2d');
  const id = new ImageData(a.w, a.h);
  for (let p = 0; p < a.mask.length; p++) id.data[p * 4 + 3] = a.mask[p] ? 255 : 0;
  sg.putImageData(id, 0, 0);
  const dst = new OffscreenCanvas(w, h), dg = dst.getContext('2d', { willReadFrequently: true });
  dg.imageSmoothingQuality = 'high';
  dg.drawImage(src, 0, 0, w, h);
  const d = dg.getImageData(0, 0, w, h).data, mask = new Uint8Array(w * h);
  for (let p = 0; p < mask.length; p++) mask[p] = d[p * 4 + 3] >= 128 ? 1 : 0;
  return { mask, w, h, k };
}

// Re-runs the colour-model cut-out with the fitted body's outline as a shape prior:
// well inside the outline is certainly person, well outside it is certainly
// background, and only the band along it is decided by colour. Returns a new
// automatic result at paint resolution (brush strokes still go on top), or null for
// photos with real transparency. extraBg(w, h), if given, marks more pixels as
// certainly background (used for video, where the still camera shows the room).
export function refineCut(img, priorAt, { workH = 600, paintH = 2400, extraBg = null } = {}) {
  const k = Math.min(1, workH / img.height);
  const w = Math.max(8, Math.round(img.width * k)), h = Math.max(8, Math.round(img.height * k));
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, N = w * h;
  let transparent = 0;
  for (let i = 3; i < d.length; i += 4 * 13) if (d[i] < 128) transparent++;
  if (transparent > N / 13 * 0.05) return null;
  const prior = priorAt(k, w, h), f = distanceField(prior, w, h);
  let top = h, bot = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (prior[y * w + x]) { if (y < top) top = y; if (y > bot) bot = y; }
  const bh = Math.max(1, bot - top), rIn = 0.02 * bh, rOut = 0.04 * bh;
  const T = new Uint8Array(N);
  // Soft shape prior across the band: the further outside the fitted outline, the
  // more a pixel leans to background (and inside, to person); clear colours still win.
  const bias = new Float32Array(N);
  for (let p = 0; p < N; p++) { T[p] = f[p] > rOut ? 0 : f[p] < -rIn ? 1 : 2; bias[p] = 3 * Math.max(-1, Math.min(1, f[p] / rOut)); }
  if (extraBg) { const xb = extraBg(w, h); for (let p = 0; p < N; p++) if (xb[p] && T[p] === 2) T[p] = 0; }
  let m = grabcut(d, w, h, null, T, true, bias, 12);
  m = morph(morph(m, w, h, 0), w, h, 1);
  m = largestBlob(m, w, h);
  m = fillHoles(m, w, h);
  return upscale({ mask: m, w, h, k }, img, paintH);
}

// Cut-out from a trimap made elsewhere (0 background, 1 person, 2 decide by colour),
// e.g. from motion in a video. Returns an automatic result at paint resolution.
export function cutFromTrimap(img, makeT, { workH = 450, paintH = 900 } = {}) {
  const k = Math.min(1, workH / img.height);
  const w = Math.max(8, Math.round(img.width * k)), h = Math.max(8, Math.round(img.height * k));
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, T = makeT(w, h);
  let m = grabcut(d, w, h, null, T, true, null, 8);
  m = morph(morph(m, w, h, 0), w, h, 1);
  m = blobWithMost(m, w, h, (p) => T[p] === 1);
  m = fillHoles(m, w, h);
  return upscale({ mask: m, w, h, k }, img, paintH);
}
// Fills every region the mask encloses, whatever its size.
export function fillEnclosed(m, w, h) {
  const out = new Uint8Array(m.length).fill(1), stack = [];
  const push = (p) => { if (!m[p] && out[p]) { out[p] = 0; stack.push(p); } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (stack.length) {
    const p = stack.pop(), x = p % w;
    if (x > 0) push(p - 1); if (x < w - 1) push(p + 1); if (p >= w) push(p - w); if (p < m.length - w) push(p + w);
  }
  return out;
}

// Signed distance to a mask's outline in pixels: positive outside, negative inside.
export function distanceField(m, w, h) {
  const INF = 1e9, a = new Float32Array(w * h), b = new Float32Array(w * h);
  for (let p = 0; p < m.length; p++) { a[p] = m[p] ? 0 : INF; b[p] = m[p] ? INF : 0; }
  chamfer(a, w, h); chamfer(b, w, h);
  const out = new Float32Array(w * h);
  for (let p = 0; p < m.length; p++) out[p] = m[p] ? -b[p] : a[p];
  return out;
}
function chamfer(d, w, h) {
  const D = Math.SQRT2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x; let v = d[p];
    if (x > 0) v = Math.min(v, d[p - 1] + 1);
    if (y > 0) { v = Math.min(v, d[p - w] + 1); if (x > 0) v = Math.min(v, d[p - w - 1] + D); if (x < w - 1) v = Math.min(v, d[p - w + 1] + D); }
    d[p] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const p = y * w + x; let v = d[p];
    if (x < w - 1) v = Math.min(v, d[p + 1] + 1);
    if (y < h - 1) { v = Math.min(v, d[p + w] + 1); if (x < w - 1) v = Math.min(v, d[p + w + 1] + D); if (x > 0) v = Math.min(v, d[p + w - 1] + D); }
    d[p] = v;
  }
}

function autoCut(img, rect, workH) {
  const k = Math.min(1, workH / img.height);
  const w = Math.max(8, Math.round(img.width * k)), h = Math.max(8, Math.round(img.height * k));
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data, N = w * h;

  let transparent = 0;
  for (let i = 3; i < d.length; i += 4 * 13) if (d[i] < 128) transparent++;
  let m;
  if (transparent > N / 13 * 0.05) {
    m = new Uint8Array(N);
    for (let p = 0; p < N; p++) m[p] = d[p * 4 + 3] > 127 ? 1 : 0;
  } else {
    m = grabcut(d, w, h, rect);
  }
  m = morph(morph(m, w, h, 0), w, h, 1); // open: drop speckles
  m = largestBlob(m, w, h);
  m = fillHoles(m, w, h);
  return { mask: m, w, h, k };
}

// 0 = background (outside the box), 2 = unknown (inside it)
function trimap(w, h, rect) {
  const T = new Uint8Array(w * h);
  const X0 = Math.floor(rect.x0 * w), X1 = Math.ceil(rect.x1 * w), Y0 = Math.floor(rect.y0 * h), Y1 = Math.ceil(rect.y1 * h);
  for (let y = Math.max(0, Y0); y < Math.min(h, Y1); y++) T.fill(2, y * w + Math.max(0, X0), y * w + Math.min(w, X1));
  return T;
}
// Brush strokes, in order, later ones on top: 1 = keep, 3 = remove, 0 = untouched.
// A plain stroke paints every pixel under the brush. A smart stroke splits each dab
// of the brush into two colour groups (the colour under the brush centre, and the
// most different colour under the brush) and paints only the centre's group, grown
// from the centre: the cut lands in the middle of the colour edge, where the eye sees
// it, however soft the edge is. A dab over one colour only paints all of it.
function paint(w, h, strokes, pix) {
  const T = new Uint8Array(w * h);
  const d2c = (p, c) => (pix[p * 4] - c[0]) ** 2 + (pix[p * 4 + 1] - c[1]) ** 2 + (pix[p * 4 + 2] - c[2]) ** 2;
  for (const s of strokes) {
    const val = s.mode === 'keep' ? 1 : 3, r = Math.max(1, s.r * h);
    const pts = s.pts.map(([x, y]) => [x * w, y * h]);
    const smart = s.smart && pix;
    const same = smart ? new Uint8Array(w * h) : null, seeds = [];
    const dot = (cx, cy) => {
      const X0 = Math.max(0, Math.floor(cx - r)), X1 = Math.min(w - 1, Math.ceil(cx + r)), Y0 = Math.max(0, Math.floor(cy - r)), Y1 = Math.min(h - 1, Math.ceil(cy + r));
      const idx = [];
      for (let y = Y0; y <= Y1; y++) for (let x = X0; x <= X1; x++) if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) idx.push(y * w + x);
      if (!smart) { for (const p of idx) T[p] = val; return; }
      if (!idx.length) return;
      // centre colour: mean of the pixels within 1.5 px of the centre
      const c0 = [0, 0, 0]; let n0 = 0;
      for (let y = Math.max(0, Math.round(cy) - 1); y <= Math.min(h - 1, Math.round(cy) + 1); y++)
        for (let x = Math.max(0, Math.round(cx) - 1); x <= Math.min(w - 1, Math.round(cx) + 1); x++) { const p = y * w + x; c0[0] += pix[p * 4]; c0[1] += pix[p * 4 + 1]; c0[2] += pix[p * 4 + 2]; n0++; }
      c0[0] /= n0; c0[1] /= n0; c0[2] /= n0;
      // the other colour: start from the most different pixel, then two-means (the
      // centre's group keeps its anchor partly at the centre colour)
      let far = idx[0], fd = -1;
      for (const p of idx) { const d = d2c(p, c0); if (d > fd) { fd = d; far = p; } }
      let A = c0.slice(), B = [pix[far * 4], pix[far * 4 + 1], pix[far * 4 + 2]];
      const uniform = fd < 22 * 22;
      if (!uniform) for (let it = 0; it < 4; it++) {
        const sa = [0, 0, 0, 0], sb = [0, 0, 0, 0];
        for (const p of idx) { const t = d2c(p, A) <= d2c(p, B) ? sa : sb; t[0] += pix[p * 4]; t[1] += pix[p * 4 + 1]; t[2] += pix[p * 4 + 2]; t[3]++; }
        if (sa[3]) A = [0, 1, 2].map((k) => 0.5 * c0[k] + 0.5 * sa[k] / sa[3]);
        if (sb[3]) B = [0, 1, 2].map((k) => sb[k] / sb[3]);
      }
      const MAX = 90 * 90; // never take a colour far from the centre's, even if the other group is further
      for (const p of idx) if (uniform || (d2c(p, A) <= d2c(p, B) && d2c(p, A) <= MAX)) same[p] = 1;
      // seeds: the centre pixels that are in the centre's group
      const rc = Math.max(1, r * 0.15);
      for (const p of idx) { const x = p % w, y = (p - x) / w; if ((x - cx) ** 2 + (y - cy) ** 2 <= rc * rc && same[p]) seeds.push(p); }
    };
    for (let i = 0; i < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[Math.min(i + 1, pts.length - 1)];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (r * 0.35)));
      for (let j = 0; j <= n; j++) dot(ax + ((bx - ax) * j) / n, ay + ((by - ay) * j) / n);
    }
    if (!smart) continue;
    // grow from the centre pixels through the centre's colour group (4-connected)
    const seen = new Uint8Array(w * h), q = [];
    for (const p of seeds) if (!seen[p]) { seen[p] = 1; q.push(p); }
    for (let k = 0; k < q.length; k++) {
      const p = q[k], x = p % w; T[p] = val;
      if (x > 0 && same[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; q.push(p - 1); }
      if (x < w - 1 && same[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; q.push(p + 1); }
      if (p >= w && same[p - w] && !seen[p - w]) { seen[p - w] = 1; q.push(p - w); }
      if (p < w * (h - 1) && same[p + w] && !seen[p + w]) { seen[p + w] = 1; q.push(p + w); }
    }
  }
  return T;
}

// cap: treat colours that fit neither model as background (see below). Off for the
// first, box-only pass (it would throw away clothing whose colours aren't in the first
// sample); on for the refinement, when both models have been learned properly.
// bias: optional per-pixel cost added toward background (+) or person (−), e.g. from a
// shape prior. gamma: strength of the edge-aware smoothing.
function grabcut(d, w, h, rect, Tin, cap = false, bias = null, gamma = 6) {
  const N = w * h, T = Tin || trimap(w, h, rect);
  const z = new Float32Array(N * 3);
  for (let p = 0; p < N; p++) { z[p * 3] = d[p * 4]; z[p * 3 + 1] = d[p * 4 + 1]; z[p * 3 + 2] = d[p * 4 + 2]; }

  // First person model: the centre of the box (where the torso usually is) plus any
  // keep strokes. First background model: everything certain to be background.
  // (With a shape prior the certain-person pixels are the sample instead.)
  const r0 = rect || { x0: 0, y0: 0, x1: 0, y1: 0 };
  const cx0 = Tin ? 2 : r0.x0 + (r0.x1 - r0.x0) * 0.46, cx1 = Tin ? -1 : r0.x0 + (r0.x1 - r0.x0) * 0.54;
  const cy0 = r0.y0 + (r0.y1 - r0.y0) * 0.18, cy1 = r0.y0 + (r0.y1 - r0.y0) * 0.6;
  const fgIdx = [], bgIdx = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, t = T[p];
    if (t === 0 || t === 3) bgIdx.push(p);
    else if (t === 1) fgIdx.push(p);
    else if (x >= cx0 * w && x <= cx1 * w && y >= cy0 * h && y <= cy1 * h) fgIdx.push(p);
  }
  if (bgIdx.length < 50) for (let x = 0; x < w; x++) bgIdx.push(x, (h - 1) * w + x); // box covers the photo: use its edges
  let fg = fitGMM(z, fgIdx), bg = fitGMM(z, bgIdx);

  // contrast-sensitive neighbour weights
  let sum = 0, cnt = 0;
  const diff2 = (p, q) => { const a = p * 3, b = q * 3; return (z[a] - z[b]) ** 2 + (z[a + 1] - z[b + 1]) ** 2 + (z[a + 2] - z[b + 2]) ** 2; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * w + x; if (x < w - 1) { sum += diff2(p, p + 1); cnt++; } if (y < h - 1) { sum += diff2(p, p + w); cnt++; } }
  const beta = 1 / (2 * (sum / cnt) + 1e-6);
  const wR = new Float32Array(N), wD = new Float32Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (x < w - 1) wR[p] = gamma * Math.exp(-beta * diff2(p, p + 1));
    if (y < h - 1) wD[p] = gamma * Math.exp(-beta * diff2(p, p + w));
  }

  const Du = new Float32Array(N); // cost(person) - cost(background)
  let Q = new Float32Array(N), Qn = new Float32Array(N);
  for (let round = 0; round < 4; round++) {
    const fgCap = Math.min(...fg.map((c) => -c.ln)) + 8;
    for (let p = 0; p < N; p++) {
      if (T[p] !== 2) { Q[p] = T[p] === 1 ? 1 : 0; continue; }
      const r = z[p * 3], gg = z[p * 3 + 1], b = z[p * 3 + 2];
      // A colour that fits neither model is more likely unseen background (a sheet, a
      // door) than person: the background's cost is capped at the person model's
      // 4-sigma level, so such outliers lean to background.
      const nf = nll(fg, r, gg, b), nb = cap ? Math.min(nll(bg, r, gg, b), fgCap) : nll(bg, r, gg, b);
      const v = Math.max(-12, Math.min(12, nf - nb)) + (bias ? bias[p] : 0);
      Du[p] = v;
      if (round === 0) Q[p] = 1 / (1 + Math.exp(v));
    }
    for (let it = 0; it < 10; it++) {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const p = y * w + x;
        if (T[p] !== 2) { Qn[p] = Q[p]; continue; }
        let s = 0, W = 0; // s: weighted votes for "person"
        if (x > 0) { const q = wR[p - 1]; s += q * Q[p - 1]; W += q; }
        if (x < w - 1) { const q = wR[p]; s += q * Q[p + 1]; W += q; }
        if (y > 0) { const q = wD[p - w]; s += q * Q[p - w]; W += q; }
        if (y < h - 1) { const q = wD[p]; s += q * Q[p + w]; W += q; }
        // E(person) - E(background) = Du + (W - s) - s
        const e = Du[p] + W - 2 * s;
        Qn[p] = 0.5 * Q[p] + 0.5 / (1 + Math.exp(e));
      }
      [Q, Qn] = [Qn, Q];
    }
    if (round < 3) { // refit the colour models to the current answer
      const F = [], B = [];
      for (let p = 0; p < N; p++) (Q[p] > 0.5 ? F : B).push(p);
      if (F.length > 30) fg = fitGMM(z, F, fg);
      if (B.length > 30) bg = fitGMM(z, B, bg);
    }
  }
  const m = new Uint8Array(N);
  for (let p = 0; p < N; p++) m[p] = Q[p] > 0.5 ? 1 : 0;
  return m;
}

// Gaussian mixture by k-means (seeded from the previous model when there is one).
function fitGMM(z, idx, prev) {
  let S = idx;
  if (S.length > 24000) { const step = S.length / 24000; S = Array.from({ length: 24000 }, (_, i) => idx[Math.floor(i * step)]); }
  const n = S.length;
  let cent;
  if (prev) cent = prev.map((c) => c.m.slice());
  else { // seed by brightness quantiles
    const lum = S.map((p) => z[p * 3] + z[p * 3 + 1] + z[p * 3 + 2]);
    const order = Array.from(S.keys()).sort((a, b) => lum[a] - lum[b]);
    cent = Array.from({ length: K }, (_, j) => { const p = S[order[Math.floor(((j + 0.5) / K) * (n - 1))]]; return [z[p * 3], z[p * 3 + 1], z[p * 3 + 2]]; });
  }
  const lab = new Uint8Array(n);
  for (let it = 0; it < 6; it++) {
    for (let i = 0; i < n; i++) {
      const p = S[i] * 3; let best = 0, bd = Infinity;
      for (let j = 0; j < K; j++) { const c = cent[j], dd = (z[p] - c[0]) ** 2 + (z[p + 1] - c[1]) ** 2 + (z[p + 2] - c[2]) ** 2; if (dd < bd) { bd = dd; best = j; } }
      lab[i] = best;
    }
    const acc = Array.from({ length: K }, () => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) { const p = S[i] * 3, a = acc[lab[i]]; a[0] += z[p]; a[1] += z[p + 1]; a[2] += z[p + 2]; a[3]++; }
    for (let j = 0; j < K; j++) if (acc[j][3]) cent[j] = [acc[j][0] / acc[j][3], acc[j][1] / acc[j][3], acc[j][2] / acc[j][3]];
  }
  const comps = [];
  for (let j = 0; j < K; j++) {
    const C = [0, 0, 0, 0, 0, 0, 0, 0, 0]; let cnt = 0;
    const mu = cent[j];
    for (let i = 0; i < n; i++) {
      if (lab[i] !== j) continue;
      const p = S[i] * 3, v = [z[p] - mu[0], z[p + 1] - mu[1], z[p + 2] - mu[2]];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a * 3 + b] += v[a] * v[b];
      cnt++;
    }
    if (cnt < 3) continue;
    for (let a = 0; a < 9; a++) C[a] /= cnt;
    C[0] += 12; C[4] += 12; C[8] += 12; // keep it well conditioned
    const det = C[0] * (C[4] * C[8] - C[5] * C[7]) - C[1] * (C[3] * C[8] - C[5] * C[6]) + C[2] * (C[3] * C[7] - C[4] * C[6]);
    const inv = [
      (C[4] * C[8] - C[5] * C[7]) / det, (C[2] * C[7] - C[1] * C[8]) / det, (C[1] * C[5] - C[2] * C[4]) / det,
      (C[5] * C[6] - C[3] * C[8]) / det, (C[0] * C[8] - C[2] * C[6]) / det, (C[2] * C[3] - C[0] * C[5]) / det,
      (C[3] * C[7] - C[4] * C[6]) / det, (C[1] * C[6] - C[0] * C[7]) / det, (C[0] * C[4] - C[1] * C[3]) / det,
    ];
    comps.push({ m: mu, inv, ln: Math.log(cnt / n) - 0.5 * Math.log(det) - 2.757 });
  }
  while (comps.length < K) comps.push({ ...comps[0], ln: -1e9 }); // keep K entries for reseeding
  return comps;
}
function nll(comps, r, g, b) {
  let mx = -Infinity;
  const v = new Array(comps.length);
  for (let j = 0; j < comps.length; j++) {
    const c = comps[j], x = r - c.m[0], y = g - c.m[1], s = b - c.m[2], I = c.inv;
    const q = x * (I[0] * x + I[1] * y + I[2] * s) + y * (I[3] * x + I[4] * y + I[5] * s) + s * (I[6] * x + I[7] * y + I[8] * s);
    v[j] = c.ln - 0.5 * q; if (v[j] > mx) mx = v[j];
  }
  let sum = 0; for (const t of v) sum += Math.exp(t - mx);
  return -(mx + Math.log(sum));
}

// ------------------------------------------------------------------ mask helpers
export function morph(m, w, h, dilate) {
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
// The connected region holding the most pixels that pass a test.
function blobWithMost(m, w, h, test) {
  const lab = new Int32Array(m.length), stack = [];
  let best = 0, bestN = -1, id = 0;
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || lab[s]) continue;
    id++; let n = 0; lab[s] = id; stack.push(s);
    while (stack.length) {
      const p = stack.pop(), x = p % w; if (test(p)) n++;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < m.length && m[q] && !lab[q]) { lab[q] = id; stack.push(q); }
    }
    if (n > bestN) { bestN = n; best = id; }
  }
  const out = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) out[p] = lab[p] === best ? 1 : 0;
  return out;
}
export function largestBlob(m, w, h) {
  const lab = new Int32Array(m.length), stack = [];
  let best = 0, bestN = 0, id = 0;
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || lab[s]) continue;
    id++; let n = 0; stack.push(s); lab[s] = id;
    while (stack.length) {
      const p = stack.pop(); n++;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && m[p - 1] && !lab[p - 1]) { lab[p - 1] = id; stack.push(p - 1); }
      if (x < w - 1 && m[p + 1] && !lab[p + 1]) { lab[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && m[p - w] && !lab[p - w]) { lab[p - w] = id; stack.push(p - w); }
      if (y < h - 1 && m[p + w] && !lab[p + w]) { lab[p + w] = id; stack.push(p + w); }
    }
    if (n > bestN) { bestN = n; best = id; }
  }
  const o = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) o[p] = lab[p] === best ? 1 : 0;
  return o;
}
// Fills only small enclosed holes (specks); a big enclosed region, such as the gap
// between an arm on the hip and the waist, really is background.
function fillHoles(m, w, h) {
  const N = m.length, maxHole = Math.round(N * 0.004), lab = new Uint8Array(N), out = m.slice(), stack = [], region = [];
  for (let s0 = 0; s0 < N; s0++) {
    if (m[s0] || lab[s0]) continue;
    let edge = false; region.length = 0; lab[s0] = 1; stack.push(s0);
    while (stack.length) {
      const p = stack.pop(); region.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      if (x > 0 && !m[p - 1] && !lab[p - 1]) { lab[p - 1] = 1; stack.push(p - 1); }
      if (x < w - 1 && !m[p + 1] && !lab[p + 1]) { lab[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && !m[p - w] && !lab[p - w]) { lab[p - w] = 1; stack.push(p - w); }
      if (y < h - 1 && !m[p + w] && !lab[p + w]) { lab[p + w] = 1; stack.push(p + w); }
    }
    if (!edge && region.length <= maxHole) for (const p of region) out[p] = 1;
  }
  return out;
}
