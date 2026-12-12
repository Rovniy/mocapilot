// Mixamo-compatible skeleton: bone names, hierarchy and the T-pose rest layout.
// Coordinates: metres, Y up, the character faces +Z, its left side is +X (FBX / Mixamo convention).
// Every bone's rest rotation is identity, so a bone's global rotation equals the rotation
// that carries the rest pose into the observed pose. This keeps retargeting simple and
// gives Unity Humanoid a clean T-pose.

export const MIXAMO_PREFIX = 'mixamorig:';

export type Side = 'L' | 'R';
export const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'] as const;
export type FingerName = (typeof FINGERS)[number];

export interface BoneDef {
  name: string; // without the mixamorig: prefix
  parent: string | null;
  /** head position in the T-pose for a person of height 1.0 */
  head: [number, number, number];
}

// Finger joint heads relative to the hand joint, left hand (mirror X for the right one).
const FINGER_TABLE: Record<FingerName, [number, number, number][]> = {
  Thumb: [[0.011, -0.007, 0.016], [0.029, -0.011, 0.031], [0.046, -0.013, 0.042], [0.059, -0.014, 0.05]],
  Index: [[0.05, 0, 0.015], [0.073, 0, 0.016], [0.087, 0, 0.017], [0.098, 0, 0.017]],
  Middle: [[0.052, 0, 0.003], [0.077, 0, 0.003], [0.093, 0, 0.003], [0.105, 0, 0.003]],
  Ring: [[0.049, 0, -0.009], [0.072, 0, -0.01], [0.087, 0, -0.01], [0.098, 0, -0.01]],
  Pinky: [[0.045, 0, -0.019], [0.062, 0, -0.021], [0.073, 0, -0.022], [0.082, 0, -0.023]],
};

function sided(side: Side, name: string) {
  return (side === 'L' ? 'Left' : 'Right') + name;
}

function buildDefs(): BoneDef[] {
  const defs: BoneDef[] = [
    { name: 'Hips', parent: null, head: [0, 0.555, 0] },
    { name: 'Spine', parent: 'Hips', head: [0, 0.615, 0] },
    { name: 'Spine1', parent: 'Spine', head: [0, 0.68, 0] },
    { name: 'Spine2', parent: 'Spine1', head: [0, 0.745, 0] },
    { name: 'Neck', parent: 'Spine2', head: [0, 0.835, 0] },
    { name: 'Head', parent: 'Neck', head: [0, 0.885, 0] },
    { name: 'HeadTop_End', parent: 'Head', head: [0, 1.0, 0] },
    { name: 'LeftEye', parent: 'Head', head: [0.018, 0.93, 0.055] },
    { name: 'RightEye', parent: 'Head', head: [-0.018, 0.93, 0.055] },
  ];
  for (const side of ['L', 'R'] as Side[]) {
    const m = side === 'L' ? 1 : -1;
    defs.push({ name: sided(side, 'Shoulder'), parent: 'Spine2', head: [0.02 * m, 0.805, 0] });
    defs.push({ name: sided(side, 'Arm'), parent: sided(side, 'Shoulder'), head: [0.095 * m, 0.815, 0] });
    defs.push({ name: sided(side, 'ForeArm'), parent: sided(side, 'Arm'), head: [0.267 * m, 0.815, 0] });
    const hand: [number, number, number] = [0.417 * m, 0.815, 0];
    defs.push({ name: sided(side, 'Hand'), parent: sided(side, 'ForeArm'), head: hand });
    for (const f of FINGERS) {
      FINGER_TABLE[f].forEach((p, i) => {
        defs.push({
          name: sided(side, 'Hand' + f + (i + 1)),
          parent: i === 0 ? sided(side, 'Hand') : sided(side, 'Hand' + f + i),
          head: [hand[0] + p[0] * m, hand[1] + p[1], hand[2] + p[2]],
        });
      });
    }
  }
  for (const side of ['L', 'R'] as Side[]) {
    const m = side === 'L' ? 1 : -1;
    defs.push({ name: sided(side, 'UpLeg'), parent: 'Hips', head: [0.052 * m, 0.525, 0] });
    defs.push({ name: sided(side, 'Leg'), parent: sided(side, 'UpLeg'), head: [0.052 * m, 0.285, 0] });
    defs.push({ name: sided(side, 'Foot'), parent: sided(side, 'Leg'), head: [0.052 * m, 0.04, 0] });
    defs.push({ name: sided(side, 'ToeBase'), parent: sided(side, 'Foot'), head: [0.052 * m, 0.012, 0.092] });
    defs.push({ name: sided(side, 'Toe_End'), parent: sided(side, 'ToeBase'), head: [0.052 * m, 0.012, 0.145] });
  }
  return defs;
}

export const BONES: BoneDef[] = buildDefs();
export const BONE_NAMES = BONES.map((b) => b.name);
export const BONE_INDEX: Record<string, number> = Object.fromEntries(BONE_NAMES.map((n, i) => [n, i]));
export const PARENT_INDEX: number[] = BONES.map((b) => (b.parent ? BONE_INDEX[b.parent] : -1));
export const BONE_COUNT = BONES.length;

export function bi(name: string): number {
  const i = BONE_INDEX[name];
  if (i === undefined) throw new Error('Unknown bone ' + name);
  return i;
}

export function sideName(side: Side, name: string) {
  return sided(side, name);
}

/** Children lists (indices) for every bone. */
export const CHILDREN: number[][] = BONES.map(() => []);
PARENT_INDEX.forEach((p, i) => {
  if (p >= 0) CHILDREN[p].push(i);
});

/** Global T-pose joint positions for a given body height (metres). */
export function restGlobal(height: number): Float32Array {
  const out = new Float32Array(BONE_COUNT * 3);
  BONES.forEach((b, i) => {
    out[i * 3] = b.head[0] * height;
    out[i * 3 + 1] = b.head[1] * height;
    out[i * 3 + 2] = b.head[2] * height;
  });
  return out;
}

/** Local rest translations (relative to the parent head); the root keeps its global position. */
export function restLocal(height: number): Float32Array {
  const g = restGlobal(height);
  const out = new Float32Array(BONE_COUNT * 3);
  for (let i = 0; i < BONE_COUNT; i++) {
    const p = PARENT_INDEX[i];
    for (let k = 0; k < 3; k++) out[i * 3 + k] = g[i * 3 + k] - (p >= 0 ? g[p * 3 + k] : 0);
  }
  return out;
}

/** Hips height in the rest pose. */
export function restHipsHeight(height: number) {
  return BONES[0].head[1] * height;
}

/** Bones that have no animation of their own (end effectors). */
export const LEAF_BONES = new Set(
  BONE_NAMES.filter((n) => n.endsWith('_End') || /Hand(Thumb|Index|Middle|Ring|Pinky)4$/.test(n)),
);
