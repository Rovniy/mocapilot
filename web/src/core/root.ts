// World frame, body scale and root translation from a single static phone camera.
import { Matrix4, Vector3 } from 'three';
import { PL } from './landmarks';
import { clamp, median } from './math';

/** Camera axes (MediaPipe / OpenCV: x right, y down, z away) -> world (Y up, X = person's left, Z = facing). */
export function computeWorldFrame(world: ArrayLike<number>, frames: number[], ): Matrix4 {
  const up = new Vector3();
  const left = new Vector3();
  const tmp = new Vector3();
  const g = (f: number, i: number) => new Vector3(world[(f * 33 + i) * 3], -world[(f * 33 + i) * 3 + 1], -world[(f * 33 + i) * 3 + 2]);
  for (const f of frames) {
    const sh = g(f, PL.leftShoulder).add(g(f, PL.rightShoulder)).multiplyScalar(0.5);
    const an = g(f, PL.leftAnkle).add(g(f, PL.rightAnkle)).multiplyScalar(0.5);
    tmp.subVectors(sh, an);
    if (tmp.lengthSq() > 1e-6) up.add(tmp.normalize());
    tmp.subVectors(g(f, PL.leftHip), g(f, PL.rightHip));
    left.add(tmp);
  }
  const camUp = new Vector3(0, 1, 0);
  if (up.lengthSq() < 1e-8) up.copy(camUp);
  up.normalize();
  // A person can lean during calibration; keep the camera tilt estimate within 20 degrees.
  const ang = up.angleTo(camUp);
  const maxAng = (20 * Math.PI) / 180;
  if (ang > maxAng) {
    const axis = new Vector3().crossVectors(camUp, up).normalize();
    up.copy(camUp).applyAxisAngle(axis, maxAng);
  }
  left.addScaledVector(up, -left.dot(up));
  if (left.lengthSq() < 1e-8) left.set(1, 0, 0);
  left.normalize();
  const fwd = new Vector3().crossVectors(left, up).normalize();
  // rows: left, up, fwd; then flip y and z of the camera axes (CV -> GL)
  const R = new Matrix4().set(
    left.x, left.y, left.z, 0,
    up.x, up.y, up.z, 0,
    fwd.x, fwd.y, fwd.z, 0,
    0, 0, 0, 1,
  );
  const flip = new Matrix4().makeScale(1, -1, -1);
  return R.multiply(flip);
}

export function applyRot(M: Matrix4, x: number, y: number, z: number, out = new Vector3()) {
  return out.set(x, y, z).applyMatrix4(M);
}

/** Leg + torso length in MediaPipe world units (median over frames). */
export function mpBodyLength(world: ArrayLike<number>, frames: number[]): number {
  const g = (f: number, i: number) => new Vector3(world[(f * 33 + i) * 3], world[(f * 33 + i) * 3 + 1], world[(f * 33 + i) * 3 + 2]);
  const vals: number[] = [];
  for (const f of frames) {
    let s = 0;
    for (const [h, k, a, sh] of [
      [PL.leftHip, PL.leftKnee, PL.leftAnkle, PL.leftShoulder],
      [PL.rightHip, PL.rightKnee, PL.rightAnkle, PL.rightShoulder],
    ]) {
      s += g(f, a).distanceTo(g(f, k)) + g(f, k).distanceTo(g(f, h)) + g(f, h).distanceTo(g(f, sh));
    }
    vals.push(s / 2);
  }
  return median(vals);
}

/** The same measure on the template skeleton of height 1 (ankle-knee-hip-shoulder). */
export const TEMPLATE_BODY_LENGTH = (() => {
  const ankle = [0.052, 0.04, 0];
  const knee = [0.052, 0.285, 0];
  const hip = [0.052, 0.525, 0];
  const sh = [0.095, 0.815, 0];
  const d = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  return d(ankle, knee) + d(knee, hip) + d(hip, sh);
})();

/** Focal length in pixels for a phone main camera (horizontal FOV along the long side). */
export function focalPx(width: number, height: number, fovLongDeg: number) {
  const long = Math.max(width, height);
  return long / 2 / Math.tan((fovLongDeg * Math.PI) / 360);
}

/**
 * Least-squares camera-space translation of the hip centre for one frame.
 * Model: pixel = f * (X_i + T) / (Z_i + Tz) with world points X_i relative to the hip centre.
 */
export function solveTranslation(
  world: ArrayLike<number>,
  image: ArrayLike<number>,
  vis: ArrayLike<number>,
  f: number,
  scale: number,
  width: number,
  height: number,
  focal: number,
): Vector3 | null {
  // normal equations for unknowns (Tx, Ty, Tz)
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  let wsum = 0;
  for (let i = 0; i < 33; i++) {
    if (i > 0 && i < 11) continue; // face points are tiny lever arms; skip all but the nose
    const v = vis[f * 33 + i];
    const w = v * v;
    if (w < 0.05) continue;
    const X = world[(f * 33 + i) * 3] * scale;
    const Y = world[(f * 33 + i) * 3 + 1] * scale;
    const Z = world[(f * 33 + i) * 3 + 2] * scale;
    const u = ((image[(f * 33 + i) * 2] - 0.5) * width) / focal;
    const vv = ((image[(f * 33 + i) * 2 + 1] - 0.5) * height) / focal;
    // row1: [1, 0, -u] . T = u Z - X ; row2: [0, 1, -v] . T = v Z - Y
    const rows: [number[], number][] = [
      [[1, 0, -u], u * Z - X],
      [[0, 1, -vv], vv * Z - Y],
    ];
    for (const [r, rhs] of rows) {
      for (let p = 0; p < 3; p++) {
        for (let q = 0; q < 3; q++) A[p * 3 + q] += w * r[p] * r[q];
        b[p] += w * r[p] * rhs;
      }
    }
    wsum += w;
  }
  if (wsum < 1) return null;
  const sol = solve3(A, b);
  if (!sol || sol[2] <= 0.3) return null;
  return new Vector3(sol[0], sol[1], sol[2]);
}

function solve3(A: number[], b: number[]): number[] | null {
  const m = [
    [A[0], A[1], A[2], b[0]],
    [A[3], A[4], A[5], b[1]],
    [A[6], A[7], A[8], b[2]],
  ];
  for (let c = 0; c < 3; c++) {
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-12) return null;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const k = m[r][c] / m[c][c];
      for (let q = c; q < 4; q++) m[r][q] -= k * m[c][q];
    }
  }
  return [m[0][3] / m[0][0], m[1][3] / m[1][1], m[2][3] / m[2][2]];
}

export interface CalibrationInfo {
  start: number; // frame index
  end: number; // frame index (exclusive)
  quality: 'good' | 'weak' | 'none';
  /** frame where the actual movement starts */
  motionStart: number;
  notes: string[];
}

/** Find the standing calibration window at the start of the clip and where the motion begins. */
export function detectCalibration(world: ArrayLike<number>, vis: ArrayLike<number>, image: ArrayLike<number>, times: number[], fps: number): CalibrationInfo {
  const n = times.length;
  const key = [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];
  const energy = new Float64Array(n);
  for (let f = 1; f < n; f++) {
    let s = 0;
    for (const i of key) {
      const dx = world[(f * 33 + i) * 3] - world[((f - 1) * 33 + i) * 3];
      const dy = world[(f * 33 + i) * 3 + 1] - world[((f - 1) * 33 + i) * 3 + 1];
      const dz = world[(f * 33 + i) * 3 + 2] - world[((f - 1) * 33 + i) * 3 + 2];
      s += Math.hypot(dx, dy, dz);
    }
    // image motion of the hip centre catches walking that world landmarks (hip-centred) do not show
    const hx = (image[(f * 33 + 23) * 2] + image[(f * 33 + 24) * 2]) / 2 - (image[((f - 1) * 33 + 23) * 2] + image[((f - 1) * 33 + 24) * 2]) / 2;
    const hy = (image[(f * 33 + 23) * 2 + 1] + image[(f * 33 + 24) * 2 + 1]) / 2 - (image[((f - 1) * 33 + 23) * 2 + 1] + image[((f - 1) * 33 + 24) * 2 + 1]) / 2;
    energy[f] = (s / key.length) * fps + Math.hypot(hx, hy) * fps * 1.5;
  }
  energy[0] = energy[1] ?? 0;
  // smooth over 0.25 s
  const win = Math.max(1, Math.round(fps * 0.25));
  const sm = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    let c = 0;
    for (let j = Math.max(0, f - win); j <= Math.min(n - 1, f + win); j++) {
      s += energy[j];
      c++;
    }
    sm[f] = s / c;
  }
  let first = 0;
  while (first < n && vis[first * 33 + 23] < 0.5 && vis[first * 33 + 11] < 0.5) first++;
  let motionStart = first;
  const thr = 0.22;
  while (motionStart < n && sm[motionStart] < thr) motionStart++;
  const notes: string[] = [];
  const maxCal = Math.round(fps * 3);
  const end = Math.min(motionStart, first + maxCal, n);
  const len = (end - first) / fps;
  let quality: CalibrationInfo['quality'] = 'none';
  if (len >= 0.6) {
    // standing straight? knee angles and facing the camera
    let straight = 0;
    let facing = 0;
    let cnt = 0;
    for (let f = first; f < end; f++) {
      cnt++;
      const g = (i: number) => new Vector3(world[(f * 33 + i) * 3], world[(f * 33 + i) * 3 + 1], world[(f * 33 + i) * 3 + 2]);
      const kneeAng = (h: number, k: number, a: number) => g(h).sub(g(k)).angleTo(g(a).sub(g(k)));
      if (kneeAng(23, 25, 27) > 2.7 && kneeAng(24, 26, 28) > 2.7) straight++;
      const sh = g(11).sub(g(12));
      if (Math.abs(sh.x) / Math.max(1e-6, sh.length()) > 0.8) facing++;
    }
    const okStraight = straight / cnt > 0.7;
    const okFacing = facing / cnt > 0.6;
    quality = okStraight && okFacing ? 'good' : 'weak';
    if (!okStraight) notes.push('В начале видео человек стоит не ровно: рост и масштаб оценены грубее.');
    if (!okFacing) notes.push('В начале видео человек стоит не лицом к камере: направление «вперёд» может быть неточным.');
  } else {
    notes.push('Нет калибровочной позы (2 секунды ровно лицом к камере): масштаб взят по умолчанию.');
  }
  return { start: first, end: Math.max(first + 1, end), quality, motionStart: clamp(motionStart, 0, n - 1), notes };
}
