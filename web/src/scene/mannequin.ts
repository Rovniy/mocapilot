// Mannequin on the Mixamo skeleton built from primitives that ride on the bones (no skinning needed).
// Left side is amber, right side is teal, so a non-animator can tell the sides apart.
import * as THREE from 'three';
import { BONES, BONE_COUNT, BONE_NAMES, CHILDREN, MIXAMO_PREFIX, PARENT_INDEX, restLocal } from '../core/skeleton';
import type { Animation } from '../core/animation';

export const COLORS = { body: 0xd5d9e0, left: 0xffab40, right: 0x3ad6c5, joint: 0x5b6472, dim: 0x9aa3b0 };

const sideOf = (name: string) => (name.includes('Left') ? 'L' : name.includes('Right') ? 'R' : 'C');

function radiusFor(name: string, h: number): number {
  const s = h / 1.75;
  const n = name.replace('mixamorig:', '').replace(/Left|Right/, '');
  if (/Hand(Thumb|Index|Middle|Ring|Pinky)/.test(n)) return 0.0085 * s;
  const table: Record<string, number> = {
    Hips: 0.085, Spine: 0.083, Spine1: 0.088, Spine2: 0.1, Neck: 0.042, Shoulder: 0.042, Arm: 0.046, ForeArm: 0.037,
    Hand: 0.03, UpLeg: 0.066, Leg: 0.047, Foot: 0.038, ToeBase: 0.03,
  };
  return (table[n] ?? 0.03) * s;
}

export interface MannequinOptions {
  height: number;
  opacity?: number;
  wire?: boolean;
  castShadow?: boolean;
}

export class Mannequin {
  readonly root = new THREE.Group();
  readonly bones: THREE.Object3D[] = [];
  readonly height: number;
  readonly rest: Float32Array;
  readonly materials: THREE.MeshStandardMaterial[] = [];

  constructor(opts: MannequinOptions) {
    this.height = opts.height;
    this.rest = restLocal(opts.height);
    const mats = {
      C: new THREE.MeshStandardMaterial({ color: COLORS.body, roughness: 0.55, metalness: 0.05 }),
      L: new THREE.MeshStandardMaterial({ color: COLORS.left, roughness: 0.5, metalness: 0.05 }),
      R: new THREE.MeshStandardMaterial({ color: COLORS.right, roughness: 0.5, metalness: 0.05 }),
      J: new THREE.MeshStandardMaterial({ color: COLORS.joint, roughness: 0.6 }),
    };
    for (const m of Object.values(mats)) {
      if (opts.opacity !== undefined && opts.opacity < 1) {
        m.transparent = true;
        m.opacity = opts.opacity;
        m.depthWrite = false;
      }
      m.wireframe = !!opts.wire;
      this.materials.push(m);
    }
    for (let b = 0; b < BONE_COUNT; b++) {
      const o = new THREE.Object3D();
      o.name = MIXAMO_PREFIX + BONE_NAMES[b];
      o.position.set(this.rest[b * 3], this.rest[b * 3 + 1], this.rest[b * 3 + 2]);
      this.bones.push(o);
      const p = PARENT_INDEX[b];
      (p < 0 ? this.root : this.bones[p]).add(o);
    }
    const h = opts.height;
    const add = (b: number, geo: THREE.BufferGeometry, mat: THREE.Material, pos: THREE.Vector3, quat?: THREE.Quaternion) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(pos);
      if (quat) m.quaternion.copy(quat);
      m.castShadow = opts.castShadow !== false;
      m.name = BONE_NAMES[b] + '_mesh';
      this.bones[b].add(m);
      return m;
    };
    const Y = new THREE.Vector3(0, 1, 0);
    for (let b = 0; b < BONE_COUNT; b++) {
      const name = BONE_NAMES[b];
      const short = name.replace('mixamorig:', '');
      const mat = mats[sideOf(name) as 'C' | 'L' | 'R'];
      if (short === 'Head') {
        add(b, new THREE.SphereGeometry(0.095 * (h / 1.75), 24, 16).scale(0.85, 1.05, 0.95), mats.C, new THREE.Vector3(0, 0.09 * (h / 1.75), 0.012));
        // nose marks the facing direction
        add(b, new THREE.ConeGeometry(0.018 * (h / 1.75), 0.04 * (h / 1.75), 10), mats.J, new THREE.Vector3(0, 0.08 * (h / 1.75), 0.1 * (h / 1.75)), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2));
        continue;
      }
      if (short.endsWith('Eye') || short.endsWith('_End') || /Hand\w+4$/.test(short)) continue;
      if (short === 'Hips') {
        const l = this.rest.slice(BONES.findIndex((x) => x.name.endsWith('LeftUpLeg')) * 3, BONES.findIndex((x) => x.name.endsWith('LeftUpLeg')) * 3 + 3);
        const w = Math.abs(l[0]) * 2 + 0.06 * (h / 1.75);
        add(b, new THREE.CapsuleGeometry(0.075 * (h / 1.75), w - 0.15 * (h / 1.75), 6, 16), mats.C, new THREE.Vector3(0, l[1] * 0.4, 0), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2));
      }
      if (short === 'Hand') {
        const s = h / 1.75;
        add(b, new THREE.BoxGeometry(0.085 * s, 0.025 * s, 0.075 * s), mat, new THREE.Vector3((name.includes('Left') ? 1 : -1) * 0.045 * s, 0, 0));
      }
      for (const c of CHILDREN[b]) {
        const cn = BONE_NAMES[c].replace('mixamorig:', '');
        if (short === 'Hips' && cn !== 'Spine') continue;
        if (short === 'Spine2' && cn !== 'Neck') continue;
        if (short === 'Hand') continue; // the palm box covers it
        if (short === 'Head') continue;
        const off = new THREE.Vector3(this.rest[c * 3], this.rest[c * 3 + 1], this.rest[c * 3 + 2]);
        const len = off.length();
        if (len < 1e-4) continue;
        const r = Math.min(radiusFor(name, h), len * 0.45);
        const q = new THREE.Quaternion().setFromUnitVectors(Y, off.clone().normalize());
        const body = Math.max(0.001, len - 2 * r * 0.6);
        add(b, new THREE.CapsuleGeometry(r, body, 4, 12), mat, off.clone().multiplyScalar(0.5), q);
      }
      if (short === 'Spine2') {
        // shoulder girdle
        const li = BONES.findIndex((x) => x.name.endsWith('LeftArm'));
        const ls = BONES.findIndex((x) => x.name.endsWith('LeftShoulder'));
        const w = (Math.abs(this.rest[ls * 3]) + Math.abs(this.rest[li * 3])) * 2;
        add(b, new THREE.CapsuleGeometry(0.06 * (h / 1.75), w * 0.75, 6, 16), mats.C, new THREE.Vector3(0, this.rest[ls * 3 + 1] * 0.75, -0.01), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2));
      }
      if (/Arm$|ForeArm$|UpLeg$|Leg$|Foot$/.test(short)) add(b, new THREE.SphereGeometry(radiusFor(name, h) * 1.02, 12, 8), mats.J, new THREE.Vector3());
    }
    this.setRestPose();
  }

  setRestPose() {
    for (const b of this.bones) b.quaternion.identity();
    this.bones[0].position.set(this.rest[0], this.rest[1], this.rest[2]);
  }

  setLocals(locals: THREE.Quaternion[], rootPos: THREE.Vector3) {
    for (let b = 0; b < BONE_COUNT; b++) this.bones[b].quaternion.copy(locals[b]);
    this.bones[0].position.copy(rootPos);
  }

  setFrame(a: Animation, f: number) {
    const fr = Math.max(0, Math.min(a.frames - 1, f));
    const i0 = Math.floor(fr);
    const i1 = Math.min(a.frames - 1, i0 + 1);
    const t = fr - i0;
    const q0 = new THREE.Quaternion();
    const q1 = new THREE.Quaternion();
    for (let b = 0; b < BONE_COUNT; b++) {
      const o0 = (i0 * BONE_COUNT + b) * 4;
      const o1 = (i1 * BONE_COUNT + b) * 4;
      q0.set(a.rot[o0], a.rot[o0 + 1], a.rot[o0 + 2], a.rot[o0 + 3]);
      q1.set(a.rot[o1], a.rot[o1 + 1], a.rot[o1 + 2], a.rot[o1 + 3]);
      this.bones[b].quaternion.copy(q0).slerp(q1, t);
    }
    this.bones[0].position.set(
      a.root[i0 * 3] + (a.root[i1 * 3] - a.root[i0 * 3]) * t,
      a.root[i0 * 3 + 1] + (a.root[i1 * 3 + 1] - a.root[i0 * 3 + 1]) * t,
      a.root[i0 * 3 + 2] + (a.root[i1 * 3 + 2] - a.root[i0 * 3 + 2]) * t,
    );
  }

  /** World positions of all bone heads (after updateMatrixWorld). */
  jointWorld(out: THREE.Vector3[] = []): THREE.Vector3[] {
    this.root.updateMatrixWorld(true);
    for (let b = 0; b < BONE_COUNT; b++) (out[b] ??= new THREE.Vector3()).setFromMatrixPosition(this.bones[b].matrixWorld);
    return out;
  }

  dispose() {
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).geometry.dispose();
    });
    for (const m of this.materials) m.dispose();
  }
}
