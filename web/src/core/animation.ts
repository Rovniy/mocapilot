import { Quaternion, Vector3 } from 'three';
import { BONE_COUNT, PARENT_INDEX, restLocal } from './skeleton';
import { alignHemisphere, readQ, writeQ } from './math';

/** Baked skeletal animation on the Mixamo skeleton. Local rotations per bone, root position per frame. */
export interface Animation {
  fps: number;
  frames: number;
  /** body height the skeleton was built for (metres) */
  height: number;
  /** local rest translations, BONE_COUNT*3 */
  rest: Float32Array;
  /** local rotations, frames*BONE_COUNT*4 (x, y, z, w) */
  rot: Float32Array;
  /** Hips global position per frame, frames*3 */
  root: Float32Array;
}

export function createAnimation(frames: number, fps: number, height: number): Animation {
  const rot = new Float32Array(frames * BONE_COUNT * 4);
  for (let i = 0; i < frames * BONE_COUNT; i++) rot[i * 4 + 3] = 1;
  return { fps, frames, height, rest: restLocal(height), rot, root: new Float32Array(frames * 3) };
}

export function cloneAnimation(a: Animation): Animation {
  return { ...a, rest: a.rest.slice(), rot: a.rot.slice(), root: a.root.slice() };
}

export function getLocal(a: Animation, f: number, b: number, out = new Quaternion()) {
  return readQ(a.rot, f * BONE_COUNT + b, out);
}

export function setLocal(a: Animation, f: number, b: number, q: Quaternion) {
  writeQ(a.rot, f * BONE_COUNT + b, q);
}

export interface Pose {
  pos: Vector3[];
  rot: Quaternion[];
}

export function makePose(): Pose {
  return {
    pos: Array.from({ length: BONE_COUNT }, () => new Vector3()),
    rot: Array.from({ length: BONE_COUNT }, () => new Quaternion()),
  };
}

const _q = new Quaternion();
const _v = new Vector3();

/** Forward kinematics for frame f. */
export function fk(a: Animation, f: number, out: Pose = makePose()): Pose {
  for (let b = 0; b < BONE_COUNT; b++) {
    const p = PARENT_INDEX[b];
    readQ(a.rot, f * BONE_COUNT + b, _q);
    if (p < 0) {
      out.pos[b].set(a.root[f * 3], a.root[f * 3 + 1], a.root[f * 3 + 2]);
      out.rot[b].copy(_q);
    } else {
      _v.set(a.rest[b * 3], a.rest[b * 3 + 1], a.rest[b * 3 + 2]).applyQuaternion(out.rot[p]);
      out.pos[b].copy(out.pos[p]).add(_v);
      out.rot[b].multiplyQuaternions(out.rot[p], _q);
    }
  }
  return out;
}

/** FK from explicit local rotations (array of quaternions) and a root position. */
export function fkFromLocals(rest: Float32Array, locals: Quaternion[], rootPos: Vector3, out: Pose = makePose()): Pose {
  for (let b = 0; b < BONE_COUNT; b++) {
    const p = PARENT_INDEX[b];
    if (p < 0) {
      out.pos[b].copy(rootPos);
      out.rot[b].copy(locals[b]);
    } else {
      _v.set(rest[b * 3], rest[b * 3 + 1], rest[b * 3 + 2]).applyQuaternion(out.rot[p]);
      out.pos[b].copy(out.pos[p]).add(_v);
      out.rot[b].multiplyQuaternions(out.rot[p], locals[b]);
    }
  }
  return out;
}

/** Make consecutive quaternions continuous (no sign flips) for every bone. */
export function makeContinuous(a: Animation) {
  const q0 = new Quaternion();
  const q1 = new Quaternion();
  for (let b = 0; b < BONE_COUNT; b++) {
    for (let f = 1; f < a.frames; f++) {
      readQ(a.rot, (f - 1) * BONE_COUNT + b, q0);
      readQ(a.rot, f * BONE_COUNT + b, q1);
      alignHemisphere(q0, q1);
      writeQ(a.rot, f * BONE_COUNT + b, q1);
    }
  }
}

/**
 * Resample an animation sampled at times srcTimes (seconds) to a uniform rate,
 * output frame i at time t0 + i/fps.
 */
export function resample(a: Animation, srcTimes: number[], fps: number, t0: number, t1: number): Animation {
  const frames = Math.max(1, Math.floor((t1 - t0) * fps + 1e-6) + 1);
  const out = createAnimation(frames, fps, a.height);
  out.rest = a.rest.slice();
  const qa = new Quaternion();
  const qb = new Quaternion();
  let j = 0;
  for (let i = 0; i < frames; i++) {
    const t = t0 + i / fps;
    while (j < srcTimes.length - 2 && srcTimes[j + 1] < t) j++;
    let f0 = j;
    let f1 = Math.min(j + 1, srcTimes.length - 1);
    let u = 0;
    if (t <= srcTimes[0]) {
      f0 = f1 = 0;
    } else if (t >= srcTimes[srcTimes.length - 1]) {
      f0 = f1 = srcTimes.length - 1;
    } else {
      u = (t - srcTimes[f0]) / Math.max(1e-9, srcTimes[f1] - srcTimes[f0]);
    }
    for (let b = 0; b < BONE_COUNT; b++) {
      readQ(a.rot, f0 * BONE_COUNT + b, qa);
      readQ(a.rot, f1 * BONE_COUNT + b, qb);
      alignHemisphere(qa, qb);
      qa.slerp(qb, u);
      writeQ(out.rot, i * BONE_COUNT + b, qa);
    }
    for (let k = 0; k < 3; k++) out.root[i * 3 + k] = a.root[f0 * 3 + k] * (1 - u) + a.root[f1 * 3 + k] * u;
  }
  return out;
}

/** Cut frames [start, end] (inclusive) out of an animation. */
export function trim(a: Animation, start: number, end: number): Animation {
  const s = Math.max(0, Math.min(a.frames - 1, start));
  const e = Math.max(s, Math.min(a.frames - 1, end));
  const frames = e - s + 1;
  return {
    ...a,
    frames,
    rest: a.rest.slice(),
    rot: a.rot.slice(s * BONE_COUNT * 4, (e + 1) * BONE_COUNT * 4),
    root: a.root.slice(s * 3, (e + 1) * 3),
  };
}
