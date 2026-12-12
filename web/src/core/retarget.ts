// Retargeting: MediaPipe landmarks (already in the world frame: metres, Y up, facing +Z at
// calibration) to rotations of the Mixamo skeleton. The point -> bone table lives here, in one place.
import { Quaternion, Vector3 } from 'three';
import { BONE_COUNT, BONE_INDEX, FINGERS, PARENT_INDEX, Side, bi, restGlobal, sideName } from './skeleton';
import { HAND_CHAINS, HL, PL, sidePL } from './landmarks';
import { perp, smoothstep, swingTwist } from './math';

/**
 * Landmark -> bone mapping. Each driven bone gets its primary axis from two landmarks
 * (head -> tail) and its twist from a reference vector; see solveGlobals for the twist cues.
 */
export const BONE_MAP = {
  Hips: { axis: 'leftHip - rightHip', twist: 'shoulder centre - hip centre (torso up)' },
  'Spine, Spine1': { axis: 'interpolated (slerp 1/3, 2/3) between Hips and Spine2' },
  Spine2: { axis: 'leftShoulder - rightShoulder', twist: 'torso up' },
  Neck: { axis: 'slerp(Spine2, Head, 0.5)' },
  Head: { axis: 'leftEar - rightEar', twist: 'eye centre - ear centre (face forward)' },
  'Left/RightShoulder': { axis: 'follows Spine2' },
  'Left/RightArm': { axis: 'shoulder -> elbow', twist: 'elbow bend direction (fades out when the arm is straight)' },
  'Left/RightForeArm': { axis: 'elbow -> wrist', twist: 'palm across vector index MCP - pinky MCP (hand landmarks, else pose index/pinky)' },
  'Left/RightHand': { axis: 'wrist -> middle MCP', twist: 'palm across vector' },
  'Left/RightHand<Finger>1..3': { axis: 'hand landmark chain (MCP->PIP->DIP->TIP, thumb CMC->MCP->IP->TIP)', twist: 'palm across vector' },
  'Left/RightUpLeg': { axis: 'hip -> knee', twist: 'knee forward (from the shin bend), else foot forward (heel -> toe)' },
  'Left/RightLeg': { axis: 'knee -> ankle', twist: 'hinge: shortest arc from the thigh' },
  'Left/RightFoot': { axis: 'ankle -> foot index (toe)', twist: 'hinge: shortest arc from the shin' },
  'ToeBase, eyes, end bones': { axis: 'follow parent' },
} as const;

const REST = restGlobal(1);
function restDir(from: string, to: string) {
  const a = BONE_INDEX[from];
  const b = BONE_INDEX[to];
  return new Vector3(REST[b * 3] - REST[a * 3], REST[b * 3 + 1] - REST[a * 3 + 1], REST[b * 3 + 2] - REST[a * 3 + 2]).normalize();
}

const X = new Vector3(1, 0, 0);
const NX = new Vector3(-1, 0, 0);
const Y = new Vector3(0, 1, 0);
const NY = new Vector3(0, -1, 0);
const Z = new Vector3(0, 0, 1);

const FOOT_REST = { L: restDir('LeftFoot', 'LeftToe_End'), R: restDir('RightFoot', 'RightToe_End') };
const HAND_REST = { L: restDir('LeftHand', 'LeftHandMiddle1'), R: restDir('RightHand', 'RightHandMiddle1') };
const FINGER_REST: Record<Side, Record<string, Vector3[]>> = { L: {}, R: {} };
for (const s of ['L', 'R'] as Side[]) {
  for (const f of FINGERS) {
    FINGER_REST[s][f] = [1, 2, 3].map((k) => restDir(sideName(s, 'Hand' + f + k), sideName(s, 'Hand' + f + (k + 1))));
  }
}

export interface HandInput {
  /** 21 hand landmarks in the world frame (only directions are used) */
  pts: Vector3[];
  conf: number;
}

export interface FrameInput {
  /** 33 pose landmarks in the world frame, metres, relative to the hip centre */
  P: Vector3[];
  vis: ArrayLike<number>;
  hands: { L: HandInput | null; R: HandInput | null };
}

const tA = new Vector3();
const tB = new Vector3();
const tC = new Vector3();
const tD = new Vector3();
const tE = new Vector3();
const qT = new Quaternion();
const qInv = new Quaternion();

function dir(a: Vector3, b: Vector3, out: Vector3) {
  out.subVectors(b, a);
  const l = out.length();
  if (l < 1e-9) return out.set(0, 0, 0);
  return out.divideScalar(l);
}

/**
 * Global rotations for every bone of one frame. G must hold BONE_COUNT quaternions.
 * Returns the finger tracking confidence used for each hand (0 when fingers were not solved).
 */
export function solveGlobals(inp: FrameInput, G: Quaternion[]): { L: number; R: number } {
  const P = inp.P;
  for (let b = 0; b < BONE_COUNT; b++) G[b].identity();

  const hipC = tA.addVectors(P[PL.leftHip], P[PL.rightHip]).multiplyScalar(0.5).clone();
  const shC = tA.addVectors(P[PL.leftShoulder], P[PL.rightShoulder]).multiplyScalar(0.5).clone();
  const torsoUp = new Vector3().subVectors(shC, hipC).normalize();

  // Pelvis and chest: the torso line (hips centre -> shoulders centre) is matched exactly; the hip and
  // shoulder lines only set the yaw. Hip/shoulder depth is the noisiest MediaPipe output (side views),
  // and letting it drive roll would lean the whole spine sideways.
  const gH = G[bi('Hips')];
  dir(P[PL.rightHip], P[PL.leftHip], tB);
  swingTwist(Y, X, torsoUp, tB, 1, gH);
  const gC = G[bi('Spine2')];
  dir(P[PL.rightShoulder], P[PL.leftShoulder], tB);
  swingTwist(Y, X, torsoUp, tB, 1, gC);
  G[bi('Spine')].copy(gH).slerp(gC, 1 / 3);
  G[bi('Spine1')].copy(gH).slerp(gC, 2 / 3);

  // Head from ears and eyes
  const gHead = G[bi('Head')];
  const earC = tC.addVectors(P[PL.leftEar], P[PL.rightEar]).multiplyScalar(0.5).clone();
  const eyeC = tD.addVectors(P[PL.leftEye], P[PL.rightEye]).multiplyScalar(0.5).clone();
  const fwd = new Vector3().subVectors(eyeC, earC);
  dir(P[PL.rightEar], P[PL.leftEar], tB);
  const headUp = new Vector3().crossVectors(fwd, tB).normalize();
  if (headUp.lengthSq() < 0.5) headUp.copy(torsoUp);
  swingTwist(X, Y, tB, headUp, 1, gHead);
  G[bi('Neck')].copy(gC).slerp(gHead, 0.5);
  for (const n of ['HeadTop_End', 'LeftEye', 'RightEye']) G[bi(n)].copy(gHead);

  const fingerConf = { L: 0, R: 0 };

  for (const s of ['L', 'R'] as Side[]) {
    const L = sidePL(s);
    const restArm = s === 'L' ? X : NX;
    G[bi(sideName(s, 'Shoulder'))].copy(gC);

    // Upper arm: axis shoulder->elbow, twist from the elbow bend direction
    const upper = dir(P[L.shoulder], P[L.elbow], new Vector3());
    const fore = dir(P[L.elbow], P[L.wrist], new Vector3());
    const bend = perp(fore, upper, new Vector3());
    const wBend = smoothstep(0.17, 0.5, bend.length());
    const gArm = G[bi(sideName(s, 'Arm'))];
    swingTwist(restArm, Z, upper, bend, wBend, gArm);

    // Palm across vector (index side minus pinky side) and palm direction
    const hand = inp.hands[s];
    const useHand = !!hand && hand.conf >= 0.5;
    const across = new Vector3();
    const palmDir = new Vector3();
    if (useHand) {
      const H = hand!.pts;
      across.subVectors(H[HL.indexMcp], H[HL.pinkyMcp]);
      dir(H[HL.wrist], H[HL.middleMcp], palmDir);
    } else {
      across.subVectors(P[L.index], P[L.pinky]);
      tE.addVectors(P[L.index], P[L.pinky]).multiplyScalar(0.5);
      dir(P[L.wrist], tE, palmDir);
    }
    const handVis = Math.min(inp.vis[L.index] ?? 0, inp.vis[L.pinky] ?? 0, inp.vis[L.wrist] ?? 0);
    const twistTrust = useHand ? 1 : smoothstep(0.3, 0.7, handVis) * 0.8;

    // Forearm: axis elbow->wrist; twist from the palm (pronation lives in the forearm)
    const gFore = G[bi(sideName(s, 'ForeArm'))];
    const hinge = new Quaternion();
    tB.copy(restArm).applyQuaternion(gArm);
    hinge.setFromUnitVectors(tB, fore).multiply(gArm);
    const acrossPerp = perp(across, fore, new Vector3());
    const wAcross = smoothstep(0.2, 0.5, acrossPerp.length() / Math.max(1e-6, across.length())) * twistTrust;
    swingTwist(restArm, Z, fore, acrossPerp, 1, gFore);
    if (wAcross < 1) {
      // keep the full twist solution but fall back to the hinge where the palm cue is weak
      const full = gFore.clone();
      gFore.copy(hinge).slerp(full, wAcross);
    }

    // Hand
    const gHand = G[bi(sideName(s, 'Hand'))];
    if (palmDir.lengthSq() > 0.5 && twistTrust > 0.05) {
      swingTwist(HAND_REST[s], Z, palmDir, across, 1, gHand);
      const full = gHand.clone();
      gHand.copy(gFore).slerp(full, twistTrust);
    } else gHand.copy(gFore);

    // Fingers
    for (const f of FINGERS) {
      for (let k = 1; k <= 4; k++) G[bi(sideName(s, 'Hand' + f + k))].copy(gHand);
    }
    if (useHand) {
      const H = hand!.pts;
      fingerConf[s] = hand!.conf;
      for (const f of FINGERS) {
        const chain = HAND_CHAINS[f];
        for (let k = 0; k < 3; k++) {
          const g = G[bi(sideName(s, 'Hand' + f + (k + 1)))];
          const d = dir(H[chain[k]], H[chain[k + 1]], new Vector3());
          if (d.lengthSq() < 0.5) continue;
          swingTwist(FINGER_REST[s][f][k], Z, d, across, 1, g);
        }
        G[bi(sideName(s, 'Hand' + f + 4))].copy(G[bi(sideName(s, 'Hand' + f + 3))]);
      }
    }

    // Legs
    const thigh = dir(P[L.hip], P[L.knee], new Vector3());
    const shin = dir(P[L.knee], P[L.ankle], new Vector3());
    const kneeFwd = perp(shin, thigh, new Vector3()).negate();
    const wKnee = smoothstep(0.14, 0.42, kneeFwd.length());
    const footFwd = perp(tE.subVectors(P[L.toe], P[L.heel]), thigh, new Vector3());
    const ref = new Vector3();
    if (kneeFwd.lengthSq() > 1e-8) ref.addScaledVector(kneeFwd.clone().normalize(), wKnee);
    if (footFwd.lengthSq() > 1e-8) ref.addScaledVector(footFwd.clone().normalize(), 1 - wKnee);
    const gUp = G[bi(sideName(s, 'UpLeg'))];
    swingTwist(NY, Z, thigh, ref, ref.lengthSq() > 1e-6 ? 1 : 0, gUp);

    const gLeg = G[bi(sideName(s, 'Leg'))];
    tB.copy(NY).applyQuaternion(gUp);
    gLeg.setFromUnitVectors(tB, shin).multiply(gUp);

    const gFoot = G[bi(sideName(s, 'Foot'))];
    const footDir = dir(P[L.ankle], P[L.toe], new Vector3());
    tB.copy(FOOT_REST[s]).applyQuaternion(gLeg);
    if (footDir.lengthSq() > 0.5) gFoot.setFromUnitVectors(tB, footDir).multiply(gLeg);
    else gFoot.copy(gLeg);
    G[bi(sideName(s, 'ToeBase'))].copy(gFoot);
    G[bi(sideName(s, 'Toe_End'))].copy(gFoot);
  }
  return fingerConf;
}

/** Convert global rotations to local ones (parent^-1 * global). */
export function globalsToLocals(G: Quaternion[], out: Quaternion[]) {
  for (let b = 0; b < BONE_COUNT; b++) {
    const p = PARENT_INDEX[b];
    if (p < 0) out[b].copy(G[b]);
    else out[b].copy(qInv.copy(G[p]).invert()).multiply(G[b]);
  }
  return out;
}

export function localsToGlobals(Lq: Quaternion[], out: Quaternion[]) {
  for (let b = 0; b < BONE_COUNT; b++) {
    const p = PARENT_INDEX[b];
    if (p < 0) out[b].copy(Lq[b]);
    else out[b].multiplyQuaternions(out[p], Lq[b]);
  }
  return out;
}

export const _unused = qT;
