// Signal clean-up: gap filling for low-confidence samples and the One Euro filter.
// Offline we know the whole clip, so the filter runs forward and backward and averages
// the passes. That keeps One Euro's adaptive behaviour (calm when still, responsive when
// fast) but removes its phase lag.

export interface OneEuroParams {
  minCutoff: number; // Hz
  beta: number;
  dCutoff: number; // Hz
}

function alpha(cutoff: number, dt: number) {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

export function oneEuro(x: ArrayLike<number>, dt: number, p: OneEuroParams): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  if (!n) return out;
  let xPrev = x[0];
  let dxPrev = 0;
  out[0] = x[0];
  const ad = alpha(p.dCutoff, dt);
  for (let i = 1; i < n; i++) {
    const dx = (x[i] - xPrev) / dt;
    const dxHat = dxPrev + ad * (dx - dxPrev);
    const cutoff = p.minCutoff + p.beta * Math.abs(dxHat);
    const a = alpha(cutoff, dt);
    const xHat = xPrev + a * (x[i] - xPrev);
    out[i] = xHat;
    xPrev = xHat;
    dxPrev = dxHat;
  }
  return out;
}

/** Zero-phase One Euro: average of a forward and a backward pass. */
export function oneEuroZeroPhase(x: ArrayLike<number>, dt: number, p: OneEuroParams): Float64Array {
  const n = x.length;
  const fwd = oneEuro(x, dt, p);
  const rev = new Float64Array(n);
  for (let i = 0; i < n; i++) rev[i] = x[n - 1 - i];
  const bwd = oneEuro(rev, dt, p);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = 0.5 * (fwd[i] + bwd[n - 1 - i]);
  return out;
}

/**
 * Filter interleaved vectors (stride = dims per item, items per frame) in place.
 * data layout: frame-major, data[(f*items + item)*dims + d].
 */
export function filterInterleaved(data: Float64Array | number[], frames: number, items: number, dims: number, dt: number, p: OneEuroParams) {
  const series = new Float64Array(frames);
  for (let it = 0; it < items; it++) {
    for (let d = 0; d < dims; d++) {
      for (let f = 0; f < frames; f++) series[f] = data[(f * items + it) * dims + d];
      const y = oneEuroZeroPhase(series, dt, p);
      for (let f = 0; f < frames; f++) data[(f * items + it) * dims + d] = y[f];
    }
  }
}

/**
 * Fill low-confidence samples of one item across frames.
 * Short gaps (<= maxGap frames) between good samples are interpolated linearly,
 * leading/trailing gaps hold the nearest good value. Longer interior gaps keep the raw
 * model guess. Returns per-frame flags: 0 good, 1 interpolated, 2 low confidence (kept raw).
 */
export function fillGaps(
  data: Float64Array | number[],
  conf: ArrayLike<number>,
  frames: number,
  items: number,
  item: number,
  dims: number,
  thr: number,
  maxGap: number,
): Uint8Array {
  const flags = new Uint8Array(frames);
  const good = (f: number) => conf[f * items + item] >= thr;
  const at = (f: number, d: number) => (f * items + item) * dims + d;
  let f = 0;
  let lastGood = -1;
  while (f < frames) {
    if (good(f)) {
      lastGood = f;
      f++;
      continue;
    }
    let e = f;
    while (e < frames && !good(e)) e++;
    // gap [f, e)
    const len = e - f;
    const hasL = lastGood >= 0;
    const hasR = e < frames;
    if (hasL && hasR && len <= maxGap) {
      for (let g = f; g < e; g++) {
        const t = (g - lastGood) / (e - lastGood);
        for (let d = 0; d < dims; d++) data[at(g, d)] = data[at(lastGood, d)] * (1 - t) + data[at(e, d)] * t;
        flags[g] = 1;
      }
    } else if (!hasL && hasR && len <= maxGap * 2) {
      for (let g = f; g < e; g++) {
        for (let d = 0; d < dims; d++) data[at(g, d)] = data[at(e, d)];
        flags[g] = 1;
      }
    } else if (hasL && !hasR && len <= maxGap * 2) {
      for (let g = f; g < e; g++) {
        for (let d = 0; d < dims; d++) data[at(g, d)] = data[at(lastGood, d)];
        flags[g] = 1;
      }
    } else {
      for (let g = f; g < e; g++) flags[g] = 2;
    }
    f = e;
  }
  return flags;
}

/** Simple centred moving average (window in samples, odd). */
export function movingAverage(x: ArrayLike<number>, win: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  const h = Math.max(0, Math.floor(win / 2));
  for (let i = 0; i < n; i++) {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) {
      s += x[j];
      c++;
    }
    out[i] = s / c;
  }
  return out;
}
