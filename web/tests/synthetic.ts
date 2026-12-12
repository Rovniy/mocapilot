// Synthetic MediaPipe-like capture generated from the template skeleton with known poses.
import { Euler, Quaternion, Vector3 } from 'three';
import { Animation, createAnimation, fk, makePose, setLocal } from '../src/core/animation';
import { BONE_COUNT, bi } from '../src/core/skeleton';
import type { RawCapture } from '../src/core/capture';
import { emptyHandTrack } from '../src/core/capture';

const D = Math.PI / 180;
export function eul(x: number, y: number, z: number) {
  return new Quaternion().setFromEuler(new Euler(x * D, y * D, z * D, 'XYZ'));
}

/** A walking-in-place-ish motion with arm swings, a torso twist and a head turn. */
export function makeTruthAnimation(frames: number, fps: number, height: number): Animation {
  const a = createAnimation(frames, fps, height);
  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    const ph = Math.max(0, t - 1.0) * 2 * Math.PI * 0.8; // 1 s calibration standing still
    const s = Math.sin(ph);
    const c = Math.cos(ph);
    const amp = t < 1.0 ? 0 : 1;
    setLocal(a, f, bi('Hips'), eul(5 * s * amp, 10 * s * amp, 0));
    setLocal(a, f, bi('Spine1'), eul(0, -6 * s * amp, 0));
    setLocal(a, f, bi('Head'), eul(8 * c * amp, 20 * s * amp, 0));
    // arms: lowered to the sides (A-pose-ish) and swinging, elbows bending
    setLocal(a, f, bi('LeftArm'), eul(0, 25 * s * amp, -70));
    setLocal(a, f, bi('RightArm'), eul(0, 25 * s * amp, 70));
    setLocal(a, f, bi('LeftForeArm'), eul(0, -(20 + 40 * (0.5 + 0.5 * s) * amp), 0));
    setLocal(a, f, bi('RightForeArm'), eul(0, 20 + 40 * (0.5 - 0.5 * s) * amp, 0));
    setLocal(a, f, bi('LeftUpLeg'), eul(-30 * Math.max(0, s) * amp, 0, 0));
    setLocal(a, f, bi('LeftLeg'), eul(50 * Math.max(0, s) * amp, 0, 0));
    setLocal(a, f, bi('RightUpLeg'), eul(-30 * Math.max(0, -s) * amp, 0, 0));
    setLocal(a, f, bi('RightLeg'), eul(50 * Math.max(0, -s) * amp, 0, 0));
    a.root.set([0.3 * Math.max(0, t - 1.0), 0.555 * height, 0], f * 3);
  }
  return a;
}

/** Map skeleton joints to MediaPipe pose landmark positions (world, Y up) for one frame. */
function landmarksFromPose(a: Animation, f: number): Vector3[] {
  const P = fk(a, f, makePose());
  const H = a.height;
  const at = (n: string) => P.pos[bi(n)].clone();
  const local = (n: string, v: [number, number, number]) => new Vector3(...v).multiplyScalar(H).applyQuaternion(P.rot[bi(n)]).add(P.pos[bi(n)]);
  const L: Vector3[] = new Array(33);
  const head = (v: [number, number, number]) => local('Head', v);
  L[0] = head([0, 0.035, 0.06]);
  L[1] = head([0.012, 0.048, 0.055]);
  L[2] = head([0.02, 0.048, 0.052]);
  L[3] = head([0.028, 0.048, 0.048]);
  L[4] = head([-0.012, 0.048, 0.055]);
  L[5] = head([-0.02, 0.048, 0.052]);
  L[6] = head([-0.028, 0.048, 0.048]);
  L[7] = head([0.045, 0.045, 0.0]);
  L[8] = head([-0.045, 0.045, 0.0]);
  L[9] = head([0.015, 0.015, 0.055]);
  L[10] = head([-0.015, 0.015, 0.055]);
  L[11] = at('LeftArm');
  L[12] = at('RightArm');
  L[13] = at('LeftForeArm');
  L[14] = at('RightForeArm');
  L[15] = at('LeftHand');
  L[16] = at('RightHand');
  L[17] = at('LeftHandPinky1');
  L[18] = at('RightHandPinky1');
  L[19] = at('LeftHandIndex1');
  L[20] = at('RightHandIndex1');
  L[21] = at('LeftHandThumb2');
  L[22] = at('RightHandThumb2');
  L[23] = at('LeftUpLeg');
  L[24] = at('RightUpLeg');
  L[25] = at('LeftLeg');
  L[26] = at('RightLeg');
  L[27] = at('LeftFoot');
  L[28] = at('RightFoot');
  L[29] = local('LeftFoot', [0, -0.03, -0.025]);
  L[30] = local('RightFoot', [0, -0.03, -0.025]);
  L[31] = at('LeftToe_End');
  L[32] = at('RightToe_End');
  return L;
}

/**
 * Synthetic capture: the character faces the camera placed at distance d on +Z, at camera height ch.
 * MediaPipe axes: x right (image), y down, z away from camera. The person's left (+X world) is image right.
 */
export function makeCapture(truth: Animation, opts: { distance: number; cameraHeight: number; width: number; height: number; fovLong: number; noise?: number }): RawCapture {
  const n = truth.frames;
  const fps = truth.fps;
  const focal = Math.max(opts.width, opts.height) / 2 / Math.tan((opts.fovLong * Math.PI) / 360);
  const cap: RawCapture = {
    version: 1,
    video: { width: opts.width, height: opts.height, duration: n / fps, fps, rotation: 0, codec: 'avc1', fileName: 'synthetic.mp4', fileSize: 0 },
    sampleFps: fps,
    times: Array.from({ length: n }, (_, i) => (i + 0.5) / fps),
    poseWorld: [],
    poseImage: [],
    poseVis: [],
    posePresent: [],
    hands: { L: emptyHandTrack(n), R: emptyHandTrack(n) },
    model: 'synthetic',
  };
  let seed = 1;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647 - 0.5;
  };
  for (let f = 0; f < n; f++) {
    const L = landmarksFromPose(truth, f);
    const hipC = L[23].clone().add(L[24]).multiplyScalar(0.5);
    for (let i = 0; i < 33; i++) {
      const w = L[i].clone().sub(hipC);
      // world (Y up, person faces +Z toward the camera) -> camera axes (x right, y down, z away)
      // camera looks along -Z, image right == world +X
      cap.poseWorld.push(w.x + (opts.noise ?? 0) * rnd(), -w.y + (opts.noise ?? 0) * rnd(), -w.z + (opts.noise ?? 0) * rnd());
      // camera at (0, ch, d) looking at -Z
      const pc = new Vector3(L[i].x, L[i].y - opts.cameraHeight, opts.distance - L[i].z); // x right, y up, z depth
      const u = (focal * pc.x) / pc.z / opts.width + 0.5;
      const v = (-focal * pc.y) / pc.z / opts.height + 0.5;
      cap.poseImage.push(u, v);
      cap.poseVis.push(0.95);
    }
    cap.posePresent.push(1);
  }
  void BONE_COUNT;
  return cap;
}
