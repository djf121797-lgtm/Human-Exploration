// Person-from-photos screen: four photo slots or a video, local reconstruction, 3D
// preview, export.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { VIEWS, photoViews, segment, reconstruct } from './reconstruct.js';
import { DEFAULT_RECT, refineCut, cutFromTrimap } from './segment.js';
import { exportGLB, exportOBJ, exportFBX } from './export.js';
import { extractFrames, stillBackground, motionModel, steadiness } from './video.js';
import { camera } from './views.js';
import { OBJECTS, PARTS, partColour } from './parts.js';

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
// The editor works on a photo ('front'...) or a video frame ('frame:7').
const frameOf = (v) => (typeof v === 'string' && v.startsWith('frame:') ? +v.slice(6) : -1);
const edImg = (v) => (frameOf(v) >= 0 ? vid.frames[frameOf(v)].bitmap : photos[v]);
const edSeg = (v) => (frameOf(v) >= 0 ? vid.segs[frameOf(v)] : segs[v]);
const frameEdits = (i) => edits['frame:' + i] || freshEdits();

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
  const i = frameOf(view);
  if (i >= 0) { // a video frame: the user's box and strokes on top of its automatic cut-out
    try { vid.segs[i] = segment(vid.frames[i].bitmap, { ...frameEdits(i), ...VW, cache: vid.cuts[i] }); status(''); } catch (e) { vid.segs[i] = null; status(`Frame ${i + 1}: ${e.message}`, true); }
    drawVideo(vid.views); refresh();
    return;
  }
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
$('frames').addEventListener('click', (e) => { const b = e.target.closest('[data-frame]'); if (b && !vid.busy) openEditor('frame:' + b.dataset.frame); });

// ------------------------------------------------------------------ input mode, video
let mode = 'photos';
const vid = { frames: [], segs: [], cuts: [], skip: [], views: null, still: null, busy: false, name: '' };
const VW = { workH: 450, paintH: 1920 }; // cut-out sizes for video frames (painted at full frame size)
$('modes').addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]'); if (!b || vid.busy) return;
  mode = b.dataset.mode;
  for (const x of document.querySelectorAll('[data-mode]')) { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); }
  $('photo-mode').hidden = mode !== 'photos'; $('video-mode').hidden = mode !== 'video';
  refresh();
});
const vslot = $('vslot');
$('vpick').addEventListener('click', () => $('vfile').click());
$('vfile').addEventListener('change', () => { const f = $('vfile').files[0]; if (f) setVideo(f); $('vfile').value = ''; });
vslot.addEventListener('dragover', (e) => { e.preventDefault(); vslot.classList.add('drag'); });
vslot.addEventListener('dragleave', () => vslot.classList.remove('drag'));
vslot.addEventListener('drop', (e) => { e.preventDefault(); vslot.classList.remove('drag'); const f = e.dataTransfer.files[0]; if (f) setVideo(f); });

async function setVideo(blob) {
  if (vid.busy) return;
  vid.busy = true; refresh();
  try {
    const frames = await extractFrames(blob, { progress: status });
    const segsV = [], cutsV = [];
    status('Learning the room from the frames…'); await new Promise((r) => setTimeout(r, 0));
    const motion = motionModel(frames), f0 = frames[0].bitmap, kk = Math.min(1, VW.workH / f0.height);
    const cov = motion.coverage(Math.max(8, Math.round(f0.width * kk)), Math.max(8, Math.round(f0.height * kk)));
    const useMotion = cov > 0.01 && cov < 0.7; // otherwise the camera moved, or nothing did
    const key = JSON.stringify({ ...DEFAULT_RECT }) + VW.workH + '/' + VW.paintH;
    // two kinds of cut-out: from colour alone, and from what moved against the room.
    // Whichever set is steadier across frames is kept.
    const colourCuts = [], colourSegs = [], motionCuts = [], motionSegs = [];
    for (let i = 0; i < frames.length; i++) {
      status(`Cutting out frame ${i + 1} of ${frames.length}…`); await new Promise((r) => setTimeout(r, 0));
      const img = frames[i].bitmap;
      colourCuts[i] = {};
      try { colourSegs[i] = segment(img, { rect: { ...DEFAULT_RECT }, ...VW, cache: colourCuts[i] }); } catch { colourSegs[i] = null; }
      if (!useMotion) continue;
      try {
        motionCuts[i] = { img, key, auto: cutFromTrimap(img, (w, h) => motion.trimap(i, w, h), VW) };
        motionSegs[i] = segment(img, { rect: { ...DEFAULT_RECT }, ...VW, cache: motionCuts[i] });
      } catch { motionSegs[i] = null; }
    }
    const pickMotion = useMotion && steadiness(motionSegs) <= steadiness(colourSegs);
    for (let i = 0; i < frames.length; i++) { segsV[i] = pickMotion ? motionSegs[i] : colourSegs[i]; cutsV[i] = pickMotion ? motionCuts[i] : colourCuts[i]; }
    vid.motion = pickMotion; vid.model = motion;
    const found = segsV.filter(Boolean).length;
    if (found < 12) throw new Error(`A person was found in only ${found} of ${frames.length} frames. Check that the whole body is in view.`);
    for (const f of vid.frames) f.bitmap.close?.();
    for (const k of Object.keys(edits)) if (frameOf(k) >= 0) { delete edits[k]; delete history[k]; }
    Object.assign(vid, { frames, segs: segsV, cuts: cutsV, skip: [], views: null, still: stillBackground(frames, segsV.filter(Boolean)) });
    drawVideo();
    $('vpick').textContent = 'Replace';
    $('vhint').hidden = true;
    status(`${frames.length} frames ready (a person found in ${found}).` + (useMotion ? '' : ' The camera seems to move (or nothing does), so the cut-outs rely on colour alone: prop the phone up for better results.'), !useMotion);
  } catch (e) { console.error(e); status(e.message, true); }
  vid.busy = false; refresh();
}
function drawVideo(views = null) {
  vid.views = views;
  const f0 = vid.frames[0].bitmap, cv = $('vcv'), k = Math.min(1, 480 / f0.height);
  cv.hidden = false; cv.width = Math.round(f0.width * k); cv.height = Math.round(f0.height * k);
  cv.getContext('2d').drawImage(f0, 0, 0, cv.width, cv.height);
  const strip = $('frames'); strip.innerHTML = '';
  vid.frames.forEach((f, i) => {
    const b = document.createElement('button'), c = document.createElement('canvas'), S = vid.segs[i], s = Math.min(1, 96 / f.bitmap.height);
    b.dataset.frame = i; b.appendChild(c);
    c.width = Math.round(f.bitmap.width * s); c.height = Math.round(f.bitmap.height * s);
    const g = c.getContext('2d'); g.drawImage(f.bitmap, 0, 0, c.width, c.height);
    if (S) g.drawImage(tint(S), 0, 0, c.width, c.height);
    const v = views?.find((x) => x.key === 'frame' + i);
    const off = !S || vid.skip[i] || (views && (!v || v.dropped));
    b.classList.toggle('dropped', off);
    b.classList.toggle('edited', !!edits['frame:' + i]?.strokes.length || JSON.stringify(frameEdits(i).rect) !== JSON.stringify(DEFAULT_RECT));
    b.title = `Frame ${i + 1}` + (v ? ` · facing ${Math.round(v.cam.yaw)}°` : '') + (vid.skip[i] ? ' · skipped by you' : off ? ' · not used' : '') + ' · click to edit the cut-out';
    strip.appendChild(b);
  });
}

// ------------------------------------------------------------------ cut-out editor
const ed = { view: null, tool: 'box', smart: true, drag: null, pan: null, hover: null, space: false, zoom: 1, px: 0, py: 0, lastFocus: null };
const edCv = $('ed-cv');
const MAX_ZOOM = 16;
function openEditor(view) {
  if (!ed.view) ed.lastFocus = document.activeElement;
  ed.view = view;
  ed.zoom = 1; ed.px = ed.py = 0;
  edits[view] ||= freshEdits(); history[view] ||= [];
  const i = frameOf(view);
  $('ed-title').textContent = i >= 0 ? `Cut-out: frame ${i + 1} of ${vid.frames.length}` : 'Cut-out: ' + LABEL[view];
  $('ed-frame').hidden = i < 0;
  if (i >= 0) { $('ed-use').checked = !vid.skip[i]; $('ed-prev').disabled = i === 0; $('ed-next').disabled = i === vid.frames.length - 1; }
  $('ed-status').textContent = '';
  $('editor').hidden = false;
  $('ed-done').focus();
  drawEditor();
}
function closeEditor() {
  $('editor').hidden = true;
  if (frameOf(ed.view) >= 0) drawVideo(vid.views); else drawSlot(ed.view);
  refresh();
  ed.view = null; ed.lastFocus?.focus();
}
// where the photo sits on the editor canvas, in CSS pixels (fit × zoom, plus pan)
function layout() {
  const img = edImg(ed.view), W = edCv.clientWidth, H = edCv.clientHeight, pad = 12;
  const s = Math.min((W - 2 * pad) / img.width, (H - 2 * pad) / img.height) * ed.zoom;
  return { s, x: (W - img.width * s) / 2 + ed.px, y: (H - img.height * s) / 2 + ed.py, w: img.width * s, h: img.height * s };
}
// zoom by a factor, keeping the photo point under (mx, my) where it is
function zoomAt(factor, mx, my) {
  const before = layout(), z = Math.min(MAX_ZOOM, Math.max(1, ed.zoom * factor));
  const u = (mx - before.x) / before.w, v = (my - before.y) / before.h;
  ed.zoom = z;
  if (z === 1) { ed.px = ed.py = 0; } else {
    const after = layout();
    ed.px += mx - (after.x + u * after.w); ed.py += my - (after.y + v * after.h);
  }
  clampPan(); drawEditor();
}
function clampPan() { // keep at least part of the photo on screen
  const L = layout(), W = edCv.clientWidth, H = edCv.clientHeight, m = 60;
  if (L.x > W - m) ed.px -= L.x - (W - m); if (L.x + L.w < m) ed.px += m - (L.x + L.w);
  if (L.y > H - m) ed.py -= L.y - (H - m); if (L.y + L.h < m) ed.py += m - (L.y + L.h);
}
function drawEditor() {
  if (!ed.view) return;
  const dpr = devicePixelRatio, W = edCv.clientWidth, H = edCv.clientHeight;
  edCv.width = Math.round(W * dpr); edCv.height = Math.round(H * dpr);
  const g = edCv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const L = layout(), S = edSeg(ed.view), E = edits[ed.view];
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(edImg(ed.view), L.x, L.y, L.w, L.h);
  if (S) { g.imageSmoothingEnabled = ed.zoom < 2; g.drawImage(tint(S), L.x, L.y, L.w, L.h); g.imageSmoothingEnabled = true; } // crisp mask pixels when zoomed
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
  if (ed.hover && ed.tool !== 'box' && !ed.pan && !ed.space) { // brush outline
    const rad = +$('ed-size').value / 2;
    g.setLineDash(ed.smart ? [5, 4] : []);
    g.lineWidth = 1.5; g.strokeStyle = '#000'; g.beginPath(); g.arc(ed.hover[0], ed.hover[1], rad + 1, 0, 7); g.stroke();
    g.strokeStyle = ed.tool === 'keep' ? '#50ff8c' : '#ff506e'; g.beginPath(); g.arc(ed.hover[0], ed.hover[1], rad, 0, 7); g.stroke();
    g.setLineDash([]);
  }
  $('ed-zoom').textContent = Math.round(ed.zoom * 100) + '%';
  edCv.classList.toggle('brush', ed.tool !== 'box' && !ed.space && !ed.pan);
  edCv.classList.toggle('panning', !!ed.pan || ed.space);
}
new ResizeObserver(() => { if (ed.view) { clampPan(); drawEditor(); } }).observe(edCv);
const local = (e) => { const b = edCv.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
const frac = (e) => { const L = layout(), [mx, my] = local(e); return [Math.min(1, Math.max(0, (mx - L.x) / L.w)), Math.min(1, Math.max(0, (my - L.y) / L.h))]; };
edCv.addEventListener('contextmenu', (e) => e.preventDefault());
edCv.addEventListener('wheel', (e) => {
  if (!ed.view) return;
  e.preventDefault();
  const [mx, my] = local(e);
  zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)), mx, my);
}, { passive: false });
edCv.addEventListener('pointerdown', (e) => {
  if (!ed.view) return;
  edCv.setPointerCapture(e.pointerId);
  if (e.button === 1 || e.button === 2 || ed.space) { ed.pan = { at: local(e), px: ed.px, py: ed.py }; drawEditor(); return; }
  if (e.button !== 0) return;
  const p = frac(e);
  if (ed.tool === 'box') ed.drag = { start: p, rect: { x0: p[0], y0: p[1], x1: p[0], y1: p[1] } };
  else ed.drag = { stroke: { mode: ed.tool, r: +$('ed-size').value / 2 / layout().h, pts: [p], smart: ed.smart } };
  drawEditor();
});
edCv.addEventListener('pointermove', (e) => {
  ed.hover = local(e);
  if (ed.pan) { const [mx, my] = local(e); ed.px = ed.pan.px + mx - ed.pan.at[0]; ed.py = ed.pan.py + my - ed.pan.at[1]; clampPan(); drawEditor(); return; }
  if (ed.drag) {
    const p = frac(e);
    if (ed.drag.rect) { const s = ed.drag.start; ed.drag.rect = { x0: Math.min(s[0], p[0]), y0: Math.min(s[1], p[1]), x1: Math.max(s[0], p[0]), y1: Math.max(s[1], p[1]) }; }
    else ed.drag.stroke.pts.push(p);
  }
  drawEditor();
});
edCv.addEventListener('pointerleave', () => { ed.hover = null; drawEditor(); });
edCv.addEventListener('pointerup', () => {
  if (ed.pan) { ed.pan = null; drawEditor(); return; }
  const d = ed.drag; ed.drag = null;
  if (!d) return;
  const E = edits[ed.view];
  if (d.rect) {
    if ((d.rect.x1 - d.rect.x0) * layout().w < 20 || (d.rect.y1 - d.rect.y0) * layout().h < 20) { drawEditor(); return; } // a click, not a box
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
    $('ed-status').textContent = edSeg(ed.view) ? `Updated in ${Math.round(performance.now() - t)} ms` : 'No person found';
    drawEditor();
  }, 20);
}
const centre = () => [edCv.clientWidth / 2, edCv.clientHeight / 2];
$('editor').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.brush) { ed.smart = b.dataset.brush === 'smart'; for (const x of document.querySelectorAll('[data-brush]')) x.classList.toggle('on', x === b); if (ed.tool === 'box') $('editor').querySelector('[data-tool=' + 'keep]').click(); drawEditor(); }
  if (b.dataset.tool) { ed.tool = b.dataset.tool; for (const x of document.querySelectorAll('[data-tool]')) x.classList.toggle('on', x === b); drawEditor(); }
  if (b.id === 'ed-zin') zoomAt(1.5, ...centre());
  if (b.id === 'ed-zout') zoomAt(1 / 1.5, ...centre());
  if (b.id === 'ed-fit') { ed.zoom = 1; ed.px = ed.py = 0; drawEditor(); }
  if (b.id === 'ed-undo' && history[ed.view].length) { edits[ed.view] = JSON.parse(history[ed.view].pop()); update(); }
  if (b.id === 'ed-reset') { history[ed.view].push(JSON.stringify(edits[ed.view])); edits[ed.view] = freshEdits(); update(); }
  if (b.id === 'ed-done') closeEditor();
  if (b.id === 'ed-prev' || b.id === 'ed-next') { const i = frameOf(ed.view) + (b.id === 'ed-prev' ? -1 : 1); if (i >= 0 && i < vid.frames.length) { drawVideo(vid.views); openEditor('frame:' + i); } }
});
document.addEventListener('keydown', (e) => {
  if (!ed.view) return;
  if (e.key === 'Escape') closeEditor();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); $('ed-undo').click(); return; }
  if (e.key === ' ' && !e.repeat) { e.preventDefault(); ed.space = true; drawEditor(); }
  if (e.key === 'b') $('editor').querySelector('[data-tool=box]').click();
  if (e.key === 'k') $('editor').querySelector('[data-tool=keep]').click();
  if (e.key === 'r') $('editor').querySelector('[data-tool=remove]').click();
  if (e.key === 'e') $('editor').querySelector(`[data-brush=${ed.smart ? 'plain' : 'smart'}]`).click();
  if (e.key === '+' || e.key === '=') zoomAt(1.5, ...(ed.hover || centre()));
  if (e.key === '-' || e.key === '_') zoomAt(1 / 1.5, ...(ed.hover || centre()));
  if (e.key === '0') $('ed-fit').click();
  if (e.key === ',' && frameOf(ed.view) >= 0) $('ed-prev').click();
  if (e.key === '.' && frameOf(ed.view) >= 0) $('ed-next').click();
  if (e.key === '[') { $('ed-size').value = +$('ed-size').value - 4; drawEditor(); }
  if (e.key === ']') { $('ed-size').value = +$('ed-size').value + 4; drawEditor(); }
});
document.addEventListener('keyup', (e) => { if (e.key === ' ' && ed.view) { e.preventDefault(); ed.space = false; drawEditor(); } });
$('ed-size').addEventListener('input', drawEditor);
$('ed-use').addEventListener('change', () => { const i = frameOf(ed.view); if (i < 0) return; vid.skip[i] = !$('ed-use').checked; drawVideo(vid.views); refresh(); });

function refresh() {
  const inputs = mode === 'photos' ? VIEWS.every((v) => segs[v]) : vid.segs.filter((S, i) => S && !vid.skip[i]).length >= 12 && !vid.busy;
  const ready = inputs && $('consent').checked;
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
  if (b.id === 'shade') { b.classList.toggle('on'); b.textContent = b.classList.contains('on') ? 'Shaded' : 'Photo colours'; }
  if (b.id === 'parts') b.classList.toggle('on');
  if (b.id === 'wire') { b.classList.toggle('on'); for (const m of [shadedMat, flatMat, ...partMats]) m.wireframe = b.classList.contains('on'); }
  applyMaterials();
});

// The model as separate objects (head, torso, arms, legs, genitals), each holding its
// parts as their own meshes, all sharing one texture.
const partMats = PARTS.map((_, p) => new THREE.MeshStandardMaterial({ color: new THREE.Color(...partColour(p)), roughness: 0.8 }));
function buildModel(r) {
  const root = new THREE.Group(); root.name = 'person';
  const groups = OBJECTS.map((name) => { const g = new THREE.Group(); g.name = name; root.add(g); return g; });
  const T = r.positions.length / 9, byPart = PARTS.map(() => []);
  for (let t = 0; t < T; t++) byPart[r.parts ? r.parts[t] : 0].push(t);
  byPart.forEach((tris, p) => {
    if (!tris.length) return;
    const pos = new Float32Array(tris.length * 9), nrm = new Float32Array(tris.length * 9), uv = new Float32Array(tris.length * 6);
    tris.forEach((t, k) => { pos.set(r.positions.subarray(t * 9, t * 9 + 9), k * 9); nrm.set(r.normals.subarray(t * 9, t * 9 + 9), k * 9); uv.set(r.uvs.subarray(t * 6, t * 6 + 6), k * 6); });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const mesh = new THREE.Mesh(geo, flatMat); mesh.name = PARTS[p].name; mesh.userData.part = p;
    groups[PARTS[p].object].add(mesh);
  });
  for (const g of groups) if (!g.children.length) root.remove(g);
  return root;
}
function applyMaterials() {
  if (!model) return;
  const parts = $('parts').classList.contains('on'), base = $('shade').classList.contains('on') ? shadedMat : flatMat;
  model.traverse((o) => { if (o.isMesh) o.material = parts ? partMats[o.userData.part] : base; });
}

// ------------------------------------------------------------------ generate
$('go').addEventListener('click', generate);
async function generate() {
  $('go').disabled = true;
  try {
    const t0 = performance.now();
    const height = +$('height').value / 100;
    let r;
    if (mode === 'video') {
      const idx = vid.segs.map((S, i) => (S && !vid.skip[i] ? i : -1)).filter((i) => i >= 0);
      r = await reconstruct(idx.map((i) => ({ key: 'frame' + i, seg: vid.segs[i], cam: camera(0) })), {
        height, renderer, video: true,
        // refine with the fitted body and the still camera's view of the room
        refine: async (j, priorAt) => {
          const i = idx[j], img = vid.frames[i].bitmap;
          const auto = refineCut(img, priorAt, { ...VW, extraBg: (w, h) => (vid.motion ? vid.model.roomLike(i, w, h) : vid.still(i, w, h)) });
          if (!auto) return null;
          vid.cuts[i].auto = auto;
          vid.segs[i] = segment(img, { ...frameEdits(i), ...VW, cache: vid.cuts[i] }); // the user's strokes stay on top
          return vid.segs[i];
        },
      }, status);
      drawVideo(r.views);
    } else {
      r = await reconstruct(photoViews(segs), {
        height, renderer,
        // refine each automatic cut-out with the fitted body as a shape prior; brush strokes stay on top
        refine: async (i, priorAt) => {
          const view = VIEWS[i], auto = refineCut(photos[view], priorAt);
          if (!auto) return null;
          cuts[view].auto = auto;
          resegment(view);
          return segs[view];
        },
      }, status);
    }
    const tex = new THREE.CanvasTexture(r.atlas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    for (const m of [shadedMat, flatMat]) { m.map?.dispose(); m.map = tex; m.needsUpdate = true; }
    if (model) { model.traverse((o) => o.geometry?.dispose()); scene.remove(model); }
    model = buildModel(r);
    scene.add(model);
    applyMaterials();
    result = r;
    $('tools').hidden = false; $('empty').hidden = true;
    frameModel();
    const fr = r.stats.frames ? ` · ${r.stats.frames.used} of ${r.stats.frames.total} frames used` : '';
    $('stats').textContent = `${r.stats.triangles.toLocaleString()} triangles · texture ${r.atlas.width}×${r.atlas.height} · outline match ${(r.stats.overlap.shape * 100).toFixed(0)}%${fr}`;
    status(`Done in ${((performance.now() - t0) / 1000).toFixed(1)} s. Not right? Check the height, or replace a ${mode === 'video' ? 'video' : 'photo'}, then regenerate.`);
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
    if (b.dataset.ex === 'glb') { const was = $('parts').classList.contains('on'); if (was) { $('parts').classList.remove('on'); applyMaterials(); } await exportGLB(model, name); if (was) { $('parts').classList.add('on'); applyMaterials(); } }
    if (b.dataset.ex === 'obj') await exportOBJ(result, name);
    if (b.dataset.ex === 'fbx') await exportFBX(result, name);
    status('Saved.');
  } catch (err) { console.error(err); status('Export failed: ' + err.message, true); }
});

// Dev/test hook: load photo blobs and generate.
window.AV = {
  load: (view, blob) => setPhoto(view, blob),
  loadVideo: (blob) => setVideo(blob), mode: (m) => document.querySelector(`[data-mode=${m}]`).click(), get vid() { return vid; },
  generate, get result() { return result; }, get model() { return model; },
  agree: () => { $('consent').checked = true; refresh(); },
  edit: (view, e) => { edits[view] = { ...edits[view], ...e }; resegment(view); },
  openEditor, get segs() { return segs; }, zoomAt, get ed() { return ed; },
  look: (deg, y, d) => { const a = (deg * Math.PI) / 180; cam.position.set(Math.sin(a) * d, y, Math.cos(a) * d); orbit.target.set(0, y, 0); orbit.update(); },
  turn: (deg) => { const H = +$('height').value / 100, d = H * 2.4, a = (deg * Math.PI) / 180; cam.position.set(Math.sin(a) * d, H * 0.6, Math.cos(a) * d); orbit.target.set(0, H * 0.52, 0); },
};
refresh();
