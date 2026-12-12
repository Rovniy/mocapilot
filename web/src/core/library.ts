// Libraries shared by the planner (LLM prompt), the 3D scenes and the hands pass:
// hand poses, prop templates with contact points, and start poses for the mannequin.

export const HAND_POSES = {
  relaxed: 'расслабленная кисть',
  open: 'открытая ладонь',
  flat: 'прямая ладонь, пальцы вместе (толкнуть, упереться)',
  fist: 'кулак',
  cylinder: 'хват цилиндра (стакан, бутылка)',
  bar: 'хват тонкой перекладины (руль, ручка, поручень)',
  pinch: 'щепоть (взять мелкий предмет)',
  point: 'указательный палец',
  ball: 'хват мяча',
} as const;
export type HandPoseId = keyof typeof HAND_POSES;
export const HAND_POSE_IDS = Object.keys(HAND_POSES) as HandPoseId[];

/** Finger angles in degrees. Fingers: [spread, flex1, flex2, flex3]; thumb: [opposition, flex2, flex3]. */
export interface HandPoseAngles {
  thumb: [number, number, number];
  index: [number, number, number, number];
  middle: [number, number, number, number];
  ring: [number, number, number, number];
  pinky: [number, number, number, number];
}

export const HAND_POSE_ANGLES: Record<HandPoseId, HandPoseAngles> = {
  relaxed: { thumb: [20, 12, 10], index: [3, 12, 18, 8], middle: [0, 18, 22, 10], ring: [-3, 24, 26, 12], pinky: [-6, 30, 28, 14] },
  open: { thumb: [5, 0, 0], index: [6, 0, 0, 0], middle: [0, 0, 0, 0], ring: [-5, 0, 0, 0], pinky: [-10, 0, 0, 0] },
  flat: { thumb: [8, 5, 5], index: [1, 3, 3, 2], middle: [0, 3, 3, 2], ring: [-1, 3, 3, 2], pinky: [-2, 4, 4, 2] },
  fist: { thumb: [45, 40, 45], index: [0, 88, 100, 55], middle: [0, 90, 100, 55], ring: [0, 90, 100, 55], pinky: [0, 90, 95, 50] },
  cylinder: { thumb: [50, 20, 20], index: [0, 45, 50, 30], middle: [0, 50, 55, 32], ring: [0, 55, 55, 32], pinky: [0, 60, 55, 30] },
  bar: { thumb: [50, 35, 35], index: [0, 70, 85, 45], middle: [0, 72, 85, 45], ring: [0, 74, 85, 45], pinky: [0, 76, 80, 40] },
  pinch: { thumb: [45, 25, 25], index: [5, 45, 40, 20], middle: [0, 30, 40, 20], ring: [0, 35, 45, 25], pinky: [0, 40, 45, 25] },
  point: { thumb: [40, 30, 30], index: [5, 0, 0, 0], middle: [0, 88, 100, 55], ring: [0, 90, 100, 55], pinky: [0, 90, 95, 50] },
  ball: { thumb: [35, 10, 10], index: [8, 25, 25, 15], middle: [0, 28, 28, 15], ring: [-6, 30, 30, 15], pinky: [-12, 32, 30, 15] },
};

export type Vec3 = [number, number, number];

export interface PropPrimitive {
  type: 'box' | 'cylinder' | 'torus' | 'sphere';
  /** box: [w,h,d]; cylinder: [radius, height]; torus: [radius, tube]; sphere: [radius] */
  size: number[];
  pos: Vec3;
  /** Euler XYZ, degrees */
  rot?: Vec3;
  color?: string;
}

export interface ContactPointDef {
  id: string;
  label: string;
  /** in prop coordinates */
  pos: Vec3;
  limb: 'hand' | 'foot' | 'pelvis';
  side: 'L' | 'R' | null;
  grip: HandPoseId;
  /** diameter of the gripped part, metres (fingers wrap around it) */
  diameter?: number;
}

export interface PropTemplate {
  id: string;
  label: string;
  /**
   * world: stays put (table, door); root: moves with the character (bicycle);
   * held: follows the gripping hand(s) while in contact (cup, ball, box)
   */
  attach: 'world' | 'root' | 'held';
  primitives: PropPrimitive[];
  points: ContactPointDef[];
  /** default placement in the plan scene relative to the person (x, y, z, yaw deg) */
  placement: [number, number, number, number];
}

const METAL = '#8a93a0';
const DARK = '#2b2f36';
const WOOD = '#a27b55';

export const PROP_TEMPLATES: Record<string, PropTemplate> = {
  bicycle: {
    id: 'bicycle',
    label: 'Велосипед',
    attach: 'root',
    primitives: [
      { type: 'torus', size: [0.34, 0.02], pos: [0, 0.34, -0.5], rot: [0, 90, 0], color: DARK },
      { type: 'torus', size: [0.34, 0.02], pos: [0, 0.34, 0.55], rot: [0, 90, 0], color: DARK },
      { type: 'cylinder', size: [0.018, 0.62], pos: [0, 0.6, 0.12], rot: [62, 0, 0], color: METAL },
      { type: 'cylinder', size: [0.018, 0.55], pos: [0, 0.6, -0.27], rot: [-20, 0, 0], color: METAL },
      { type: 'cylinder', size: [0.016, 0.5], pos: [0, 0.38, -0.27], rot: [90, 0, 0], color: METAL },
      { type: 'cylinder', size: [0.016, 0.66], pos: [0, 0.7, 0.5], rot: [-18, 0, 0], color: METAL },
      { type: 'cylinder', size: [0.014, 0.6], pos: [0, 1.0, 0.42], rot: [0, 0, 90], color: DARK },
      { type: 'box', size: [0.14, 0.04, 0.26], pos: [0, 0.9, -0.15], color: DARK },
      { type: 'cylinder', size: [0.08, 0.02], pos: [0, 0.3, 0], rot: [0, 0, 90], color: METAL },
    ],
    points: [
      { id: 'handlebar_left', label: 'Руль, левая рука', pos: [0.27, 1.0, 0.42], limb: 'hand', side: 'L', grip: 'bar', diameter: 0.03 },
      { id: 'handlebar_right', label: 'Руль, правая рука', pos: [-0.27, 1.0, 0.42], limb: 'hand', side: 'R', grip: 'bar', diameter: 0.03 },
      { id: 'pedal_left', label: 'Левая педаль', pos: [0.13, 0.3, 0], limb: 'foot', side: 'L', grip: 'relaxed' },
      { id: 'pedal_right', label: 'Правая педаль', pos: [-0.13, 0.3, 0], limb: 'foot', side: 'R', grip: 'relaxed' },
      { id: 'saddle', label: 'Седло', pos: [0, 0.92, -0.15], limb: 'pelvis', side: null, grip: 'relaxed' },
    ],
    placement: [0, 0, 0, 0],
  },
  cup: {
    id: 'cup',
    label: 'Стакан',
    attach: 'held',
    primitives: [{ type: 'cylinder', size: [0.035, 0.11], pos: [0, 0.055, 0], color: '#cfe7f5' }],
    points: [{ id: 'grip', label: 'Хват стакана', pos: [0, 0.05, 0], limb: 'hand', side: null, grip: 'cylinder', diameter: 0.07 }],
    placement: [-0.25, 0.75, 0.45, 0],
  },
  bottle: {
    id: 'bottle',
    label: 'Бутылка',
    attach: 'held',
    primitives: [
      { type: 'cylinder', size: [0.035, 0.2], pos: [0, 0.1, 0], color: '#6fb37a' },
      { type: 'cylinder', size: [0.014, 0.07], pos: [0, 0.235, 0], color: '#6fb37a' },
    ],
    points: [{ id: 'grip', label: 'Хват бутылки', pos: [0, 0.09, 0], limb: 'hand', side: null, grip: 'cylinder', diameter: 0.07 }],
    placement: [-0.25, 0.75, 0.45, 0],
  },
  ball: {
    id: 'ball',
    label: 'Мяч',
    attach: 'held',
    primitives: [{ type: 'sphere', size: [0.11], pos: [0, 0.11, 0], color: '#e0763a' }],
    points: [{ id: 'grip', label: 'Хват мяча', pos: [0, 0.11, 0], limb: 'hand', side: null, grip: 'ball', diameter: 0.22 }],
    placement: [-0.3, 0.95, 0.25, 0],
  },
  box: {
    id: 'box',
    label: 'Коробка',
    attach: 'held',
    primitives: [{ type: 'box', size: [0.4, 0.3, 0.3], pos: [0, 0.15, 0], color: '#c49a6c' }],
    points: [
      { id: 'side_left', label: 'Левый бок коробки', pos: [0.2, 0.15, 0], limb: 'hand', side: 'L', grip: 'flat' },
      { id: 'side_right', label: 'Правый бок коробки', pos: [-0.2, 0.15, 0], limb: 'hand', side: 'R', grip: 'flat' },
    ],
    placement: [0, 0, 0.45, 0],
  },
  table: {
    id: 'table',
    label: 'Стол',
    attach: 'world',
    primitives: [
      { type: 'box', size: [1.2, 0.04, 0.7], pos: [0, 0.73, 0], color: WOOD },
      { type: 'box', size: [0.05, 0.71, 0.05], pos: [0.55, 0.355, 0.3], color: WOOD },
      { type: 'box', size: [0.05, 0.71, 0.05], pos: [-0.55, 0.355, 0.3], color: WOOD },
      { type: 'box', size: [0.05, 0.71, 0.05], pos: [0.55, 0.355, -0.3], color: WOOD },
      { type: 'box', size: [0.05, 0.71, 0.05], pos: [-0.55, 0.355, -0.3], color: WOOD },
    ],
    points: [
      { id: 'top_left', label: 'Стол, левая рука', pos: [-0.25, 0.76, 0.25], limb: 'hand', side: 'L', grip: 'flat' },
      { id: 'top_right', label: 'Стол, правая рука', pos: [0.25, 0.76, 0.25], limb: 'hand', side: 'R', grip: 'flat' },
    ],
    placement: [0, 0, 0.7, 180],
  },
  chair: {
    id: 'chair',
    label: 'Стул',
    attach: 'world',
    primitives: [
      { type: 'box', size: [0.45, 0.04, 0.45], pos: [0, 0.45, 0], color: WOOD },
      { type: 'box', size: [0.45, 0.45, 0.03], pos: [0, 0.7, -0.21], color: WOOD },
      { type: 'box', size: [0.04, 0.45, 0.04], pos: [0.2, 0.225, 0.2], color: WOOD },
      { type: 'box', size: [0.04, 0.45, 0.04], pos: [-0.2, 0.225, 0.2], color: WOOD },
      { type: 'box', size: [0.04, 0.45, 0.04], pos: [0.2, 0.225, -0.2], color: WOOD },
      { type: 'box', size: [0.04, 0.45, 0.04], pos: [-0.2, 0.225, -0.2], color: WOOD },
    ],
    points: [
      { id: 'seat', label: 'Сиденье', pos: [0, 0.47, 0], limb: 'pelvis', side: null, grip: 'relaxed' },
      { id: 'backrest', label: 'Спинка', pos: [0, 0.92, -0.21], limb: 'hand', side: null, grip: 'bar', diameter: 0.04 },
    ],
    placement: [0, 0, -0.35, 0],
  },
  door_handle: {
    id: 'door_handle',
    label: 'Дверь с ручкой',
    attach: 'world',
    primitives: [
      { type: 'box', size: [0.9, 2.0, 0.04], pos: [0, 1.0, 0], color: '#d9d4cc' },
      { type: 'cylinder', size: [0.012, 0.12], pos: [0.33, 1.0, 0.06], rot: [0, 0, 90], color: METAL },
    ],
    points: [{ id: 'handle', label: 'Дверная ручка', pos: [0.33, 1.0, 0.07], limb: 'hand', side: null, grip: 'bar', diameter: 0.024 }],
    placement: [0.1, 0, 0.6, 180],
  },
};
export const PROP_IDS = Object.keys(PROP_TEMPLATES);

export const START_POSES = {
  stand: 'стоит, руки вдоль тела',
  t_pose: 'T-поза',
  walk: 'начало шага',
  run: 'начало бега',
  sit_bike: 'сидит на велосипеде, руки на руле',
  sit_chair: 'сидит на стуле',
  crouch: 'присел',
  reach_forward: 'тянется рукой вперёд',
  jump_ready: 'готовится к прыжку',
  throw_ready: 'замах для броска',
  hands_on_hips: 'руки на поясе',
} as const;
export type StartPoseId = keyof typeof START_POSES;
export const START_POSE_IDS = Object.keys(START_POSES) as StartPoseId[];
