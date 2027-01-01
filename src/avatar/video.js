// Video input for person-from-photos: a person turning slowly on the spot in front of
// a camera that doesn't move. Everything happens on this computer.
//
//  - frames: evenly spread over the clip; at each spot the sharpest of three nearby
//    frames is kept (less motion blur);
//  - cut-outs from motion: the room stays put while the person turns. Each pixel's
//    usual colour over the clip is the empty room wherever the person isn't always
//    standing; where a frame differs from it, that's the person. The area the person
//    ever covers is found the same way, and everything outside it is background for
//    certain. Colour models then settle the edges (cut-outs no longer depend on the
//    person's colours standing out from the room's);
//  - the room: because the camera is still, a pixel that looks the same as it does in
//    most frames, where most frames' cut-outs call it background, is background for
//    certain. That removes furniture and sheets next to the body that colour alone
//    can't separate.

const tick = () => new Promise((r) => setTimeout(r, 0));
const once = (el, ev) => new Promise((res, rej) => {
  const ok = () => { el.removeEventListener('error', bad); res(); };
  const bad = () => { el.removeEventListener(ev, ok); rej(new Error('video error')); };
  el.addEventListener(ev, ok, { once: true }); el.addEventListener('error', bad, { once: true });
});

// Variance of a Laplacian on a small greyscale copy: higher is sharper.
function sharpness(g, cv) {
  const h = 200, w = Math.max(8, Math.round((cv.width * h) / cv.height));
  const s = new OffscreenCanvas(w, h), sg = s.getContext('2d', { willReadFrequently: true });
  sg.drawImage(cv, 0, 0, w, h);
  const d = sg.getImageData(0, 0, w, h).data, L = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) L[p] = d[p * 4] * 0.3 + d[p * 4 + 1] * 0.59 + d[p * 4 + 2] * 0.11;
  let s1 = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, v = 4 * L[p] - L[p - 1] - L[p + 1] - L[p - w] - L[p + w];
    s1 += v; s2 += v * v; n++;
  }
  return s2 / n - (s1 / n) ** 2;
}

export async function extractFrames(blob, { count = 36, maxH = 1280, progress = () => {} } = {}) {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true; video.playsInline = true; video.preload = 'auto'; video.src = url;
  try {
    try { await once(video, 'loadedmetadata'); } catch {
      throw new Error("This video can't be read here. Try saving it as MP4 (H.264), for example with the camera's \"Most compatible\" setting.");
    }
    let dur = video.duration;
    if (!Number.isFinite(dur)) { // some recordings don't store their length: seek to the end to learn it
      video.currentTime = 1e7; await once(video, 'seeked'); dur = video.duration;
      if (!Number.isFinite(dur)) dur = video.currentTime;
    }
    if (!(dur > 1)) throw new Error('The video is too short: record a slow, full turn of about 20–30 seconds.');
    // black borders (a portrait clip saved in a landscape frame, or letterboxing) are
    // trimmed: find the rows and columns that stay black in several frames
    const VW0 = video.videoWidth, VH0 = video.videoHeight, pw = 320, ph = Math.max(8, Math.round((VH0 * pw) / VW0));
    const probe = new OffscreenCanvas(pw, ph), pg = probe.getContext('2d', { willReadFrequently: true });
    const colMax = new Float32Array(pw), rowMax = new Float32Array(ph);
    for (const f of [0.15, 0.4, 0.65, 0.9]) {
      video.currentTime = dur * f; await once(video, 'seeked'); pg.drawImage(video, 0, 0, pw, ph);
      const d = pg.getImageData(0, 0, pw, ph).data;
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) { const p = (y * pw + x) * 4, l = Math.max(d[p], d[p + 1], d[p + 2]); if (l > colMax[x]) colMax[x] = l; if (l > rowMax[y]) rowMax[y] = l; }
    }
    let cx0 = 0, cx1 = pw - 1, cy0 = 0, cy1 = ph - 1;
    while (cx0 < cx1 && colMax[cx0] < 24) cx0++; while (cx1 > cx0 && colMax[cx1] < 24) cx1--;
    while (cy0 < cy1 && rowMax[cy0] < 24) cy0++; while (cy1 > cy0 && rowMax[cy1] < 24) cy1--;
    const sx = Math.floor(((cx0 + 1) * VW0) / pw), sy = Math.floor(((cy0 + (cy0 ? 1 : 0)) * VH0) / ph);
    const sw = Math.ceil(((cx1 - (cx1 < pw - 1 ? 1 : 0)) * VW0) / pw) - sx + (cx1 === pw - 1 ? VW0 / pw : 0), sh = Math.ceil(((cy1 + 1 - (cy1 < ph - 1 ? 1 : 0)) * VH0) / ph) - sy;
    const src = cx0 === 0 && cx1 === pw - 1 && cy0 === 0 && cy1 === ph - 1 ? [0, 0, VW0, VH0] : [cx0 ? sx : 0, sy, Math.min(VW0, sw), Math.min(VH0 - sy, sh)];
    const k = Math.min(1, maxH / src[3]), W = Math.round(src[2] * k), H = Math.round(src[3] * k);
    const cv = new OffscreenCanvas(W, H), g = cv.getContext('2d');
    const seek = async (t) => { video.currentTime = Math.min(dur - 0.05, Math.max(0, t)); await once(video, 'seeked'); g.drawImage(video, src[0], src[1], src[2], src[3], 0, 0, W, H); };
    const frames = [], gap = dur / count;
    for (let i = 0; i < count; i++) {
      let best = null;
      for (const o of [-0.25, 0, 0.25]) {
        const t = (i + 0.5 + o) * gap;
        await seek(t);
        const s = sharpness(g, cv);
        if (!best || s > best.sharp) { best = { t, sharp: s, bitmap: await createImageBitmap(cv) }; }
      }
      frames.push(best);
      progress(`Reading the video… ${i + 1} of ${count} frames`);
    }
    return frames;
  } finally {
    URL.revokeObjectURL(url);
    video.removeAttribute('src'); video.load();
  }
}

// Certain-background masks from the still camera. segs: first cut-outs of the frames.
// Returns (frameIndex, w, h) => Uint8Array (1 = background for certain) at any working
// size; the median image and person frequency are computed once per size.
export function stillBackground(frames, segs) {
  const cache = new Map();
  const build = (w, h) => {
    const N = w * h, F = frames.length, c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    const pix = frames.map((f) => { g.drawImage(f.bitmap, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; });
    const med = new Uint8Array(N * 3), col = new Uint8Array(F), freq = new Float32Array(N);
    for (let p = 0; p < N; p++) for (let ch = 0; ch < 3; ch++) {
      for (let f = 0; f < F; f++) col[f] = pix[f][p * 4 + ch];
      col.sort(); med[p * 3 + ch] = col[F >> 1];
    }
    for (const S of segs) {
      if (!S) continue;
      for (let y = 0; y < h; y++) {
        const sy = Math.min(S.h - 1, Math.floor(((y + 0.5) * S.h) / h));
        for (let x = 0; x < w; x++) if (S.mask[sy * S.w + Math.min(S.w - 1, Math.floor(((x + 0.5) * S.w) / w))]) freq[y * w + x]++;
      }
    }
    for (let p = 0; p < N; p++) freq[p] /= segs.length;
    return { pix, med, freq };
  };
  return (i, w, h) => {
    const key = w + 'x' + h;
    if (!cache.has(key)) cache.set(key, build(w, h));
    const { pix, med, freq } = cache.get(key), d = pix[i], out = new Uint8Array(w * h);
    for (let p = 0; p < out.length; p++) {
      if (freq[p] > 0.35) continue;
      const diff = Math.abs(d[p * 4] - med[p * 3]) + Math.abs(d[p * 4 + 1] - med[p * 3 + 1]) + Math.abs(d[p * 4 + 2] - med[p * 3 + 2]);
      if (diff < 30) out[p] = 1;
    }
    return out;
  };
}

import { morph, fillEnclosed, distanceField } from './segment.js';

// The connected region most like a standing person: tall, reaching low in the frame.
// (The largest moving region can be a flickering light instead.)
function personBlob(m, w, h) {
  const lab = new Int32Array(m.length), stack = [];
  let best = 0, bestScore = -1, id = 0;
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || lab[s]) continue;
    id++; let n = 0, y0 = h, y1 = 0; lab[s] = id; stack.push(s);
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w; n++; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < m.length && m[q] && !lab[q]) { lab[q] = id; stack.push(q); }
    }
    const score = (y1 - y0 + 1) * (0.5 + y1 / h) * Math.sqrt(n);
    if (score > bestScore) { bestScore = score; best = id; }
  }
  const out = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) out[p] = lab[p] === best ? 1 : 0;
  return out;
}

// Per-size working data for the motion cut-outs: each frame's pixels, the median
// image, per-frame exposure gains (phones adjust exposure while filming), and where
// the person ever is.
export function motionModel(frames) {
  const cache = new Map();
  const build = (w, h) => {
    const N = w * h, F = frames.length, c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    const pix = frames.map((f) => { g.drawImage(f.bitmap, 0, 0, w, h); return g.getImageData(0, 0, w, h).data; });
    const med = new Uint8Array(N * 3), col = new Uint8Array(F);
    for (let p = 0; p < N; p++) for (let ch = 0; ch < 3; ch++) {
      for (let f = 0; f < F; f++) col[f] = pix[f][p * 4 + ch];
      col.sort(); med[p * 3 + ch] = col[F >> 1];
    }
    // exposure: per frame and channel, the median ratio to the median image over a sample of pixels
    const gain = frames.map((_, f) => [0, 1, 2].map((ch) => {
      const r = [];
      for (let p = 0; p < N; p += 53) { const a = pix[f][p * 4 + ch]; if (a > 12) r.push(med[p * 3 + ch] / a); }
      r.sort((x, y) => x - y);
      return Math.min(1.4, Math.max(0.7, r[r.length >> 1] || 1));
    }));
    // Blown-out areas (windows, ceiling lights) change with the phone's exposure, not
    // because anything moved: a change there has to be much larger to count.
    const bright = new Uint8Array(N);
    for (let p = 0; p < N; p++) bright[p] = med[p * 3] + med[p * 3 + 1] + med[p * 3 + 2] > 660 ? 1 : 0;
    // Difference from the room, in two parts: tint (the share of red, green and blue,
    // which exposure changes don't alter; skin against a white or grey wall differs
    // strongly) and brightness beyond what exposure could explain.
    const mS = new Float32Array(N);
    for (let p = 0; p < N; p++) mS[p] = med[p * 3] + med[p * 3 + 1] + med[p * 3 + 2];
    const raw = (f, p) => {
      const P = pix[f], r = P[p * 4] * gain[f][0], g2 = P[p * 4 + 1] * gain[f][1], b = P[p * 4 + 2] * gain[f][2], s = r + g2 + b + 1, ms = mS[p] + 1;
      const tint = Math.abs(r / s - med[p * 3] / ms) + Math.abs(g2 / s - med[p * 3 + 1] / ms) + Math.abs(b / s - med[p * 3 + 2] / ms);
      const lum = Math.abs(Math.log((s + 20) / (ms + 20)));
      return 320 * tint * Math.min(1, Math.min(s, ms) / 150) + 150 * Math.max(0, lum - 0.3);
    };
    const diff = (f, p) => (bright[p] ? Math.max(0, raw(f, p) - 110) : raw(f, p));
    const often = new Float32Array(N);
    for (let f = 0; f < F; f++) for (let p = 0; p < N; p++) if (diff(f, p) > 45) often[p]++;
    let env = new Uint8Array(N);
    for (let p = 0; p < N; p++) env[p] = often[p] / F > 0.06 ? 1 : 0;
    env = morph(morph(env, w, h, 1), w, h, 0); // close small gaps
    env = personBlob(env, w, h);
    const ever = fillEnclosed(env, w, h); // plus the part that is always covered (torso)
    let area = 0; for (let p = 0; p < N; p++) area += ever[p];
    const near = morph(morph(morph(morph(morph(morph(ever, w, h, 1), w, h, 1), w, h, 1), w, h, 1), w, h, 1), w, h, 1);
    // outer band of the area the person covers: covered less than half the time, so
    // the usual colour there is the room. Deeper in, the usual colour may be the person.
    const fin = distanceField(ever, w, h), outer = new Uint8Array(N);
    for (let y = 0; y < h; y++) {
      let mx = 0; for (let x = 0; x < w; x++) mx = Math.max(mx, -fin[y * w + x]);
      for (let x = 0; x < w; x++) { const p = y * w + x; outer[p] = ever[p] && -fin[p] < 0.4 * mx ? 1 : 0; }
    }
    return { diff, env, ever, near, outer, area: area / N };
  };
  const get = (w, h) => { const key = w + 'x' + h; if (!cache.has(key)) cache.set(key, build(w, h)); return cache.get(key); };
  return {
    // share of the image the person ever covers (0 means no motion was found)
    coverage: (w, h) => get(w, h).area,
    // pixels of frame i that look like the room right now (outside the always-covered
    // core, where the usual colour may be the person's)
    roomLike: (i, w, h) => {
      const { diff, ever, outer } = get(w, h), out = new Uint8Array(w * h);
      for (let p = 0; p < out.length; p++) out[p] = !ever[p] || (outer[p] && diff(i, p) < 16) ? 1 : 0;
      return out;
    },
    // trimap for frame i
    trimap: (i, w, h) => {
      const { diff, env, ever, near, outer } = get(w, h), T = new Uint8Array(w * h);
      for (let p = 0; p < T.length; p++) {
        if (!near[p]) { T[p] = 0; continue; }
        const dd = diff(i, p);
        // outer band: unlike the room means person, like it means room. Always covered and
        // matching means person. The rest of the covered area is decided by colour.
        T[p] = !ever[p] ? (dd < 30 ? 0 : 2) : outer[p] ? (dd > 90 ? 1 : dd < 20 ? 0 : 2) : !env[p] && dd < 45 ? 1 : 2;
      }
      return T;
    },
  };
}

// How believable a set of cut-outs is: a real person keeps the same height and stands
// in the same place while turning, so the spread of the outline's top and bottom
// across frames is small, and the outline doesn't run off the top of the picture.
export function steadiness(segs) {
  const tops = [], bots = [];
  let offTop = 0;
  for (const s of segs) {
    if (!s) continue;
    let y0 = s.h, y1 = -1;
    for (let y = 0; y < s.h; y++) { const row = s.mask.subarray(y * s.w, (y + 1) * s.w); if (row.indexOf(1) >= 0) { if (y0 === s.h) y0 = y; y1 = y; } }
    if (y1 < 0) { tops.push(1); bots.push(0); continue; }
    tops.push(y0 / s.h); bots.push(y1 / s.h); if (y0 <= 1) offTop++;
  }
  if (tops.length < 3) return Infinity;
  const mad = (a) => { const m = [...a].sort((x, y) => x - y)[a.length >> 1]; return a.reduce((t, x) => t + Math.abs(x - m), 0) / a.length; };
  return mad(tops) + mad(bots) + offTop / tops.length;
}

export { tick };
