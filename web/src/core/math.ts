import { Matrix4, Quaternion, Vector3 } from 'three';

export const v3 = (x = 0, y = 0, z = 0) => new Vector3(x, y, z);

export function readV3(arr: ArrayLike<number>, i: number, out = new Vector3()) {
  return out.set(arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2]);
}

export function writeV3(arr: { [k: number]: number }, i: number, v: Vector3) {
  arr[i * 3] = v.x;
  arr[i * 3 + 1] = v.y;
  arr[i * 3 + 2] = v.z;
}

export function readQ(arr: ArrayLike<number>, i: number, out = new Quaternion()) {
  return out.set(arr[i * 4], arr[i * 4 + 1], arr[i * 4 + 2], arr[i * 4 + 3]);
}

export function writeQ(arr: { [k: number]: number }, i: number, q: Quaternion) {
  arr[i * 4] = q.x;
  arr[i * 4 + 1] = q.y;
  arr[i * 4 + 2] = q.z;
  arr[i * 4 + 3] = q.w;
}

export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function smoothstep(e0: number, e1: number, x: number) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** v minus its component along unit axis a (result not normalized). */
export function perp(v: Vector3, a: Vector3, out = new Vector3()) {
  return out.copy(v).addScaledVector(a, -v.dot(a));
}

const _qs = new Quaternion();
const _qt = new Quaternion();
const _b0 = new Vector3();
const _b1 = new Vector3();
const _c = new Vector3();

/**
 * Rotation that carries rest axis ar onto ap (swing) and then turns around ap so that the
 * rest reference br lines up with bp (twist). The twist is scaled by wTwist (0 = swing only),
 * which lets unreliable twist cues fade out smoothly.
 */
export function swingTwist(ar: Vector3, br: Vector3, ap: Vector3, bp: Vector3, wTwist: number, out = new Quaternion()) {
  _qs.setFromUnitVectors(ar, ap);
  if (wTwist <= 1e-4) return out.copy(_qs);
  _b0.copy(br).applyQuaternion(_qs);
  perp(_b0, ap, _b0);
  perp(bp, ap, _b1);
  const l0 = _b0.length();
  const l1 = _b1.length();
  if (l0 < 1e-6 || l1 < 1e-6) return out.copy(_qs);
  _b0.divideScalar(l0);
  _b1.divideScalar(l1);
  const angle = Math.atan2(_c.crossVectors(_b0, _b1).dot(ap), _b0.dot(_b1));
  _qt.setFromAxisAngle(ap, angle * wTwist);
  return out.multiplyQuaternions(_qt, _qs);
}

/** Make q2 lie in the same hemisphere as q1 (for interpolation and continuity). */
export function alignHemisphere(q1: Quaternion, q2: Quaternion) {
  if (q1.dot(q2) < 0) q2.set(-q2.x, -q2.y, -q2.z, -q2.w);
  return q2;
}

/** Rotation matrix (3x3 as Matrix4) helpers. */
export function basisMatrix(x: Vector3, y: Vector3, z: Vector3) {
  return new Matrix4().makeBasis(x, y, z);
}

/** Median of a numeric array (copy). */
export function median(a: number[]) {
  if (!a.length) return 0;
  const s = [...a].sort((p, q) => p - q);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function percentile(a: number[], p: number) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const idx = clamp(Math.round((s.length - 1) * p), 0, s.length - 1);
  return s[idx];
}
