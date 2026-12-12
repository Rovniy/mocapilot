import { Quaternion, Vector3 } from 'three';
import { Animation, Pose, fk, getLocal, setLocal } from './animation';
import { PARENT_INDEX } from './skeleton';

const qa = new Quaternion();
const qb = new Quaternion();
const qInv = new Quaternion();
const va = new Vector3();
const vb = new Vector3();

/**
 * Analytic two-bone IK on frame f: rotates upper and lower so that the end joint reaches target.
 * The end bone keeps its global rotation. The bend plane follows the current middle joint (pole).
 * weight blends between the current end position and the target.
 */
export function twoBoneIK(
  a: Animation,
  f: number,
  upper: number,
  lower: number,
  end: number,
  target: Vector3,
  weight: number,
  pose?: Pose,
): void {
  if (weight <= 1e-4) return;
  const P = pose ?? fk(a, f);
  const A = P.pos[upper].clone();
  const B = P.pos[lower].clone();
  const C = P.pos[end].clone();
  const T = C.clone().lerp(target, Math.min(1, weight));
  const l1 = A.distanceTo(B);
  const l2 = B.distanceTo(C);
  const toT = new Vector3().subVectors(T, A);
  let d = toT.length();
  if (d < 1e-6 || l1 < 1e-6 || l2 < 1e-6) return;
  const e = toT.clone().divideScalar(d);
  d = Math.min(Math.max(d, Math.abs(l1 - l2) + 1e-4), l1 + l2 - 1e-4);
  // pole: current knee/elbow offset from the A->T line
  const pole = new Vector3().subVectors(B, A);
  pole.addScaledVector(e, -pole.dot(e));
  if (pole.lengthSq() < 1e-10) {
    // straight limb: bend toward the previous bend direction of the lower bone frame
    pole.set(0, 0, 1).applyQuaternion(P.rot[lower]);
    pole.addScaledVector(e, -pole.dot(e));
  }
  pole.normalize();
  const aLen = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - aLen * aLen));
  const B2 = A.clone().addScaledVector(e, aLen).addScaledVector(pole, h);
  const T2 = A.clone().addScaledVector(e, d);

  const gUpperOld = P.rot[upper].clone();
  const gLowerOld = P.rot[lower].clone();
  const gEndOld = P.rot[end].clone();

  qa.setFromUnitVectors(va.subVectors(B, A).normalize(), vb.subVectors(B2, A).normalize());
  const gUpper = qa.clone().multiply(gUpperOld);
  const C1 = B2.clone().add(new Vector3().subVectors(C, B).applyQuaternion(qa));
  qb.setFromUnitVectors(va.subVectors(C1, B2).normalize(), vb.subVectors(T2, B2).normalize());
  const gLower = qb.clone().multiply(qa).multiply(gLowerOld);

  const p = PARENT_INDEX[upper];
  const gParent = p >= 0 ? P.rot[p] : new Quaternion();
  setLocal(a, f, upper, qInv.copy(gParent).invert().multiply(gUpper));
  // lower is a direct child of upper in both limb chains
  setLocal(a, f, lower, qInv.copy(gUpper).invert().multiply(gLower));
  setLocal(a, f, end, qInv.copy(gLower).invert().multiply(gEndOld));
  if (pose) {
    // keep the cached pose roughly in sync for callers that reuse it
    P.rot[upper].copy(gUpper);
    P.rot[lower].copy(gLower);
    P.pos[lower].copy(B2);
    P.pos[end].copy(T2);
  }
  void getLocal;
}
