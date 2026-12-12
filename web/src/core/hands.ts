// Fingers: library poses, grip fitting around a cylinder, and phase alignment on the timeline.
import { Quaternion, Vector3 } from 'three';
import { FINGERS, Side, bi, restGlobal, sideName } from './skeleton';
import { HAND_POSE_ANGLES, HandPoseAngles, HandPoseId } from './library';
import type { HandPhase } from '../plan/schema';
import { clamp } from './math';

const DEG = Math.PI / 180;
const PALM_N = new Vector3(0, -1, 0);

export const FINGER_BONES: Record<Side, number[]> = { L: [], R: [] };
for (const s of ['L', 'R'] as Side[]) {
  for (const f of FINGERS) for (let k = 1; k <= 3; k++) FINGER_BONES[s].push(bi(sideName(s, 'Hand' + f + k)));
}

function restDirs(s: Side, f: string): Vector3[] {
  const R = restGlobal(1);
  const p = (k: number) => {
    const i = bi(sideName(s, 'Hand' + f + k));
    return new Vector3(R[i * 3], R[i * 3 + 1], R[i * 3 + 2]);
  };
  return [1, 2, 3].map((k) => p(k + 1).sub(p(k)).normalize());
}

const REST_DIRS: Record<Side, Record<string, Vector3[]>> = { L: {}, R: {} };
for (const s of ['L', 'R'] as Side[]) for (const f of FINGERS) REST_DIRS[s][f] = restDirs(s, f);

/** Local rotations (15 per hand, order: FINGERS x joints 1..3) for given angles. */
export function fingerLocals(s: Side, a: HandPoseAngles, scale = 1): Quaternion[] {
  const out: Quaternion[] = [];
  const spreadAxis = s === 'L' ? new Vector3(0, -1, 0) : new Vector3(0, 1, 0);
  for (const f of FINGERS) {
    const dirs = REST_DIRS[s][f];
    if (f === 'Thumb') {
      const [opp, f2, f3] = a.thumb;
      const ax1 = new Vector3().crossVectors(dirs[0], PALM_N).normalize();
      const ax2 = new Vector3().crossVectors(dirs[1], PALM_N).normalize();
      const ax3 = new Vector3().crossVectors(dirs[2], PALM_N).normalize();
      out.push(new Quaternion().setFromAxisAngle(ax1, opp * 0.6 * DEG * scale));
      out.push(new Quaternion().setFromAxisAngle(ax2, f2 * DEG * scale));
      out.push(new Quaternion().setFromAxisAngle(ax3, f3 * DEG * scale));
      continue;
    }
    const key = f.toLowerCase() as 'index' | 'middle' | 'ring' | 'pinky';
    const [spread, f1, f2, f3] = a[key];
    for (let k = 0; k < 3; k++) {
      const ax = new Vector3().crossVectors(dirs[k], PALM_N).normalize();
      const flex = new Quaternion().setFromAxisAngle(ax, [f1, f2, f3][k] * DEG * scale);
      if (k === 0) out.push(new Quaternion().setFromAxisAngle(spreadAxis, spread * DEG).multiply(flex));
      else out.push(flex);
    }
  }
  return out;
}

export function poseLocals(s: Side, id: HandPoseId): Quaternion[] {
  return fingerLocals(s, HAND_POSE_ANGLES[id] ?? HAND_POSE_ANGLES.relaxed);
}

/** Axis of a gripped cylinder in hand-local coordinates (left hand; mirror x for the right). */
export function gripAxisLocal(s: Side, diameter: number, height: number): Vector3 {
  const R = restGlobal(height);
  const hand = bi(sideName(s, 'Hand'));
  const mid = bi(sideName(s, 'HandMiddle1'));
  const mcpX = Math.abs(R[mid * 3] - R[hand * 3]);
  const r = diameter / 2;
  const x = mcpX * 0.85 + r * 0.25;
  return new Vector3(s === 'L' ? x : -x, -(0.016 + r), 0);
}

/**
 * Curl each finger until its tip touches a cylinder of the given diameter lying across the palm,
 * so fingertips rest on the proxy surface. Returns local rotations like fingerLocals.
 */
export function fittedGrip(s: Side, diameter: number, height: number, base: HandPoseId = 'fist'): Quaternion[] {
  const r = diameter / 2;
  const axis = gripAxisLocal(s, diameter, height);
  const R = restGlobal(height);
  const full = HAND_POSE_ANGLES[base];
  const out: Quaternion[] = [];
  const handI = bi(sideName(s, 'Hand'));
  const handPos = new Vector3(R[handI * 3], R[handI * 3 + 1], R[handI * 3 + 2]);
  let avgScale = 0;
  const perFinger: Record<string, number> = {};
  for (const f of FINGERS) {
    if (f === 'Thumb') continue;
    const joints = [1, 2, 3, 4].map((k) => {
      const i = bi(sideName(s, 'Hand' + f + k));
      return new Vector3(R[i * 3], R[i * 3 + 1], R[i * 3 + 2]).sub(handPos);
    });
    let best = 1;
    for (let sc = 0; sc <= 1.0001; sc += 0.02) {
      const locals = fingerLocals(s, full, sc);
      const idx = FINGERS.indexOf(f) * 3;
      // FK of the finger chain in hand-local space
      let rot = new Quaternion();
      let pos = joints[0].clone();
      for (let k = 0; k < 3; k++) {
        rot = rot.clone().multiply(locals[idx + k]);
        pos = pos.clone().add(joints[k + 1].clone().sub(joints[k]).applyQuaternion(rot));
      }
      const d = Math.hypot(pos.x - axis.x, pos.y - axis.y);
      if (d <= r + 0.009 && pos.y < axis.y + r * 0.2) {
        best = sc;
        break;
      }
    }
    perFinger[f] = best;
    avgScale += best / 4;
  }
  for (const f of FINGERS) {
    const idx = FINGERS.indexOf(f) * 3;
    const sc = f === 'Thumb' ? clamp(avgScale * 1.1, 0.3, 1) : perFinger[f];
    const loc = fingerLocals(s, full, sc);
    for (let k = 0; k < 3; k++) out.push(loc[idx + k]);
  }
  return out;
}

export interface PhaseSpan {
  name: string;
  label: string;
  pose: HandPoseId;
  start: number; // seconds
  end: number; // seconds
}

export interface WristSignal {
  /** speed in m/s per frame */
  speed: Float64Array;
  fps: number;
}

interface Events {
  stops: number[];
  moves: number[];
  peaks: number[];
}

function findEvents(sig: WristSignal, from: number): Events {
  const { speed, fps } = sig;
  const n = speed.length;
  const stops: number[] = [];
  const moves: number[] = [];
  const peaks: number[] = [];
  const slow = 0.28;
  const fast = 0.4;
  const minStop = Math.round(fps * 0.12);
  let i = Math.max(1, from);
  let moving = speed[i] > slow;
  let runStart = -1;
  for (; i < n; i++) {
    if (moving) {
      if (speed[i] < slow) {
        if (runStart < 0) runStart = i;
        if (i - runStart >= minStop) {
          stops.push(runStart / fps);
          moving = false;
          runStart = -1;
        }
      } else runStart = -1;
    } else if (speed[i] > fast) {
      moves.push(i / fps);
      moving = true;
    }
    if (i > 0 && i < n - 1 && speed[i] > 1.1 && speed[i] >= speed[i - 1] && speed[i] > speed[i + 1]) {
      if (!peaks.length || i / fps - peaks[peaks.length - 1] > 0.25) peaks.push(i / fps);
    }
  }
  return { stops, moves, peaks };
}

/**
 * Place the planned hand phases on the timeline from wrist motion: a grip starts where the wrist
 * slows down near the object, a release at the speed peak of a throw, and so on.
 */
export function alignPhases(phases: HandPhase[], side: Side, sig: WristSignal, motionStart: number, duration: number): PhaseSpan[] {
  const mine = phases.filter((p) => p.hand === 'both' || (p.hand === 'left' ? 'L' : 'R') === side);
  if (!mine.length) return [];
  const ev = findEvents(sig, Math.round(motionStart * sig.fps));
  const starts: (number | null)[] = [];
  let cursor = motionStart;
  for (const p of mine) {
    let t: number | null = null;
    const after = (arr: number[]) => arr.find((x) => x > cursor + 0.08) ?? null;
    if (p.trigger === 'start') t = starts.length ? cursor : Math.max(0, motionStart - 0.1);
    else if (p.trigger === 'stop') t = after(ev.stops);
    else if (p.trigger === 'move') t = after(ev.moves);
    else if (p.trigger === 'peak') t = after(ev.peaks);
    starts.push(t);
    if (t !== null) cursor = t;
  }
  // fill unknown starts evenly between known neighbours
  const known = starts.map((t, i) => (t === null ? null : { t, i })).filter(Boolean) as { t: number; i: number }[];
  const res: number[] = starts.map((t) => t ?? NaN);
  const lo = { t: Math.max(0, motionStart - 0.1), i: -1 };
  const hi = { t: duration, i: mine.length };
  const anchors = [lo, ...known, hi];
  for (let k = 0; k < anchors.length - 1; k++) {
    const a = anchors[k];
    const b = anchors[k + 1];
    for (let i = a.i + 1; i < b.i; i++) res[i] = a.t + ((b.t - a.t) * (i - a.i)) / (b.i - a.i);
  }
  // keep order monotonic
  for (let i = 1; i < res.length; i++) res[i] = Math.max(res[i], res[i - 1] + 0.05);
  return mine.map((p, i) => ({
    name: p.name,
    label: p.label,
    pose: p.pose as HandPoseId,
    start: i === 0 ? 0 : res[i],
    end: i + 1 < res.length ? res[i + 1] : duration + 1,
  }));
}
