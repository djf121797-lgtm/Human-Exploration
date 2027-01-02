// Bakes one texture for the fitted body by blending the photos (four photos, or up to
// 12 video frames spread around the person), on the GPU.
//
// Every point of the surface takes a weighted average of the photos that see it:
//   weight = (how directly the camera faces the surface)^6
//          × visible from that camera (a depth map per view, like a shadow map)
//          × not too close to the edge of that photo's cut-out (no background fringe).
// The photos are also balanced against each other (per-channel gains) so exposure
// and white-balance differences between them don't show as patches.
//
// UV layout: each triangle pair gets a small square cell of the texture (the mesh has
// no natural unwrapping). Each cell is filled only inside its triangles, then the
// gaps are padded by dilation so filtering never pulls in a neighbour's colours.

import * as THREE from 'three';
import { distanceField } from './segment.js';
import { PARTS, OBJECTS } from './parts.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

// A crop of the photo around the person, with the background replaced by the
// person's own edge colours pushed outward (so edge texels stay on-colour).
function photoCrop(S, maxW, maxH) {
  const b = S.bbox, pad = 0.03 * (b.y1 - b.y0);
  const sx0 = Math.max(0, b.x0 - pad), sy0 = Math.max(0, b.y0 - pad);
  const sw = Math.min(S.w, b.x1 + pad) - sx0, sh = Math.min(S.h, b.y1 + pad) - sy0; // in mask pixels
  const sc = Math.min(1, maxH / (sh / S.k), maxW / (sw / S.k)), dw = Math.round((sw / S.k) * sc), dh = Math.round((sh / S.k) * sc);
  const m = new OffscreenCanvas(S.w, S.h), mg = m.getContext('2d'), md = new ImageData(S.w, S.h);
  for (let p = 0; p < S.mask.length; p++) md.data[p * 4 + 3] = S.mask[p] ? 255 : 0;
  mg.putImageData(md, 0, 0);
  const cut = new OffscreenCanvas(dw, dh), cg = cut.getContext('2d');
  cg.drawImage(S.img, sx0 / S.k, sy0 / S.k, sw / S.k, sh / S.k, 0, 0, dw, dh);
  cg.globalCompositeOperation = 'destination-in';
  cg.drawImage(m, sx0, sy0, sw, sh, 0, 0, dw, dh);
  const out = new OffscreenCanvas(dw, dh), og = out.getContext('2d');
  og.drawImage(cut, 0, 0);
  og.globalCompositeOperation = 'destination-over';
  for (let r = 2; r <= 48; r *= 1.5) for (let a = 0; a < 8; a++) og.drawImage(cut, Math.round(r * Math.cos((a * Math.PI) / 4)), Math.round(r * Math.sin((a * Math.PI) / 4)));
  og.fillStyle = '#808080'; og.fillRect(0, 0, dw, dh);
  return { canvas: out, crop: [sx0, sy0, sw, sh] };
}

// Mean colour of the person's pixels in a photo (the inner part of the cut-out).
// The room right next to the person at body height (a ring just outside the cut-out),
// and how far apart it is from their skin: used to reject bits of wall that a cut-out
// kept in a gap (under the arms, between the legs). Off when skin and room look alike.
function roomColour(S, skin) {
  const c = new OffscreenCanvas(S.w, S.h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(S.img, 0, 0, S.w, S.h);
  const d = g.getImageData(0, 0, S.w, S.h).data, f = distanceField(S.mask, S.w, S.h);
  let y0 = S.h, y1 = 0; for (let p = 0; p < S.mask.length; p++) if (S.mask[p]) { const y = (p / S.w) | 0; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const rows = [y0 + 0.2 * (y1 - y0), y0 + 0.65 * (y1 - y0)], vals = [[], [], []];
  for (let y = Math.floor(rows[0]); y < rows[1]; y += 2) for (let x = 0; x < S.w; x += 2) {
    const p = y * S.w + x; if (f[p] < 4 || f[p] > 40) continue;
    for (let ch = 0; ch < 3; ch++) vals[ch].push(d[p * 4 + ch]);
  }
  if (vals[0].length < 50) return [0, 0, 0, 0];
  const med = vals.map((v) => { v.sort((a, b2) => a - b2); return v[v.length >> 1]; });
  const sep = Math.hypot(med[0] - skin[0], med[1] - skin[1], med[2] - skin[2]) / 255;
  return [...med.map((v) => v / 255), sep > 0.22 ? sep * 0.45 : 0]; // threshold: under half the gap
}
function meanColour(S) {
  const c = new OffscreenCanvas(S.w, S.h), g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(S.img, 0, 0, S.w, S.h);
  const d = g.getImageData(0, 0, S.w, S.h).data, f = distanceField(S.mask, S.w, S.h), m = [0, 0, 0];
  let n = 0;
  for (let p = 0; p < S.mask.length; p += 3) if (f[p] < -6) { m[0] += d[p * 4]; m[1] += d[p * 4 + 1]; m[2] += d[p * 4 + 2]; n++; }
  return n ? m.map((v) => v / n) : [128, 128, 128];
}

// A = (centre column, metres per pixel, foot row, -), B = (-, width, height, edge width)
const depthVS = `
uniform vec4 A; uniform vec4 B; uniform vec3 U; uniform vec3 dir; varying float vd; attribute float grp; varying float vg;
void main() {
  vec3 p = position; vg = grp;
  float u = A.x + dot(p, U) / A.y, w = A.z - p.y / A.y;
  vd = dot(p, dir);
  gl_Position = vec4(u / B.y * 2.0 - 1.0, 1.0 - w / B.z * 2.0, -vd * 0.4, 1.0);
}`;
const depthFS = `varying float vd; varying float vg; void main() { gl_FragColor = vec4(vd, vg, 0.0, 1.0); }`;

// Per view: a depth map (visibility) packed with the distance inside the cut-out, one
// texture; all the photos share one atlas. That keeps a 12-view bake within the
// texture units every GPU has.
function bakeFS(NV) {
  let body = '';
  for (let i = 0; i < NV; i++) body += `
  {
    vec4 A = vA[${i}]; vec4 B = vB[${i}];
    vec3 Q = vQ${i}; // this spot on the body as it was posed in this frame
    float u = A.x + dot(Q, vU[${i}]) / A.y, w = A.z - Q.y / A.y;
    vec4 dv = texture2D(dv${i}, vec2(u / B.y, 1.0 - w / B.z));
    vec3 fq = cross(dFdx(Q), dFdy(Q));
    vec3 nq = length(fq) > 1e-12 && fok ? normalize(n + normalize(fq) - f0) : n; // normal turned with the limb
    float nd = dot(nq, vDir[${i}]);
    // the face's template geometry doesn't match the person's (eye sockets, brow), so it
    // is allowed a looser depth check there
    float vis = step(dv.r - mix(0.012, 0.05, sharp), dot(Q, vDir[${i}]));
    float edge = smoothstep(0.5, B.w, dv.g);
    // only pixels showing this spot's own object (a hand resting on a thigh passes the
    // depth check, but the pixel is the hand's), and none near where one object
    // overlaps another in the frame: a part tracked a few centimetres off would
    // otherwise paint its neighbour (hands on thighs)
    float own = dv.b < 0.5 || abs(dv.b - vGrp) < 0.5 ? 1.0 : 0.0;
    float rpx = 0.035 / A.y, occ = smoothstep(0.3 * rpx, rpx, dv.a);
    edge *= own * occ;
    vec2 rel = vec2((u - vCrop[${i}].x) / vCrop[${i}].z, (w - vCrop[${i}].y) / vCrop[${i}].w);
    vec3 col = texture2D(atlas, vCell[${i}].xy + clamp(rel, 0.0, 1.0) * vCell[${i}].zw).rgb * vGain[${i}];
    vec3 raw = col / vGain[${i}];
    float notRoom = vRoom[${i}].w > 0.0 ? smoothstep(0.6, 1.0, distance(raw, vRoom[${i}].rgb) / vRoom[${i}].w) : 1.0;
    float wt = pow(max(nd, 0.0), 9.0) * vis * edge * notRoom; // sharp: the frame facing a spot most squarely dominates
    // the front frame owns the face's whole front half, depth check or not (the
    // template's eye sockets and brow would otherwise hand spots to other frames)
    if (${i} == anchorView && vAnc > 0.0) { float own = vAnc * smoothstep(0.1, 0.4, nd); wt = mix(wt, 1e4 * max(nd, 0.02) * edge, own); }
    C[${i}] = col; Wv[${i}] = wt; wmax = max(wmax, wt);
    float fb = max(nd, 0.0) * (0.2 + 0.8 * vis) * (0.05 + 0.95 * edge); // fallback: still avoid cut-out edges
    if (fb > bestW) { bestW = fb; best = col; }
  }`;
  const samplers = Array.from({ length: NV }, (_, i) => 'dv' + i).join(', ');
  return `
uniform sampler2D atlas, ${samplers};
uniform vec4 vRoom[${NV}]; uniform vec4 vA[${NV}]; uniform vec4 vB[${NV}]; uniform vec3 vU[${NV}]; uniform vec3 vDir[${NV}]; uniform vec4 vCrop[${NV}]; uniform vec4 vCell[${NV}]; uniform vec3 vGain[${NV}];
uniform int anchorView; varying float vAnc; varying float vGrp;
varying vec3 vP; varying vec3 vN; ${Array.from({ length: NV }, (_, i) => `varying vec3 vQ${i};`).join(' ')}
void main() {
  // the normal's length carries how "sharp" this spot is (1 = take the best frame only)
  float sharp = clamp(length(vN) - 1.0, 0.0, 1.0);
  vec3 n = normalize(vN), acc = vec3(0.0), best = vec3(0.5); float wsum = 0.0, bestW = -1.0, wmax = 0.0;
  vec3 f0r = cross(dFdx(vP), dFdy(vP)); bool fok = length(f0r) > 1e-12; vec3 f0 = fok ? normalize(f0r) : vec3(0.0);
  vec3 C[${NV}]; float Wv[${NV}];
  ${body}
  // nothing saw this spot clearly: marked (alpha 0.6) and filled in later from the
  // surrounding skin of the same object
  if (wmax <= 0.002) { gl_FragColor = vec4(clamp(best, 0.0, 1.0), 0.6); return; }
  // where the look can't be tracked between frames, frames that face the spot less
  // squarely than the best one fade out fast
  float ex = 200.0 * sharp + 0.001; // near-hard choice; (pow(0, 0) is undefined in GLSL)
  ${Array.from({ length: NV }, (_, i) => `Wv[${i}] *= pow(Wv[${i}] / wmax, ex); acc += C[${i}] * Wv[${i}]; wsum += Wv[${i}];`).join('\n  ')}
  // Robust blend: down-weight colours that disagree with the others (a bit of room
  // caught in one frame's cut-out, a highlight, a frame where an arm moved).
  vec3 m = acc / wsum;
  for (int it = 0; it < 2; it++) {
    vec3 a2 = vec3(0.0); float w2 = 0.0;
    ${Array.from({ length: NV }, (_, i) => `{ vec3 d = C[${i}] - m; float k = Wv[${i}] * exp(-dot(d, d) / 0.013); a2 += C[${i}] * k; w2 += k; }`).join('\n    ')}
    if (w2 > wsum * 0.05) m = a2 / w2;
  }
  gl_FragColor = vec4(clamp(m, 0.0, 1.0), 1.0);
}`;
}
const bakeVS = (NV) => `varying vec3 vP; varying vec3 vN; attribute float anc; varying float vAnc; varying float vGrp;
${Array.from({ length: NV }, (_, i) => `attribute vec3 p${i}; varying vec3 vQ${i};`).join('\n')}
void main() {
  // the object id rides in uv.x (2 × id + u): every attribute slot is taken
  vGrp = floor(uv.x * 0.5); vec2 t = vec2(uv.x - 2.0 * vGrp, uv.y);
  vP = position; vN = normal; vAnc = anc; ${Array.from({ length: NV }, (_, i) => `vQ${i} = p${i};`).join(' ')} gl_Position = vec4(t * 2.0 - 1.0, 0.0, 1.0);
}`;
const dilateFS = `
uniform sampler2D src; uniform vec2 texel; varying vec2 vUv;
void main() {
  vec4 c = texture2D(src, vUv);
  vec3 s = vec3(0.0); float n = 0.0;
  for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
    vec4 q = texture2D(src, vUv + vec2(float(dx), float(dy)) * texel);
    float k = step(0.5, q.a); s += q.rgb * k; n += k;
  }
  vec4 grown = n > 0.0 ? vec4(s / max(n, 1.0), 1.0) : vec4(0.0);
  gl_FragColor = c.a > 0.5 ? c : grown;
}`;

// Skin no frame saw clearly (texels with alpha 0.6): each vertex takes the average of
// the seen texels next to it, vertices with none take their neighbours' colours (spread
// over the mesh, only within the same object, so a thigh is never filled from a hand),
// and the unseen texels of each triangle are painted from its corners.
// Skin that isn't skin: wall showing through a gap the cut-out missed (white, grey or
// the wall's tint), painted onto an arm or the side of the head. The body's skin colour
// is learned from the chest, belly and thighs (hue only, so shading doesn't matter);
// any bright texel far from that hue, on any part, is marked unseen and gets filled
// from the surrounding skin of the same object like skin no frame saw. Dark texels
// (hair, beard, shadow) are left alone.
function dropNonSkin(px, size, uvs, triPart) {
  const T = triPart.length, pm = new Uint8Array(size * size).fill(255);
  for (let t = 0; t < T; t++) { // which part each texel belongs to
    const U = [uvs[t * 6] * size, uvs[t * 6 + 2] * size, uvs[t * 6 + 4] * size], V = [size - uvs[t * 6 + 1] * size, size - uvs[t * 6 + 3] * size, size - uvs[t * 6 + 5] * size];
    const det = (V[1] - V[2]) * (U[0] - U[2]) + (U[2] - U[1]) * (V[0] - V[2]); if (Math.abs(det) < 1e-12) continue;
    const x0 = Math.max(0, Math.floor(Math.min(...U)) - 1), x1 = Math.min(size - 1, Math.ceil(Math.max(...U)) + 1), y0 = Math.max(0, Math.floor(Math.min(...V)) - 1), y1 = Math.min(size - 1, Math.ceil(Math.max(...V)) + 1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const X = x + 0.5, Y = y + 0.5;
      const l0 = ((V[1] - V[2]) * (X - U[2]) + (U[2] - U[1]) * (Y - V[2])) / det, l1 = ((V[2] - V[0]) * (X - U[2]) + (U[0] - U[2]) * (Y - V[2])) / det;
      if (l0 >= -0.2 && l1 >= -0.2 && 1 - l0 - l1 >= -0.2) pm[y * size + x] = triPart[t];
    }
  }
  const trusted = new Set(['Chest', 'Abdomen', 'Left thigh', 'Right thigh'].map((nm) => PARTS.findIndex((p) => p.name === nm)));
  const gen = new Set(PARTS.map((p, i) => (p.object === OBJECTS.indexOf('Genitals') ? i : -1)).filter((i) => i >= 0));
  const chroma = (k) => { const s = px[k] + px[k + 1] + px[k + 2] + 1; return [px[k] / s, px[k + 2] / s, s / 3]; };
  const R = [], B = [], L = [];
  for (let p = 0; p < size * size; p += 7) { const k = p * 4; if (px[k + 3] > 200 && trusted.has(pm[p])) { const [rn, bn, l] = chroma(k); R.push(rn); B.push(bn); L.push(l); } }
  if (R.length < 500) return 0;
  const med = (a) => { const s = Float32Array.from(a).sort(); return s[s.length >> 1]; };
  const r0 = med(R), b0 = med(B), l0 = med(L);
  const D = R.map((rn, i) => (L[i] >= 0.6 * l0 ? Math.hypot(rn - r0, B[i] - b0) : -1)).filter((d) => d >= 0).sort((a, c) => a - c);
  // skin varies a little in hue (redder hands, paler soles); white wall is ~0.15 away
  // (from the typical spread: the sample itself may hold some wall, so no high percentiles)
  const thr = Math.min(0.075, Math.max(0.05, D[D.length >> 1] * 3.5));
  // too blue for skin (grey, pink, lilac wall): shading and hairs never add blue
  const Bx = B.map((bn, i) => (L[i] >= 0.6 * l0 ? bn - b0 : -1)).filter((d) => d > -1).sort((a, c) => a - c);
  const bthr = Math.min(0.045, Math.max(0.028, Bx[Math.floor(Bx.length * 0.75)] * 3));
  const bad = new Uint8Array(size * size);
  let count = 0;
  for (let p = 0; p < size * size; p++) {
    const k = p * 4; if (px[k + 3] <= 200 || pm[p] === 255) continue;
    const [rn, bn, l] = chroma(k);
    if (l < 0.35 * l0) continue; // dark: hair, beard, deep shadow
    const d = Math.hypot(rn - r0, bn - b0), g = gen.has(pm[p]) ? 1.6 : 1;
    // mid-dark texels count only when clearly grey or blue (wall in shadow), not brown (hair)
    if ((l >= 0.6 * l0 && d > g * thr) || bn - b0 > g * bthr * (l >= 0.6 * l0 ? 1 : 1.3)) { bad[p] = 1; count++; }
  }
  // take a 2-texel margin around each patch too (its blurred rim isn't skin either)
  for (let p = 0; p < size * size; p++) if (bad[p] === 1) {
    const x = p % size, y = (p - x) / size;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < size && Y < size && !bad[Y * size + X] && pm[Y * size + X] !== 255) bad[Y * size + X] = 2; }
  }
  for (let p = 0; p < size * size; p++) if (bad[p] && px[p * 4 + 3] > 200) px[p * 4 + 3] = 153;
  return count;
}

function fillUnseen(px, size, uvs, idx, n, lab) {
  const T = idx.length / 3, acc = new Float32Array(n * 3), cnt = new Float32Array(n);
  const at = (u, v) => (Math.min(size - 1, Math.max(0, Math.floor(size - v * size))) * size + Math.min(size - 1, Math.max(0, Math.floor(u * size)))) * 4;
  let unseen = 0;
  for (let t = 0; t < T; t++) {
    const cu = (uvs[t * 6] + uvs[t * 6 + 2] + uvs[t * 6 + 4]) / 3, cv = (uvs[t * 6 + 1] + uvs[t * 6 + 3] + uvs[t * 6 + 5]) / 3;
    for (let e = 0; e < 3; e++) {
      const k = at(uvs[t * 6 + e * 2] * 0.6 + cu * 0.4, uvs[t * 6 + e * 2 + 1] * 0.6 + cv * 0.4), v = idx[t * 3 + e];
      if (px[k + 3] > 200) { acc[v * 3] += px[k]; acc[v * 3 + 1] += px[k + 1]; acc[v * 3 + 2] += px[k + 2]; cnt[v]++; } else unseen++;
    }
  }
  if (!unseen) return;
  // neighbours (same object only)
  const obj = (v) => (lab ? PARTS[lab[v]].object : 0), nb = Array.from({ length: n }, () => []);
  for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) {
    const a = idx[t * 3 + e], c = idx[t * 3 + ((e + 1) % 3)];
    if (obj(a) === obj(c)) { nb[a].push(c); nb[c].push(a); }
  }
  const col = new Float32Array(n * 3), known = new Uint8Array(n);
  for (let v = 0; v < n; v++) if (cnt[v]) { known[v] = 1; for (let c = 0; c < 3; c++) col[v * 3 + c] = acc[v * 3 + c] / cnt[v]; }
  // spread outward ring by ring from the seen vertices
  let front = []; for (let v = 0; v < n; v++) if (known[v]) front.push(v);
  while (front.length) {
    const next = [];
    for (const v of front) for (const u of nb[v]) if (!known[u]) {
      let s0 = 0, s1 = 0, s2 = 0, m = 0;
      for (const w of nb[u]) if (known[w]) { s0 += col[w * 3]; s1 += col[w * 3 + 1]; s2 += col[w * 3 + 2]; m++; }
      col[u * 3] = s0 / m; col[u * 3 + 1] = s1 / m; col[u * 3 + 2] = s2 / m; known[u] = 2; next.push(u);
    }
    for (const u of next) known[u] = 1;
    front = next;
  }
  // paint the unseen texels of each triangle from its corners
  for (let t = 0; t < T; t++) {
    const U = [uvs[t * 6] * size, uvs[t * 6 + 2] * size, uvs[t * 6 + 4] * size], V = [size - uvs[t * 6 + 1] * size, size - uvs[t * 6 + 3] * size, size - uvs[t * 6 + 5] * size];
    const x0 = Math.floor(Math.min(...U)) - 1, x1 = Math.ceil(Math.max(...U)) + 1, y0 = Math.floor(Math.min(...V)) - 1, y1 = Math.ceil(Math.max(...V)) + 1;
    const det = (V[1] - V[2]) * (U[0] - U[2]) + (U[2] - U[1]) * (V[0] - V[2]); if (Math.abs(det) < 1e-9) continue;
    const vs = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
    if (!vs.every((v) => known[v])) continue;
    for (let y = Math.max(0, y0); y <= Math.min(size - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(size - 1, x1); x++) {
      const k = (y * size + x) * 4; if (px[k + 3] === 0 || px[k + 3] > 200) continue;
      const X = x + 0.5, Y = y + 0.5;
      const l0 = ((V[1] - V[2]) * (X - U[2]) + (U[2] - U[1]) * (Y - V[2])) / det, l1 = ((V[2] - V[0]) * (X - U[2]) + (U[0] - U[2]) * (Y - V[2])) / det, l2 = 1 - l0 - l1;
      if (l0 < -0.15 || l1 < -0.15 || l2 < -0.15) continue;
      for (let c = 0; c < 3; c++) px[k + c] = l0 * col[vs[0] * 3 + c] + l1 * col[vs[1] * 3 + c] + l2 * col[vs[2] * 3 + c];
      px[k + 3] = 255;
    }
  }
}

// Distance (in depth-map pixels) to the nearest place where one object is in front of
// another in this frame: neighbouring pixels of different objects more than 3 cm
// apart in depth. Chamfer distance, two passes.
function occlusionEdges(px, w, h) {
  const N = w * h, d = new Float32Array(N).fill(1e6);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, g = Math.round(px[p * 4 + 1]); if (!g) continue;
    for (const q of [x + 1 < w ? p + 1 : -1, y + 1 < h ? p + w : -1]) {
      if (q < 0) continue; const g2 = Math.round(px[q * 4 + 1]);
      if (g2 && g2 !== g && Math.abs(px[p * 4] - px[q * 4]) > 0.03) { d[p] = 0; d[q] = 0; }
    }
  }
  const D = Math.SQRT2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x; let v = d[p];
    if (x > 0) v = Math.min(v, d[p - 1] + 1); if (y > 0) { v = Math.min(v, d[p - w] + 1); if (x > 0) v = Math.min(v, d[p - w - 1] + D); if (x < w - 1) v = Math.min(v, d[p - w + 1] + D); }
    d[p] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const p = y * w + x; let v = d[p];
    if (x < w - 1) v = Math.min(v, d[p + 1] + 1); if (y < h - 1) { v = Math.min(v, d[p + w] + 1); if (x < w - 1) v = Math.min(v, d[p + w + 1] + D); if (x > 0) v = Math.min(v, d[p + w - 1] + D); }
    d[p] = v;
  }
  return d;
}

// Up to 12 of the fitted views, spread around the person, preferring frames that fit well.
function pickViews(fit, max = 12) {
  const live = fit.views.map((v, i) => i).filter((i) => !fit.views[i].dropped);
  if (live.length <= max) return live;
  const wrap = (d) => ((((d + 180) % 360) + 360) % 360) - 180, out = new Set();
  for (let k = 0; k < max; k++) {
    const target = (k * 360) / max;
    let bi = -1, bs = -Infinity;
    for (const i of live) { const d = Math.abs(wrap(fit.views[i].cam.yaw - target)); const s = (fit.views[i].fit ?? 1) - d / 60; if (d < 360 / max && s > bs) { bs = s; bi = i; } }
    if (bi >= 0) out.add(bi);
  }
  return [...out];
}

export async function bake(fit, renderer, size = 4096) {
  const { pos, idx, normals } = fit, T = idx.length / 3;
  const use = pickViews(fit), NV = use.length;

  // Non-indexed geometry with a small UV cell per triangle pair. Triangles are ordered
  // along a 3D Morton curve and cells along a 2D one, so triangles close together on
  // the body sit close together in the texture: when a viewer shrinks the texture
  // (mipmaps), neighbouring texels then hold similar colours instead of random ones.
  const positions = new Float32Array(T * 9), nrm = new Float32Array(T * 9), uvs = new Float32Array(T * 6);
  const lab = fit.parts, triPart = new Uint8Array(T), triGrp = new Float32Array(T * 3);
  for (let t = 0; t < T; t++) {
    const a = lab ? lab[idx[t * 3]] : 0, b2 = lab ? lab[idx[t * 3 + 1]] : 0, c2 = lab ? lab[idx[t * 3 + 2]] : 0;
    triPart[t] = b2 === c2 ? b2 : a; // majority of the three corners
    triGrp[t * 3] = triGrp[t * 3 + 1] = triGrp[t * 3 + 2] = PARTS[triPart[t]].object + 1;
  }
  const meshes = use.map((i) => fit.views[i].pos || pos), vpos = use.map(() => new Float32Array(T * 9)), bn = new Float32Array(T * 9);
  const cells = Math.ceil(Math.sqrt(Math.ceil(T / 2))), c = size / cells, p = 1.0, q = 1.6;
  const spread3 = (v) => { v &= 1023; v = (v | (v << 16)) & 0x030000ff; v = (v | (v << 8)) & 0x0300f00f; v = (v | (v << 4)) & 0x030c30c3; return (v | (v << 2)) & 0x09249249; };
  const order = new Uint32Array(T).map((_, i) => i), key = new Float64Array(T);
  for (let t = 0; t < T; t++) {
    let cx = 0, cy = 0, cz = 0;
    for (let e = 0; e < 3; e++) { const v = idx[t * 3 + e]; cx += pos[v * 3]; cy += pos[v * 3 + 1]; cz += pos[v * 3 + 2]; }
    const qx = Math.floor(((cx / 3 + 1.2) / 2.4) * 1023), qy = Math.floor(((cy / 3 + 0.1) / 2.4) * 1023), qz = Math.floor(((cz / 3 + 1.2) / 2.4) * 1023);
    key[t] = spread3(qx) + spread3(qy) * 2 + spread3(qz) * 4;
  }
  order.sort((a, b) => key[a] - key[b]);
  const cellXY = []; // cell slots in 2D Morton order
  const unspread = (v) => { v &= 0x55555555; v = (v | (v >> 1)) & 0x33333333; v = (v | (v >> 2)) & 0x0f0f0f0f; v = (v | (v >> 4)) & 0x00ff00ff; return (v | (v >> 8)) & 0xffff; };
  for (let m = 0; cellXY.length < Math.ceil(T / 2); m++) { const x = unspread(m), y = unspread(m >> 1); if (x < cells && y < cells) cellXY.push([x, y]); }
  for (let slot = 0; slot < T; slot++) {
    const t = order[slot], [gx, gy] = cellXY[slot >> 1], x0 = gx * c, y0 = gy * c;
    const corners = slot & 1
      ? [[x0 + c - p, y0 + c - p], [x0 + p + q, y0 + c - p], [x0 + c - p, y0 + p + q]]
      : [[x0 + p, y0 + p], [x0 + c - p - q, y0 + p], [x0 + p, y0 + c - p - q]];
    for (let e = 0; e < 3; e++) {
      const v = idx[t * 3 + e];
      positions.set([pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]], t * 9 + e * 3);
      nrm.set([normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]], t * 9 + e * 3);
      const sk = 1 + (fit.sharp ? fit.sharp[v] : 0);
      bn.set([normals[v * 3] * sk, normals[v * 3 + 1] * sk, normals[v * 3 + 2] * sk], t * 9 + e * 3);
      for (let j = 0; j < NV; j++) vpos[j].set([meshes[j][v * 3], meshes[j][v * 3 + 1], meshes[j][v * 3 + 2]], t * 9 + e * 3);
      uvs[t * 6 + e * 2] = corners[e][0] / size; uvs[t * 6 + e * 2 + 1] = corners[e][1] / size;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(bn, 3));
  const ancA = new Float32Array(T * 3);
  if (fit.anchor) for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) ancA[t * 3 + e] = fit.anchor[idx[t * 3 + e]];
  geo.setAttribute('anc', new THREE.BufferAttribute(ancA, 1));
  const vattr = vpos.map((a, j) => { const at = new THREE.BufferAttribute(a, 3); geo.setAttribute('p' + j, at); return at; });
  const uvG = uvs.slice(); for (let t = 0; t < T; t++) for (let e = 0; e < 3; e++) uvG[t * 6 + e * 2] += 2 * triGrp[t * 3];
  geo.setAttribute('uv', new THREE.BufferAttribute(uvG, 2));
  const grpAttr = new THREE.BufferAttribute(triGrp, 1);

  // per-view inputs
  const segOf = (i) => fit.views[i].seg;
  const means = use.map((i) => meanColour(segOf(i)));
  const overall = [0, 1, 2].map((ch) => means.reduce((s, m) => s + m[ch], 0) / NV);
  const rooms = use.map((i, j) => new THREE.Vector4(...roomColour(segOf(i), means[j])));
  const gains = means.map((m) => new THREE.Vector3(...m.map((v, ch) => Math.min(1.25, Math.max(0.8, overall[ch] / Math.max(1, v))))));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  const prevTarget = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
  const disposables = [geo];
  const uni = { vA: { value: [] }, vB: { value: [] }, vU: { value: [] }, vDir: { value: [] }, vCrop: { value: [] }, vCell: { value: [] }, vGain: { value: gains }, vRoom: { value: rooms } };
  // the frame that faces the person most squarely from the front (well-fitting ones preferred)
  const wrapD = (d) => Math.abs(((((d + 180) % 360) + 360) % 360) - 180);
  let anchorView = 0, bestA = Infinity;
  use.forEach((i, j) => { const s = wrapD(fit.views[i].cam.yaw) - 40 * (fit.views[i].fit ?? 0); if (s < bestA) { bestA = s; anchorView = j; } });
  uni.anchorView = { value: anchorView };
  // photo atlas: 2×2 cells for four photos, 4×3 for up to 12 frames
  const AS = 4096, cols = NV <= 4 ? 2 : 4, rows = NV <= 4 ? 2 : 3, cw = Math.floor(AS / cols), ch = Math.floor(AS / rows);
  const atlas = new OffscreenCanvas(AS, AS), atg = atlas.getContext('2d');
  atg.fillStyle = '#808080'; atg.fillRect(0, 0, AS, AS);
  for (const [j, i] of use.entries()) {
    const S = segOf(i), Pv = fit.P[i], C = fit.views[i].cam;
    const A = new THREE.Vector4(Pv.uc, Pv.s, Pv.foot, 0), B = new THREE.Vector4(0, S.w, S.h, 8 * (S.h / 1200));
    const U = new THREE.Vector3(...C.u), D = new THREE.Vector3(...C.dir);
    uni.vA.value.push(A); uni.vB.value.push(B); uni.vU.value.push(U); uni.vDir.value.push(D);
    // depth map, read back and packed with the distance inside the cut-out
    const ds = S.h > 1400 ? 2 : 1, dw = Math.round(S.w / ds), dh = Math.round(S.h / ds); // full size (visibility edges were blocky at half size)
    const rt = new THREE.WebGLRenderTarget(dw, dh, { type: THREE.FloatType, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const dm = new THREE.ShaderMaterial({ vertexShader: depthVS, fragmentShader: depthFS, side: THREE.DoubleSide, uniforms: { A: { value: A }, B: { value: B }, U: { value: U }, dir: { value: D } } });
    const dgeo = new THREE.BufferGeometry(); dgeo.setAttribute('position', vattr[j]); dgeo.setAttribute('grp', grpAttr); disposables.push(dgeo);
    const sc = new THREE.Scene(), mesh = new THREE.Mesh(dgeo, dm); mesh.frustumCulled = false; sc.add(mesh);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(true, true, true);
    renderer.render(sc, cam);
    const px = new Float32Array(dw * dh * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, dw, dh, px);
    rt.dispose(); dm.dispose();
    const f = distanceField(S.mask, S.w, S.h), rg = new Float32Array(dw * dh * 4), oe = occlusionEdges(px, dw, dh);
    for (let r = 0; r < dh; r++) { // GL rows run bottom-up
      const sy = Math.min(S.h - 1, (dh - 1 - r) * ds);
      for (let x = 0; x < dw; x++) {
        const p = r * dw + x;
        rg[p * 4] = px[p * 4]; rg[p * 4 + 1] = Math.max(0, -f[sy * S.w + Math.min(S.w - 1, x * ds)]);
        rg[p * 4 + 2] = Math.round(px[p * 4 + 1]); rg[p * 4 + 3] = oe[p] * ds; // in full-size pixels
      }
    }
    const dt = new THREE.DataTexture(rg, dw, dh, THREE.RGBAFormat, THREE.FloatType);
    dt.minFilter = dt.magFilter = THREE.NearestFilter; dt.needsUpdate = true;
    uni['dv' + j] = { value: dt };
    disposables.push(dt);
    // photo into its atlas cell
    const { canvas, crop } = photoCrop(S, cw - 4, ch - 4), ox = (j % cols) * cw + 2, oy = Math.floor(j / cols) * ch + 2;
    atg.drawImage(canvas, ox, oy);
    uni.vCrop.value.push(new THREE.Vector4(...crop));
    uni.vCell.value.push(new THREE.Vector4(ox / AS, oy / AS, canvas.width / AS, canvas.height / AS));
    await tick();
  }
  const at = new THREE.CanvasTexture(atlas); at.flipY = false; at.minFilter = THREE.LinearFilter; at.generateMipmaps = false;
  uni.atlas = { value: at }; disposables.push(at);

  // bake into UV space, then pad the gaps between cells
  const opts = { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false };
  let a = new THREE.WebGLRenderTarget(size, size, opts), b = new THREE.WebGLRenderTarget(size, size, opts);
  const bm = new THREE.ShaderMaterial({ vertexShader: bakeVS(NV), fragmentShader: bakeFS(NV), uniforms: uni, side: THREE.DoubleSide });
  bm.extensions = { derivatives: true };
  const bs = new THREE.Scene(), bmesh = new THREE.Mesh(geo, bm); bmesh.frustumCulled = false; bs.add(bmesh);
  renderer.setRenderTarget(a); renderer.setClearColor(0x000000, 0); renderer.clear(true, false, false);
  renderer.render(bs, cam);
  const dmat = new THREE.ShaderMaterial({ vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: dilateFS, uniforms: { src: { value: null }, texel: { value: new THREE.Vector2(1 / size, 1 / size) } } });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), dmat); quad.frustumCulled = false;
  const qs = new THREE.Scene(); qs.add(quad);
  for (let i = 0; i < 4; i++) {
    dmat.uniforms.src.value = a.texture;
    renderer.setRenderTarget(b); renderer.clear(true, false, false); renderer.render(qs, cam);
    [a, b] = [b, a];
  }
  const buf = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(a, 0, 0, size, size, buf);
  renderer.setRenderTarget(prevTarget); renderer.setClearColor(prevClear, prevAlpha);
  for (const d of [...disposables, a, b, bm, dmat, quad.geometry]) d.dispose();

  // GL rows run bottom-up; the atlas canvas is top-down with v = 1 - row / size,
  // which matches uv as laid out above.
  const out = new OffscreenCanvas(size, size), ag = out.getContext('2d'), img = ag.createImageData(size, size);
  const rowBytes = size * 4;
  for (let r = 0; r < size; r++) img.data.set(buf.subarray(r * rowBytes, (r + 1) * rowBytes), (size - 1 - r) * rowBytes);
  const nonSkin = dropNonSkin(img.data, size, uvs, triPart);
  fillUnseen(img.data, size, uvs, idx, pos.length / 3, lab);
  for (let k = 3; k < img.data.length; k += 4) if (img.data[k] < 255) { if (img.data[k]) { img.data[k] = 255; continue; } img.data[k - 3] = overall[0]; img.data[k - 2] = overall[1]; img.data[k - 1] = overall[2]; img.data[k] = 255; }
  ag.putImageData(img, 0, 0);
  return { positions, normals: nrm, uvs, atlas: out, views: use.length, parts: triPart, nonSkin: nonSkin / (size * size) };
}
