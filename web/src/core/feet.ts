// Floor and foot contacts: put the lower foot on the floor where the feet are planted,
// keep camera-based vertical motion for jumps, and lock planted feet with leg IK.
import { Quaternion, Vector3 } from 'three';
import { Animation, Pose, fk, makePose } from './animation';
import { Side, bi, sideName } from './skeleton';
import { twoBoneIK } from './ik';
import { movingAverage } from './filters';
import { percentile } from './math';

export interface FootResult {
  contact: Record<Side, Uint8Array>;
  locked: Record<Side, Uint8Array>;
  grounded: boolean;
}

interface FootPoints {
  heel: Vector3;
  ball: Vector3;
  ankle: Vector3;
}

function footPoints(P: Pose, s: Side, H: number): FootPoints {
  const foot = bi(sideName(s, 'Foot'));
  const toe = bi(sideName(s, 'ToeBase'));
  const heel = new Vector3(0, -0.04 * H, -0.025 * H).applyQuaternion(P.rot[foot]).add(P.pos[foot]);
  const ball = new Vector3(0, -0.012 * H, 0).applyQuaternion(P.rot[toe]).add(P.pos[toe]);
  return { heel, ball, ankle: P.pos[foot].clone() };
}

function allPoints(a: Animation) {
  const pts: Record<Side, FootPoints[]> = { L: [], R: [] };
  const P = makePose();
  for (let f = 0; f < a.frames; f++) {
    fk(a, f, P);
    pts.L.push(footPoints(P, 'L', a.height));
    pts.R.push(footPoints(P, 'R', a.height));
  }
  return pts;
}

function hSpeed(arr: Vector3[], f: number, fps: number) {
  const a = arr[Math.max(0, f - 1)];
  const b = arr[Math.min(arr.length - 1, f + 1)];
  const span = Math.min(arr.length - 1, f + 1) - Math.max(0, f - 1);
  if (span <= 0) return 0;
  return (Math.hypot(b.x - a.x, b.z - a.z) * fps) / span;
}

function detect(pts: Record<Side, FootPoints[]>, fps: number, floor: number, hThr: number, vThr: number) {
  const out: Record<Side, Uint8Array> = { L: new Uint8Array(pts.L.length), R: new Uint8Array(pts.R.length) };
  for (const s of ['L', 'R'] as Side[]) {
    const heel = pts[s].map((p) => p.heel);
    const ball = pts[s].map((p) => p.ball);
    for (let f = 0; f < heel.length; f++) {
      const heelOn = heel[f].y - floor < hThr && hSpeed(heel, f, fps) < vThr;
      const ballOn = ball[f].y - floor < hThr && hSpeed(ball, f, fps) < vThr;
      out[s][f] = heelOn || ballOn ? 1 : 0;
    }
    debounce(out[s], Math.max(2, Math.round(fps * 0.1)), Math.max(1, Math.round(fps * 0.07)));
  }
  return out;
}

/** Remove contact runs shorter than minOn, fill gaps shorter than maxGap. */
function debounce(c: Uint8Array, minOn: number, maxGap: number) {
  const n = c.length;
  // fill short gaps
  let i = 0;
  while (i < n) {
    if (c[i]) {
      i++;
      continue;
    }
    let e = i;
    while (e < n && !c[e]) e++;
    if (i > 0 && e < n && e - i <= maxGap) for (let k = i; k < e; k++) c[k] = 1;
    i = e;
  }
  i = 0;
  while (i < n) {
    if (!c[i]) {
      i++;
      continue;
    }
    let e = i;
    while (e < n && c[e]) e++;
    if (e - i < minOn) for (let k = i; k < e; k++) c[k] = 0;
    i = e;
  }
}

function segments(c: Uint8Array): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  while (i < c.length) {
    if (!c[i]) {
      i++;
      continue;
    }
    let e = i;
    while (e < c.length && c[e]) e++;
    out.push([i, e]);
    i = e;
  }
  return out;
}

export function groundAndLockFeet(a: Animation, opts: { lock: boolean }): FootResult {
  const fps = a.fps;
  const n = a.frames;
  // Pass 1: rough floor from the lowest foot point over the clip
  let pts = allPoints(a);
  const low = pts.L.map((p, f) => Math.min(p.heel.y, p.ball.y, pts.R[f].heel.y, pts.R[f].ball.y));
  const floor0 = percentile(low, 0.08);
  let contact = detect(pts, fps, floor0, 0.09, 0.5);

  // Grounding offset per frame: put the planted foot on y = 0
  const off = new Float64Array(n).fill(NaN);
  for (let f = 0; f < n; f++) {
    const ys: number[] = [];
    for (const s of ['L', 'R'] as Side[]) if (contact[s][f]) ys.push(Math.min(pts[s][f].heel.y, pts[s][f].ball.y));
    if (ys.length) off[f] = -Math.min(...ys);
  }
  let grounded = true;
  if (off.every((v) => Number.isNaN(v))) {
    grounded = false;
    off.fill(-floor0);
  } else {
    // interpolate across flight phases so jumps keep the camera-based vertical motion
    let last = -1;
    for (let f = 0; f <= n; f++) {
      if (f < n && Number.isNaN(off[f])) continue;
      const startVal = last >= 0 ? off[last] : f < n ? off[f] : off[last];
      const endVal = f < n ? off[f] : startVal;
      for (let g = last + 1; g < f; g++) {
        const t = last < 0 ? 1 : (g - last) / (f - last);
        off[g] = startVal * (1 - t) + endVal * t;
      }
      last = f;
    }
  }
  const offS = movingAverage(off, Math.max(3, Math.round(fps * 0.3)) | 1);
  for (let f = 0; f < n; f++) a.root[f * 3 + 1] += offS[f];

  // Pass 2: contacts against the real floor
  pts = allPoints(a);
  contact = detect(pts, fps, 0, 0.05, 0.4);
  const locked: Record<Side, Uint8Array> = { L: new Uint8Array(n), R: new Uint8Array(n) };
  if (!opts.lock) return { contact, locked, grounded };

  const ramp = Math.max(2, Math.round(fps * 0.12));
  for (const s of ['L', 'R'] as Side[]) {
    const up = bi(sideName(s, 'UpLeg'));
    const leg = bi(sideName(s, 'Leg'));
    const foot = bi(sideName(s, 'Foot'));
    for (const [s0, s1] of segments(contact[s])) {
      // planted point: heel or ball, whichever stays lower on average
      let hSum = 0;
      let bSum = 0;
      for (let f = s0; f < s1; f++) {
        hSum += pts[s][f].heel.y;
        bSum += pts[s][f].ball.y;
      }
      const useBall = bSum < hSum;
      const anchor = new Vector3();
      for (let f = s0; f < s1; f++) anchor.add(useBall ? pts[s][f].ball : pts[s][f].heel);
      anchor.divideScalar(s1 - s0);
      anchor.y = Math.max(0, Math.min(anchor.y, 0.01));
      for (let f = Math.max(0, s0 - ramp); f < Math.min(n, s1 + ramp); f++) {
        let w = 1;
        if (f < s0) w = 1 - (s0 - f) / (ramp + 1);
        else if (f >= s1) w = 1 - (f - s1 + 1) / (ramp + 1);
        w = w * w * (3 - 2 * w);
        const P = fk(a, f);
        const fp = footPoints(P, s, a.height);
        const planted = useBall ? fp.ball : fp.heel;
        // ankle target keeps the current foot orientation and moves the planted point onto the anchor
        const target = new Vector3().subVectors(anchor, planted).add(fp.ankle);
        twoBoneIK(a, f, up, leg, foot, target, w);
        if (f >= s0 && f < s1) locked[s][f] = 1;
      }
    }
  }
  return { contact, locked, grounded };
}

export const _q = new Quaternion();
