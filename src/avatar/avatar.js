// Person-from-photos screen: four photo slots, local reconstruction, 3D preview, export.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VIEWS, segment, reconstruct } from './reconstruct.js';
import { DEFAULT_RECT } from './segment.js';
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
      <button data-mask="${v}" id="mask-${v}" hidden>Edit cut-out</button>
    </div>
    <input type="file" accept="image/*" id="file-${v}">
  </div>`).join('');

const edits = {}; // view -> { rect, strokes }, in fractions of the photo
const history = {}; // view -> earlier edit states, for undo
const cuts = {};    // view -> cached automatic cut-out for the current box
const freshEdits = () => ({ rect: { ...DEFAULT_RECT }, strokes: [] });

async function setPhoto(view, blob) {
  try {
    photos[view] = await createImageBitmap(blob);
  } catch { status('That file could not be read as an image.', true); return; }
  edits[view] = freshEdits(); history[view] = [];
  $('pick-' + view).textContent = 'Replace';
  $('mask-' + view).hidden = false;
  $('hint-' + view).hidden = true;
  resegment(view);
  refresh();
}
function resegment(view) {
  if (!photos[view]) return;
  try { segs[view] = segment(photos[view], { ...edits[view], cache: (cuts[view] ||= {}) }); status(''); } catch (e) { delete segs[view]; status(LABEL[view] + ': ' + e.message, true); }
  drawSlot(view);
}
// Background tint for a segmentation, as a canvas the size of its mask.
function tint(S) {
  if (S._tint) return S._tint;
  const o = new ImageData(S.w, S.h);
  for (let p = 0; p < S.mask.length; p++) if (!S.mask[p]) { o.data[p * 4] = 14; o.data[p * 4 + 1] = 0; o.data[p * 4 + 2] = 30; o.data[p * 4 + 3] = 190; }
  const t = new OffscreenCanvas(S.w, S.h); t.getContext('2d').putImageData(o, 0, 0);
  return (S._tint = t);
}
function drawSlot(view) {
  const cv = $('cv-' + view), img = photos[view], S = segs[view];
  cv.hidden = false;
  const k = Math.min(1, 480 / img.height);
  cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
  const g = cv.getContext('2d');
  g.drawImage(img, 0, 0, cv.width, cv.height);
  if (S) g.drawImage(tint(S), 0, 0, cv.width, cv.height);
}
for (const v of VIEWS) {
  const slot = $('slot-' + v), input = $('file-' + v);
  input.addEventListener('change', () => { if (input.files[0]) setPhoto(v, input.files[0]); input.value = ''; });
  slot.addEventListener('dragover', (e) => { e.preventDefault(); slot.classList.add('drag'); });
  slot.addEventListener('dragleave', () => slot.classList.remove('drag'));
  slot.addEventListener('drop', (e) => { e.preventDefault(); slot.classList.remove('drag'); const f = e.dataTransfer.files[0]; if (f) setPhoto(v, f); });
}
$('slots').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.pick) $('file-' + b.dataset.pick).click();
  if (b.dataset.mask) openEditor(b.dataset.mask);
});
$('consent').addEventListener('change', refresh);

// ------------------------------------------------------------------ cut-out editor
const ed = { view: null, tool: 'box', drag: null, lastFocus: null };
const edCv = $('ed-cv');
function openEditor(view) {
  ed.view = view; ed.lastFocus = document.activeElement;
  $('ed-title').textContent = 'Cut-out: ' + LABEL[view];
  $('editor').hidden = false;
  $('ed-done').focus();
  drawEditor();
}
function closeEditor() {
  $('editor').hidden = true;
  drawSlot(ed.view); refresh();
  ed.view = null; ed.lastFocus?.focus();
}
// where the photo sits on the editor canvas, in CSS pixels
function layout() {
  const img = photos[ed.view], W = edCv.clientWidth, H = edCv.clientHeight, pad = 12;
  const s = Math.min((W - 2 * pad) / img.width, (H - 2 * pad) / img.height);
  return { s, x: (W - img.width * s) / 2, y: (H - img.height * s) / 2, w: img.width * s, h: img.height * s };
}
function drawEditor() {
  if (!ed.view) return;
  const dpr = devicePixelRatio, W = edCv.clientWidth, H = edCv.clientHeight;
  edCv.width = Math.round(W * dpr); edCv.height = Math.round(H * dpr);
  const g = edCv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const L = layout(), S = segs[ed.view], E = edits[ed.view];
  g.drawImage(photos[ed.view], L.x, L.y, L.w, L.h);
  if (S) g.drawImage(tint(S), L.x, L.y, L.w, L.h);
  const r = ed.drag?.rect || E.rect;
  g.setLineDash([8, 6]); g.lineWidth = 2; g.strokeStyle = '#5ff2e0';
  g.strokeRect(L.x + r.x0 * L.w, L.y + r.y0 * L.h, (r.x1 - r.x0) * L.w, (r.y1 - r.y0) * L.h);
  g.setLineDash([]);
  const st = ed.drag?.stroke;
  if (st) {
    g.strokeStyle = st.mode === 'keep' ? 'rgba(80,255,140,0.6)' : 'rgba(255,80,110,0.6)';
    g.lineWidth = st.r * 2 * L.h; g.lineCap = g.lineJoin = 'round';
    g.beginPath(); st.pts.forEach(([x, y], i) => (i ? g.lineTo : g.moveTo).call(g, L.x + x * L.w, L.y + y * L.h));
    if (st.pts.length === 1) g.lineTo(L.x + st.pts[0][0] * L.w + 0.1, L.y + st.pts[0][1] * L.h);
    g.stroke();
  }
}
new ResizeObserver(drawEditor).observe(edCv);
const frac = (e) => { const L = layout(), b = edCv.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - b.left - L.x) / L.w)), Math.min(1, Math.max(0, (e.clientY - b.top - L.y) / L.h))]; };
edCv.addEventListener('pointerdown', (e) => {
  if (!ed.view) return;
  edCv.setPointerCapture(e.pointerId);
  const p = frac(e);
  if (ed.tool === 'box') ed.drag = { start: p, rect: { x0: p[0], y0: p[1], x1: p[0], y1: p[1] } };
  else ed.drag = { stroke: { mode: ed.tool, r: +$('ed-size').value / 2 / layout().h, pts: [p] } };
  drawEditor();
});
edCv.addEventListener('pointermove', (e) => {
  if (!ed.drag) return;
  const p = frac(e);
  if (ed.drag.rect) { const s = ed.drag.start; ed.drag.rect = { x0: Math.min(s[0], p[0]), y0: Math.min(s[1], p[1]), x1: Math.max(s[0], p[0]), y1: Math.max(s[1], p[1]) }; }
  else ed.drag.stroke.pts.push(p);
  drawEditor();
});
edCv.addEventListener('pointerup', () => {
  const d = ed.drag; ed.drag = null;
  if (!d) return;
  const E = edits[ed.view];
  if (d.rect) {
    if (d.rect.x1 - d.rect.x0 < 0.03 || d.rect.y1 - d.rect.y0 < 0.03) { drawEditor(); return; } // a click, not a box
    history[ed.view].push(JSON.stringify(E)); E.rect = d.rect;
  } else { history[ed.view].push(JSON.stringify(E)); E.strokes.push(d.stroke); }
  update();
});
function update() {
  $('ed-status').textContent = 'Updating…';
  drawEditor();
  setTimeout(() => {
    const t = performance.now();
    resegment(ed.view);
    $('ed-status').textContent = segs[ed.view] ? `Updated in ${Math.round(performance.now() - t)} ms` : 'No person found';
    drawEditor();
  }, 20);
}
$('editor').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.tool) { ed.tool = b.dataset.tool; for (const x of document.querySelectorAll('[data-tool]')) x.classList.toggle('on', x === b); }
  if (b.id === 'ed-undo' && history[ed.view].length) { edits[ed.view] = JSON.parse(history[ed.view].pop()); update(); }
  if (b.id === 'ed-reset') { history[ed.view].push(JSON.stringify(edits[ed.view])); edits[ed.view] = freshEdits(); update(); }
  if (b.id === 'ed-done') closeEditor();
});
document.addEventListener('keydown', (e) => {
  if (!ed.view) return;
  if (e.key === 'Escape') closeEditor();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); $('ed-undo').click(); }
  if (e.key === 'b') $('editor').querySelector('[data-tool=box]').click();
  if (e.key === 'k') $('editor').querySelector('[data-tool=keep]').click();
  if (e.key === 'r') $('editor').querySelector('[data-tool=remove]').click();
});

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
  edit: (view, e) => { edits[view] = { ...edits[view], ...e }; resegment(view); },
  openEditor, get segs() { return segs; },
  turn: (deg) => { const H = +$('height').value / 100, d = H * 2.4, a = (deg * Math.PI) / 180; cam.position.set(Math.sin(a) * d, H * 0.6, Math.cos(a) * d); orbit.target.set(0, H * 0.52, 0); },
};
refresh();
