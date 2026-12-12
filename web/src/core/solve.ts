// Orchestration of the processing steps after landmark detection:
// clean-up -> world frame and scale -> retarget -> root -> feet -> 30 fps -> hands pass -> report.
import { Quaternion, Vector3 } from 'three';
import type { RawCapture } from './capture';
import { Animation, createAnimation, makeContinuous, resample, setLocal } from './animation';
import { BONE_COUNT, Side, restHipsHeight } from './skeleton';
import { fillGaps, filterInterleaved, oneEuroZeroPhase } from './filters';
import { CalibrationInfo, TEMPLATE_BODY_LENGTH, applyRot, computeWorldFrame, detectCalibration, focalPx, mpBodyLength, solveTranslation } from './root';
import { FrameInput, HandInput, globalsToLocals, solveGlobals } from './retarget';
import { groundAndLockFeet } from './feet';
import { ContactEdits, HandsPassResult, runHandsPass } from './handsPass';
import { QualityReport, buildReport } from './quality';
import { KEY_BODY } from './landmarks';
import type { ShootingPlan } from '../plan/schema';

export interface SolveOptions {
  /** user-provided body height in metres, or null */
  heightOverride: number | null;
  /** camera height from the shooting plan, metres */
  cameraHeight: number | null;
  /** assumed field of view along the long side of the frame */
  fovLongDeg: number;
  footLock: boolean;
  plan: ShootingPlan | null;
  edits: ContactEdits;
}

export const OUTPUT_FPS = 30;

export interface BodySolve {
  base: Animation;
  fps: number;
  /** capture time (s) of output frame 0 */
  t0: number;
  fingerConf: Record<Side, Float32Array>;
  bodyConf: Float32Array;
  limbFill: Record<'armL' | 'armR' | 'legL' | 'legR', Uint8Array>;
  footLocked: Record<Side, Uint8Array>;
  footContact: Record<Side, Uint8Array>;
  calib: CalibrationInfo & { startS: number; endS: number };
  motionStart: number;
  height: number;
  heightSource: 'user' | 'camera' | 'default';
  notes: string[];
}

export interface FullSolve {
  body: BodySolve;
  hands: HandsPassResult;
  report: QualityReport;
}

const LIMBS = { armL: [11, 13, 15], armR: [12, 14, 16], legL: [23, 25, 27], legR: [24, 26, 28] } as const;
const DEFAULT_HEIGHT = 1.72;

export function solveBody(cap: RawCapture, opts: SolveOptions): BodySolve {
  const n = cap.times.length;
  if (n < 3) throw new Error('Слишком короткое видео: меньше трёх кадров с позой.');
  const fps = cap.sampleFps;
  const dt = 1 / fps;
  const notes: string[] = [];
  const world = Float64Array.from(cap.poseWorld);
  const image = Float64Array.from(cap.poseImage);
  const vis = Float64Array.from(cap.poseVis);
  for (let f = 0; f < n; f++) if (!cap.posePresent[f]) for (let i = 0; i < 33; i++) vis[f * 33 + i] = 0;
  const rawVis = vis.slice();
  const present = cap.posePresent.reduce((a, b) => a + b, 0);
  if (present < Math.max(3, n * 0.2)) throw new Error('Человек найден меньше чем в 20% кадров. Переснимите видео так, чтобы человек был виден целиком.');

  // 1. gaps and smoothing
  const maxGap = Math.round(fps * 0.5);
  const fill: Uint8Array[] = [];
  for (let i = 0; i < 33; i++) {
    fill.push(fillGaps(world, vis, n, 33, i, 3, 0.5, maxGap));
    fillGaps(image, vis, n, 33, i, 2, 0.5, maxGap);
  }
  filterInterleaved(world, n, 33, 3, dt, { minCutoff: 1.0, beta: 1.5, dCutoff: 1.0 });
  filterInterleaved(image, n, 33, 2, dt, { minCutoff: 1.0, beta: 4.0, dCutoff: 1.0 });

  const handW: Record<Side, Float64Array> = { L: Float64Array.from(cap.hands.L.world), R: Float64Array.from(cap.hands.R.world) };
  const handScore: Record<Side, Float64Array> = { L: Float64Array.from(cap.hands.L.score), R: Float64Array.from(cap.hands.R.score) };
  for (const s of ['L', 'R'] as Side[]) {
    const conf21 = new Float64Array(n * 21);
    for (let f = 0; f < n; f++) for (let i = 0; i < 21; i++) conf21[f * 21 + i] = handScore[s][f];
    for (let i = 0; i < 21; i++) fillGaps(handW[s], conf21, n, 21, i, 3, 0.5, Math.round(fps * 0.25));
    filterInterleaved(handW[s], n, 21, 3, dt, { minCutoff: 1.5, beta: 2.0, dCutoff: 1.0 });
  }

  // 2. calibration, world frame, scale
  const calib = detectCalibration(world, vis, image, cap.times, fps);
  notes.push(...calib.notes);
  const calFrames: number[] = [];
  if (calib.quality !== 'none') for (let f = calib.start; f < calib.end; f++) calFrames.push(f);
  else for (let f = calib.start; f < Math.min(n, calib.start + Math.round(fps * 0.5)); f++) calFrames.push(f);
  const M = computeWorldFrame(world, calFrames);
  const mpLen = mpBodyLength(world, calFrames.length ? calFrames : [0]);
  const focal = focalPx(cap.video.width, cap.video.height, opts.fovLongDeg);

  const solveRoot = (H: number) => {
    const k = (TEMPLATE_BODY_LENGTH * H) / Math.max(1e-6, mpLen);
    const T: (Vector3 | null)[] = [];
    for (let f = 0; f < n; f++) T.push(solveTranslation(world, image, vis, f, k, cap.video.width, cap.video.height, focal));
    return { k, T };
  };

  let height = opts.heightOverride ?? DEFAULT_HEIGHT;
  let heightSource: BodySolve['heightSource'] = opts.heightOverride ? 'user' : 'default';
  let { k, T } = solveRoot(height);
  if (!opts.heightOverride && opts.cameraHeight && calib.quality !== 'none') {
    const ys: number[] = [];
    for (const f of calFrames) {
      if (!T[f]) continue;
      let low = Infinity;
      for (const i of [29, 30, 31, 32]) {
        const p = new Vector3(T[f]!.x + world[(f * 33 + i) * 3] * k, T[f]!.y + world[(f * 33 + i) * 3 + 1] * k, T[f]!.z + world[(f * 33 + i) * 3 + 2] * k).applyMatrix4(M);
        low = Math.min(low, p.y);
      }
      ys.push(low);
    }
    if (ys.length) {
      const camPred = -ys.reduce((a, b) => a + b, 0) / ys.length + 0.015;
      const est = (height * opts.cameraHeight) / Math.max(0.1, camPred);
      if (est >= 1.4 && est <= 2.1) {
        height = est;
        heightSource = 'camera';
        ({ k, T } = solveRoot(height));
      } else notes.push('Рост по калибровке не определился (камера стояла не на высоте из плана?): взят рост по умолчанию 172 см.');
    }
  }

  // 3. root trajectory in the world frame
  const rootW: number[][] = [[], [], []];
  let lastGood: Vector3 | null = null;
  const tw: (Vector3 | null)[] = T.map((t) => (t ? applyRot(M, t.x, t.y, t.z) : null));
  const firstGood = tw.find((t) => t) ?? new Vector3(0, 0, -3);
  for (let f = 0; f < n; f++) {
    const t: Vector3 = tw[f] ?? lastGood ?? firstGood;
    lastGood = t;
    rootW[0].push(t.x);
    rootW[1].push(t.y);
    rootW[2].push(t.z);
  }
  const rs = rootW.map((axis) => oneEuroZeroPhase(axis, dt, { minCutoff: 0.6, beta: 0.8, dCutoff: 1.0 }));
  const origin = new Vector3(rs[0][calib.start], 0, rs[2][calib.start]);

  // 4. per-frame retarget
  const sample = createAnimation(n, fps, height);
  const G = Array.from({ length: BONE_COUNT }, () => new Quaternion());
  const Lq = Array.from({ length: BONE_COUNT }, () => new Quaternion());
  const fingerConfS: Record<Side, Float32Array> = { L: new Float32Array(n), R: new Float32Array(n) };
  const hipsOffset = restHipsHeight(height) - 0.525 * height;
  const P = Array.from({ length: 33 }, () => new Vector3());
  for (let f = 0; f < n; f++) {
    for (let i = 0; i < 33; i++) applyRot(M, world[(f * 33 + i) * 3] * k, world[(f * 33 + i) * 3 + 1] * k, world[(f * 33 + i) * 3 + 2] * k, P[i]);
    const hands: FrameInput['hands'] = { L: null, R: null };
    for (const s of ['L', 'R'] as Side[]) {
      const sc = handScore[s][f];
      if (sc >= 0.5) {
        const pts: Vector3[] = [];
        for (let i = 0; i < 21; i++) pts.push(applyRot(M, handW[s][(f * 21 + i) * 3], handW[s][(f * 21 + i) * 3 + 1], handW[s][(f * 21 + i) * 3 + 2]));
        hands[s] = { pts, conf: sc } as HandInput;
      }
    }
    const fc = solveGlobals({ P, vis: vis.subarray(f * 33, f * 33 + 33), hands }, G);
    fingerConfS.L[f] = fc.L;
    fingerConfS.R[f] = fc.R;
    globalsToLocals(G, Lq);
    for (let b = 0; b < BONE_COUNT; b++) setLocal(sample, f, b, Lq[b]);
    const hip = new Vector3(rs[0][f] - origin.x, rs[1][f], rs[2][f] - origin.z);
    hip.add(new Vector3(0, hipsOffset, 0).applyQuaternion(G[0]));
    sample.root.set([hip.x, hip.y, hip.z], f * 3);
  }
  makeContinuous(sample);

  // 5. floor and feet
  const feet = groundAndLockFeet(sample, { lock: opts.footLock });
  if (!feet.grounded) notes.push('Стопы почти не касаются пола (велостанок, сидя?): высота взята от самой нижней точки стоп.');

  // 6. 30 fps
  const t0 = cap.times[0];
  const base = resample(sample, cap.times, OUTPUT_FPS, t0, cap.times[n - 1]);
  const m = base.frames;
  const nearest = (i: number) => {
    const t = t0 + i / OUTPUT_FPS;
    return Math.min(n - 1, Math.max(0, Math.round((t - t0) * fps)));
  };
  const fingerConf: Record<Side, Float32Array> = { L: new Float32Array(m), R: new Float32Array(m) };
  const bodyConf = new Float32Array(m);
  const limbFill = { armL: new Uint8Array(m), armR: new Uint8Array(m), legL: new Uint8Array(m), legR: new Uint8Array(m) };
  const footLocked: Record<Side, Uint8Array> = { L: new Uint8Array(m), R: new Uint8Array(m) };
  const footContact: Record<Side, Uint8Array> = { L: new Uint8Array(m), R: new Uint8Array(m) };
  for (let i = 0; i < m; i++) {
    const f = nearest(i);
    fingerConf.L[i] = fingerConfS.L[f];
    fingerConf.R[i] = fingerConfS.R[f];
    let c = 0;
    for (const j of KEY_BODY) c += rawVis[f * 33 + j];
    bodyConf[i] = c / KEY_BODY.length;
    for (const [k2, idx] of Object.entries(LIMBS)) {
      limbFill[k2 as keyof typeof limbFill][i] = Math.max(...idx.map((j) => fill[j][f]));
    }
    for (const s of ['L', 'R'] as Side[]) {
      footLocked[s][i] = feet.locked[s][f];
      footContact[s][i] = feet.contact[s][f];
    }
  }
  const motionStart = Math.max(0, cap.times[calib.motionStart] - t0);
  return {
    base,
    fps: OUTPUT_FPS,
    t0,
    fingerConf,
    bodyConf,
    limbFill,
    footLocked,
    footContact,
    calib: { ...calib, startS: cap.times[calib.start] - t0, endS: cap.times[Math.min(n - 1, calib.end)] - t0 },
    motionStart,
    height,
    heightSource,
    notes,
  };
}

export function solveHands(body: BodySolve, plan: ShootingPlan | null, edits: ContactEdits): { hands: HandsPassResult; report: QualityReport } {
  const hands = runHandsPass({ base: body.base, fingerConf: body.fingerConf, plan, edits, motionStart: body.motionStart });
  const notes = [...body.notes];
  notes.unshift(
    body.heightSource === 'user'
      ? `Рост задан вручную: ${Math.round(body.height * 100)} см.`
      : body.heightSource === 'camera'
        ? `Рост оценён по калибровочной позе и высоте камеры: ≈${Math.round(body.height * 100)} см.`
        : `Рост взят по умолчанию: ${Math.round(body.height * 100)} см.`,
  );
  const report = buildReport(
    { fps: body.fps, frames: body.base.frames, conf: body.bodyConf, limbFill: body.limbFill, footLocked: body.footLocked },
    hands,
    notes,
  );
  return { hands, report };
}

export function solveAll(cap: RawCapture, opts: SolveOptions): FullSolve {
  const body = solveBody(cap, opts);
  const { hands, report } = solveHands(body, opts.plan, opts.edits);
  return { body, hands, report };
}
