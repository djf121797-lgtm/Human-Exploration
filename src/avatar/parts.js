// The body split into objects and their parts, as labels on the template's vertices.
//
// Objects: head, torso, the two arms, the two legs and the genitals. Each has parts
// (a leg: thigh, knee, shin, ankle, foot; the head: skull, face, nose, ears, neck...).
// The labels drive three things: which pixels of a frame may paint which part (a hand
// must not paint a thigh), how unseen skin is filled in (only from the same object),
// and the separate named objects the model is shown and exported as.

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export const OBJECTS = ['Head', 'Torso', 'Left arm', 'Right arm', 'Left leg', 'Right leg', 'Genitals'];
const def = (name, object) => ({ name, object: OBJECTS.indexOf(object) });
export const PARTS = [
  def('Skull', 'Head'), def('Face', 'Head'), def('Nose', 'Head'), def('Left ear', 'Head'), def('Right ear', 'Head'), def('Neck', 'Head'),
  def('Chest', 'Torso'), def('Abdomen', 'Torso'), def('Pelvis', 'Torso'), def('Upper back', 'Torso'), def('Lower back', 'Torso'),
  def('Left buttock', 'Torso'), def('Right buttock', 'Torso'), def('Left shoulder', 'Torso'), def('Right shoulder', 'Torso'),
  ...['Left', 'Right'].flatMap((s) => ['upper arm', 'elbow', 'forearm', 'wrist', 'hand'].map((p) => def(`${s} ${p}`, `${s} arm`))),
  ...['Left', 'Right'].flatMap((s) => ['thigh', 'knee', 'shin', 'ankle', 'foot'].map((p) => def(`${s} ${p}`, `${s} leg`))),
  def('Testicles', 'Genitals'), def('Penis shaft', 'Genitals'), def('Penis head', 'Genitals'),
];
const P = Object.fromEntries(PARTS.map((p, i) => [p.name, i]));

const d3 = (pos, i, j) => Math.hypot(pos[i * 3] - j[0], pos[i * 3 + 1] - j[1], pos[i * 3 + 2] - j[2]);
// distance from a point to a segment, and where along it (0..1)
function seg(pos, i, a, b) {
  const v = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [pos[i * 3] - a[0], pos[i * 3 + 1] - a[1], pos[i * 3 + 2] - a[2]];
  const t = Math.max(0, Math.min(1, (v[0] * w[0] + v[1] * w[1] + v[2] * w[2]) / (v[0] ** 2 + v[1] ** 2 + v[2] ** 2 || 1)));
  return [Math.hypot(w[0] - v[0] * t, w[1] - v[1] * t, w[2] - v[2] * t), t];
}

// pos: the template in its rest pose (metres, +y up from the feet, +z front, +x the
// person's left). armW/legW(i, side): skin weight of the arm / leg. headW: head weight.
// gen: the genital vertices and their original (unflattened) depth.
export function labelParts(pos, J, H, { armW, legW, headW, genZone, origZ }) {
  const n = pos.length / 3, label = new Uint8Array(n);
  // the head's axis and the nose tip
  let cx = 0, cz = 0, nc = 0;
  for (let i = 0; i < n; i++) if (pos[i * 3 + 1] > 0.9 * H) { cx += pos[i * 3]; cz += pos[i * 3 + 2]; nc++; }
  cx /= nc || 1; cz /= nc || 1;
  let tip = -1;
  for (let i = 0; i < n; i++) {
    const y = pos[i * 3 + 1];
    if (headW[i] < 0.5 || y < 0.885 * H || y > 0.93 * H || Math.abs(pos[i * 3] - cx) > 0.02) continue;
    if (tip < 0 || pos[i * 3 + 2] > pos[tip * 3 + 2]) tip = i;
  }
  const earY = tip >= 0 ? pos[tip * 3 + 1] + 0.01 : 0.91 * H;
  // genitals: the lowest point of the penis (its head), from the original shape
  // and how far forward they reach: the shaft hangs in front, the scrotum behind it
  let gLow = Infinity, zMin = Infinity, zMax = -Infinity;
  for (let i = 0; i < n; i++) if (genZone[i] > 0.5 && origZ[i] > 0.02) { zMin = Math.min(zMin, origZ[i]); zMax = Math.max(zMax, origZ[i]); }
  const zMid = (zMin + zMax) / 2;
  for (let i = 0; i < n; i++) if (genZone[i] > 0.5 && Math.abs(pos[i * 3]) < 0.012 && origZ[i] > zMid) gLow = Math.min(gLow, pos[i * 3 + 1]);
  const hipY = (J['left hip'][1] + J['right hip'][1]) / 2, shY = (J['left shoulder'][1] + J['right shoulder'][1]) / 2;
  const ribs = hipY + 0.55 * (shY - hipY), neckY = shY + 0.35 * (0.86 * H - shY);

  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const side = x >= 0 ? 'left' : 'right', S = x >= 0 ? 'Left' : 'Right';
    if (genZone[i] > 0.5 && origZ[i] > 0.02) { // genitals
      const testes = Math.abs(x) > 0.013 || origZ[i] < zMid;
      label[i] = !testes && y < gLow + 0.025 ? P['Penis head'] : testes ? P.Testicles : P['Penis shaft'];
      continue;
    }
    if (armW(i, side) > 0.5) { // arm
      const js = J[side + ' shoulder'], je = J[side + ' elbow'], jw = J[side + ' wrist'], jh = J[side + ' hand'];
      if (d3(pos, i, je) < 0.05) label[i] = P[`${S} elbow`];
      else if (d3(pos, i, jw) < 0.04) label[i] = P[`${S} wrist`];
      else {
        const [du] = seg(pos, i, js, je), [df] = seg(pos, i, je, jw), [dh, th] = seg(pos, i, jw, jh);
        label[i] = dh < Math.min(du, df) || th > 0.3 ? P[`${S} hand`] : du < df ? P[`${S} upper arm`] : P[`${S} forearm`];
      }
      continue;
    }
    if (legW(i, side) > 0.5) { // leg
      const jk = J[side + ' knee'], ja = J[side + ' ankle'];
      label[i] = Math.abs(y - jk[1]) < 0.05 ? P[`${S} knee`] : y > jk[1] ? P[`${S} thigh`]
        : Math.abs(y - ja[1]) < 0.035 ? P[`${S} ankle`] : y > ja[1] ? P[`${S} shin`] : P[`${S} foot`];
      continue;
    }
    if (headW[i] > 0.5 || y > neckY) { // head and neck
      const r = Math.hypot(x - cx, z - cz);
      if ((y < 0.865 * H && headW[i] <= 0.5) || y < earY - 0.085) label[i] = P.Neck; // (below the chin too)
      else if (tip >= 0 && d3(pos, i, [pos[tip * 3], pos[tip * 3 + 1], pos[tip * 3 + 2]]) < 0.028 && z > pos[tip * 3 + 2] - 0.03) label[i] = P.Nose;
      else if (Math.abs(x - cx) > 0.06 && Math.abs(y - earY) < 0.035 && Math.abs(z - cz) < 0.035 && r > 0.065) label[i] = x > cx ? P['Left ear'] : P['Right ear'];
      else label[i] = z > cz + 0.01 && y < 0.95 * H ? P.Face : P.Skull;
      continue;
    }
    // torso
    const front = z > 0.0;
    const sh = J[side + ' shoulder'];
    if (d3(pos, i, sh) < 0.09 && y > ribs) label[i] = P[`${S} shoulder`];
    else if (y < hipY + 0.09) label[i] = front ? P.Pelvis : P[`${S} buttock`];
    else if (y < ribs) label[i] = front ? P.Abdomen : P['Lower back'];
    else label[i] = front ? P.Chest : P['Upper back'];
  }
  return label;
}

// Vertex colours for the parts view: objects get a hue, their parts shades of it.
export function partColour(p) {
  const o = PARTS[p].object, same = PARTS.filter((q) => q.object === o), k = same.indexOf(PARTS[p]);
  // neighbouring parts alternate light and dark and step around the object's hue
  const hue = [0.08, 0.58, 0.33, 0.45, 0.75, 0.9, 0.0][o] + (k - (same.length - 1) / 2) * 0.045;
  return hsl(((hue % 1) + 1) % 1, 0.6, k % 2 ? 0.62 : 0.4);
}
function hsl(h, s, l) {
  const f = (n) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
  return [f(0), f(8), f(4)];
}
export { smooth };
