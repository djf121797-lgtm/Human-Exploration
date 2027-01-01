// Video input for person-from-photos: a person turning slowly on the spot in front of
// a camera that doesn't move. Everything happens on this computer.
//
//  - frames: evenly spread over the clip; at each spot the sharpest of three nearby
//    frames is kept (less motion blur);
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
    const k = Math.min(1, maxH / video.videoHeight), W = Math.round(video.videoWidth * k), H = Math.round(video.videoHeight * k);
    const cv = new OffscreenCanvas(W, H), g = cv.getContext('2d');
    const seek = async (t) => { video.currentTime = Math.min(dur - 0.05, Math.max(0, t)); await once(video, 'seeked'); g.drawImage(video, 0, 0, W, H); };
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

export { tick };
