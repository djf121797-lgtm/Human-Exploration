// The body template: the BodyParts3D skin (the same scan the game uses), with its
// joint positions, prepared for fitting to a person.
//
// The template's own external genitals are pressed flat onto a smooth surface first,
// so the fitted model's shape there comes only from the person's outlines and its
// colour only from their photos; nothing the photos don't show is added.

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const monsZ = (x, y) => 0.004 + 0.07 * smooth(0.77, 0.875, y) - 10 * x * x;

let loading = null;
export function loadTemplate() {
  return (loading ||= (async () => {
    const body = await fetch('models/body.json').then((r) => r.json());
    const buf = await fetch('models/skin.bin').then((r) => r.arrayBuffer());
    const g = body.layers.skin[0];
    const q = new Int16Array(buf, g.off, g.vc * 3), pos = new Float32Array(g.vc * 3);
    for (let i = 0; i < pos.length; i++) pos[i] = q[i] / 10000;
    const idx = new Uint32Array(buf.slice(g.ioff, g.ioff + g.ic * 4));
    for (let i = 0; i < pos.length; i += 3) { // flatten the genital region onto a smooth surface
      const x = pos[i], y = pos[i + 1], z = pos[i + 2], ax = Math.abs(x);
      const gw = (1 - smooth(0.022, 0.042, ax)) * smooth(0.70, 0.735, y) * (1 - smooth(0.865, 0.885, y));
      if (gw > 0 && z > 0) { const zs = monsZ(x, y); if (z > zs) pos[i + 2] = zs + (z - zs) * (1 - gw); }
    }
    const J = Object.fromEntries(body.anchors.map((a) => [a.name, a.real]));
    const joints = {};
    for (const s of ['left', 'right']) for (const j of ['shoulder', 'elbow', 'wrist', 'hand', 'hip', 'knee', 'ankle', 'foot']) joints[`${s} ${j}`] = J[`${s} ${j}`];
    return { pos, idx, joints };
  })());
}
