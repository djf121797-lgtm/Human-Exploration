// Fits the body template to a person's four cut-outs, entirely locally.
//
//  1. Proportions: the template is scaled to the height entered, and its crotch and
//     neck heights are matched to the ones measured on the front cut-out.
//  2. Pose: the arms (raise, swing, elbow bend, length) and legs (spread) are posed
//     with simple rigid skinning, searching for the pose whose outlines overlap the
//     four cut-outs best.
//  3. Shape: vertices on the template's own outline in each view are moved sideways
//     onto the cut-out's outline (using distance fields), the movement is spread to
//     nearby vertices only, and this repeats. Large mismatches are ignored and the
//     movement is capped, so the result stays a plausible body where a cut-out is wrong.
//  4. Genitals: the template's own are put back, sized, angled and shifted to match
//     the person's outlines where the rest of the body doesn't cover them.

import { VIEWS, CAM, projector } from './views.js';
import { loadTemplate } from './template.js';
import { distanceField, morph } from './segment.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ rasters
// A cut-out at a lower resolution, with the mapping from body points to its pixels.
function raster(seg, P, view, targetH, withField) {
  const H = Math.max(8, Math.min(seg.h, Math.round(targetH))), W = Math.max(8, Math.round((seg.w * H) / seg.h));
  const acc = new Float32Array(W * H), cnt = new Float32Array(W * H), m = new Uint8Array(W * H);
  for (let y = 0; y < seg.h; y++) {
    const Y = Math.min(H - 1, Math.floor((y * H) / seg.h));
    for (let x = 0; x < seg.w; x++) { const q = Y * W + Math.min(W - 1, Math.floor((x * W) / seg.w)); acc[q] += seg.mask[y * seg.w + x]; cnt[q]++; }
  }
  for (let p = 0; p < m.length; p++) m[p] = acc[p] >= cnt[p] * 0.5 ? 1 : 0;
  const R = { view, m, w: W, h: H, fx: W / seg.w, fy: H / seg.h, P, c: CAM[view] };
  if (withField) R.sdf = distanceField(m, W, H);
  return R;
}
const px = (R, pos, i) => [(R.P.uc + (R.c.sign * pos[i * 3 + R.c.axis]) / R.P.s) * R.fx, (R.P.foot - pos[i * 3 + 1] / R.P.s) * R.fy];

// The template's outline in a view: each vertex splatted 2×2, then closed.
function splat(pos, R, out = new Uint8Array(R.w * R.h)) {
  out.fill(0);
  const n = pos.length / 3, { w, h } = R;
  for (let i = 0; i < n; i++) {
    const [u, v] = px(R, pos, i), x = Math.floor(u), y = Math.floor(v);
    if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) continue;
    const p = y * w + x; out[p] = out[p + 1] = out[p + w] = out[p + w + 1] = 1;
  }
  return morph(morph(out, w, h, 1), w, h, 0);
}
// The same outline drawn from the triangles themselves: exact at any resolution
// (a vertex splat leaves pinholes once pixels get smaller than the mesh spacing, and
// the shape fit would treat those pinholes as outline).
function fillTris(pos, idx, R, out = new Uint8Array(R.w * R.h)) {
  out.fill(0);
  const { w, h } = R, n = pos.length / 3, U = new Float32Array(n), V = new Float32Array(n);
  for (let i = 0; i < n; i++) { const [u, v] = px(R, pos, i); U[i] = u - 0.5; V[i] = v - 0.5; }
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ax = U[a], ay = V[a], bx = U[b], by = V[b], cx = U[c], cy = V[c];
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.floor(Math.max(ay, by, cy)));
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (x0 > x1 || y0 > y1) { const X = Math.round(ax), Y = Math.round(ay); if (X >= 0 && Y >= 0 && X < w && Y < h) out[Y * w + X] = 1; continue; }
    if (area === 0) continue;
    const sg = area > 0 ? 1 : -1;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const w0 = ((bx - x) * (cy - y) - (by - y) * (cx - x)) * sg, w1 = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) * sg, w2 = ((ax - x) * (by - y) - (ay - y) * (bx - x)) * sg;
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) out[y * w + x] = 1;
    }
  }
  return out;
}
function iou(a, b) { let i = 0, u = 0; for (let p = 0; p < a.length; p++) { const x = a[p], y = b[p]; i += x & y; u += x | y; } return u ? i / u : 0; }
function centroidU(m, w, h) { let s = 0, n = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x]) { s += x; n++; } return n ? s / n : w / 2; }

// Crotch and neck heights (fractions of body height) from a front outline.
function landmarks(m, w, h, footRow, topRow, ucol) {
  const hp = footRow - topRow, c = Math.round(ucol), row = (f) => Math.round(footRow - f * hp);
  let crotch = null, neck = null, best = Infinity;
  for (let r = Math.max(0, row(0.58)); r <= Math.min(h - 1, row(0.3)) && crotch === null; r++) {
    if (m[r * w + c] || m[r * w + c - 1] || m[r * w + c + 1]) continue;
    let L = false, Rt = false; const reach = Math.round(0.12 * hp);
    for (let x = c - 1; x >= Math.max(0, c - reach); x--) if (m[r * w + x]) { L = true; break; }
    for (let x = c + 1; x <= Math.min(w - 1, c + reach); x++) if (m[r * w + x]) { Rt = true; break; }
    if (L && Rt) crotch = (footRow - r) / hp;
  }
  for (let r = Math.max(0, row(0.93)); r <= Math.min(h - 1, row(0.78)); r++) {
    if (!m[r * w + c]) continue;
    let a = c, b = c; while (a > 0 && m[r * w + a - 1]) a--; while (b < w - 1 && m[r * w + b + 1]) b++;
    if (b - a < best) { best = b - a; neck = (footRow - r) / hp; }
  }
  return { crotch, neck };
}

// ------------------------------------------------------------------ mesh helpers
export function vertexNormals(pos, idx) {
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
function adjacency(idx, n) {
  const deg = new Uint32Array(n + 1);
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) { deg[idx[t + e]] += 2; }
  const start = new Uint32Array(n + 1);
  for (let i = 0; i < n; i++) start[i + 1] = start[i] + deg[i];
  const list = new Uint32Array(start[n]), fill = start.slice(0, n);
  for (let t = 0; t < idx.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = idx[t + e], b = idx[t + ((e + 1) % 3)], c = idx[t + ((e + 2) % 3)];
    list[fill[a]++] = b; list[fill[a]++] = c;
  }
  return { start, list };
}
function diffuse(D, fixed, adj, iters) { // harmonic-style spread, fixed values held
  const n = D.length; let a = D, b = new Float32Array(n);
  const { start, list } = adj;
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      if (fixed[i]) { b[i] = a[i]; continue; }
      let s = 0; const e = start[i + 1];
      for (let k = start[i]; k < e; k++) s += a[list[k]];
      b[i] = e > start[i] ? s / (e - start[i]) : a[i];
    }
    [a, b] = [b, a];
  }
  return a;
}
function relax(D, adj, iters) { // unconstrained smoothing of a per-vertex value
  const n = D.length, { start, list } = adj; let a = D, b = new Float32Array(n);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      const s0 = start[i], e = start[i + 1]; if (e === s0) { b[i] = a[i]; continue; }
      let s = 0; for (let k = s0; k < e; k++) s += a[list[k]];
      b[i] = 0.5 * a[i] + (0.5 * s) / (e - s0);
    }
    [a, b] = [b, a];
  }
  return a;
}
function laplacianSmooth(pos, adj, iters, lam) {
  const n = pos.length / 3, tmp = new Float32Array(pos.length), { start, list } = adj;
  for (let it = 0; it < iters; it++) {
    tmp.set(pos);
    for (let i = 0; i < n; i++) {
      const s0 = start[i], e = start[i + 1]; if (e === s0) continue;
      let x = 0, y = 0, z = 0;
      for (let k = s0; k < e; k++) { const j = list[k] * 3; x += tmp[j]; y += tmp[j + 1]; z += tmp[j + 2]; }
      const d = e - s0;
      pos[i * 3] += lam * (x / d - tmp[i * 3]); pos[i * 3 + 1] += lam * (y / d - tmp[i * 3 + 1]); pos[i * 3 + 2] += lam * (z / d - tmp[i * 3 + 2]);
    }
  }
}

// ------------------------------------------------------------------ rotations
const mul = (A, B) => { const C = new Array(9); for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) C[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c]; return C; };
const app = (A, v) => [A[0] * v[0] + A[1] * v[1] + A[2] * v[2], A[3] * v[0] + A[4] * v[1] + A[5] * v[2], A[6] * v[0] + A[7] * v[1] + A[8] * v[2]];
const Rz = (deg) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };
const Rx = (deg) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const S = (k) => [k, 0, 0, 0, k, 0, 0, 0, k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

// Bones: 0 torso/head, 1 left upper arm, 2 left forearm+hand, 3 right upper arm,
// 4 right forearm+hand, 5 left leg, 6 right leg. Returns [R, t] with p' = R p + t.
const NB = 7;
function transforms(J, q) {
  const out = [[S(1), [0, 0, 0]]];
  for (const [side, sg, A, F, E] of [['left', 1, q.aL, q.fL, q.eL], ['right', -1, q.aR, q.fR, q.eR]]) {
    const js = J[side + ' shoulder'], je = J[side + ' elbow'];
    const Ru = mul(mul(Rz(sg * A), Rx(-F)), S(q.s));
    const tu = sub(js, app(Ru, js));
    const elbow = add(app(Ru, je), tu);
    const Rf = mul(Ru, Rx(-E));
    out.push([Ru, tu], [Rf, sub(elbow, app(Rf, je))]);
  }
  for (const [side, sg, L] of [['left', 1, q.lL], ['right', -1, q.lR]]) {
    const jh = J[side + ' hip'], R = Rz(sg * L);
    out.push([R, sub(jh, app(R, jh))]);
  }
  return out;
}
function pose(rest, Wt, J, q, out) {
  const T = transforms(J, q), n = rest.length / 3;
  for (let i = 0; i < n; i++) {
    const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
    let X = 0, Y = 0, Z = 0;
    for (let b = 0; b < NB; b++) {
      const w = Wt[i * NB + b]; if (!w) continue;
      const [R, t] = T[b];
      X += w * (R[0] * x + R[1] * y + R[2] * z + t[0]);
      Y += w * (R[3] * x + R[4] * y + R[5] * z + t[1]);
      Z += w * (R[6] * x + R[7] * y + R[8] * z + t[2]);
    }
    out[i * 3] = X; out[i * 3 + 1] = Y; out[i * 3 + 2] = Z;
  }
  return out;
}

// Which vertices belong to which bone, from the template's rest pose: below the
// armpit the arms are separated from the torso by a visible gap in the front view;
// above it the split moves toward the shoulder joint. Legs take over below the hips.
// Only vertices joined to the arm itself, through other arm vertices, can belong to it:
// the outer hip and thigh next to a hanging hand pass the gap test too, but aren't
// connected to the arm except through the torso. Left in, they were dragged along
// whenever an arm moved, leaving sheets of skin beside the legs and a "ghost" arm.
function skinWeights(pos, J, H, adj) {
  const n = pos.length / 3, res = H / 450, W = Math.ceil(1.0 / res), Hh = Math.ceil(H / res) + 2, m = new Uint8Array(W * Hh);
  const col = (x) => Math.floor((x + 0.5) / res), row = (y) => Math.floor((H - y) / res);
  for (let i = 0; i < n; i++) { const c = col(pos[i * 3]), r = row(pos[i * 3 + 1]); if (c >= 0 && r >= 0 && c < W - 1 && r < Hh - 1) { const p = r * W + c; m[p] = m[p + 1] = m[p + W] = m[p + W + 1] = 1; } }
  const mm = morph(morph(m, W, Hh, 1), W, Hh, 0), c0 = col(0);
  const gap = { left: new Float32Array(Hh).fill(NaN), right: new Float32Array(Hh).fill(NaN) };
  for (let r = 0; r < Hh; r++) {
    if (!mm[r * W + c0]) continue;
    let a = c0, b = c0; while (a > 0 && mm[r * W + a - 1]) a--; while (b < W - 1 && mm[r * W + b + 1]) b++;
    let e = b + 1; while (e < W && !mm[r * W + e]) e++;
    if (e < W && e - b > 1) gap.left[r] = ((b + e) / 2 + 0.5) * res - 0.5;
    let s = a - 1; while (s >= 0 && !mm[r * W + s]) s--;
    if (s >= 0 && a - s > 1) gap.right[r] = ((a + s) / 2 + 0.5) * res - 0.5;
  }
  const Wt = new Float32Array(n * NB), armW = new Float32Array(n);
  const info = {};
  for (const side of ['left', 'right']) {
    const g = gap[side], js = J[side + ' shoulder'], ys = js[1];
    let rTop = -1, rBot = -1; // armpit row and fingertip row
    for (let r = 0; r < Hh; r++) { const y = H - (r + 0.5) * res; if (y > ys || !Number.isFinite(g[r])) continue; if (rTop < 0) rTop = r; rBot = r; }
    if (rTop < 0) { info[side] = { yAx: -1, yTip: -1, gAx: Math.abs(js[0]) + 0.03 }; continue; } // no visible arm gap
    info[side] = { yAx: H - (rTop + 0.5) * res, yTip: H - (rBot + 0.5) * res, gAx: Math.abs(g[rTop]) };
    for (let r = rTop; r <= rBot; r++) if (!Number.isFinite(g[r])) g[r] = g[r - 1]; // hand touching thigh: carry on
  }
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1];
    const side = x >= 0 ? 'left' : 'right', ax = Math.abs(x), I = info[side], js = J[side + ' shoulder'];
    let xc;
    if (y < I.yAx) xc = y < I.yTip - 0.01 ? Infinity : Math.abs(gap[side][Math.min(Hh - 1, Math.max(0, row(y)))]);
    else xc = I.gAx + (Math.abs(js[0]) - 0.02 - I.gAx) * smooth(I.yAx, js[1], y);
    if (!Number.isFinite(xc)) xc = Infinity;
    const wArm = (xc === Infinity ? 0 : smooth(xc - 0.012, xc + 0.012, ax)) * (1 - smooth(js[1] + 0.03, js[1] + 0.1, y));
    armW[i] = wArm;
  }
  // keep only the arm candidates connected to each forearm
  const keep = new Uint8Array(n);
  for (const side of ['left', 'right']) {
    const je = J[side + ' elbow'], jw = J[side + ' wrist'], mid = [(je[0] + jw[0]) / 2, (je[1] + jw[1]) / 2, (je[2] + jw[2]) / 2];
    let seed = -1, bd = Infinity;
    for (let i = 0; i < n; i++) {
      if (armW[i] < 0.5) continue;
      const d = (pos[i * 3] - mid[0]) ** 2 + (pos[i * 3 + 1] - mid[1]) ** 2 + (pos[i * 3 + 2] - mid[2]) ** 2;
      if (d < bd) { bd = d; seed = i; }
    }
    if (seed < 0) continue;
    const stack = [seed]; keep[seed] = 1;
    while (stack.length) {
      const v = stack.pop();
      for (let k = adj.start[v]; k < adj.start[v + 1]; k++) { const u = adj.list[k]; if (!keep[u] && armW[u] > 0.001) { keep[u] = 1; stack.push(u); } }
    }
  }
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], side = x >= 0 ? 'left' : 'right';
    const wArm = keep[i] ? armW[i] : 0;
    const ey = J[side + ' elbow'][1], fUp = smooth(ey - 0.025, ey + 0.025, y), base = side === 'left' ? 1 : 3;
    Wt[i * NB + base] = wArm * fUp; Wt[i * NB + base + 1] = wArm * (1 - fUp);
    const hip = J[side + ' hip'][1], wLeg = (1 - wArm) * (1 - smooth(hip - 0.14, hip + 0.03, y));
    const sL = smooth(-0.012, 0.012, x);
    Wt[i * NB + 5] = wLeg * sL; Wt[i * NB + 6] = wLeg * (1 - sL);
    Wt[i * NB] = Math.max(0, 1 - wArm - wLeg);
  }
  let dropped = 0; for (let i = 0; i < n; i++) if (armW[i] > 0.001 && !keep[i]) dropped++;
  skinWeights.dropped = dropped;
  return Wt;
}

// ------------------------------------------------------------------ genitals
// Vertices of the template's genitals (flattened for the body fit), their original
// shape, and a transform about their base: length (ky), projection (kz), width (kx)
// hang angle (deg, positive swings the tip forward) and a small shift of the base
// (ty, tz), since the body fit can place the groin a little off.
function genitalModel(rest, gen, k) {
  const n = rest.length / 3, w = gen.w, orig = new Float32Array(n);
  let top = -Infinity, A = [0, 0, 0], ylo = Infinity;
  for (let i = 0; i < n; i++) {
    orig[i] = gen.origZ[i] * k;
    if (w[i] > 0 && orig[i] - rest[i * 3 + 2] > 0.004) {
      if (rest[i * 3 + 1] > top) { top = rest[i * 3 + 1]; A = [0, top, rest[i * 3 + 2]]; }
      ylo = Math.min(ylo, rest[i * 3 + 1]);
    }
  }
  // zone: where the body fit leaves the surface alone (the genitals' own outline is
  // handled here instead)
  const zone = new Float32Array(n), verts = [];
  for (let i = 0; i < n; i++) {
    const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
    if (z > 0) zone[i] = (1 - smooth(0.05, 0.08, Math.abs(x))) * smooth(ylo - 0.06, ylo - 0.02, y) * (1 - smooth(top + 0.01, top + 0.04, y));
    if (w[i] > 0) verts.push(i);
  }
  const apply = (base, out, p) => {
    const a = (p.deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    for (const i of verts) {
      const ox = rest[i * 3], oy = rest[i * 3 + 1], oz = orig[i];
      const dx = (ox - A[0]) * p.kx, dy = (oy - A[1]) * p.ky, dz = (oz - A[2]) * p.kz;
      const tx = A[0] + dx, ty = A[1] + (p.ty || 0) + dy * c + dz * s, tz = A[2] + (p.tz || 0) + dz * c - dy * s;
      // blend: full transform on the genitals, fading to the plain surface at the edges
      out[i * 3] = base[i * 3] + w[i] * (tx - ox);
      out[i * 3 + 1] = base[i * 3 + 1] + w[i] * (ty - oy);
      out[i * 3 + 2] = base[i * 3 + 2] + (oz - rest[i * 3 + 2]) + w[i] * (tz - oz);
    }
  };
  return { A, top, ylo, zone, verts, apply };
}

// Search the transform whose outline best matches the cut-outs in a window around the
// groin, mostly from the side views (where the genitals stand out from the body).
function fitGenitals(G, base, out, idx, segs, P) {
  const def = { kx: 1, ky: 1, kz: 1, deg: 0, ty: 0, tz: 0 };
  if (!G.verts.length) return def;
  const box = { y0: G.ylo - 0.2, y1: G.top + 0.03 };
  const tris = [];
  for (let t = 0; t < idx.length; t += 3) {
    let inb = false;
    for (let e = 0; e < 3; e++) { const v = idx[t + e], y = base[v * 3 + 1]; if (y > box.y0 - 0.03 && y < box.y1 + 0.03 && Math.abs(base[v * 3]) < 0.35) inb = true; }
    if (inb) tris.push(idx[t], idx[t + 1], idx[t + 2]);
  }
  const sub = new Uint32Array(tris);
  const views = ['left', 'right', 'front'].map((v) => {
    const R = raster(segs[v], P[v], v, 1200, false);
    // window in pixels
    const yA = (R.P.foot - box.y1 / R.P.s) * R.fy, yB = (R.P.foot - box.y0 / R.P.s) * R.fy;
    const lim = v === 'front' ? [-0.14, 0.14] : [G.A[2] - 0.12, G.A[2] + 0.3];
    const uA = (R.P.uc + (R.c.sign * lim[0]) / R.P.s) * R.fx, uB = (R.P.uc + (R.c.sign * lim[1]) / R.P.s) * R.fx;
    return { R, x0: Math.max(0, Math.floor(Math.min(uA, uB))), x1: Math.min(R.w - 1, Math.ceil(Math.max(uA, uB))), y0: Math.max(0, Math.floor(yA)), y1: Math.min(R.h - 1, Math.ceil(yB)), wt: v === 'front' ? 0.5 : 1, buf: new Uint8Array(R.w * R.h) };
  });
  // Only pixels the body without genitals doesn't already cover count: elsewhere the
  // outline says nothing about the genitals, and thigh pixels would swamp the score.
  for (const V of views) { V.free = fillTris(base, sub, V.R).map((v) => 1 - v); }
  out.set(base);
  const score = (p) => {
    G.apply(base, out, p);
    let s = 0, ws = 0;
    for (const V of views) {
      const m = fillTris(out, sub, V.R, V.buf); let I = 0, U = 0;
      for (let y = V.y0; y <= V.y1; y++) for (let x = V.x0; x <= V.x1; x++) { const p0 = y * V.R.w + x; if (!V.free[p0]) continue; const a = m[p0], b = V.R.m[p0]; I += a & b; U += a | b; }
      s += (U ? I / U : 1) * V.wt; ws += V.wt;
    }
    // a slight pull toward the template's proportions where the outlines can't tell
    const reg = 0.02 * (Math.abs(Math.log(p.kx)) + Math.abs(Math.log(p.ky)) + Math.abs(Math.log(p.kz))) + 0.0003 * Math.abs(p.deg) + 0.5 * (Math.abs(p.ty) + Math.abs(p.tz));
    return s / ws - reg;
  };
  const p = { ...def }, range = { ky: [0.6, 2.2], kz: [0.5, 2.5], kx: [0.7, 1.6], deg: [-25, 75], ty: [-0.05, 0.05], tz: [-0.03, 0.04] }, step = { ky: 0.2, kz: 0.2, kx: 0.15, deg: 12, ty: 0.016, tz: 0.012 };
  let best = score(p);
  for (let pass = 0; pass < 4; pass++) {
    for (const key of ['ty', 'tz', 'ky', 'kz', 'deg', 'kx']) for (const dir of [1, -1]) {
      for (;;) {
        const old = p[key], nv = Math.min(range[key][1], Math.max(range[key][0], old + dir * step[key]));
        if (nv === old) break;
        p[key] = nv; const s = score(p);
        if (s > best + 1e-5) best = s; else { p[key] = old; break; }
      }
    }
    for (const key in step) step[key] /= 2;
  }
  G.apply(base, out, p);
  return { ...p, overlap: best };
}

// ------------------------------------------------------------------ fitting
export async function fitBody(segs, H, progress = () => {}) {
  const T = await loadTemplate();
  const P = Object.fromEntries(VIEWS.map((v) => [v, projector(segs[v], H)]));
  const R3 = VIEWS.map((v) => raster(segs[v], P[v], v, 300, false));
  const R6 = VIEWS.map((v) => raster(segs[v], P[v], v, 600, true));

  // 1. proportions
  const rest = T.pos.slice(), n = rest.length / 3;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < rest.length; i += 3) { minY = Math.min(minY, rest[i]); maxY = Math.max(maxY, rest[i]); }
  const k = H / (maxY - minY);
  const J = {};
  for (let i = 0; i < rest.length; i += 3) { rest[i] *= k; rest[i + 1] = (rest[i + 1] - minY) * k; rest[i + 2] *= k; }
  for (const [name, j] of Object.entries(T.joints)) J[name] = [j[0] * k, (j[1] - minY) * k, j[2] * k];
  {
    const res = H / 450, W = Math.ceil(1.0 / res), Hh = Math.ceil(H / res) + 2, m = new Uint8Array(W * Hh);
    for (let i = 0; i < n; i++) { const c = Math.floor((rest[i * 3] + 0.5) / res), r = Math.floor((H - rest[i * 3 + 1]) / res); if (c >= 0 && r >= 0 && c < W - 1 && r < Hh - 1) { const p = r * W + c; m[p] = m[p + 1] = m[p + W] = m[p + W + 1] = 1; } }
    const mm = morph(morph(m, W, Hh, 1), W, Hh, 0);
    const lt = landmarks(mm, W, Hh, H / res, 0, 0.5 / res);
    const F = R6[0], lu = landmarks(F.m, F.w, F.h, F.P.foot * F.fy, F.P.top * F.fy, F.P.uc * F.fx);
    const pairs = [[0, 0]];
    for (const key of ['crotch', 'neck']) if (lt[key] && lu[key] && Math.abs(lt[key] - lu[key]) < 0.08) pairs.push([lt[key] * H, lu[key] * H]);
    pairs.push([H, H]);
    const remap = (y) => { for (let j = 1; j < pairs.length; j++) if (y <= pairs[j][0] || j === pairs.length - 1) { const [a0, b0] = pairs[j - 1], [a1, b1] = pairs[j]; return b0 + ((y - a0) * (b1 - b0)) / (a1 - a0 || 1); } return y; };
    for (let i = 1; i < rest.length; i += 3) rest[i] = remap(rest[i]);
    for (const j of Object.values(J)) j[1] = remap(j[1]);
  }
  progress('Posing the body…'); await tick();
  const adj = adjacency(T.idx, n);
  const G = genitalModel(rest, T.genital, k);
  const Wt = skinWeights(rest, J, H, adj);

  // 2. pose: coordinate descent on mean outline overlap across the four views
  const posed = new Float32Array(rest.length), bufs = R3.map((R) => new Uint8Array(R.w * R.h));
  const recentre = (p, Rs) => {
    const F = Rs[0], L = Rs[2], mf = splat(p, F), ml = splat(p, L);
    const dx = ((F.P.uc * F.fx - centroidU(mf, F.w, F.h)) * F.P.s) / F.fx;
    const dz = (-(L.P.uc * L.fx - centroidU(ml, L.w, L.h)) * L.P.s) / L.fx;
    for (let i = 0; i < p.length; i += 3) { p[i] += dx; p[i + 2] += dz; }
  };
  const score = (q) => {
    pose(rest, Wt, J, q, posed); recentre(posed, R3);
    let s = 0; R3.forEach((R, v) => { s += iou(splat(posed, R, bufs[v]), R.m); });
    return s / 4;
  };
  const q = { aL: 0, fL: 0, eL: 0, aR: 0, fR: 0, eR: 0, s: 1, lL: 0, lR: 0 };
  const range = { aL: [-15, 75], fL: [-40, 40], eL: [0, 100], aR: [-15, 75], fR: [-40, 40], eR: [0, 100], s: [0.88, 1.12], lL: [-8, 25], lR: [-8, 25] };
  const step = { aL: 12, fL: 12, eL: 20, aR: 12, fR: 12, eR: 20, s: 0.05, lL: 6, lR: 6 };
  // coarse search first: arm raise and forward swing over a grid (coordinate descent
  // alone can stop at the starting pose when the arms hang a little out)
  let best = -1, start = { ...q };
  for (let a = -6; a <= 48; a += 6) for (const fw of [-16, 0, 16]) {
    const t = { ...q, aL: a, aR: a, fL: fw, fR: fw }, s = score(t);
    if (s > best) { best = s; start = t; }
  }
  Object.assign(q, start);
  for (const key of Object.keys(step)) step[key] = key === 's' ? 0.05 : key.startsWith('a') || key.startsWith('f') ? 6 : step[key];
  for (let pass = 0; pass < 5; pass++) {
    for (const key of Object.keys(q)) {
      for (const dir of [1, -1]) {
        let improved = true;
        while (improved) {
          improved = false;
          const old = q[key], nv = Math.min(range[key][1], Math.max(range[key][0], old + dir * step[key]));
          if (nv === old) break;
          q[key] = nv; const s = score(q);
          if (s > best + 1e-5) { best = s; improved = true; } else q[key] = old;
        }
      }
    }
    for (const key of Object.keys(step)) step[key] /= 2;
    await tick();
  }
  pose(rest, Wt, J, q, posed); recentre(posed, R6);
  progress(`Shaping the body to the outlines (pose overlap ${(best * 100).toFixed(0)}%)…`); await tick();

  // 3. shape. Each vertex on the template's outline in a view measures how far the
  // cut-out's outline is, sideways in that view. Mismatches over 2.5 cm are ignored:
  // those are pose or cut-out errors, not body shape, and following them is what made
  // sheets of skin. Measurements are spread only to nearby vertices (a weighted local
  // average that fades out, not a global diffusion), and only vertices whose surface
  // faces that sideways direction move, so the chest never slides because a side
  // outline changed.
  const pos = posed.slice(), tbuf = R6.map((R) => new Uint8Array(R.w * R.h));
  const iters = 6, CAP = 0.03, IGNORE = 0.025;
  const Dw = [new Float32Array(n), new Float32Array(n)], Wv = [new Float32Array(n), new Float32Array(n)];
  const spread = (A, iters) => relax(A, adj, iters);
  for (let it = 0; it < iters; it++) {
    const nrm = vertexNormals(pos, T.idx);
    for (let c = 0; c < 2; c++) { Dw[c].fill(0); Wv[c].fill(0); }
    R6.forEach((R, v) => {
      const tm = fillTris(pos, T.idx, R, tbuf[v]), { w, h } = R, ch = R.c.axis === 0 ? 0 : 1, mpp = R.P.s / R.fx;
      const lat = R.c.sign; // +1 if image u grows with the world axis
      for (let i = 0; i < n; i++) {
        const na = nrm[i * 3 + R.c.axis]; if (Math.abs(na) < 0.5 || G.zone[i]) continue;
        const [u, vv] = px(R, pos, i), x = Math.round(u), y = Math.round(vv);
        if (x < 2 || y < 1 || x >= w - 2 || y >= h - 1) continue;
        // on the template's outline: the pixel just beyond it, in the normal's direction, is empty
        const du = Math.sign(na) * lat, p0 = y * w + x;
        if (!tm[p0] || tm[p0 + du] || (tm[p0 + 2 * du])) continue;
        const d = R.sdf[p0] * mpp; // metres outside (+) or inside (−) the cut-out
        if (Math.abs(d) > IGNORE) continue;
        Dw[ch][i] += -d * Math.sign(na); Wv[ch][i] += 1; // move along the normal's side: out if the cut-out is bigger
      }
    });
    for (let c = 0; c < 2; c++) {
      const num = spread(Dw[c], 12), den = spread(Wv[c], 12);
      for (let i = 0; i < n; i++) {
        const na = nrm[i * 3 + (c === 0 ? 0 : 2)], face = smooth(0.2, 0.6, Math.abs(na));
        const dv = den[i] > 1e-4 ? (num[i] / den[i]) * Math.min(1, den[i] * 4) : 0;
        pos[i * 3 + (c === 0 ? 0 : 2)] += 0.7 * dv * face * (1 - G.zone[i]);
      }
    }
    for (let i = 0; i < n; i++) {
      const dx = pos[i * 3] - posed[i * 3], dz = pos[i * 3 + 2] - posed[i * 3 + 2], l = Math.hypot(dx, dz);
      if (l > CAP) { pos[i * 3] = posed[i * 3] + (dx * CAP) / l; pos[i * 3 + 2] = posed[i * 3 + 2] + (dz * CAP) / l; }
    }
    laplacianSmooth(pos, adj, 1, 0.5); laplacianSmooth(pos, adj, 1, -0.53); // Taubin: smooths without shrinking
    progress(`Shaping the body to the outlines… ${Math.round(((it + 1) / iters) * 100)}%`); await tick();
  }
  recentre(pos, R6);
  // 4. genitals: the template's own, put back and sized to the person's outlines
  progress('Matching the genital shape to the side views…'); await tick();
  const flat = pos.slice(), gp = fitGenitals(G, flat, pos, T.idx, segs, P);
  const prior = posed.slice(); G.apply(posed, prior, { ...gp, ky: gp.ky * 1.2, kz: gp.kz * 1.25 }); // generous, for the cut-out guide
  const finalIou = R6.reduce((s, R, v) => s + iou(fillTris(pos, T.idx, R, tbuf[v]), R.m), 0) / 4;
  const poseIou6 = R6.reduce((s, R, v) => s + iou(fillTris(posed, T.idx, R, tbuf[v]), R.m), 0) / 4;
  // prior: the posed template before shaping. Shaping follows the cut-outs (errors
  // included), so a prior built from it would confirm the cut-outs' own mistakes.
  return { pos, idx: T.idx, normals: vertexNormals(pos, T.idx), P, pose: q, genital: gp, prior, overlap: { pose: poseIou6, shape: finalIou } };
}

// The posed (unshaped) body's outline in a view, at a given resolution of that photo:
// the shape prior used to refine the automatic cut-out.
export function priorMask(fit, view, seg, k, w, h) {
  const R = { w, h, fx: k / seg.k, fy: k / seg.k, P: fit.P[view], c: CAM[view] };
  return fillTris(fit.prior, fit.idx, R);
}
