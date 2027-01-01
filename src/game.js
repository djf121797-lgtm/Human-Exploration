import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildAnatomy, systemOf } from './anatomy.js';

// The chosen body (male or female) is remembered between launches.
let sex = 'male';
try { if (localStorage.getItem('he-sex') === 'female') sex = 'female'; } catch {}
const { nodes, edges, organs, torsoProfile, skinBlobs, skinRods, limbs, joints, bones, pelvis, labels } = buildAnatomy(sex);

const $ = (id) => document.getElementById(id);
const V3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);

// ------------------------------------------------------------------ renderer & scene
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const rideCam = new THREE.PerspectiveCamera(72, 1, 0.0002, 3);
const mapCam = new THREE.PerspectiveCamera(35, 1, 0.01, 30);
mapCam.position.set(0.9, 1.35, 2.2);
const miniCam = new THREE.PerspectiveCamera(30, 170 / 260, 0.1, 10);
miniCam.position.set(0, 0.92, 3.7);
miniCam.lookAt(0, 0.9, 0);
for (const c of [mapCam, miniCam]) c.layers.enable(1), c.layers.enable(2);
const orbit = new OrbitControls(mapCam, canvas);
orbit.target.set(0, 1.0, 0);
orbit.enableDamping = true;
orbit.minDistance = 0.15;
orbit.maxDistance = 5;
orbit.enabled = false;

const ambient = new THREE.AmbientLight(0xffffff, 0.45);
const hemi = new THREE.HemisphereLight(0xffeef0, 0x401018, 0.6);
const headlight = new THREE.PointLight(0xfff2ea, 3, 0.12, 0);
scene.add(ambient, hemi, headlight);
const rideFog = new THREE.FogExp2(0x2a0508, 30);
const mapBg = new THREE.Color(0x0c0408);

// ------------------------------------------------------------------ materials
const glow = { value: 1 }; // brightness of x-ray materials (dimmed while riding)
function xray(color, base = 0.06, rim = 0.55) {
  return new THREE.ShaderMaterial({
    uniforms: { c: { value: new THREE.Color(color) }, b: { value: base }, r: { value: rim }, g: glow },
    vertexShader: `varying vec3 vN; varying vec3 vV;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform vec3 c; uniform float b, r, g; varying vec3 vN; varying vec3 vV;
      void main(){ float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); float a = (b + r*pow(f, 2.0)) * g; gl_FragColor = vec4(c*(0.6+0.8*f), a); }`,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  });
}

const typeColor = { art: 0xff3344, vein: 0x4a6cff, pulmA: 0x6a7cff, pulmV: 0xff4455, gi: 0xf09a70, air: 0xbfe6ff, bile: 0x9fd94a, urine: 0xf2dc4a, mem: 0xffffff, repro: 0xd98cff };
const wall = { // interior look of each passage type
  art: ['#9a1020', '255,120,120', 'vessels'], vein: ['#5a1030', '180,80,140', 'vessels'],
  pulmA: ['#5a1030', '180,80,140', 'vessels'], pulmV: ['#9a1020', '255,120,120', 'vessels'],
  gi: ['#c0506a', '255,190,200', 'blotch'], repro: ['#b0607a', '255,200,225', 'folds'], air: ['#e8b0b8', '255,240,240', 'blotch'],
  bile: ['#7a8a30', '220,240,120', 'blotch'], urine: ['#b09a40', '255,240,150', 'blotch'], mem: ['#e0c0d0', '255,255,255', 'blotch'],
};

function wallTexture(base, spot, kind) {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 700; i++) {
    g.fillStyle = `rgba(${spot},${rnd() * 0.12})`;
    const x = rnd() * 256, y = rnd() * 256, r = 2 + rnd() * 12;
    for (const dx of [-256, 0, 256]) { g.beginPath(); g.arc(x + dx, y, r, 0, 7); g.fill(); }
  }
  g.lineCap = 'round';
  if (kind === 'vessels') { // streaks along the flow
    for (let i = 0; i < 40; i++) {
      g.strokeStyle = `rgba(${spot},${0.08 + rnd() * 0.12})`; g.lineWidth = 1 + rnd() * 2;
      let x = rnd() * 256, y = rnd() * 256; g.beginPath(); g.moveTo(x, y);
      for (let k = 0; k < 6; k++) { x += 20 + rnd() * 30; y += (rnd() - 0.5) * 20; g.lineTo(x, y); }
      g.stroke();
    }
  }
  if (kind === 'rings') { for (let x = 0; x < 256; x += 32) { g.fillStyle = 'rgba(255,245,240,0.35)'; g.fillRect(x, 0, 14, 256); } }
  if (kind === 'folds' || kind === 'haustra') {
    const step = kind === 'folds' ? 21 : 64;
    for (let x = 0; x < 256; x += step) {
      g.strokeStyle = 'rgba(255,220,220,0.35)'; g.lineWidth = kind === 'folds' ? 5 : 10;
      g.beginPath(); for (let y = 0; y <= 256; y += 8) g.lineTo(x + Math.sin(y / 20) * 4, y); g.stroke();
    }
    if (kind === 'folds') for (let i = 0; i < 1500; i++) { g.fillStyle = `rgba(255,200,200,${rnd() * 0.3})`; g.fillRect(rnd() * 256, rnd() * 256, 2, 2); }
  }
  if (kind === 'rugae') {
    for (let y = 0; y < 256; y += 18) {
      g.strokeStyle = 'rgba(255,210,220,0.35)'; g.lineWidth = 6;
      g.beginPath(); for (let x = 0; x <= 256; x += 8) g.lineTo(x, y + Math.sin(x / 15 + y) * 5); g.stroke();
    }
  }
  if (kind === 'heart') {
    for (let i = 0; i < 60; i++) {
      g.strokeStyle = `rgba(80,0,10,${0.2 + rnd() * 0.2})`; g.lineWidth = 3 + rnd() * 5;
      const x = rnd() * 256, y = rnd() * 256; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + 30, y + rnd() * 40 - 20, x + 60, y + rnd() * 30 - 15); g.stroke();
    }
  }
  if (kind === 'oral') { for (let i = 0; i < 2500; i++) { g.fillStyle = `rgba(255,200,210,${rnd() * 0.35})`; g.fillRect(rnd() * 256, rnd() * 256, 2, 2); } }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return t;
}

const rideMats = {}, xrayMats = {};
function rideMat(type, tex) {
  const key = type + (tex || '');
  if (!rideMats[key]) {
    const [base, spot, kind] = wall[type];
    const map = wallTexture(base, spot, tex || kind);
    rideMats[key] = new THREE.MeshStandardMaterial({
      map, bumpMap: map, bumpScale: 2, roughness: 0.45, metalness: 0.0, side: THREE.DoubleSide,
      transparent: true, opacity: 0.86, depthWrite: true, emissive: new THREE.Color(base), emissiveIntensity: 0.12,
    });
  }
  return rideMats[key];
}
function xrayMat(type) {
  return xrayMats[type] || (xrayMats[type] = xray(typeColor[type], 0.1, 0.8));
}

// ------------------------------------------------------------------ build the passage network
const tubes = [];
for (const n of Object.values(nodes)) n.v = V3(n.p);
for (const e of edges) {
  const pts = [nodes[e.a].v, ...e.cps.map(V3), nodes[e.b].v];
  if (pts.length === 2) pts.splice(1, 0, pts[0].clone().lerp(pts[1], 0.5));
  e.curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  e.len = e.curve.getLength();
  const segs = Math.min(500, Math.max(12, Math.ceil(e.len / (e.r * 0.8))));
  const geo = new THREE.TubeGeometry(e.curve, segs, e.r, 16, false);
  const uv = geo.attributes.uv, rep = e.len / (2 * Math.PI * e.r);
  for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * rep);
  const m = new THREE.Mesh(geo, rideMat(e.type, e.tex));
  m.userData = { rm: rideMat(e.type, e.tex), xm: xrayMat(e.type) };
  scene.add(m);
  tubes.push(m);
  // sampled frames for particles
  const K = Math.max(8, Math.ceil(e.len * 300));
  const fr = e.curve.computeFrenetFrames(K, false);
  e.samp = { K, pts: e.curve.getSpacedPoints(K), n: fr.normals, b: fr.binormals };
}
// junction chambers
const hubs = [];
for (const n of Object.values(nodes)) {
  if (n.exit) continue;
  const maxR = Math.max(...n.edges.map((e) => e.r));
  const r = n.sr || maxR * 1.1;
  const type = n.edges.reduce((a, e) => (e.r > a.r ? e : a)).type;
  // inside faces only, so a chamber never hides the capsule as you approach it
  const key = type + '-hub';
  if (!rideMats[key]) { rideMats[key] = rideMat(type).clone(); rideMats[key].side = THREE.BackSide; }
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 16), rideMats[key]);
  m.position.copy(n.v);
  m.userData = { rm: rideMats[key], xm: xrayMat(type), big: !!n.sr };
  scene.add(m);
  hubs.push(m);
}

// ------------------------------------------------------------------ body: skin, organs, skeleton
const skin = new THREE.Group();
const skinMat = xray(0xffcfb0, 0.015, 0.45);
function loft(prof, segs = 40) {
  const pos = [], idx = [];
  for (const [y, w, d, zc] of prof) for (let j = 0; j <= segs; j++) { const a = (j / segs) * Math.PI * 2; pos.push(Math.sin(a) * w, y, zc + Math.cos(a) * d); }
  for (let i = 0; i < prof.length - 1; i++) for (let j = 0; j < segs; j++) { const a = i * (segs + 1) + j, b = a + segs + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}
function between(a, b, r1, r2, mat) {
  const A = V3(a), B = V3(b), len = A.distanceTo(B);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r2, r1, len, 20, 1, true), mat);
  m.position.copy(A).lerp(B, 0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
  return m;
}
function blob(p, s, mat, rot = [0, 0, 0], detail = 32) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(1, detail, detail * 0.75), mat);
  m.position.set(...p); m.scale.set(...s); m.rotation.set(rot[1], rot[2], rot[0]);
  return m;
}
skin.add(new THREE.Mesh(loft(torsoProfile), skinMat));
skin.add(blob([0, 1.635, 0.012], [0.078, 0.115, 0.1], skinMat));
const nose = new THREE.Mesh(new THREE.ConeGeometry(0.014, 0.04, 16), skinMat);
nose.position.set(0, 1.59, 0.1); nose.rotation.x = 0.35; skin.add(nose);
for (const s of [1, -1]) {
  skin.add(blob([s * 0.079, 1.625, 0.0], [0.01, 0.03, 0.018], skinMat));
  skin.add(blob([s * 0.305, 0.8, 0.03], [0.022, 0.065, 0.045], skinMat, [s * 0.1, 0, 0]));
  skin.add(blob([s * 0.09, 0.035, 0.035], [0.042, 0.032, 0.115], skinMat));
}
for (const [p, sc] of skinBlobs) skin.add(blob(p, sc, skinMat));
for (const [a, b, r1, r2] of skinRods) { skin.add(between(a, b, r1, r2, skinMat)); skin.add(blob(b, [r2, r2, r2], skinMat, [0, 0, 0], 16)); }
for (const [a, b, r1, r2] of limbs) skin.add(between(a, b, r1, r2, skinMat));
for (const [p, r] of joints) skin.add(blob(p, [r, r, r], skinMat, [0, 0, 0], 16));
skin.traverse((o) => o.layers.set(2));
scene.add(skin);

const body = new THREE.Group();
for (const [name, color, p, s, rot, kind] of organs) {
  const m = blob(p, s, xray(color, 0.05, 0.55), rot, 48);
  if (kind === 'brain') { // fold the surface into gyri
    const pos = m.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(pos, i);
      const k = 1 + 0.035 * Math.sin(v.x * 22) * Math.sin(v.y * 19 + v.z * 14) + (Math.abs(v.x) < 0.06 && v.y > 0 ? -0.08 : 0);
      pos.setXYZ(i, v.x * k, v.y * k, v.z * k);
    }
    m.geometry.computeVertexNormals();
  }
  body.add(m);
}
const boneMat = xray(0xf0ead8, 0.03, 0.45);
body.add(blob([0, 1.645, 0.0], [0.072, 0.1, 0.092], xray(0xf0ead8, 0.01, 0.35)));
for (let i = 0; i < 24; i++) { // vertebrae
  const y = 0.97 + i * 0.022, z = -0.08 + 0.012 * Math.sin((y - 0.97) * 6.5);
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.016, 0.026), boneMat);
  m.position.set(0, y, z); body.add(m);
}
for (let i = 0; i < 12; i++) { // ribs
  const y = 1.39 - i * 0.02, w = 0.1 + Math.min(i, 6) * 0.01, len = i < 7 ? 1 : 0.75 - (i - 7) * 0.1;
  for (const s of [1, -1]) {
    const pts = [[s * 0.015, y, -0.075], [s * w * 0.9, y - 0.005, -0.05], [s * w, y - 0.025, 0.02], [s * w * 0.7, y - 0.05, 0.085], [s * 0.02, y - 0.07, 0.1]];
    const n = Math.max(3, Math.round(pts.length * len));
    const c = new THREE.CatmullRomCurve3(pts.slice(0, n).map(V3));
    body.add(new THREE.Mesh(new THREE.TubeGeometry(c, 24, 0.004, 6), boneMat));
  }
}
body.add(between([0, 1.38, 0.1], [0, 1.2, 0.105], 0.012, 0.01, boneMat)); // sternum
for (const s of [1, -1]) {
  body.add(blob([s * pelvis.wing, 0.965, -0.02], [0.065, 0.055, 0.02], boneMat, [s * -0.5, 0, s * 0.6]));
}
body.add(new THREE.Mesh(new THREE.TorusGeometry(pelvis.inlet, 0.01, 8, 32, Math.PI), boneMat).translateY(0.9).translateZ(0.02).rotateX(Math.PI / 2 + pelvis.tilt).rotateZ(Math.PI));
for (const [a, b] of bones) body.add(between(a, b, 0.011, 0.009, boneMat));
scene.add(body);

// map-only markers
const marker = new THREE.Mesh(new THREE.SphereGeometry(0.018, 16, 12), new THREE.MeshBasicMaterial({ color: 0x5ff2e0 }));
marker.layers.set(1);
scene.add(marker);

// ------------------------------------------------------------------ the capsule
const capsule = new THREE.Group();
const shell = new THREE.Mesh(new THREE.CapsuleGeometry(0.00055, 0.0014, 8, 16),
  new THREE.MeshStandardMaterial({ color: 0xdfe8ec, metalness: 0.8, roughness: 0.25 }));
shell.rotation.x = Math.PI / 2;
const band = new THREE.Mesh(new THREE.TorusGeometry(0.00058, 0.00012, 8, 24), new THREE.MeshBasicMaterial({ color: 0x5ff2e0 }));
const eye = new THREE.Mesh(new THREE.SphereGeometry(0.0003, 12, 8), new THREE.MeshBasicMaterial({ color: 0x9ffff4 }));
eye.position.z = 0.0012;
capsule.add(shell, band, eye);
scene.add(capsule);

// ------------------------------------------------------------------ flowing particles (blood cells, chyme, air)
const ptypes = {
  red: { types: ['art', 'pulmV'], color: 0xc81428, per: 350, max: 45 },
  dark: { types: ['vein', 'pulmA'], color: 0x7a1030, per: 350, max: 45 },
  gi: { types: ['gi'], color: 0xb89050, per: 60, max: 12 },
  air: { types: ['air'], color: 0xffffff, per: 120, max: 14 },
};
const particles = [];
const rbcGeo = new THREE.SphereGeometry(1, 12, 8);
for (const [k, cfg] of Object.entries(ptypes)) {
  const list = [];
  for (const e of edges) {
    if (!cfg.types.includes(e.type)) continue;
    const n = Math.min(cfg.max, Math.max(2, Math.round(e.len * cfg.per)));
    for (let i = 0; i < n; i++) list.push({ e, t: Math.random(), a: Math.random() * 6.28, f: Math.sqrt(Math.random()) * 0.75, spin: Math.random() * 6.28 });
  }
  const mat = new THREE.MeshStandardMaterial({ color: cfg.color, roughness: 0.5, transparent: k === 'air', opacity: k === 'air' ? 0.5 : 1 });
  const mesh = new THREE.InstancedMesh(rbcGeo, mat, list.length);
  mesh.frustumCulled = false;
  scene.add(mesh);
  particles.push({ k, list, mesh });
}
const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3(), tmpE = new THREE.Euler();

// ------------------------------------------------------------------ game state
const S = {
  mode: 'map', e: null, s: 0, dir: 1, v: 0, sel: 0, manual: false, fp: false, yaw: 0, pitch: 0,
  disc: new Set(), time: 0, stopped: '', started: false,
};
try { for (const k of JSON.parse(localStorage.getItem('he-found') || '[]')) S.disc.add(k); } catch {}
const lmKeys = [...new Set(Object.values(nodes).filter((n) => n.lm).map((n) => n.lm))];
// A landmark that exists on both sides (eyes, kidneys, ovaries...) is listed once without "Left/Right".
const lmName = (k) => {
  const n = Object.values(nodes).filter((x) => x.lm === k);
  return n.length > 1 ? n[0].name.replace(/^(Left|Right) /, '').replace(/^./, (c) => c.toUpperCase()) : n[0].name;
};
const foundCount =() => lmKeys.filter((k) => S.disc.has(k)).length;
const lmFirst = {}; // landmark key -> first node with it (for teleport)
for (const n of Object.values(nodes)) if (n.lm && !lmFirst[n.lm]) lmFirst[n.lm] = n;

const keys = {};
const up = new THREE.Vector3(0, 1, 0);
let trail = [];

function endNode() { return S.dir > 0 ? S.e.b : S.e.a; }
function posAt(e, s) { return e.curve.getPointAt(THREE.MathUtils.clamp(s / e.len, 0, 1)); }
function tanAt(e, s) { return e.curve.getTangentAt(THREE.MathUtils.clamp(s / e.len, 0, 1)); }

function enterEdge(e, fromId, offset = 0) {
  S.e = e;
  if (e.a === fromId) { S.dir = 1; S.s = offset; } else { S.dir = -1; S.s = e.len - offset; }
  S.manual = false; S.sel = 0; S.stopped = '';
  showLocation();
}

function resetTrail() {
  trail = [];
  for (let k = 24; k >= 0; k--) trail.push(posAt(S.e, S.s - S.dir * k * 0.0004));
}

function awayDir(o, nodeId) {
  const t = o.a === nodeId ? Math.min(1, 0.004 / o.len + 0.05) : Math.max(0, 0.95 - 0.004 / o.len);
  return o.curve.getPointAt(t).sub(nodes[nodeId].v).normalize();
}
function options(nodeId) { return nodes[nodeId].edges.filter((o) => o !== S.e); }
function flowAway(o, nodeId) { return o.flow ? (o.a === nodeId ? o.flow : -o.flow) : 0; }

function autoSelect() {
  if (S.manual) return;
  const id = endNode(), opts = options(id);
  if (!opts.length) return;
  const f = new THREE.Vector3(); rideCam.getWorldDirection(f);
  let best = 0, bs = -1e9;
  opts.forEach((o, i) => {
    const sc = awayDir(o, id).dot(f) + (o.mem ? -0.6 : 0) + flowAway(o, id) * 0.25;
    if (sc > bs) { bs = sc; best = i; }
  });
  S.sel = best;
}

function arrive(nodeId, leftover, forward) {
  const n = nodes[nodeId];
  discover(n);
  const opts = options(nodeId);
  if (n.exit) {
    if (forward && (keys.f || S.v > 0.01)) return exitBody(n);
    S.s = nodeId === S.e.b ? S.e.len : 0; S.v = 0; S.stopped = 'exit'; return;
  }
  if (!opts.length) { S.s = nodeId === S.e.b ? S.e.len : 0; S.v = 0; S.stopped = 'dead'; return; }
  let next;
  if (forward) next = opts[S.sel % opts.length];
  else { // drifting backwards: follow the motion
    const mv = tanAt(S.e, S.s).multiplyScalar(nodeId === S.e.b ? 1 : -1);
    next = opts.reduce((a, o) => (awayDir(o, nodeId).dot(mv) > awayDir(a, nodeId).dot(mv) ? o : a));
  }
  const heading = S.dir;
  enterEdge(next, nodeId, Math.min(leftover, next.len * 0.5));
  if (!forward) S.dir = -S.dir;
  void heading;
}

function discover(n) {
  if (!n.lm || S.disc.has(n.lm)) return;
  S.disc.add(n.lm);
  try { localStorage.setItem('he-found', JSON.stringify([...S.disc])); } catch {}
  toast('Discovered: ' + n.name);
  $('found').textContent = `${foundCount()}/${lmKeys.length}`;
}

let toastT;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600);
}

function showLocation() {
  const e = S.e;
  $('sys').textContent = systemOf[e.type];
  $('place').textContent = e.name;
  const a = nodes[e.a], b = nodes[e.b];
  const n = [b, a].find((x) => x.fact && x.lm) || [b, a].find((x) => x.fact);
  $('fact').textContent = e.mem ? 'A thin exchange barrier. In the body, molecules (not capsules!) diffuse across here.' : n ? n.fact : '';
}

function flowText() {
  const e = S.e;
  if (e.breath) return Math.sin(S.time * Math.PI / 2) > 0 ? 'Inhaling' : 'Exhaling';
  if (!e.flow) return 'Still';
  return e.flow * S.dir > 0 ? 'With flow' : 'Against flow';
}

// ------------------------------------------------------------------ junction HUD
let lastJ = '';
function drawJunction() {
  const id = endNode(), n = nodes[id], opts = options(id);
  let html;
  if (S.stopped === 'dead') html = `<div class="hd">Dead end: ${n.name}. Press Space to turn around.</div>`;
  else if (S.stopped === 'exit') html = `<div class="hd">${n.name}: keep pressing W to leave the body, or Space to turn around.</div>`;
  else if (n.exit) html = `<div class="hd">Ahead: ${n.name} (exit from the body)</div>`;
  else if (opts.length === 1) html = `<div class="hd">Ahead: ${n.name}</div>`;
  else html = `<div class="hd">Ahead: ${n.name}. Choose a branch with A / D or click.</div><div class="opts">` +
    opts.map((o, i) => {
      const fa = flowAway(o, id);
      const tag = o.mem ? ' (cross membrane)' : fa > 0 ? ' ↗' : fa < 0 ? ' ↙' : '';
      return `<button data-i="${i}" class="${i === S.sel % opts.length ? 'sel' : ''}">${o.name}${tag}</button>`;
    }).join('') + '</div>';
  if (html !== lastJ) { $('junction').innerHTML = html; lastJ = html; }
}
$('junction').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  S.sel = +b.dataset.i; S.manual = true; canvas.focus();
});

// ------------------------------------------------------------------ mode switching
function setLook(ride) {
  for (const m of tubes) m.material = ride ? m.userData.rm : m.userData.xm;
  for (const m of hubs) { m.material = ride ? m.userData.rm : m.userData.xm; m.visible = ride || m.userData.big; }
  for (const p of particles) p.mesh.visible = ride;
  capsule.visible = ride && !S.fp;
  glow.value = ride ? 0.35 : 1;
  scene.fog = ride ? rideFog : null;
  scene.background = ride ? rideFog.color : mapBg;
}

function startRide() {
  S.mode = 'ride'; S.started = true;
  $('map').hidden = true; $('hud').hidden = false;
  orbit.enabled = false;
  $('found').textContent = `${foundCount()}/${lmKeys.length}`;
  canvas.focus();
}

function openMap(msg) {
  S.mode = 'map';
  $('map').hidden = false; $('hud').hidden = true;
  orbit.enabled = true;
  if (S.e) orbit.target.copy(posAt(S.e, S.s));
  $('mapmsg').textContent = msg || (S.started ? 'Paused. Dive back in or jump to another place.' : 'Pilot a microscopic capsule through the human body. Pick an opening to enter.');
  $('resume').hidden = !S.started || !S.e || S.stopped === 'out';
  drawMapPanel();
}

function teleport(n) {
  const opts = n.edges;
  const e = opts.find((o) => flowAway(o, n.id) > 0 && !o.mem) || opts.find((o) => !o.mem) || opts[0];
  enterEdge(e, n.id, Math.min(0.003, e.len * 0.3));
  S.v = 0; S.yaw = 0; S.pitch = 0;
  up.set(0, 1, 0);
  resetTrail();
  discover(n);
  startRide();
}

function exitBody(n) {
  S.stopped = 'out';
  openMap(`You left the body through the ${n.name.toLowerCase()}. Pick an opening to go back in.`);
}

function drawMapPanel() {
  for (const b of document.querySelectorAll('#sex button')) b.classList.toggle('primary', b.dataset.sex === sex);
  $('entries').innerHTML = Object.values(nodes).filter((n) => n.entry).map((n) => `<button data-n="${n.id}">${n.entry}</button>`).join('');
  const found = lmKeys.filter((k) => S.disc.has(k));
  $('lmcount').textContent = `${found.length}/${lmKeys.length}`;
  $('lms').innerHTML = found.length
    ? found.map((k) => `<button data-n="${lmFirst[k].id}">${lmName(k)}</button>`).join('')
    : '<span class="none">None yet. Landmarks you pass are added here and you can jump back to them.</span>';
}
$('panel').addEventListener('click', (ev) => {
  const b = ev.target.closest('button'); if (!b) return;
  if (b.id === 'resume') return startRide();
  if (b.dataset.sex) { // rebuild the world for the other body
    if (b.dataset.sex === sex) return;
    try { localStorage.setItem('he-sex', b.dataset.sex); } catch {}
    return location.reload();
  }
  if (b.dataset.n) teleport(nodes[b.dataset.n]);
});

const labelEls = labels.map(([t]) => { const d = document.createElement('div'); d.textContent = t; $('labels').appendChild(d); return d; });
const youEl = document.createElement('div'); youEl.className = 'you'; youEl.textContent = '◉ You'; $('labels').appendChild(youEl);
function drawLabels() {
  const place = (el, p) => {
    const v = p.clone().project(mapCam);
    el.hidden = v.z > 1;
    el.style.transform = `translate(${(v.x * 0.5 + 0.5) * innerWidth}px, ${(-v.y * 0.5 + 0.5) * innerHeight}px) translate(-50%,-50%)`;
  };
  labels.forEach(([, p], i) => place(labelEls[i], V3(p)));
  youEl.hidden = !S.e;
  if (S.e) place(youEl, posAt(S.e, S.s).add(new THREE.Vector3(0.05, 0, 0)));
}

// ------------------------------------------------------------------ input
canvas.tabIndex = 0;
const keymap = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', ShiftLeft: 'boost', ShiftRight: 'boost' };
addEventListener('keydown', (ev) => {
  if (keymap[ev.code]) keys[keymap[ev.code]] = true;
  if (ev.code === 'KeyM' || ev.code === 'Tab' || ev.code === 'Escape') {
    ev.preventDefault();
    if (S.mode === 'ride') openMap(); else if (S.started && S.e && S.stopped !== 'out') startRide();
  }
  if (S.mode !== 'ride') return;
  const opts = options(endNode());
  if ((ev.code === 'KeyA' || ev.code === 'ArrowLeft') && opts.length) { S.sel = (S.sel - 1 + opts.length) % opts.length; S.manual = true; }
  if ((ev.code === 'KeyD' || ev.code === 'ArrowRight') && opts.length) { S.sel = (S.sel + 1) % opts.length; S.manual = true; }
  if (ev.code === 'Space') { ev.preventDefault(); S.dir = -S.dir; S.v = 0; S.stopped = ''; S.manual = false; S.yaw = 0; S.pitch = 0; resetTrail(); }
  if (ev.code === 'KeyV') { S.fp = !S.fp; capsule.visible = !S.fp; }
  if (ev.code === 'KeyC') { S.yaw = 0; S.pitch = 0; }
});
addEventListener('keyup', (ev) => { if (keymap[ev.code]) keys[keymap[ev.code]] = false; });
addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
let drag = null;
canvas.addEventListener('pointerdown', (ev) => { if (S.mode === 'ride') { drag = [ev.clientX, ev.clientY]; canvas.setPointerCapture(ev.pointerId); } });
canvas.addEventListener('pointermove', (ev) => {
  if (!drag) return;
  S.yaw -= (ev.clientX - drag[0]) * 0.005; S.pitch -= (ev.clientY - drag[1]) * 0.005;
  S.yaw = THREE.MathUtils.clamp(S.yaw, -2.6, 2.6); S.pitch = THREE.MathUtils.clamp(S.pitch, -1.3, 1.3);
  drag = [ev.clientX, ev.clientY];
});
canvas.addEventListener('pointerup', () => { drag = null; });

// ------------------------------------------------------------------ simulation
function heartPulse() { const ph = (S.time * 1.2) % 1; return 1 + 1.2 * Math.exp(-((ph - 0.1) ** 2) / 0.004); }

function step(dt) {
  S.time += dt;
  const e = S.e;
  const thr = (keys.f ? 1 : 0) - (keys.b ? 1 : 0);
  const withFlow = e.flow * S.dir;
  const base = 0.05 * (keys.boost ? 3 : 1) * (withFlow > 0 ? 1.4 : withFlow < 0 ? 0.6 : 1);
  S.v += (thr * base - S.v) * Math.min(1, dt * 5);
  let drift = 0;
  if (e.breath) drift = 0.012 * Math.sin(S.time * Math.PI / 2);
  else if (e.flow) drift = (e.type === 'gi' ? 0.006 : e.type === 'art' || e.type === 'pulmA' ? 0.02 * heartPulse() : 0.015) * e.flow;
  if (S.stopped === 'dead' || S.stopped === 'exit') {
    // hold position at the end unless the player moves away
    const awayV = S.v * S.dir, atB = S.s >= e.len - 1e-6;
    if ((atB && awayV < 0) || (!atB && awayV > 0)) S.stopped = '';
    else drift = 0;
  }
  const ds = (S.v * S.dir + drift) * dt;
  S.s += ds;
  if (S.s > e.len) arrive(e.b, S.s - e.len, S.dir > 0);
  else if (S.s < 0) arrive(e.a, -S.s, S.dir < 0);
  if (S.mode !== 'ride') return;

  const p = posAt(S.e, S.s);
  const t = tanAt(S.e, S.s).multiplyScalar(S.dir);
  capsule.position.copy(p);
  capsule.lookAt(p.clone().add(t));
  band.rotation.z += dt * 3;
  if (!trail.length || trail[trail.length - 1].distanceTo(p) > 0.0003) { trail.push(p.clone()); if (trail.length > 120) trail.shift(); }

  // chase camera: follow the trail backwards
  const D = THREE.MathUtils.clamp(S.e.r * 1.4, 0.0035, 0.01);
  let camPos = p.clone();
  if (!S.fp) {
    let acc = 0, prev = p;
    camPos = trail[0].clone();
    for (let i = trail.length - 1; i >= 0; i--) {
      acc += prev.distanceTo(trail[i]); prev = trail[i];
      if (acc >= D) { camPos = trail[i].clone(); break; }
    }
  }
  const fwd = (S.fp ? t.clone() : p.clone().add(t.clone().multiplyScalar(0.006)).sub(camPos)).normalize();
  // parallel-transport the up vector, gently biased to world up
  up.addScaledVector(fwd, -up.dot(fwd));
  if (up.lengthSq() < 1e-6) up.set(0, 0, 1).addScaledVector(fwd, -fwd.z);
  up.normalize();
  const wy = new THREE.Vector3(0, 1, 0).addScaledVector(fwd, -fwd.y);
  if (wy.length() > 0.3) up.lerp(wy.normalize(), 0.03).normalize();
  const right = new THREE.Vector3().crossVectors(fwd, up).normalize();
  const look = fwd.clone().applyAxisAngle(up, S.yaw).applyAxisAngle(right, S.pitch);
  if (!S.fp) camPos.addScaledVector(up, S.e.r * 0.25);
  rideCam.position.copy(camPos);
  rideCam.up.copy(up);
  rideCam.lookAt(camPos.clone().add(look));
  headlight.position.copy(camPos).addScaledVector(look, 0.002);
  headlight.distance = Math.max(0.05, S.e.r * 10);

  // fog tint by system
  const fc = { art: 0x3a0508, pulmV: 0x3a0508, vein: 0x1e0618, pulmA: 0x1e0618, gi: 0x2a0a0c, air: 0x2a1418, bile: 0x141a06, urine: 0x221c06, mem: 0x201418, repro: 0x24101c }[S.e.type];
  rideFog.color.lerp(new THREE.Color(fc), Math.min(1, dt * 2));
  rideFog.density = THREE.MathUtils.lerp(rideFog.density, 14 / Math.max(0.6, S.e.r * 120), Math.min(1, dt * 2));

  autoSelect();
  drawJunction();
  $('spd').textContent = (Math.abs(S.v * S.dir + drift) * 100).toFixed(1) + ' cm/s';
  $('flow').textContent = flowText();
}

function stepParticles(dt) {
  const pulse = heartPulse();
  for (const P of particles) {
    const cfg = ptypes[P.k];
    let i = 0;
    for (const q of P.list) {
      const e = q.e;
      let sp = P.k === 'air' ? 0.012 * Math.sin(S.time * Math.PI / 2) : P.k === 'gi' ? 0.006 : 0.02 * (P.k === 'red' ? pulse : 1);
      if (P.k === 'gi' && e.flow === 0) sp = 0;
      q.t = (q.t + (sp * dt) / e.len + 1) % 1;
      q.spin += dt;
      const sm = e.samp, k = Math.min(sm.K, Math.round(q.t * sm.K));
      const rr = e.r * q.f;
      tmpP.copy(sm.pts[k]).addScaledVector(sm.n[k], Math.cos(q.a) * rr).addScaledVector(sm.b[k], Math.sin(q.a) * rr);
      tmpQ.setFromEuler(tmpE.set(q.spin, q.a, 0));
      if (P.k === 'red' || P.k === 'dark') tmpS.set(0.00042, 0.00042, 0.00014);
      else if (P.k === 'gi') tmpS.setScalar(0.0006 + (q.a % 1) * 0.0008);
      else tmpS.setScalar(0.00012);
      tmpM.compose(tmpP, tmpQ, tmpS);
      P.mesh.setMatrixAt(i++, tmpM);
      void cfg;
    }
    P.mesh.instanceMatrix.needsUpdate = true;
  }
}

// ------------------------------------------------------------------ main loop
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  rideCam.aspect = mapCam.aspect = innerWidth / innerHeight;
  rideCam.updateProjectionMatrix(); mapCam.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

let lastT = performance.now();
function frame() {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastT) / 1000);
  lastT = now;
  if (S.e && S.mode === 'ride') { step(dt); stepParticles(dt); }
  else S.time += dt;
  $('bpm').textContent = '72 bpm';
  if (S.e) marker.position.copy(posAt(S.e, S.s));
  marker.visible = !!S.e;
  marker.scale.setScalar(1 + 0.3 * Math.sin(S.time * 5));

  const W = innerWidth, H = innerHeight;
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, W, H);
  if (S.mode === 'ride') {
    setLook(true);
    renderer.render(scene, rideCam);
    // minimap (bottom-left)
    setLook(false);
    capsule.visible = false;
    renderer.setScissorTest(true);
    renderer.setScissor(16, 16, 170, 260);
    renderer.setViewport(16, 16, 170, 260);
    renderer.setClearColor(0x0c0408, 1);
    renderer.clear();
    const bg = scene.background; scene.background = null;
    renderer.render(scene, miniCam);
    scene.background = bg;
    renderer.setScissorTest(false);
  } else {
    setLook(false);
    orbit.update();
    renderer.render(scene, mapCam);
    drawLabels();
  }
  requestAnimationFrame(frame);
}

window.HE = { teleport: (id) => teleport(nodes[id]), state: S }; // dev console helper
openMap();
frame();
