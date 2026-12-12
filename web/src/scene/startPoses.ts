// Start poses for the plan scene, described as local bone rotations (Euler XYZ, degrees) from the
// Mixamo T-pose rest. Rest axes: character faces +Z, left is +X, up is +Y.
import * as THREE from 'three';
import { BONE_COUNT, BONE_INDEX, restHipsHeight } from '../core/skeleton';
import { FINGER_BONES, poseLocals } from '../core/hands';
import type { StartPoseId } from '../core/library';
import type { HandPoseId } from '../core/library';

type E = [number, number, number];
interface PoseDef {
  bones: Record<string, E>;
  hips?: [number, number, number]; // offset from standing hips, in units of body height
  hands?: [HandPoseId, HandPoseId];
}

// arms down: left arm rotates -Z, right arm +Z
const ARMS_DOWN: Record<string, E> = { LeftArm: [0, 0, -72], RightArm: [0, 0, 72], LeftForeArm: [0, -8, 0], RightForeArm: [0, 8, 0] };

const DEFS: Record<StartPoseId, PoseDef> = {
  stand: { bones: { ...ARMS_DOWN }, hands: ['relaxed', 'relaxed'] },
  t_pose: { bones: {}, hands: ['open', 'open'] },
  walk: {
    bones: { ...ARMS_DOWN, LeftArm: [0, 18, -72], RightArm: [0, 18, 72], LeftUpLeg: [-22, 0, 0], RightUpLeg: [14, 0, 0], RightLeg: [12, 0, 0], LeftLeg: [6, 0, 0], RightFoot: [-10, 0, 0] },
    hands: ['relaxed', 'relaxed'],
  },
  run: {
    bones: { Spine: [8, 0, 0], LeftArm: [0, 40, -70], RightArm: [0, -30, 70], LeftForeArm: [0, -80, 0], RightForeArm: [0, 80, 0], LeftUpLeg: [-45, 0, 0], LeftLeg: [70, 0, 0], RightUpLeg: [20, 0, 0], RightLeg: [35, 0, 0] },
    hips: [0, -0.03, 0],
    hands: ['fist', 'fist'],
  },
  sit_bike: {
    bones: { Spine: [22, 0, 0], Spine1: [8, 0, 0], Neck: [-15, 0, 0], Head: [-12, 0, 0], LeftArm: [0, 50, -40], RightArm: [0, -50, 40], LeftForeArm: [0, -20, 0], RightForeArm: [0, 20, 0], LeftUpLeg: [-65, 0, 4], LeftLeg: [70, 0, 0], RightUpLeg: [-30, 0, -4], RightLeg: [55, 0, 0] },
    hips: [0, -0.03, -0.09],
    hands: ['bar', 'bar'],
  },
  sit_chair: {
    bones: { ...ARMS_DOWN, LeftArm: [0, 30, -70], RightArm: [0, -30, 70], LeftForeArm: [0, -40, 0], RightForeArm: [0, 40, 0], LeftUpLeg: [-90, 0, 3], RightUpLeg: [-90, 0, -3], LeftLeg: [90, 0, 0], RightLeg: [90, 0, 0] },
    hips: [0, -0.29, -0.02],
    hands: ['relaxed', 'relaxed'],
  },
  crouch: {
    bones: { Spine: [25, 0, 0], Neck: [-15, 0, 0], ...{ LeftArm: [0, 45, -60], RightArm: [0, -45, 60], LeftForeArm: [0, -30, 0], RightForeArm: [0, 30, 0] }, LeftUpLeg: [-95, 0, 8], RightUpLeg: [-95, 0, -8], LeftLeg: [120, 0, 0], RightLeg: [120, 0, 0], LeftFoot: [-25, 0, 0], RightFoot: [-25, 0, 0] },
    hips: [0, -0.24, -0.06],
    hands: ['relaxed', 'relaxed'],
  },
  reach_forward: { bones: { ...ARMS_DOWN, RightArm: [0, -80, 10], RightForeArm: [0, 10, 0], Spine: [6, 0, 0] }, hands: ['relaxed', 'open'] },
  jump_ready: {
    bones: { Spine: [25, 0, 0], Neck: [-10, 0, 0], LeftArm: [0, -45, -60], RightArm: [0, 45, 60], LeftUpLeg: [-45, 0, 0], RightUpLeg: [-45, 0, 0], LeftLeg: [70, 0, 0], RightLeg: [70, 0, 0], LeftFoot: [-20, 0, 0], RightFoot: [-20, 0, 0] },
    hips: [0, -0.08, -0.04],
    hands: ['open', 'open'],
  },
  throw_ready: {
    bones: { Spine: [0, -25, 0], Spine1: [0, -10, 0], LeftArm: [0, -60, -20], LeftForeArm: [0, -10, 0], RightArm: [0, 30, -10], RightForeArm: [0, 100, 0], LeftUpLeg: [-15, 0, 0], RightUpLeg: [10, 0, 0], RightLeg: [12, 0, 0] },
    hands: ['open', 'ball'],
  },
  hands_on_hips: { bones: { LeftArm: [0, 30, -60], RightArm: [0, -30, 60], LeftForeArm: [0, -110, 0], RightForeArm: [0, 110, 0], LeftHand: [0, 0, 30], RightHand: [0, 0, -30] }, hands: ['flat', 'flat'] },
};

const DEG = Math.PI / 180;

export function startPoseLocals(id: StartPoseId, height: number): { locals: THREE.Quaternion[]; root: THREE.Vector3 } {
  const def = DEFS[id] ?? DEFS.stand;
  const locals = Array.from({ length: BONE_COUNT }, () => new THREE.Quaternion());
  for (const [name, e] of Object.entries(def.bones)) {
    const i = BONE_INDEX[name];
    if (i === undefined) continue;
    locals[i].setFromEuler(new THREE.Euler(e[0] * DEG, e[1] * DEG, e[2] * DEG, 'XYZ'));
  }
  const hp = def.hands ?? ['relaxed', 'relaxed'];
  (['L', 'R'] as const).forEach((s, k) => {
    const q = poseLocals(s, hp[k]);
    FINGER_BONES[s].forEach((b, j) => locals[b].copy(q[j]));
  });
  const o = def.hips ?? [0, 0, 0];
  const root = new THREE.Vector3(o[0] * height, restHipsHeight(height) + o[1] * height, o[2] * height);
  return { locals, root };
}
