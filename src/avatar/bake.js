// Bakes one texture for the fitted body by blending all four photos, on the GPU.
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
import { VIEWS, CAM } from './views.js';
import { distanceField } from './segment.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

// A crop of the photo around the person, with the background replaced by the
// person's own edge colours pushed outward (so edge texels stay on-colour).
function photoCrop(S) {
  const b = S.bbox, pad = 0.03 * (b.y1 - b.y0);
  const sx0 = Math.max(0, b.x0 - pad), sy0 = Math.max(0, b.y0 - pad);
  const sw = Math.min(S.w, b.x1 + pad) - sx0, sh = Math.min(S.h, b.y1 + pad) - sy0; // in mask pixels
  const sc = Math.min(1, 2048 / (sh / S.k)), dw = Math.round((sw / S.k) * sc), dh = Math.round((sh / S.k) * sc);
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

const depthVS = `
uniform vec4 A; uniform vec4 B; uniform vec3 dir; varying float vd;
void main() {
  vec3 p = position; float a = A.w < 0.5 ? p.x : p.z;
  float u = A.x + B.x * a / A.y, w = A.z - p.y / A.y;
  vd = dot(p, dir);
  gl_Position = vec4(u / B.y * 2.0 - 1.0, 1.0 - w / B.z * 2.0, -vd * 0.4, 1.0);
}`;
const depthFS = `varying float vd; void main() { gl_FragColor = vec4(vd, 0.0, 0.0, 1.0); }`;

function bakeFS() {
  let body = '';
  for (let i = 0; i < 4; i++) body += `
  {
    vec4 A = vA[${i}]; vec4 B = vB[${i}];
    float a = A.w < 0.5 ? vP.x : vP.z;
    float u = A.x + B.x * a / A.y, w = A.z - vP.y / A.y;
    float depth = texture2D(dp${i}, vec2(u / B.y, 1.0 - w / B.z)).r;
    float nd = dot(n, vDir[${i}]);
    float vis = step(depth - 0.012, dot(vP, vDir[${i}]));
    float inside = texture2D(sd${i}, vec2(u / B.y, w / B.z)).r;
    float edge = smoothstep(0.5, B.w, inside);
    vec3 col = texture2D(ph${i}, vec2((u - vCrop[${i}].x) / vCrop[${i}].z, (w - vCrop[${i}].y) / vCrop[${i}].w)).rgb * vGain[${i}];
    float wt = pow(max(nd, 0.0), 6.0) * vis * edge;
    acc += col * wt; wsum += wt;
    float fb = max(nd, 0.0) * (0.2 + 0.8 * vis) * (0.05 + 0.95 * edge); // fallback: still avoid cut-out edges
    if (fb > bestW) { bestW = fb; best = col; }
  }`;
  return `
uniform sampler2D ph0, ph1, ph2, ph3, dp0, dp1, dp2, dp3, sd0, sd1, sd2, sd3;
uniform vec4 vA[4]; uniform vec4 vB[4]; uniform vec3 vDir[4]; uniform vec4 vCrop[4]; uniform vec3 vGain[4];
varying vec3 vP; varying vec3 vN;
void main() {
  vec3 n = normalize(vN), acc = vec3(0.0), best = vec3(0.5); float wsum = 0.0, bestW = -1.0;
  ${body}
  gl_FragColor = vec4(clamp(wsum > 0.002 ? acc / wsum : best, 0.0, 1.0), 1.0);
}`;
}
const bakeVS = `varying vec3 vP; varying vec3 vN;
void main() { vP = position; vN = normal; gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0); }`;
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

export async function bake(fit, segs, renderer, size = 4096) {
  const { pos, idx, normals, P } = fit, T = idx.length / 3;

  // Non-indexed geometry with a small UV cell per triangle pair. Triangles are ordered
  // along a 3D Morton curve and cells along a 2D one, so triangles close together on
  // the body sit close together in the texture: when a viewer shrinks the texture
  // (mipmaps), neighbouring texels then hold similar colours instead of random ones.
  const positions = new Float32Array(T * 9), nrm = new Float32Array(T * 9), uvs = new Float32Array(T * 6);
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
      uvs[t * 6 + e * 2] = corners[e][0] / size; uvs[t * 6 + e * 2 + 1] = corners[e][1] / size;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  // per-view inputs
  const means = VIEWS.map((v) => meanColour(segs[v]));
  const overall = [0, 1, 2].map((ch) => means.reduce((s, m) => s + m[ch], 0) / 4);
  const gains = means.map((m) => new THREE.Vector3(...m.map((v, ch) => Math.min(1.25, Math.max(0.8, overall[ch] / Math.max(1, v))))));
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -10, 10);
  const prevTarget = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
  const disposables = [geo];
  const uni = { vA: { value: [] }, vB: { value: [] }, vDir: { value: [] }, vCrop: { value: [] }, vGain: { value: gains } };
  for (const [i, v] of VIEWS.entries()) {
    const S = segs[v], Pv = P[v], C = CAM[v];
    const A = new THREE.Vector4(Pv.uc, Pv.s, Pv.foot, C.axis === 0 ? 0 : 1), B = new THREE.Vector4(C.sign, S.w, S.h, 8 * (S.h / 1200));
    uni.vA.value.push(A); uni.vB.value.push(B); uni.vDir.value.push(new THREE.Vector3(...C.dir));
    // depth map
    const dw = Math.round(S.w / 2), dh = Math.round(S.h / 2);
    const rt = new THREE.WebGLRenderTarget(dw, dh, { type: THREE.FloatType, depthBuffer: true, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const dm = new THREE.ShaderMaterial({ vertexShader: depthVS, fragmentShader: depthFS, side: THREE.DoubleSide, uniforms: { A: { value: A }, B: { value: B }, dir: { value: new THREE.Vector3(...C.dir) } } });
    const sc = new THREE.Scene(), mesh = new THREE.Mesh(geo, dm); mesh.frustumCulled = false; sc.add(mesh);
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(true, true, true);
    renderer.render(sc, cam);
    uni['dp' + i] = { value: rt.texture };
    disposables.push(rt, dm);
    // distance inside the cut-out, for the edge weight
    const f = distanceField(S.mask, S.w, S.h), inside = new Float32Array(S.w * S.h);
    for (let k = 0; k < inside.length; k++) inside[k] = Math.max(0, -f[k]);
    const st = new THREE.DataTexture(inside, S.w, S.h, THREE.RedFormat, THREE.FloatType);
    st.minFilter = st.magFilter = THREE.NearestFilter; st.needsUpdate = true;
    uni['sd' + i] = { value: st };
    // photo
    const { canvas, crop } = photoCrop(S);
    const pt = new THREE.CanvasTexture(canvas); pt.flipY = false; pt.minFilter = THREE.LinearFilter; pt.generateMipmaps = false;
    uni['ph' + i] = { value: pt };
    uni.vCrop.value.push(new THREE.Vector4(...crop));
    disposables.push(st, pt);
    await tick();
  }

  // bake into UV space, then pad the gaps between cells
  const opts = { type: THREE.UnsignedByteType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false };
  let a = new THREE.WebGLRenderTarget(size, size, opts), b = new THREE.WebGLRenderTarget(size, size, opts);
  const bm = new THREE.ShaderMaterial({ vertexShader: bakeVS, fragmentShader: bakeFS(), uniforms: uni, side: THREE.DoubleSide });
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
  const atlas = new OffscreenCanvas(size, size), ag = atlas.getContext('2d'), img = ag.createImageData(size, size);
  const rowBytes = size * 4;
  for (let r = 0; r < size; r++) img.data.set(buf.subarray(r * rowBytes, (r + 1) * rowBytes), (size - 1 - r) * rowBytes);
  for (let k = 3; k < img.data.length; k += 4) if (!img.data[k]) { img.data[k - 3] = overall[0]; img.data[k - 2] = overall[1]; img.data[k - 1] = overall[2]; img.data[k] = 255; }
  ag.putImageData(img, 0, 0);
  return { positions, normals: nrm, uvs, atlas };
}
