// Hands pass: after the body is solved, choose finger poses (tracked landmarks or the pose
// library by phase), place prop proxies from their templates, and pull the wrists onto the
// contact points with arm IK. Re-runs quickly when the user edits contact points.
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { Animation, cloneAnimation, fk, getLocal, makePose, setLocal } from './animation';
import { Side, bi, sideName } from './skeleton';
import { HandPoseId, PROP_TEMPLATES, PropTemplate, Vec3 } from './library';
import { FINGER_BONES, PhaseSpan, alignPhases, fittedGrip, gripAxisLocal, poseLocals } from './hands';
import { twoBoneIK } from './ik';
import { movingAverage } from './filters';
import { smoothstep } from './math';
import type { ShootingPlan } from '../plan/schema';

export interface AddedPoint {
  prop: number;
  id: string;
  pos: Vec3;
  side: Side;
  start: number;
  end: number;
  grip: HandPoseId;
}

export interface ContactEdits {
  /** key: `${propIndex}:${pointId}` -> new position in prop coordinates */
  moved: Record<string, Vec3>;
  added: AddedPoint[];
}

export const emptyEdits = (): ContactEdits => ({ moved: {}, added: [] });

export interface PropPointView {
  id: string;
  label: string;
  pos: Vec3;
  side: Side | null;
  limb: string;
  active: boolean;
  added: boolean;
}

export interface PropTrack {
  index: number;
  template: string;
  label: string;
  attach: PropTemplate['attach'];
  /** frames*7: position xyz + quaternion xyzw */
  xf: Float32Array;
  points: PropPointView[];
}

export interface ContactSpan {
  prop: number;
  point: string;
  side: Side;
  start: number; // frame
  end: number; // frame (exclusive)
  kind: PropTemplate['attach'];
}

export interface HandsPassInput {
  base: Animation;
  fingerConf: Record<Side, Float32Array>;
  plan: ShootingPlan | null;
  edits: ContactEdits;
  motionStart: number; // seconds
}

export interface HandsPassResult {
  anim: Animation;
  /** per frame: 0 tracked fingers, 1 pose library, 2 contact grip */
  handSource: Record<Side, Uint8Array>;
  phases: Record<Side, PhaseSpan[]>;
  props: PropTrack[];
  contacts: ContactSpan[];
}

const UP = new Vector3(0, 1, 0);

function yawOf(q: Quaternion) {
  const f = new Vector3(0, 0, 1).applyQuaternion(q);
  return Math.atan2(f.x, f.z);
}

function slerpArrays(a: Quaternion[], b: Quaternion[], t: number): Quaternion[] {
  return a.map((q, i) => q.clone().slerp(b[i], t));
}

function mergeIntervals(iv: [number, number][]): [number, number][] {
  const s = iv.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of s) {
    if (out.length && a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  }
  return out;
}

export function runHandsPass(inp: HandsPassInput): HandsPassResult {
  const a = cloneAnimation(inp.base);
  const n = a.frames;
  const fps = a.fps;
  const H = a.height;
  const dur = n / fps;

  // --- trajectories from the body solve
  const wrist: Record<Side, Vector3[]> = { L: [], R: [] };
  const palm: Record<Side, Vector3[]> = { L: [], R: [] };
  const handRot: Record<Side, Quaternion[]> = { L: [], R: [] };
  const hipsPos: Vector3[] = [];
  const hipsRot: Quaternion[] = [];
  const P = makePose();
  for (let f = 0; f < n; f++) {
    fk(a, f, P);
    hipsPos.push(P.pos[0].clone());
    hipsRot.push(P.rot[0].clone());
    for (const s of ['L', 'R'] as Side[]) {
      const h = bi(sideName(s, 'Hand'));
      const m = bi(sideName(s, 'HandMiddle1'));
      wrist[s].push(P.pos[h].clone());
      palm[s].push(P.pos[h].clone().lerp(P.pos[m], 0.6));
      handRot[s].push(P.rot[h].clone());
    }
  }
  const speed = (arr: Vector3[], rel?: Vector3[]) => {
    const raw = new Float64Array(n);
    for (let f = 0; f < n; f++) {
      const f0 = Math.max(0, f - 1);
      const f1 = Math.min(n - 1, f + 1);
      if (f1 === f0) continue;
      const d = arr[f1].clone().sub(arr[f0]);
      if (rel) d.sub(rel[f1].clone().sub(rel[f0]));
      raw[f] = (d.length() * fps) / (f1 - f0);
    }
    return movingAverage(raw, 5);
  };
  const wristSpeed = { L: speed(wrist.L), R: speed(wrist.R) };

  // --- smoothed character yaw (for root-attached props)
  const fwdX = movingAverage(hipsRot.map((q) => Math.sin(yawOf(q))), Math.round(fps * 0.5) | 1);
  const fwdZ = movingAverage(hipsRot.map((q) => Math.cos(yawOf(q))), Math.round(fps * 0.5) | 1);
  const yawS = Array.from({ length: n }, (_, f) => Math.atan2(fwdX[f], fwdZ[f]));
  const rootFrame = (f: number) =>
    new Matrix4().compose(new Vector3(hipsPos[f].x, 0, hipsPos[f].z), new Quaternion().setFromAxisAngle(UP, yawS[f]), new Vector3(1, 1, 1));

  // --- phases and library finger poses
  const phases: Record<Side, PhaseSpan[]> = { L: [], R: [] };
  const handSource: Record<Side, Uint8Array> = { L: new Uint8Array(n), R: new Uint8Array(n) };
  const fingerTarget: Record<Side, Quaternion[][]> = { L: [], R: [] };
  const plan = inp.plan;
  for (const s of ['L', 'R'] as Side[]) {
    phases[s] = plan ? alignPhases(plan.hand_phases, s, { speed: wristSpeed[s], fps }, inp.motionStart, dur) : [];
    const relaxed = poseLocals(s, 'relaxed');
    const cache = new Map<string, Quaternion[]>();
    const poseFor = (id: HandPoseId) => {
      if (!cache.has(id)) cache.set(id, poseLocals(s, id));
      return cache.get(id)!;
    };
    const fade = 0.15;
    const conf = movingAverage(inp.fingerConf[s], Math.round(fps * 0.2) | 1);
    for (let f = 0; f < n; f++) {
      const t = f / fps;
      let lib = relaxed;
      const ps = phases[s];
      const k = ps.findIndex((p) => t >= p.start && t < p.end);
      if (k >= 0) {
        lib = poseFor(ps[k].pose);
        // cross-fade into the next phase
        if (k + 1 < ps.length && ps[k].end - t < fade) {
          lib = slerpArrays(lib, poseFor(ps[k + 1].pose), 1 - (ps[k].end - t) / fade);
        }
      }
      const tracked = FINGER_BONES[s].map((b) => getLocal(a, f, b));
      const w = smoothstep(0.45, 0.75, conf[f]);
      handSource[s][f] = w >= 0.5 ? 0 : 1;
      fingerTarget[s].push(slerpArrays(lib, tracked, w));
    }
  }

  // --- contacts
  const contacts: ContactSpan[] = [];
  const props: PropTrack[] = [];
  const planProps = plan?.props ?? [];
  const added = inp.edits.added;
  const ikTargets: Record<Side, (Vector3 | null)[]> = { L: new Array(n).fill(null), R: new Array(n).fill(null) };
  const ikWeight: Record<Side, Float64Array> = { L: new Float64Array(n), R: new Float64Array(n) };
  const gripOverride: Record<Side, (Quaternion[] | null)[]> = { L: new Array(n).fill(null), R: new Array(n).fill(null) };
  const ramp = Math.max(2, Math.round(fps * 0.12));
  const minSpan = Math.max(2, Math.round(fps * 0.2));

  const propCount = Math.max(planProps.length, ...added.map((x) => x.prop + 1), 0);
  for (let pi = 0; pi < propCount; pi++) {
    const pp = planProps[pi];
    const tpl = pp ? PROP_TEMPLATES[pp.template] : undefined;
    if (!tpl) continue;
    const pointPos = (id: string, def: Vec3): Vec3 => inp.edits.moved[`${pi}:${id}`] ?? def;
    const views: PropPointView[] = tpl.points.map((p) => ({
      id: p.id,
      label: p.label,
      pos: pointPos(p.id, p.pos),
      side: p.side,
      limb: p.limb,
      active: false,
      added: false,
    }));
    // contact requests: (point, side, frame intervals, grip, diameter)
    const req: { point: string; side: Side; iv: [number, number][]; grip: HandPoseId; diameter?: number; pos: Vec3 }[] = [];
    for (const c of pp?.contacts ?? []) {
      const side: Side = c.hand === 'left' ? 'L' : 'R';
      const def = tpl.points.find((p) => p.id === c.point);
      if (!def) continue;
      let iv: [number, number][] = phases[side]
        .filter((ph) => c.phases.includes(ph.name))
        .map((ph) => [Math.round(ph.start * fps), Math.min(n, Math.round(ph.end * fps))]);
      if (!iv.length) iv = [[Math.round(inp.motionStart * fps), n]];
      // a phase cut by the clip end can leave a few frames: too short to read as a grip
      iv = mergeIntervals(iv).filter(([s0, s1]) => s1 - s0 >= minSpan);
      if (tpl.attach !== 'held') {
        // refine: contact while the wrist rests (relative to the prop frame)
        const sp = tpl.attach === 'root' ? speed(wrist[side], hipsPos) : wristSpeed[side];
        const refined: [number, number][] = [];
        for (const [s0, s1] of iv) {
          let f = s0;
          while (f < s1) {
            if (sp[f] >= 0.35) {
              f++;
              continue;
            }
            let e = f;
            while (e < s1 && sp[e] < 0.45) e++;
            if (e - f >= Math.round(fps * 0.15)) refined.push([f, e]);
            f = e;
          }
        }
        if (refined.length) iv = mergeIntervals(refined);
      }
      req.push({ point: c.point, side, iv, grip: def.grip, diameter: def.diameter, pos: pointPos(def.id, def.pos) });
      const v = views.find((x) => x.id === c.point);
      if (v) v.active = true;
    }
    for (const ad of added.filter((x) => x.prop === pi)) {
      const s0 = Math.max(0, Math.round(ad.start * fps));
      const s1 = Math.min(n, Math.round(ad.end * fps));
      req.push({ point: ad.id, side: ad.side, iv: [[s0, s1]], grip: ad.grip, diameter: 0.035, pos: ad.pos });
      views.push({ id: ad.id, label: 'Добавленная точка', pos: ad.pos, side: ad.side, limb: 'hand', active: true, added: true });
    }

    const xf = new Float32Array(n * 7);
    const setXf = (f: number, m: Matrix4) => {
      const p = new Vector3();
      const q = new Quaternion();
      m.decompose(p, q, new Vector3());
      xf.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], f * 7);
    };
    const local = (v: Vec3) => new Vector3(v[0], v[1], v[2]);
    const contactFrames = (r: (typeof req)[number]) => r.iv.flatMap(([s0, s1]) => Array.from({ length: s1 - s0 }, (_, i) => s0 + i));
    const yawPlace = (tpl.placement[3] * Math.PI) / 180;

    if (tpl.attach === 'root' || tpl.attach === 'world') {
      let offset = new Vector3();
      let worldM = new Matrix4();
      if (tpl.attach === 'root') {
        let cnt = 0;
        for (const r of req)
          for (const f of contactFrames(r)) {
            const inv = rootFrame(f).invert();
            offset.add(palm[r.side][f].clone().applyMatrix4(inv).sub(local(r.pos)));
            cnt++;
          }
        if (cnt) offset.divideScalar(cnt);
        else offset.set(tpl.placement[0], tpl.placement[1], tpl.placement[2]);
        for (let f = 0; f < n; f++) setXf(f, rootFrame(f).multiply(new Matrix4().makeTranslation(offset.x, offset.y, offset.z)));
      } else {
        const firstF = req.length ? Math.min(...req.map((r) => r.iv[0]?.[0] ?? n)) : Math.round(inp.motionStart * fps);
        const f0 = Math.min(n - 1, Math.max(0, firstF));
        const q = new Quaternion().setFromAxisAngle(UP, yawS[f0] + yawPlace);
        const t = new Vector3();
        let cnt = 0;
        for (const r of req)
          for (const f of contactFrames(r)) {
            t.add(palm[r.side][f].clone().sub(local(r.pos).applyQuaternion(q)));
            cnt++;
          }
        if (cnt) t.divideScalar(cnt);
        else {
          t.set(tpl.placement[0], 0, tpl.placement[2]).applyQuaternion(new Quaternion().setFromAxisAngle(UP, yawS[f0]));
          t.add(new Vector3(hipsPos[f0].x, 0, hipsPos[f0].z));
        }
        if (cnt) t.y = Math.max(0, t.y); // furniture stands on the floor
        if (cnt && tpl.id !== 'door_handle') t.y = 0;
        worldM = new Matrix4().compose(t, q, new Vector3(1, 1, 1));
        for (let f = 0; f < n; f++) setXf(f, worldM);
      }
      // IK: wrists onto the contact points
      for (const r of req) {
        for (const [s0, s1] of r.iv) {
          for (let f = Math.max(0, s0 - ramp); f < Math.min(n, s1 + ramp); f++) {
            let w = 1;
            if (f < s0) w = 1 - (s0 - f) / (ramp + 1);
            else if (f >= s1) w = 1 - (f - s1 + 1) / (ramp + 1);
            w = w * w * (3 - 2 * w);
            const m = new Matrix4().fromArray(composeArr(xf, f));
            const target = local(r.pos).applyMatrix4(m);
            const wristTarget = target.sub(palm[r.side][f].clone().sub(wrist[r.side][f]));
            if (w >= ikWeight[r.side][f]) {
              ikWeight[r.side][f] = w;
              ikTargets[r.side][f] = wristTarget;
            }
            if (f >= s0 && f < s1) {
              gripOverride[r.side][f] = gripLocalsFor(r.side, r.grip, r.diameter, H);
              handSource[r.side][f] = 2;
            }
          }
        }
        contacts.push(...r.iv.map(([s0, s1]) => ({ prop: pi, point: r.point, side: r.side, start: s0, end: s1, kind: tpl.attach })));
      }
    } else {
      // held prop: follows the hand(s) while gripped
      const holdFrames = new Int8Array(n); // 0 none, 1 left, 2 right, 3 both
      for (const r of req) for (const f of contactFrames(r)) holdFrames[f] |= r.side === 'L' ? 1 : 2;
      const gripReq: Record<Side, (typeof req)[number] | undefined> = {
        L: req.find((r) => r.side === 'L'),
        R: req.find((r) => r.side === 'R'),
      };
      const xfFor = (f: number, mode: number): Matrix4 => {
        if (mode === 3) {
          const mid = palm.L[f].clone().add(palm.R[f]).multiplyScalar(0.5);
          const xAxis = palm.L[f].clone().sub(palm.R[f]);
          xAxis.y = 0;
          if (xAxis.lengthSq() < 1e-6) xAxis.set(1, 0, 0);
          xAxis.normalize();
          const zAxis = new Vector3().crossVectors(xAxis, UP).normalize();
          const rot = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(xAxis, UP, zAxis));
          const pts = req.map((r) => local(r.pos));
          const c = pts.reduce((acc, p) => acc.add(p), new Vector3()).divideScalar(Math.max(1, pts.length));
          const t = mid.sub(c.applyQuaternion(rot));
          return new Matrix4().compose(t, rot, new Vector3(1, 1, 1));
        }
        const side: Side = mode === 1 ? 'L' : 'R';
        const r = gripReq[side]!;
        const d = r.diameter ?? 0.07;
        const axis = gripAxisLocal(side, d, H);
        const rotLocal = new Quaternion().setFromEuler(new Euler(Math.PI / 2, 0, 0));
        const tLocal = axis.clone().sub(local(r.pos).applyQuaternion(rotLocal));
        const hand = new Matrix4().compose(wrist[side][f], handRot[side][f], new Vector3(1, 1, 1));
        return hand.multiply(new Matrix4().compose(tLocal, rotLocal, new Vector3(1, 1, 1)));
      };
      let firstHeld = -1;
      let lastHeld = -1;
      for (let f = 0; f < n; f++)
        if (holdFrames[f]) {
          if (firstHeld < 0) firstHeld = f;
          lastHeld = f;
        }
      if (firstHeld < 0) {
        // never gripped: rest at the default placement in front of the character
        const f0 = Math.min(n - 1, Math.round(inp.motionStart * fps));
        const q = new Quaternion().setFromAxisAngle(UP, yawS[f0]);
        const t = new Vector3(tpl.placement[0], tpl.placement[1], tpl.placement[2]).applyQuaternion(q).add(new Vector3(hipsPos[f0].x, 0, hipsPos[f0].z));
        const m = new Matrix4().compose(t, q, new Vector3(1, 1, 1));
        for (let f = 0; f < n; f++) setXf(f, m);
      } else {
        let lastM = xfFor(firstHeld, holdFrames[firstHeld] === 3 ? 3 : holdFrames[firstHeld]);
        for (let f = 0; f < n; f++) {
          if (holdFrames[f]) {
            lastM = xfFor(f, holdFrames[f]);
            setXf(f, lastM);
          } else if (f < firstHeld) setXf(f, lastM);
        }
        // after the last release: fly if thrown, otherwise stay where it was put down
        const releaseF = lastHeld;
        if (releaseF < n - 1) {
          const p0 = new Vector3(xf[releaseF * 7], xf[releaseF * 7 + 1], xf[releaseF * 7 + 2]);
          const pPrev = new Vector3(xf[Math.max(0, releaseF - 2) * 7], xf[Math.max(0, releaseF - 2) * 7 + 1], xf[Math.max(0, releaseF - 2) * 7 + 2]);
          const vel = p0.clone().sub(pPrev).multiplyScalar(fps / Math.max(1, releaseF - Math.max(0, releaseF - 2)));
          const q = new Quaternion(xf[releaseF * 7 + 3], xf[releaseF * 7 + 4], xf[releaseF * 7 + 5], xf[releaseF * 7 + 6]);
          const thrown = vel.length() > 1.0;
          const p = p0.clone();
          const dt = 1 / fps;
          let landed = !thrown;
          for (let f = releaseF + 1; f < n; f++) {
            if (!landed) {
              vel.y -= 9.81 * dt;
              p.addScaledVector(vel, dt);
              if (p.y <= 0) {
                p.y = 0;
                landed = true;
              }
            }
            xf.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], f * 7);
          }
        }
      }
      for (const r of req) {
        for (const f of contactFrames(r)) {
          gripOverride[r.side][f] = gripLocalsFor(r.side, r.grip, r.diameter, H);
          handSource[r.side][f] = 2;
        }
        contacts.push(...r.iv.map(([s0, s1]) => ({ prop: pi, point: r.point, side: r.side, start: s0, end: s1, kind: tpl.attach })));
      }
    }
    props.push({ index: pi, template: tpl.id, label: pp?.label || tpl.label, attach: tpl.attach, xf, points: views });
  }

  // --- write fingers (with grip cross-fades) and apply IK
  for (const s of ['L', 'R'] as Side[]) {
    const gripW = new Float64Array(n);
    for (let f = 0; f < n; f++) gripW[f] = gripOverride[s][f] ? 1 : 0;
    const gw = movingAverage(gripW, Math.max(3, Math.round(fps * 0.12)) | 1);
    let lastGrip: Quaternion[] | null = null;
    for (let f = 0; f < n; f++) {
      if (gripOverride[s][f]) lastGrip = gripOverride[s][f];
      let target = fingerTarget[s][f];
      const g = gripOverride[s][f] ?? lastGrip;
      if (g && gw[f] > 0.001) target = slerpArrays(target, g, Math.min(1, gw[f] * (gripOverride[s][f] ? 1 : 1)));
      FINGER_BONES[s].forEach((b, i) => setLocal(a, f, b, target[i]));
    }
    const arm = bi(sideName(s, 'Arm'));
    const fore = bi(sideName(s, 'ForeArm'));
    const hand = bi(sideName(s, 'Hand'));
    for (let f = 0; f < n; f++) {
      const t = ikTargets[s][f];
      if (t) twoBoneIK(a, f, arm, fore, hand, t, ikWeight[s][f]);
    }
  }
  return { anim: a, handSource, phases, props, contacts };
}

function composeArr(xf: Float32Array, f: number): number[] {
  const m = new Matrix4().compose(
    new Vector3(xf[f * 7], xf[f * 7 + 1], xf[f * 7 + 2]),
    new Quaternion(xf[f * 7 + 3], xf[f * 7 + 4], xf[f * 7 + 5], xf[f * 7 + 6]),
    new Vector3(1, 1, 1),
  );
  return m.toArray();
}

const gripCache = new Map<string, Quaternion[]>();
function gripLocalsFor(s: Side, grip: HandPoseId, diameter: number | undefined, H: number): Quaternion[] {
  const key = `${s}:${grip}:${diameter ?? 0}:${H.toFixed(3)}`;
  if (!gripCache.has(key)) {
    const fit = (grip === 'cylinder' || grip === 'bar') && diameter ? fittedGrip(s, diameter, H, 'fist') : poseLocals(s, grip);
    gripCache.set(key, fit);
  }
  return gripCache.get(key)!;
}

/** Prop transform at frame f as a Matrix4. */
export function propMatrix(p: PropTrack, f: number): Matrix4 {
  const ff = Math.max(0, Math.min(p.xf.length / 7 - 1, f));
  return new Matrix4().fromArray(composeArr(p.xf, ff));
}
