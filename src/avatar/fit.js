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

import { camera, projector } from './views.js';
import { loadTemplate } from './template.js';
import { labelParts } from './parts.js';
import { distanceField, morph } from './segment.js';

const tick = () => new Promise((r) => setTimeout(r, 0));
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ------------------------------------------------------------------ rasters
// A cut-out at a lower resolution, with the mapping from body points to its pixels.
function raster(seg, P, cam, targetH, withField) {
  const H = Math.max(8, Math.min(seg.h, Math.round(targetH))), W = Math.max(8, Math.round((seg.w * H) / seg.h));
  const acc = new Float32Array(W * H), cnt = new Float32Array(W * H), m = new Uint8Array(W * H);
  for (let y = 0; y < seg.h; y++) {
    const Y = Math.min(H - 1, Math.floor((y * H) / seg.h));
    for (let x = 0; x < seg.w; x++) { const q = Y * W + Math.min(W - 1, Math.floor((x * W) / seg.w)); acc[q] += seg.mask[y * seg.w + x]; cnt[q]++; }
  }
  for (let p = 0; p < m.length; p++) m[p] = acc[p] >= cnt[p] * 0.5 ? 1 : 0;
  const R = { m, w: W, h: H, fx: W / seg.w, fy: H / seg.h, P, c: cam };
  if (withField) R.sdf = distanceField(m, W, H);
  return R;
}
const px = (R, pos, i) => [(R.P.uc + (R.c.u[0] * pos[i * 3] + R.c.u[2] * pos[i * 3 + 2]) / R.P.s) * R.fx, (R.P.foot - pos[i * 3 + 1] / R.P.s) * R.fy];

// The template's outline in a view: each vertex splatted 2×2, then closed.
function splat(pos, R, out = new Uint8Array(R.w * R.h), stride = 1) {
  out.fill(0);
  const n = pos.length / 3, { w, h } = R;
  for (let i = 0; i < n; i += stride) {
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
const Ry = (deg) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
const Rx = (deg) => { const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
const S = (k) => [k, 0, 0, 0, k, 0, 0, 0, k];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

// Bones: 0 torso/head, 1 left upper arm, 2 left forearm+hand, 3 right upper arm,
// 4 right forearm+hand, 5 left leg, 6 right leg. Returns [R, t] with p' = R p + t.
// 0 torso, 1–2 left upper arm / forearm+hand, 3–4 right, 5–6 left / right thigh,
// 7–8 left / right shin+foot, 9 head and neck
const NB = 10;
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
  const shins = [];
  for (const [side, sg, L, K] of [['left', 1, q.lL, q.kL || 0], ['right', -1, q.lR, q.kR || 0]]) {
    const jh = J[side + ' hip'], jk = J[side + ' knee'], R = Rz(sg * L), t = sub(jh, app(R, jh));
    out.push([R, t]);
    const knee = add(app(R, jk), t), Rs = mul(R, Rx(K)); // knee bend: the shin swings back
    shins.push([Rs, sub(knee, app(Rs, jk))]);
  }
  out.push(...shins);
  const jn = J.neck || [0, 0, 0], Rh = mul(Ry(q.hY || 0), Rx(q.hT || 0)); // head turn and nod
  out.push([Rh, sub(jn, app(Rh, jn))]);
  return out;
}
function pose(rest, Wt, J, q, out, list = null) {
  const T = transforms(J, q), n = list ? list.length : rest.length / 3;
  for (let k = 0; k < n; k++) {
    const i = list ? list[k] : k;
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
  // the neck joint: on the head's axis, at the base of the skull
  if (!J.neck) {
    let cx = 0, cz = 0, c = 0;
    for (let i = 0; i < pos.length; i += 3) if (pos[i + 1] > 0.9 * H) { cx += pos[i]; cz += pos[i + 2]; c++; }
    J.neck = [cx / (c || 1), 0.845 * H, cz / (c || 1) - 0.01];
  }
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
    const sL = smooth(-0.012, 0.012, x), ky = J[side + ' knee'][1], kUp = smooth(ky - 0.03, ky + 0.03, y);
    Wt[i * NB + 5] = wLeg * sL * kUp; Wt[i * NB + 6] = wLeg * (1 - sL) * kUp;
    Wt[i * NB + 7] = wLeg * sL * (1 - kUp); Wt[i * NB + 8] = wLeg * (1 - sL) * (1 - kUp);
    const rest = Math.max(0, 1 - wArm - wLeg), jn = J.neck;
    const wHead = rest * smooth(jn[1] - 0.005, jn[1] + 0.025, y) * (1 - smooth(0.13, 0.18, Math.hypot(x - jn[0], pos[i * 3 + 2] - jn[2])));
    Wt[i * NB + 9] = wHead;
    Wt[i * NB] = rest - wHead;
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
      let tx = A[0] + dx, ty = A[1] + (p.ty || 0) + dy * c + dz * s;
      const tz = A[2] + (p.tz || 0) + dz * c - dy * s;
      if (p.roll || p.sx) { // sideways: swing about the base (positive toward the person's left), then shift
        const rr = ((p.roll || 0) * Math.PI) / 180, ex = tx - A[0], ey = ty - A[1] - (p.ty || 0);
        tx = A[0] + (p.sx || 0) + ex * Math.cos(rr) - ey * Math.sin(rr); ty = A[1] + (p.ty || 0) + ex * Math.sin(rr) + ey * Math.cos(rr);
      }
      // blend: full transform on the genitals, fading to the plain surface at the edges
      out[i * 3] = base[i * 3] + w[i] * (tx - ox);
      out[i * 3 + 1] = base[i * 3 + 1] + w[i] * (ty - oy);
      out[i * 3 + 2] = base[i * 3 + 2] + (oz - rest[i * 3 + 2]) + w[i] * (tz - oz);
    }
  };
  return { A, top, ylo, zone, verts, apply, w };
}

// Search the transform whose outline best matches the cut-outs in a window around the
// groin, mostly from the side views (where the genitals stand out from the body).
// meshOf(i): view i's own tracked body (arms as they were in that frame); arm: arm
// and hand vertices, whose surroundings are left out of the score (a hand hanging by
// the groin in a side view must not be taken for the penis).
function fitGenitals(G, base, out, idx, views, P, meshOf = () => base, arm = null) {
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
  // the views nearest the person's left side, right side and front
  const W = [[90, 1], [270, 1], [0, 0.5]].map(([yaw, wt]) => {
    const i = nearestView(views, yaw), R = raster(views[i].seg, P[i], views[i].cam, 1200, false), side = yaw !== 0;
    // window in pixels: a box around the groin, in front of the body in the side views
    const yA = (R.P.foot - box.y1 / R.P.s) * R.fy, yB = (R.P.foot - box.y0 / R.P.s) * R.fy;
    const corners = side ? [[0, G.A[2] - 0.12], [0, G.A[2] + 0.3]] : [[-0.14, 0], [0.14, 0]];
    const us = corners.map(([x, z]) => (R.P.uc + (R.c.u[0] * x + R.c.u[2] * z) / R.P.s) * R.fx);
    return { i, R, x0: Math.max(0, Math.floor(Math.min(...us))), x1: Math.min(R.w - 1, Math.ceil(Math.max(...us))), y0: Math.max(0, Math.floor(yA)), y1: Math.min(R.h - 1, Math.ceil(yB)), wt, buf: new Uint8Array(R.w * R.h) };
  });
  // Only pixels the body without genitals doesn't already cover count: elsewhere the
  // outline says nothing about the genitals, and thigh pixels would swamp the score.
  for (const V of W) {
    const B = meshOf(V.i);
    V.base = B; V.out = B.slice();
    V.free = fillTris(B, sub, V.R).map((v) => 1 - v);
    if (arm) { // 3 cm around the arm and hand
      const rp = Math.ceil(0.03 / (V.R.P.s / V.R.fx)), { w, h } = V.R;
      for (let k = 0; k < arm.length; k += 2) {
        const [u, v] = px(V.R, B, arm[k]), X = Math.round(u), Y = Math.round(v);
        if (X < V.x0 - rp || X > V.x1 + rp || Y < V.y0 - rp || Y > V.y1 + rp) continue;
        for (let y = Math.max(0, Y - rp); y <= Math.min(h - 1, Y + rp); y++) for (let x = Math.max(0, X - rp); x <= Math.min(w - 1, X + rp); x++) V.free[y * w + x] = 0;
      }
    }
  }
  out.set(base);
  const score = (p) => {
    let s = 0, ws = 0;
    for (const V of W) {
      G.apply(V.base, V.out, p);
      const m = fillTris(V.out, sub, V.R, V.buf); let I = 0, U = 0;
      for (let y = V.y0; y <= V.y1; y++) for (let x = V.x0; x <= V.x1; x++) { const p0 = y * V.R.w + x; if (!V.free[p0]) continue; const a = m[p0], b = V.R.m[p0]; I += a & b; U += a | b; }
      s += (U ? I / U : 1) * V.wt; ws += V.wt;
    }
    // a slight pull toward the template's proportions where the outlines can't tell
    const reg = 0.02 * (Math.abs(Math.log(p.kx)) + Math.abs(Math.log(p.ky)) + Math.abs(Math.log(p.kz))) + 0.0003 * Math.abs(p.deg) + 0.5 * (Math.abs(p.ty) + Math.abs(p.tz));
    return s / ws - reg;
  };
  const p = { ...def }, range = { ky: [0.45, 1.8], kz: [0.45, 2.5], kx: [0.6, 1.6], deg: [-25, 75], ty: [-0.05, 0.05], tz: [-0.03, 0.04] }, step = { ky: 0.2, kz: 0.2, kx: 0.15, deg: 12, ty: 0.016, tz: 0.012 };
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
  // the outline barely shows the genitals (hanging close to the body, or a hand in the
  // way): keep the template's proportions and let the frames' colours decide (alignGenitals)
  if (best < 0.25) Object.assign(p, { kx: 1, ky: 1, kz: 1, deg: 0, ty: 0, tz: 0 });
  G.apply(base, out, p);
  return { ...p, overlap: best };
}

// The outlines can't see where the genitals sit in front of the body (seen from the
// front they're inside the outline) or whether they hang to one side. The frames can:
// with the genitals in the right place, the front frame and the frames a little to
// either side show the same colours at each point of their surface; anywhere else,
// each frame shows a different patch of skin behind. So search the sideways shift and
// swing, the height and the hang angle for the best agreement (normalised
// correlation of the colours, frame against frame).
function alignGenitals(G, flat, pos, nrm, views, P, used, gp) {
  const anchors = used.map((i) => [i, Math.abs(wrap(views[i].cam.yaw)) - 40 * (views[i].fit ?? 0)]).sort((a, b) => a[1] - b[1]);
  if (!anchors.length || !G.verts.length) return null;
  const a = anchors[0][0], ya = views[a].cam.yaw;
  const nbs = used.filter((i) => { const d = Math.abs(wrap(views[i].cam.yaw - ya)); return i !== a && d >= 8 && d <= 60; })
    .sort((i, j) => Math.abs(Math.abs(wrap(views[i].cam.yaw - ya)) - 25) - Math.abs(Math.abs(wrap(views[j].cam.yaw - ya)) - 25)).slice(0, 6);
  if (nbs.length < 1) return null;
  const all = [a, ...nbs], w = G.w;
  const sv = G.verts.filter((i) => w[i] > 0.3);
  if (sv.length < 30) return null;
  const meshOf = (i) => views[i].pos || pos;
  // each frame's image around the groin, slightly blurred (tracking is never exact)
  const img = {};
  for (const i of all) {
    const S = views[i].seg, Pi = P[i], c = views[i].cam, m = meshOf(i);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const v of sv) { const u = Pi.uc + (c.u[0] * m[v * 3] + c.u[2] * m[v * 3 + 2]) / Pi.s, vv = Pi.foot - m[v * 3 + 1] / Pi.s; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, vv); v1 = Math.max(v1, vv); }
    const pad = 0.12 / Pi.s;
    const x0 = Math.max(0, Math.floor(u0 - pad)), y0 = Math.max(0, Math.floor(v0 - pad)), x1 = Math.min(S.w, Math.ceil(u1 + pad)), y1 = Math.min(S.h, Math.ceil(v1 + pad));
    if (x1 - x0 < 8 || y1 - y0 < 8 || !S.img) return null;
    const cw = x1 - x0, ch = y1 - y0, cv = new OffscreenCanvas(cw, ch), g = cv.getContext('2d', { willReadFrequently: true });
    const k = S.img.height / S.h; // image pixels per cut-out pixel
    g.filter = `blur(${Math.max(1, 0.004 / Pi.s).toFixed(1)}px)`;
    g.drawImage(S.img, x0 * k, y0 * k, cw * k, ch * k, 0, 0, cw, ch);
    img[i] = { d: g.getImageData(0, 0, cw, ch).data, x0, y0, cw, ch };
  }
  const tmp = pos.slice(), col = all.map(() => new Float32Array(sv.length * 3)), ok = all.map(() => new Uint8Array(sv.length));
  const sample = (I, u, v, out, o) => {
    const x = u - I.x0 - 0.5, y = v - I.y0 - 0.5, X = Math.floor(x), Y = Math.floor(y);
    if (X < 0 || Y < 0 || X >= I.cw - 1 || Y >= I.ch - 1) return false;
    const fx = x - X, fy = y - Y;
    for (let c = 0; c < 3; c++) {
      const p = (Y * I.cw + X) * 4 + c;
      out[o + c] = (I.d[p] * (1 - fx) + I.d[p + 4] * fx) * (1 - fy) + (I.d[p + I.cw * 4] * (1 - fx) + I.d[p + I.cw * 4 + 4] * fx) * fy;
    }
    return true;
  };
  const score = (p) => {
    G.apply(flat, tmp, p);
    all.forEach((i, j) => {
      const Pi = P[i], c = views[i].cam, m = meshOf(i), I = img[i];
      sv.forEach((v, t) => {
        ok[j][t] = 0;
        if (nrm[v * 3] * c.dir[0] + nrm[v * 3 + 2] * c.dir[2] < 0.15) return; // facing away from this frame
        const x = m[v * 3] + tmp[v * 3] - pos[v * 3], y = m[v * 3 + 1] + tmp[v * 3 + 1] - pos[v * 3 + 1], z = m[v * 3 + 2] + tmp[v * 3 + 2] - pos[v * 3 + 2];
        if (sample(I, Pi.uc + (c.u[0] * x + c.u[2] * z) / Pi.s, Pi.foot - y / Pi.s, col[j], t * 3)) ok[j][t] = 1;
      });
    });
    let s = 0, ws = 0;
    for (let j = 1; j < all.length; j++) {
      const idx = []; for (let t = 0; t < sv.length; t++) if (ok[0][t] && ok[j][t]) idx.push(t);
      if (idx.length < 30) continue;
      let r = 0;
      for (let c = 0; c < 3; c++) {
        let ma = 0, mb = 0; for (const t of idx) { ma += col[0][t * 3 + c]; mb += col[j][t * 3 + c]; } ma /= idx.length; mb /= idx.length;
        let sab = 0, saa = 0, sbb = 0; for (const t of idx) { const da = col[0][t * 3 + c] - ma, db = col[j][t * 3 + c] - mb; sab += da * db; saa += da * da; sbb += db * db; }
        r += sab / Math.sqrt(saa * sbb + 1e-6) / 3;
      }
      s += r * idx.length; ws += idx.length;
    }
    if (!ws) return -1;
    return s / ws - 0.5 * Math.abs(p.sx) - 0.004 * Math.abs(p.roll) - 0.004 * Math.abs(p.deg - gp.deg) - 0.5 * Math.abs(p.ty - gp.ty) - 0.03 * (Math.abs(Math.log(p.ky / gp.ky)) + Math.abs(Math.log(p.kx / gp.kx)) + Math.abs(Math.log(p.kz / gp.kz)));
  };
  const p0 = { ...gp, sx: 0, roll: 0 }, before = score(p0);
  // coarse grid over the sideways shift and swing, then coordinate descent on all four
  let best = before, p = { ...p0 };
  for (const ky of [0.6, 0.8, 1]) for (let sx = -0.06; sx <= 0.0601; sx += 0.01) for (let roll = -30; roll <= 30; roll += 10) { const q = { ...p0, ky: gp.ky * ky, sx, roll }, s = score(q); if (s > best) { best = s; p = q; } }
  const range = { sx: [-0.08, 0.08], roll: [-30, 30], ty: [gp.ty - 0.025, gp.ty + 0.025], deg: [gp.deg - 25, gp.deg + 25], ky: [0.45, 1.8], kx: [0.6, 1.6], kz: [0.45, 2.5] }, step = { sx: 0.005, roll: 5, ty: 0.006, deg: 6, ky: 0.1, kx: 0.1, kz: 0.1 };
  for (let pass = 0; pass < 3; pass++) {
    for (const key of Object.keys(step)) for (const dir of [1, -1]) for (;;) {
      const old = p[key], nv = Math.min(range[key][1], Math.max(range[key][0], old + dir * step[key]));
      if (nv === old) break;
      p[key] = nv; const s = score(p);
      if (s > best + 1e-5) best = s; else { p[key] = old; break; }
    }
    for (const key in step) step[key] /= 2;
  }
  return { p, before, after: best, frames: all.length };
}

// ------------------------------------------------------------------ fitting
const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
function nearestView(views, yaw) {
  let best = 0, bd = Infinity;
  views.forEach((v, i) => { if (v.dropped) return; const d = Math.abs(wrap(v.cam.yaw - yaw)); if (d < bd) { bd = d; best = i; } });
  return best;
}
// Up to n views spread as evenly around the person as the views allow.
function spreadViews(views, n) {
  if (views.length <= n) return views.map((_, i) => i);
  const out = new Set();
  for (let k = 0; k < n; k++) out.add(nearestView(views, (k * 360) / n));
  return [...out];
}

// Which way the person faces in each video frame, from the outlines alone: every frame
// is compared with the template seen from every 5 degrees, then one consistent turn is
// chosen through all frames (dynamic programming: turning speed roughly constant,
// starting while facing the camera). A body's outline can't tell facing the camera
// from facing away, so the start facing the camera settles that.
function estimateYaws(rest, views, P, progress) {
  const B = 72, step = 360 / B, N = views.length;
  const R = views.map((v, i) => raster(v.seg, P[i], v.cam, 150, false));
  const fit = new Float32Array(N * B), buf = new Uint8Array(R[0].w * R[0].h * 4);
  for (let i = 0; i < N; i++) {
    const Ri = R[i], tgtU = centroidU(Ri.m, Ri.w, Ri.h), tmp = buf.length >= Ri.w * Ri.h ? buf.subarray(0, Ri.w * Ri.h) : new Uint8Array(Ri.w * Ri.h);
    for (let b = 0; b < B; b++) {
      const Rb = { ...Ri, c: camera(b * step) };
      // centre the template's outline on the frame's outline before comparing
      const m0 = splat(rest, Rb, tmp, 3), du = tgtU - centroidU(m0, Rb.w, Rb.h);
      const Rs = { ...Rb, P: { ...Rb.P, uc: Rb.P.uc + du / Rb.fx } };
      fit[i * B + b] = iou(splat(rest, Rs, tmp, 3), Ri.m);
    }
  }
  // dynamic programming over (frame, yaw bin) for each turning speed; keep the best.
  // Outlines alone are ambiguous (a stocky person seen from the front looks like a slim
  // template turned 60°), so the steady turn the clip is asked to show weighs in heavily:
  // the outlines adjust the angles, and refineYaw fine-tunes them later.
  const FW = 5;
  let bestCost = Infinity, bestPath = null;
  const cost = new Float32Array(B), next = new Float32Array(B), from = new Int16Array(N * B);
  for (let sp = -30; sp <= 30; sp += 1) {
    if (Math.abs(sp) < 2) continue; // a turn, not standing still
    for (let b = 0; b < B; b++) cost[b] = -fit[b] * FW + Math.abs(wrap(b * step)) / 10; // start facing the camera
    for (let i = 1; i < N; i++) {
      for (let b = 0; b < B; b++) {
        let bc = Infinity, bf = 0;
        for (let a = 0; a < B; a++) {
          // each step either turns at the clip's speed or pauses (standing still before
          // starting, at the end, or while shuffling the feet), a pause costing a little
          const d = wrap(b * step - a * step), c = cost[a] + Math.min(Math.abs(d - sp) / 6, Math.abs(d) / 6 + 0.8);
          if (c < bc) { bc = c; bf = a; }
        }
        next[b] = bc - fit[i * B + b] * FW; from[i * B + b] = bf;
      }
      cost.set(next);
    }
    for (let b = 0; b < B; b++) cost[b] += Math.abs(wrap(b * step)) / 20; // and end roughly facing it again
    let end = 0; for (let b = 1; b < B; b++) if (cost[b] < cost[end]) end = b;
    if (cost[end] < bestCost) {
      bestCost = cost[end];
      const path = new Int16Array(N); path[N - 1] = end;
      for (let i = N - 1; i > 0; i--) path[i - 1] = from[i * B + path[i]];
      bestPath = path;
    }
  }
  progress('Found which way you face in each frame.');
  return Array.from(bestPath, (b) => b * step);
}

// views: [{ key, seg, cam }] (four photos, or many video frames with estimated cams)
// opts.solveYaw: estimate each view's angle first (video); opts.refineYaw: adjust each
// view's angle by a few degrees with the posed body (video).
export async function fitBody(viewsIn, H, progress = () => {}, opts = {}) {
  const T = await loadTemplate();
  const views = viewsIn.map((v) => ({ ...v }));
  const P = views.map((v) => projector(v.seg, H));

  // 1. proportions
  const rest = T.pos.slice(), n = rest.length / 3;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 1; i < rest.length; i += 3) { minY = Math.min(minY, rest[i]); maxY = Math.max(maxY, rest[i]); }
  const k = H / (maxY - minY);
  const J = {};
  for (let i = 0; i < rest.length; i += 3) { rest[i] *= k; rest[i + 1] = (rest[i + 1] - minY) * k; rest[i + 2] *= k; }
  for (const [name, j] of Object.entries(T.joints)) J[name] = [j[0] * k, (j[1] - minY) * k, j[2] * k];
  if (opts.solveYaw) {
    progress('Working out which way you face in each frame…'); await tick();
    // compare against a body in the person's pose: the one already fitted to them if
    // there is one, otherwise the template in an A-pose (people hold their arms out
    // for these clips, and hanging arms made turned views look like better matches)
    let ref = opts.yawMesh;
    if (!ref) { const W0 = skinWeights(rest, J, H, adjacency(T.idx, n)); ref = pose(rest, W0, J, { aL: 24, fL: 0, eL: 0, aR: 24, fR: 0, eR: 0, s: 1, lL: 4, lR: 4, kL: 0, kR: 0, hY: 0, hT: 0 }, new Float32Array(rest.length)); }
    estimateYaws(ref, views, P, progress).forEach((yaw, i) => { views[i].cam = camera(yaw); });
  }
  const R3 = views.map((v, i) => raster(v.seg, P[i], v.cam, 300, false));
  const R6 = views.map((v, i) => raster(v.seg, P[i], v.cam, 600, true));
  const iF = nearestView(views, 0);
  {
    const res = H / 450, W = Math.ceil(1.0 / res), Hh = Math.ceil(H / res) + 2, m = new Uint8Array(W * Hh);
    for (let i = 0; i < n; i++) { const c = Math.floor((rest[i * 3] + 0.5) / res), r = Math.floor((H - rest[i * 3 + 1]) / res); if (c >= 0 && r >= 0 && c < W - 1 && r < Hh - 1) { const p = r * W + c; m[p] = m[p + 1] = m[p + W] = m[p + W + 1] = 1; } }
    const mm = morph(morph(m, W, Hh, 1), W, Hh, 0);
    const lt = landmarks(mm, W, Hh, H / res, 0, 0.5 / res);
    const F = R6[iF], lu = landmarks(F.m, F.w, F.h, F.P.foot * F.fy, F.P.top * F.fy, F.P.uc * F.fx);
    const pairs = [[0, 0]];
    for (const key of ['crotch', 'neck']) if (lt[key] && lu[key] && Math.abs(lt[key] - lu[key]) < 0.08) pairs.push([lt[key] * H, lu[key] * H]);
    // the head above the neck keeps (nearly) its proportions: a neck measured off by a
    // few centimetres must not stretch or squash the head
    const nk = pairs.length > 1 && pairs[pairs.length - 1][0] > 0.7 * H ? pairs[pairs.length - 1] : null;
    if (nk) { const kH = (H - nk[1]) / (H - nk[0]), c = Math.min(1.06, Math.max(0.94, kH)); nk[1] = H - (H - nk[0]) * c; }
    pairs.push([H, H]);
    const remap = (y) => { for (let j = 1; j < pairs.length; j++) if (y <= pairs[j][0] || j === pairs.length - 1) { const [a0, b0] = pairs[j - 1], [a1, b1] = pairs[j]; return b0 + ((y - a0) * (b1 - b0)) / (a1 - a0 || 1); } return y; };
    for (let i = 1; i < rest.length; i += 3) rest[i] = remap(rest[i]);
    for (const j of Object.values(J)) j[1] = remap(j[1]);
  }
  progress('Posing the body…'); await tick();
  const adj = adjacency(T.idx, n);
  const G = genitalModel(rest, T.genital, k);
  const Wt = skinWeights(rest, J, H, adj);

  // 2. pose: coordinate descent on mean outline overlap (on up to 12 views spread
  // around the person, for speed)
  const posed = new Float32Array(rest.length), bufs = R3.map((R) => new Uint8Array(R.w * R.h));
  const live = () => views.map((v, i) => i).filter((i) => !views[i].dropped);
  // centre the body on all the outlines at once: least squares over the views'
  // sideways offsets (each view measures the offset along its own image direction)
  const recentre = (p, Rs, which = live()) => {
    let a = 0, b = 0, c = 0, r0 = 0, r1 = 0;
    for (const i of which) {
      const R = Rs[i], m = splat(p, R), off = ((R.P.uc * R.fx - centroidU(m, R.w, R.h)) * R.P.s) / R.fx, [ux, , uz] = R.c.u;
      a += ux * ux; b += ux * uz; c += uz * uz; r0 += ux * off; r1 += uz * off;
    }
    const det = a * c - b * b; if (Math.abs(det) < 1e-9) return;
    const dx = (c * r0 - b * r1) / det, dz = (a * r1 - b * r0) / det;
    for (let i = 0; i < p.length; i += 3) { p[i] += dx; p[i + 2] += dz; }
  };
  const poseSet = spreadViews(views, 12);
  const score = (q) => {
    pose(rest, Wt, J, q, posed); recentre(posed, R3, poseSet);
    let s = 0; for (const i of poseSet) s += iou(splat(posed, R3[i], bufs[i]), R3[i].m);
    return s / poseSet.length;
  };
  const q = { aL: 0, fL: 0, eL: 0, aR: 0, fR: 0, eR: 0, s: 1, lL: 0, lR: 0, kL: 0, kR: 0, hY: 0, hT: 0 };
  const range = { aL: [-15, 75], fL: [-40, 40], eL: [0, 100], aR: [-15, 75], fR: [-40, 40], eR: [0, 100], s: [0.88, 1.12], lL: [-8, 25], lR: [-8, 25], kL: [0, 30], kR: [0, 30], hY: [0, 0], hT: [0, 0] }; // head turn: not visible in outlines, so not fitted
  const step = { aL: 6, fL: 6, eL: 20, aR: 6, fR: 6, eR: 20, s: 0.05, lL: 6, lR: 6, kL: 6, kR: 6, hY: 8, hT: 6 };
  // coarse search first: arm raise and forward swing over a grid (coordinate descent
  // alone can stop at the starting pose when the arms hang a little out)
  let best = -1, start = { ...q };
  for (let a = -6; a <= 48; a += 6) for (const fw of [-16, 0, 16]) {
    const t = { ...q, aL: a, aR: a, fL: fw, fR: fw }, s = score(t);
    if (s > best) { best = s; start = t; }
  }
  Object.assign(q, start);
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
  pose(rest, Wt, J, q, posed); recentre(posed, R3);

  // video: fine-tune each frame's angle against the posed body, then leave out frames
  // whose outline doesn't fit the others (the person moved, or a bad cut-out)
  if (opts.refineYaw && views.length > 4) {
    progress('Fine-tuning the angle of each frame…'); await tick();
    const tbuf6 = R6.map((R) => new Uint8Array(R.w * R.h));
    const setCam = (i, yaw) => { views[i].cam = camera(yaw); R3[i].c = R6[i].c = views[i].cam; };
    for (let i = 0; i < views.length; i++) {
      let yaw = views[i].cam.yaw, bi = iou(splat(posed, R3[i], bufs[i]), R3[i].m);
      const y0 = yaw, ok = (y) => Math.abs(wrap(y - y0)) <= 8; // outlines are ambiguous: only fine-tune
      for (const st of [4, 2, 1]) for (const d of [st, -st]) {
        for (;;) { if (!ok(yaw + d)) break; setCam(i, yaw + d); const s = iou(splat(posed, R3[i], bufs[i]), R3[i].m); if (s > bi + 1e-4) { bi = s; yaw += d; } else break; }
      }
      // then to half a degree on the finer outline (colours from different frames must
      // land on the same spot of the body)
      const R = R6[i], buf = tbuf6[i], sc = () => iou(fillTris(posed, T.idx, R, buf), R.m);
      setCam(i, yaw); let bf = sc();
      for (const st of [1, 0.5]) for (const d of [st, -st]) {
        for (;;) { if (!ok(yaw + d)) break; setCam(i, yaw + d); const s = sc(); if (s > bf + 1e-5) { bf = s; yaw += d; } else break; }
      }
      setCam(i, ((yaw % 360) + 360) % 360);
      views[i].fit = bi;
    }
    const fits = views.map((v) => v.fit).sort((a, b) => a - b), med = fits[fits.length >> 1];
    for (const v of views) v.dropped = v.fit < med - 0.06;
    // never leave a side of the person unseen: each 30° sector keeps its best frame
    // (dropping every front-facing frame would paint the face from the side)
    for (let s = 0; s < 12; s++) {
      const inS = views.filter((v) => Math.floor((((v.cam.yaw % 360) + 360) % 360) / 30) === s);
      if (inS.length && inS.every((v) => v.dropped)) inS.reduce((a, b) => (b.fit > a.fit ? b : a)).dropped = false;
    }
    recentre(posed, R3);
  }
  progress(`Shaping the body to the outlines (pose overlap ${(best * 100).toFixed(0)}%)…`); await tick();

  // 3. shape. Each vertex on the template's outline in a view measures how far the
  // cut-out's outline is, sideways in that view. Mismatches over 2.5 cm are ignored:
  // those are pose or cut-out errors, not body shape, and following them is what made
  // sheets of skin. Measurements are spread only to nearby vertices (a weighted local
  // average that fades out, not a global diffusion), and only vertices whose surface
  // faces the direction of movement move, so the chest never slides because a side
  // outline changed.
  const pos = posed.slice(), tbuf = R6.map((R) => new Uint8Array(R.w * R.h));
  // The head keeps the template's shape (only scaled and placed): hair, lights behind
  // the head and small head turns make its outlines unreliable, and following them
  // gave lumpy, disfigured heads. It fades in over the neck.
  let cx = 0, cz = 0, nc = 0;
  for (let i = 0; i < n; i++) if (posed[i * 3 + 1] > 0.9 * H) { cx += posed[i * 3]; cz += posed[i * 3 + 2]; nc++; }
  cx /= nc || 1; cz /= nc || 1;
  const head = new Float32Array(n);
  for (let i = 0; i < n; i++) head[i] = smooth(0.82 * H, 0.86 * H, posed[i * 3 + 1]) * (1 - smooth(0.13, 0.18, Math.hypot(posed[i * 3] - cx, posed[i * 3 + 2] - cz)));
  // hands keep the template's shape (fingers are too thin for an outline to shape:
  // the fit only mangled them); arms may move less than the torso and legs
  const keep = new Float32Array(n), cap = new Float32Array(n);
  {
    const jh = [J['left hand'], J['right hand']];
    for (let i = 0; i < n; i++) {
      const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
      keep[i] = Math.max(...jh.map((w) => 1 - smooth(0.0, 0.04, Math.hypot(x - w[0], y - w[1], z - w[2]) - 0.05)));
      const arm = Math.min(1, Wt[i * NB + 1] + Wt[i * NB + 2] + Wt[i * NB + 3] + Wt[i * NB + 4]);
      cap[i] = 0.03 - 0.012 * arm;
    }
  }
  const iters = 6, IGNORE = 0.025, used = live();
  const Dx = new Float32Array(n), Dz = new Float32Array(n), Wv = new Float32Array(n);
  let hx = 0, hz = 0; // the head's overall shift (it moves as a whole)
  for (let it = 0; it < iters; it++) {
    const nrm = vertexNormals(pos, T.idx);
    Dx.fill(0); Dz.fill(0); Wv.fill(0);
    const hsu = [];
    for (const v of used) {
      const R = R6[v], tm = fillTris(pos, T.idx, R, tbuf[v]), { w, h } = R, mpp = R.P.s / R.fx, [ux, , uz] = R.c.u;
      for (let i = 0; i < n; i++) {
        const na = nrm[i * 3] * ux + nrm[i * 3 + 2] * uz; if (Math.abs(na) < 0.5 || G.zone[i]) continue;
        const [u, vv] = px(R, pos, i), x = Math.round(u), y = Math.round(vv);
        if (x < 2 || y < 1 || x >= w - 2 || y >= h - 1) continue;
        // on the template's outline: the pixels just beyond it, in the normal's direction, are empty
        const du = Math.sign(na), p0 = y * w + x;
        if (!tm[p0] || tm[p0 + du] || tm[p0 + 2 * du]) continue;
        const d = R.sdf[p0] * mpp; // metres outside (+) or inside (−) the cut-out
        if (Math.abs(d) > IGNORE) continue;
        const move = -d * Math.sign(na); // along the image direction: out if the cut-out is bigger
        if (head[i] > 0.5) { hsu.push([move, ux, uz]); continue; }
        Dx[i] += move * ux; Dz[i] += move * uz; Wv[i] += 1;
      }
    }
    // head shift: least squares over all views' sideways offsets (each view sees only
    // its own sideways direction), half a step at a time
    if (hsu.length > 20) {
      let a = 0, b = 0, c = 0, ex = 0, ez = 0;
      for (const [m, ux, uz] of hsu) { a += ux * ux; b += ux * uz; c += uz * uz; ex += m * ux; ez += m * uz; }
      // both sides of the head are measured: their average is the shift, their difference is width (ignored)
      const det = a * c - b * b;
      if (det > 1e-6) { hx += (0.5 * (c * ex - b * ez)) / det; hz += (0.5 * (a * ez - b * ex)) / det; }
      const l = Math.hypot(hx, hz); if (l > 0.05) { hx *= 0.05 / l; hz *= 0.05 / l; }
    }
    const nx = relax(Dx, adj, 12), nz = relax(Dz, adj, 12), den = relax(Wv, adj, 12);
    for (let i = 0; i < n; i++) {
      if (den[i] <= 1e-4) continue;
      const g = Math.min(1, den[i] * 4) / den[i], dx = nx[i] * g, dz = nz[i] * g, l = Math.hypot(dx, dz);
      if (l < 1e-6) continue;
      const face = smooth(0.2, 0.6, Math.abs((nrm[i * 3] * dx + nrm[i * 3 + 2] * dz) / l)), kk = 0.7 * face * (1 - G.zone[i]) * (1 - head[i]) * (1 - keep[i]);
      pos[i * 3] += dx * kk; pos[i * 3 + 2] += dz * kk;
    }
    for (let i = 0; i < n; i++) {
      const dx = pos[i * 3] - posed[i * 3], dz = pos[i * 3 + 2] - posed[i * 3 + 2], l = Math.hypot(dx, dz);
      const C = cap[i] * (1 - keep[i]) + 1e-4;
      if (l > C) { pos[i * 3] = posed[i * 3] + (dx * C) / l; pos[i * 3 + 2] = posed[i * 3 + 2] + (dz * C) / l; }
    }
    laplacianSmooth(pos, adj, 1, 0.5); laplacianSmooth(pos, adj, 1, -0.53); // Taubin: smooths without shrinking
    for (let i = 0; i < n; i++) if (head[i] > 0) {
      pos[i * 3] += (posed[i * 3] + hx - pos[i * 3]) * head[i]; pos[i * 3 + 1] += (posed[i * 3 + 1] - pos[i * 3 + 1]) * head[i]; pos[i * 3 + 2] += (posed[i * 3 + 2] + hz - pos[i * 3 + 2]) * head[i];
    }
    progress(`Shaping the body to the outlines… ${Math.round(((it + 1) / iters) * 100)}%`); await tick();
  }
  // distortions: the shape change (not the surface itself, which keeps the template's
  // detail) should vary smoothly over the body. Where it jumps from one spot to its
  // neighbours (a dent or spike where a cut-out was wrong), it's replaced with its
  // neighbourhood's average.
  {
    const D = [0, 1, 2].map((c) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = pos[i * 3 + c] - posed[i * 3 + c]; return a; });
    const S = D.map((a) => relax(a, adj, 8));
    for (let i = 0; i < n; i++) {
      if (G.zone[i] > 0) continue;
      const e = Math.hypot(D[0][i] - S[0][i], D[1][i] - S[1][i], D[2][i] - S[2][i]);
      const t = smooth(0.004, 0.01, e); // up to 4 mm is real shape; from 1 cm it's a glitch
      for (let c = 0; c < 3; c++) pos[i * 3 + c] = posed[i * 3 + c] + D[c][i] + (S[c][i] - D[c][i]) * t;
    }
  }
  recentre(pos, R6);
  const flat = pos.slice(); // the body with the genitals still flattened

  // 5. tracking: people move a little between frames (arms drift, the body sways on
  // the spot while turning). One shared body shape, but each frame gets its own arm and
  // leg angles and its own sideways position, so the texture from each frame is taken
  // through the body as it was posed in that frame. Painting every frame onto one
  // shared pose is what made doubled hands.
  progress('Tracking arms and legs in each frame…'); await tick();
  const base = pose(rest, Wt, J, q, new Float32Array(rest.length));
  const Dsp = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i++) Dsp[i] = pos[i] - base[i];
  const movers = [];
  for (let i = 0; i < n; i++) { let s = 0; for (let b = 1; b < NB; b++) s += Wt[i * NB + b]; if (s > 0) movers.push(i); }
  const mv = Uint32Array.from(movers), keys = ['aL', 'fL', 'eL', 'aR', 'fR', 'eR', 'lL', 'lR', 'kL', 'kR'];
  const frameMesh = (qq, out) => {
    pose(rest, Wt, J, qq, out, mv);
    for (const i of mv) { out[i * 3] += Dsp[i * 3]; out[i * 3 + 1] += Dsp[i * 3 + 1]; out[i * 3 + 2] += Dsp[i * 3 + 2]; }
    return out;
  };
  for (const i of used) {
    const R = R3[i], uc0 = P[i].uc, m = pos.slice(), qi = { ...q };
    let du = 0;
    // a small pull toward the shared pose keeps an angle the outline can't see (an arm
    // raise in a side view) from wandering
    const sc = () => { P[i].uc = uc0 + du / P[i].s; frameMesh(qi, m); let pen = 0; for (const key of keys) pen += Math.abs(qi[key] - q[key]); return iou(splat(m, R, bufs[i]), R.m) - 0.0006 * pen - 0.3 * Math.abs(du); };
    let bs = sc();
    for (const st of [4, 2, 1]) {
      for (const d of [st, -st]) for (;;) { du += d * 0.005; const s = sc(); if (s > bs + 1e-5) bs = s; else { du -= d * 0.005; break; } }
      for (const key of keys) for (const d of [st, -st]) for (;;) {
        const old = qi[key], nv = Math.min(range[key][1], Math.max(range[key][0], old + d));
        if (nv === old) break;
        qi[key] = nv; const s = sc(); if (s > bs + 1e-5) bs = s; else { qi[key] = old; break; }
      }
    }
    P[i].uc = uc0 + du / P[i].s;
    views[i].pose = qi;
    views[i].pos = frameMesh(qi, m);
    await tick();
  }
  // 4. genitals: the template's own, put back and sized to the person's outlines,
  // against each side view's own tracked body (after tracking, so a hand hanging by
  // the groin is where it really was)
  progress('Matching the genital shape to the side views…'); await tick();
  const armV = []; for (let i = 0; i < n; i++) if (Wt[i * NB + 1] + Wt[i * NB + 2] + Wt[i * NB + 3] + Wt[i * NB + 4] > 0.5) armV.push(i);
  const gp = fitGenitals(G, flat, pos, T.idx, views, P, (i) => views[i].pos || flat, armV);
  for (const i of used) if (views[i].pos) G.apply(views[i].pos, views[i].pos, gp);
  const prior = posed.slice(); G.apply(posed, prior, { ...gp, ky: gp.ky * 1.2, kz: gp.kz * 1.25 }); // generous, for the cut-out guide
  // 6. genitals placed where the frames agree on their colours
  progress('Lining the genitals up with the frames…'); await tick();
  let gp2 = gp;
  const al = alignGenitals(G, flat, pos, vertexNormals(pos, T.idx), views, P, used, gp);
  if (al && al.after > al.before + 0.02) {
    const old = pos.slice();
    G.apply(flat, pos, al.p);
    for (const i of used) if (views[i].pos) for (const v of G.verts) for (let c = 0; c < 3; c++) views[i].pos[v * 3 + c] += pos[v * 3 + c] - old[v * 3 + c];
    gp2 = { ...gp, ...al.p };
  }
  if (al) gp2 = { ...gp2, photo: { before: +al.before.toFixed(3), after: +al.after.toFixed(3), frames: al.frames } };
  const meshOf = (i) => views[i].pos || pos;
  const mean = (arr) => used.reduce((s, i) => s + arr(i), 0) / used.length;
  const finalIou = mean((i) => iou(fillTris(meshOf(i), T.idx, R6[i], tbuf[i]), R6[i].m));
  // regions whose look can't be tracked between frames (face turns, genitals swing,
  // fingers move): the texture there comes from the single best frame, not a blend
  const sharp = new Float32Array(n), jh = [J['left hand'], J['right hand']];
  for (let i = 0; i < n; i++) {
    const x = rest[i * 3], y = rest[i * 3 + 1], z = rest[i * 3 + 2];
    const hand = Math.max(...jh.map((w) => 1 - smooth(0.02, 0.06, Math.hypot(x - w[0], y - w[1], z - w[2]) - 0.07)));
    sharp[i] = Math.max(G.zone[i] > 0 ? 1 : 0, head[i], hand);
  }
  // the body's objects and parts
  const label = labelParts(rest, J, H, {
    armW: (i, s) => (s === 'left' ? Wt[i * NB + 1] + Wt[i * NB + 2] : Wt[i * NB + 3] + Wt[i * NB + 4]),
    legW: (i, s) => (s === 'left' ? Wt[i * NB + 5] + Wt[i * NB + 7] : Wt[i * NB + 6] + Wt[i * NB + 8]),
    headW: head, genZone: T.genital.w.map((w) => (w > 0.6 ? 1 : 0)), origZ: T.genital.origZ.map((z) => z * k), // the template's own genital vertices
  });
  // face and genitals: painted from one front-facing frame as a whole (a patchwork of
  // frames doesn't line up, since angles are off by a few degrees and heads turn)
  const anchor = new Float32Array(n);
  for (let i = 0; i < n; i++) anchor[i] = Math.max(G.zone[i] > 0 ? 1 : 0, head[i]);
  const poseIou6 = mean((i) => iou(fillTris(posed, T.idx, R6[i], tbuf[i]), R6[i].m));
  // prior: the posed template before shaping. Shaping follows the cut-outs (errors
  // included), so a prior built from it would confirm the cut-outs' own mistakes.
  return { pos, idx: T.idx, normals: vertexNormals(pos, T.idx), P, views, pose: q, genital: gp2, prior, sharp, anchor, parts: label, overlap: { pose: poseIou6, shape: finalIou } };
}

// The posed (unshaped) body's outline in view i, at a given resolution of that image:
// the shape prior used to refine the automatic cut-out.
export function priorMask(fit, i, k, w, h) {
  const seg = fit.views[i].seg;
  const R = { w, h, fx: k / seg.k, fy: k / seg.k, P: fit.P[i], c: fit.views[i].cam };
  return fillTris(fit.prior, fit.idx, R);
}
