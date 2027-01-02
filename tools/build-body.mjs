// Builds the game's body layers from the BodyParts3D dataset.
//
//   node tools/build-body.mjs <folder with BodyParts3D OBJ files> <isa_element_parts.txt>
//
// BodyParts3D, © The Database Center for Life Science, licensed under
// CC Attribution 4.0 International (https://creativecommons.org/licenses/by/4.0/).
// Source: https://dbarchive.biosciencedbc.jp/en/bodyparts3d/download.html
//
// Output: src/models/body.json (manifest + anchor points) and one .bin per layer.
// Each group in a .bin is Int16 positions (game metres × 10000) then Uint32 indices.
import fs from 'fs';
import path from 'path';
import { MeshoptSimplifier } from 'meshoptimizer';

const [objDir, elementFile] = process.argv.slice(2);
if (!objDir || !elementFile) { console.error('usage: node tools/build-body.mjs <objDir> <isa_element_parts.txt>'); process.exit(1); }
const outDir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', 'src', 'models');
fs.mkdirSync(outDir, { recursive: true });
await MeshoptSimplifier.ready;

// BodyParts3D: millimetres, +x = body's left, -y = anterior, +z = up, soles at z ≈ -78.
// Game frame: metres, +x = left, +y = up (soles at 0), +z = anterior.
const toGame = (x, y, z) => [x / 1000, (z + 78) / 1000, -(y + 100) / 1000];

// ---------------------------------------------------------------- parts
const files = Object.fromEntries(fs.readdirSync(objDir).filter((f) => f.endsWith('.obj')).map((f) => [f.slice(0, -4), path.join(objDir, f)]));
const names = {};
for (const [id, f] of Object.entries(files)) names[id] = (fs.readFileSync(f, 'utf8').match(/# English name : (.*)/) || [])[1]?.trim() || id;
const concept = {}; // concept name -> Set of file ids
for (const line of fs.readFileSync(elementFile, 'utf8').trim().split(/\r?\n/).slice(1)) {
  const [, n, f] = line.split('\t');
  (concept[n] ??= new Set()).add(f);
}
const byConcept = (...cs) => cs.flatMap((c) => [...(concept[c] || [])]).filter((id) => files[id]);
const byName = (re) => Object.keys(files).filter((id) => re.test(names[id]));

function readObj(id) {
  const pos = [], idx = [];
  for (const line of fs.readFileSync(files[id], 'utf8').split('\n')) {
    if (line.startsWith('v ')) { const [x, y, z] = line.slice(2).trim().split(/\s+/).map(Number); pos.push(...toGame(x, y, z)); }
    else if (line.startsWith('f ')) {
      const v = line.slice(2).trim().split(/\s+/).map((t) => parseInt(t, 10) - 1);
      for (let k = 1; k + 1 < v.length; k++) idx.push(v[0], v[k], v[k + 1]);
    }
  }
  return { pos: new Float32Array(pos), idx: new Uint32Array(idx) };
}

// Simplify one part to a fraction of its triangles, then drop unused vertices.
function simplify({ pos, idx }, ratio) {
  let out = idx;
  if (ratio < 1 && idx.length > 300) {
    const target = Math.max(120, Math.floor((idx.length * ratio) / 3) * 3);
    [out] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.02, ['Prune']);
  }
  const remap = new Int32Array(pos.length / 3).fill(-1), p = [], q = new Uint32Array(out.length);
  for (let i = 0; i < out.length; i++) {
    const v = out[i];
    if (remap[v] < 0) { remap[v] = p.length / 3; p.push(pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]); }
    q[i] = remap[v];
  }
  return { pos: new Float32Array(p), idx: q };
}

function merge(parts) {
  const vc = parts.reduce((a, m) => a + m.pos.length, 0), ic = parts.reduce((a, m) => a + m.idx.length, 0);
  const pos = new Float32Array(vc), idx = new Uint32Array(ic);
  let vo = 0, io = 0;
  for (const m of parts) { pos.set(m.pos, vo); for (let i = 0; i < m.idx.length; i++) idx[io + i] = m.idx[i] + vo / 3; vo += m.pos.length; io += m.idx.length; }
  return { pos, idx };
}

// ---------------------------------------------------------------- layers
const organGroups = [ // [name, colour, parts]
  ['Brain', 0xffc3d0, byName(/gyrus|white matter of|insular part|cerebellum|hemisphere of cerebellum|vermis|pons|medulla oblongata|midbrain|thalamus|lobe of cerebr|corpus callosum/i), null, 0.25],
  ['Heart', 0xff4d5e, byName(/wall of (left|right) atrium|cavity of (left|right) ventricle|papillary muscle|(mitral|tricuspid|aortic|pulmonary) valve|interventricular septum|myocardium/i)],
  ['Eyes', 0xffffff, byName(/eyeball|lens of|cornea|vitreous|retina|sclera|iris of/i), null, 0.15],
  ['Tongue', 0xff8ca0, byConcept('tongue')],
  ['Trachea and bronchi', 0xbfe6ff, byName(/^trachea$|bronchial tree|principal bronchus|main bronchus/i), null, 0.4],
  ['Esophagus', 0xf09a70, byName(/^esophagus$/i)],
  ['Stomach', 0xf09a70, byConcept('stomach')],
  ['Small intestine', 0xf0b088, byName(/^duodenum$|jejunum|part of ileum|^ileum$/i)],
  ['Large intestine', 0xd98a60, byName(/colon$|^cecum$|vermiform appendix|^rectum$|anal canal/i)],
  ['Liver', 0xe0704f, byName(/lobe of liver$/i)],
  ['Gallbladder', 0x7fd05a, byName(/^gallbladder$/i)],
  ['Spleen', 0xc04a7a, byConcept('spleen')],
  ['Pancreas', 0xf0c080, byConcept('pancreas')],
  ['Kidneys', 0xd0604a, byConcept('kidney')],
  ['Urinary bladder', 0xf0d060, byConcept('urinary bladder')],
  ['Diaphragm', 0xd07070, byConcept('diaphragm'), null, 0.2],
  ['Male genitals', 0xd98cff, byName(/prostate|testis|epididymis|seminal vesicle|corpus cavernosum|corpus spongiosum|glans penis|ductus deferens/i), 'male'],
];
const layers = {
  skin: [['Skin', 0xf2c4a6, ['FJ2810'], 0.7]],
  muscle: [['Muscles', 0xc0392b, byConcept('muscle organ').filter((id) => !/papillary|heart/i.test(names[id])), 0.12]],
  skeleton: [['Bones', 0xefe8d8, byConcept('bone organ'), 0.35], ['Cartilage', 0xb8d8e8, byConcept('cartilage organ'), 0.35], ['Teeth', 0xffffff, byConcept('tooth'), 0.35]],
  organs: organGroups.map(([n, c, ids, sex, ratio]) => [n, c, ids, ratio || 0.6, sex || undefined]),
};

const manifest = { credit: 'BodyParts3D, © The Database Center for Life Science, licensed under CC Attribution 4.0 International', layers: {}, anchors: [] };
for (const [layer, groups] of Object.entries(layers)) {
  const chunks = [];
  let off = 0;
  manifest.layers[layer] = [];
  for (const [name, color, ids, ratio, sex] of groups) {
    if (!ids.length) { console.warn('no parts for', name); continue; }
    const m = merge(ids.map((id) => simplify(readObj(id), ratio)));
    const q = new Int16Array(m.pos.length);
    for (let i = 0; i < m.pos.length; i++) q[i] = Math.round(m.pos[i] * 10000);
    const pb = Buffer.from(q.buffer), pad = (4 - (pb.length % 4)) % 4;
    const ib = Buffer.from(m.idx.buffer);
    manifest.layers[layer].push({ name, color, sex, parts: ids.length, off, vc: m.pos.length / 3, ic: m.idx.length, ioff: off + pb.length + pad });
    chunks.push(pb, Buffer.alloc(pad), ib);
    off += pb.length + pad + ib.length;
    console.log(layer.padEnd(9), name.padEnd(22), ids.length, 'parts', m.idx.length / 3, 'tris');
  }
  fs.writeFileSync(path.join(outDir, layer + '.bin'), Buffer.concat(chunks));
}

// ---------------------------------------------------------------- anchors
// Pairs of [position in the game's hand-authored layout, real position from the
// dataset]. The game warps its passage network through these so the tubes sit
// inside the real organs and limbs.
function centroid(ids) {
  let s = [0, 0, 0], n = 0;
  for (const id of ids) { const { pos } = readObj(id); for (let i = 0; i < pos.length; i += 3) { s[0] += pos[i]; s[1] += pos[i + 1]; s[2] += pos[i + 2]; n++; } }
  return s.map((v) => +(v / n).toFixed(4));
}
function extreme(id, axis, max) {
  const { pos } = readObj(id);
  let best = max ? -1e9 : 1e9, bi = 0;
  for (let i = axis; i < pos.length; i += 3) if (max ? pos[i] > best : pos[i] < best) { best = pos[i]; bi = i - axis; }
  // average the vertices within 2 cm of the extreme for a stable joint centre
  let s = [0, 0, 0], n = 0;
  for (let i = 0; i < pos.length; i += 3) if (Math.abs(pos[i + axis] - best) < 0.02) { s[0] += pos[i]; s[1] += pos[i + 1]; s[2] += pos[i + 2]; n++; }
  void bi;
  return s.map((v) => +(v / n).toFixed(4));
}
const one = (re) => { const ids = byName(re); if (!ids.length) throw new Error('no part for ' + re); return ids; };
const A = (ours, real, name) => manifest.anchors.push({ name, ours, real });
A([0, 1.668, 0], centroid(one(/white matter of (left|right) cerebral hemisphere/i)), 'brain');
A([0, 1.52, 0.06], centroid(byConcept('tongue')), 'tongue');
A([0, 1.38, 0.025], centroid(one(/^trachea$/i)), 'trachea');
A([0.015, 1.235, 0.055], centroid(one(/wall of (left|right) atrium|cavity of (left|right) ventricle/i)), 'heart');
A([0.012, 1.35, 0.02], centroid(one(/^arch of aorta$/i)), 'aortic arch');
A([0.008, 1.04, -0.05], centroid(one(/^abdominal aorta$/i)), 'abdominal aorta');
A([0.065, 1.08, 0.03], centroid(byConcept('stomach')), 'stomach');
A([0.115, 1.095, -0.045], centroid(byConcept('spleen')), 'spleen');
A([0.02, 1.04, -0.02], centroid(byConcept('pancreas')), 'pancreas');
A([-0.05, 1.062, 0.065], centroid(one(/^gallbladder$/i)), 'gallbladder');
A([-0.02, 1.03, 0.02], centroid(one(/^duodenum$/i)), 'duodenum');
A([0, 0.955, 0.048], centroid(one(/part of ileum|jejunum/i)), 'small intestine');
A([0, 1.04, 0.072], centroid(one(/^transverse colon$/i)), 'transverse colon');
A([-0.09, 0.99, 0.045], centroid(one(/^ascending colon$/i)), 'ascending colon');
A([0.1, 0.99, 0.03], centroid(one(/^descending colon$/i)), 'descending colon');
A([0, 0.885, -0.045], centroid(one(/^rectum$/i)), 'rectum');
A([0, 0.89, 0.05], centroid(byConcept('urinary bladder')), 'bladder');
for (const s of [1, -1]) {
  const L = s > 0 ? 'left' : 'right', re = (t) => new RegExp('^' + L + ' ' + t + '$', 'i');
  A([s * 0.068, s > 0 ? 1.03 : 1.015, -0.065], centroid(one(re('kidney'))), L + ' kidney');
  A([s * 0.032, 1.62, 0.072], centroid(one(new RegExp('anterior chamber of ' + L + ' eyeball', 'i'))), L + ' eye');
  const hum = one(re('humerus'))[0], rad = one(re('radius'))[0], fem = one(re('femur'))[0], tib = one(re('tibia'))[0];
  A([s * 0.18, 1.43, 0], extreme(hum, 1, true), L + ' shoulder');
  A([s * 0.245, 1.13, 0.005], extreme(hum, 1, false), L + ' elbow');
  A([s * 0.29, 0.87, 0.025], extreme(rad, 1, false), L + ' wrist');
  A([s * 0.302, 0.79, 0.032], centroid(one(new RegExp('^' + L + ' (first|second|third|fourth|fifth) metacarpal', 'i'))), L + ' hand');
  A([s * 0.09, 0.87, 0], extreme(fem, 1, true), L + ' hip');
  A([s * 0.095, 0.48, 0], extreme(fem, 1, false), L + ' knee');
  A([s * 0.09, 0.08, -0.01], extreme(tib, 1, false), L + ' ankle');
  A([s * 0.09, 0.05, 0.06], centroid(one(new RegExp('^' + L + ' (first|second|third|fourth|fifth) metatarsal', 'i'))), L + ' foot');
  A([s * 0.022, 0.79, 0.085], centroid(one(re('testis'))), L + ' testis');
}
A([0, 0.857, 0.038], centroid(one(/^prostate$/i)), 'prostate');

fs.writeFileSync(path.join(outDir, 'body.json'), JSON.stringify(manifest, null, 1));
for (const a of manifest.anchors) console.log('anchor', a.name.padEnd(18), a.ours.join(', ').padEnd(24), '->', a.real.join(', '));
