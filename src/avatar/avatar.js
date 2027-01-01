// Person-from-photos screen: four photo slots, local reconstruction, 3D preview, export.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VIEWS, segment, reconstruct } from './reconstruct.js';
import { exportGLB, exportOBJ, exportFBX } from './export.js';

const $ = (id) => document.getElementById(id);
const LABEL = { front: 'Front', back: 'Back', left: 'Left side', right: 'Right side' };
const HINT = { front: 'Facing the camera', back: 'Back to the camera', left: 'Their left side (facing your left)', right: 'Their right side (facing your right)' };
const photos = {}; // view -> ImageBitmap
const segs = {};   // view -> segmentation
let result = null, model = null;

// ------------------------------------------------------------------ photo slots
$('slots').innerHTML = VIEWS.map((v) => `
  <div class="slot" id="slot-${v}">
    <canvas id="cv-${v}" hidden></canvas>
    <span class="lbl">${LABEL[v]}</span>
    <span class="hint" id="hint-${v}">${HINT[v]}<br>Drop a photo or choose one</span>
    <div class="acts">
      <button data-pick="${v}" id="pick-${v}">Choose photo</button>
      <button data-mask="${v}" id="mask-${v}" hidden>Cut-out</button>
    </div>
    <input type="file" accept="image/*" id="file-${v}">
  </div>`).join('');

const showMask = {};
async function setPhoto(view, blob) {
  try {
    photos[view] = await createImageBitmap(blob);
    $('pick-' + view).textContent = 'Replace';
    $('mask-' + view).hidden = false;
    $('hint-' + view).hidden = true;
    resegment(view);
  } catch { status('That file could not be read as an image.', true); }
  refresh();
}
function resegment(view) {
  if (!photos[view]) return;
  try { segs[view] = segment(photos[view], +$('thresh').value); } catch (e) { delete segs[view]; status(LABEL[view] + ': ' + e.message, true); }
  drawSlot(view);
}
function drawSlot(view) {
  const cv = $('cv-' + view), img = photos[view], S = segs[view];
  cv.hidden = false;
  const k = Math.min(1, 480 / img.height);
  cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
  const g = cv.getContext('2d');
  g.drawImage(img, 0, 0, cv.width, cv.height);
  if (showMask[view] && S) { // tint what will be treated as background
    const o = new ImageData(S.w, S.h);
    for (let p = 0; p < S.mask.length; p++) if (!S.mask[p]) { o.data[p * 4] = 20; o.data[p * 4 + 1] = 0; o.data[p * 4 + 2] = 40; o.data[p * 4 + 3] = 200; }
    const t = new OffscreenCanvas(S.w, S.h); t.getContext('2d').putImageData(o, 0, 0);
    g.drawImage(t, 0, 0, cv.width, cv.height);
  }
}
for (const v of VIEWS) {
  const slot = $('slot-' + v), input = $('file-' + v);
  input.addEventListener('change', () => input.files[0] && setPhoto(v, input.files[0]));
  slot.addEventListener('dragover', (e) => { e.preventDefault(); slot.classList.add('drag'); });
  slot.addEventListener('dragleave', () => slot.classList.remove('drag'));
  slot.addEventListener('drop', (e) => { e.preventDefault(); slot.classList.remove('drag'); const f = e.dataTransfer.files[0]; if (f) setPhoto(v, f); });
}
$('slots').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.pick) $('file-' + b.dataset.pick).click();
  if (b.dataset.mask) { const v = b.dataset.mask; showMask[v] = !showMask[v]; b.classList.toggle('on', showMask[v]); drawSlot(v); }
});
let tT;
$('thresh').addEventListener('input', () => { clearTimeout(tT); tT = setTimeout(() => VIEWS.forEach(resegment), 150); });
$('consent').addEventListener('change', refresh);

function refresh() {
  const ready = VIEWS.every((v) => segs[v]) && $('consent').checked;
  $('go').disabled = !ready;
  $('go').textContent = result ? 'Regenerate model' : 'Generate model';
  for (const b of document.querySelectorAll('[data-ex]')) b.disabled = !result;
}
function status(msg, err = false) { $('status').textContent = msg; $('status').classList.toggle('err', err); }

// ------------------------------------------------------------------ viewer
const canvas = $('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1015);
const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 50);
cam.position.set(0, 1, 4);
const orbit = new OrbitControls(cam, canvas);
orbit.target.set(0, 0.9, 0);
orbit.enableDamping = true;
orbit.screenSpacePanning = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x554444, 1.6));
const key = new THREE.DirectionalLight(0xffffff, 1.2); key.position.set(2, 3, 3); scene.add(key);
const floor = new THREE.Mesh(new THREE.CircleGeometry(0.8, 48), new THREE.MeshStandardMaterial({ color: 0x2a1c22, roughness: 1 }));
floor.rotation.x = -Math.PI / 2; scene.add(floor);
const shadedMat = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
const flatMat = new THREE.MeshBasicMaterial();

function resize() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  renderer.setSize(w, h, false); cam.aspect = w / h; cam.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(canvas);
(function loop() { orbit.update(); renderer.render(scene, cam); requestAnimationFrame(loop); })();

function frameModel(view = 'front') {
  const H = +$('height').value / 100, d = H * 2.4;
  const dir = { front: [0, 0, 1], back: [0, 0, -1], left: [1, 0, 0], right: [-1, 0, 0] }[view];
  orbit.target.set(0, H * 0.52, 0);
  cam.position.set(dir[0] * d, H * 0.6, dir[2] * d);
}
$('tools').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || !model) return;
  if (b.dataset.cam) frameModel(b.dataset.cam);
  if (b.id === 'shade') { b.classList.toggle('on'); model.material = b.classList.contains('on') ? shadedMat : flatMat; b.textContent = b.classList.contains('on') ? 'Shaded' : 'Photo colours'; }
  if (b.id === 'wire') { b.classList.toggle('on'); shadedMat.wireframe = flatMat.wireframe = b.classList.contains('on'); }
});

// ------------------------------------------------------------------ generate
$('go').addEventListener('click', generate);
async function generate() {
  $('go').disabled = true;
  try {
    const t0 = performance.now();
    const r = await reconstruct(segs, { height: +$('height').value / 100, res: +$('res').value, smoothing: +$('smooth').value }, status);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(r.uvs, 2));
    const tex = new THREE.CanvasTexture(r.atlas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    for (const m of [shadedMat, flatMat]) { m.map?.dispose(); m.map = tex; m.needsUpdate = true; }
    if (model) { model.geometry.dispose(); scene.remove(model); }
    model = new THREE.Mesh(geo, $('shade').classList.contains('on') ? shadedMat : flatMat);
    model.name = 'person';
    scene.add(model);
    result = r;
    $('tools').hidden = false; $('empty').hidden = true;
    frameModel();
    $('stats').textContent = `${r.stats.triangles.toLocaleString()} triangles · texture ${r.atlas.width}×${r.atlas.height}`;
    status(`Done in ${((performance.now() - t0) / 1000).toFixed(1)} s. Not right? Adjust the settings or replace a photo, then regenerate.`);
  } catch (e) {
    console.error(e);
    status(e.message, true);
  }
  refresh();
}

// ------------------------------------------------------------------ export
document.querySelector('.btns').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-ex]'); if (!b || !result) return;
  const name = 'person';
  status('Exporting ' + b.dataset.ex.toUpperCase() + '…');
  try {
    if (b.dataset.ex === 'glb') await exportGLB(model, name);
    if (b.dataset.ex === 'obj') await exportOBJ(result, name);
    if (b.dataset.ex === 'fbx') await exportFBX(result, name);
    status('Saved.');
  } catch (err) { console.error(err); status('Export failed: ' + err.message, true); }
});

// Dev/test hook: load photo blobs and generate.
window.AV = {
  load: (view, blob) => setPhoto(view, blob),
  generate, get result() { return result; },
  agree: () => { $('consent').checked = true; refresh(); },
};
refresh();
