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
uniform vec4 A; uniform vec4 B; uniform vec3 U; uniform vec3 dir; varying float vd;
void main() {
  vec3 p = position;
  float u = A.x + dot(p, U) / A.y, w = A.z - p.y / A.y;
  vd = dot(p, dir);
  gl_Position = vec4(u / B.y * 2.0 - 1.0, 1.0 - w / B.z * 2.0, -vd * 0.4, 1.0);
}`;
const depthFS = `varying float vd; void main() { gl_FragColor = vec4(vd, 0.0, 0.0, 1.0); }`;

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
    vec2 dv = texture2D(dv${i}, vec2(u / B.y, 1.0 - w / B.z)).rg;
    vec3 fq = cross(dFdx(Q), dFdy(Q));
    vec3 nq = length(fq) > 1e-12 && fok ? normalize(n + normalize(fq) - f0) : n; // normal turned with the limb
    float nd = dot(nq, vDir[${i}]);
    // the face's template geometry doesn't match the person's (eye sockets, brow), so it
    // is allowed a looser depth check there
    float vis = step(dv.r - mix(0.012, 0.05, sharp), dot(Q, vDir[${i}]));
    float edge = smoothstep(0.5, B.w, dv.g);
    vec2 rel = vec2((u - vCrop[${i}].x) / vCrop[${i}].z, (w - vCrop[${i}].y) / vCrop[${i}].w);
    vec3 col = texture2D(atlas, vCell[${i}].xy + clamp(rel, 0.0, 1.0) * vCell[${i}].zw).rgb * vGain[${i}];
    float wt = pow(max(nd, 0.0), 9.0) * vis * edge; // sharp: the frame facing a spot most squarely dominates
    // the front frame owns the face's whole front half, depth check or not (the
    // template's eye sockets and brow would otherwise hand spots to other frames)
    if (${i} == anchorView && vAnc > 0.0) { float own = vAnc * smoothstep(-0.05, 0.2, nd); wt = mix(wt, 1e4 * max(nd, 0.02) * edge, own); }
    C[${i}] = col; Wv[${i}] = wt; wmax = max(wmax, wt);
    float fb = max(nd, 0.0) * (0.2 + 0.8 * vis) * (0.05 + 0.95 * edge); // fallback: still avoid cut-out edges
    if (fb > bestW) { bestW = fb; best = col; }
  }`;
  const samplers = Array.from({ length: NV }, (_, i) => 'dv' + i).join(', ');
  return `
uniform sampler2D atlas, ${samplers};
uniform vec4 vA[${NV}]; uniform vec4 vB[${NV}]; uniform vec3 vU[${NV}]; uniform vec3 vDir[${NV}]; uniform vec4 vCrop[${NV}]; uniform vec4 vCell[${NV}]; uniform vec3 vGain[${NV}];
uniform int anchorView; varying float vAnc;
varying vec3 vP; varying vec3 vN; ${Array.from({ length: NV }, (_, i) => `varying vec3 vQ${i};`).join(' ')}
void main() {
  // the normal's length carries how "sharp" this spot is (1 = take the best frame only)
  float sharp = clamp(length(vN) - 1.0, 0.0, 1.0);
  vec3 n = normalize(vN), acc = vec3(0.0), best = vec3(0.5); float wsum = 0.0, bestW = -1.0, wmax = 0.0;
  vec3 f0r = cross(dFdx(vP), dFdy(vP)); bool fok = length(f0r) > 1e-12; vec3 f0 = fok ? normalize(f0r) : vec3(0.0);
  vec3 C[${NV}]; float Wv[${NV}];
  ${body}
  if (wmax <= 0.002) { gl_FragColor = vec4(clamp(best, 0.0, 1.0), 1.0); return; }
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
const bakeVS = (NV) => `varying vec3 vP; varying vec3 vN; attribute float anc; varying float vAnc;
${Array.from({ length: NV }, (_, i) => `attribute vec3 p${i}; varying vec3 vQ${i};`).join('\n')}
void main() { vP = position; vN = normal; vAnc = anc; ${Array.from({ length: NV }, (_, i) => `vQ${i} = p${i};`).join(' ')} gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`;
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
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  // per-view inputs
  const segOf = (i) => fit.views[i].seg;
  const means = use.map((i) => meanColour(segOf(i)));
  const overall = [0, 1, 2].map((ch) => means.reduce((s, m) => s + m[ch], 0) / NV);
  const gains = means.map((m) => new THREE.Vector3(...m.map((v, ch) => Math.min(1.25, Math.max(0.8, overall[ch] / Math.max(1, v))))));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  const prevTarget = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
  const disposables = [geo];
  const uni = { vA: { value: [] }, vB: { value: [] }, vU: { value: [] }, vDir: { value: [] }, vCrop: { value: [] }, vCell: { value: [] }, vGain: { value: gains } };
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
    // depth map at half size, read back and packed with the distance inside the cut-out
    const dw = Math.round(S.w / 2), dh = Math.round(S.h / 2);
    const rt = new THREE.WebGLRenderTarget(dw, dh, { type: THREE.FloatType, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const dm = new THREE.ShaderMaterial({ vertexShader: depthVS, fragmentShader: depthFS, side: THREE.DoubleSide, uniforms: { A: { value: A }, B: { value: B }, U: { value: U }, dir: { value: D } } });
    const dgeo = new THREE.BufferGeometry(); dgeo.setAttribute('position', vattr[j]); disposables.push(dgeo);
    const sc = new THREE.Scene(), mesh = new THREE.Mesh(dgeo, dm); mesh.frustumCulled = false; sc.add(mesh);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(true, true, true);
    renderer.render(sc, cam);
    const px = new Float32Array(dw * dh * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, dw, dh, px);
    rt.dispose(); dm.dispose();
    const f = distanceField(S.mask, S.w, S.h), rg = new Float32Array(dw * dh * 2);
    for (let r = 0; r < dh; r++) { // GL rows run bottom-up
      const sy = Math.min(S.h - 1, (dh - 1 - r) * 2);
      for (let x = 0; x < dw; x++) { rg[(r * dw + x) * 2] = px[(r * dw + x) * 4]; rg[(r * dw + x) * 2 + 1] = Math.max(0, -f[sy * S.w + Math.min(S.w - 1, x * 2)]); }
    }
    const dt = new THREE.DataTexture(rg, dw, dh, THREE.RGFormat, THREE.FloatType);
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
  for (let k = 3; k < img.data.length; k += 4) if (!img.data[k]) { img.data[k - 3] = overall[0]; img.data[k - 2] = overall[1]; img.data[k - 1] = overall[2]; img.data[k] = 255; }
  ag.putImageData(img, 0, 0);
  return { positions, normals: nrm, uvs, atlas: out, views: use.length };
}
