import { describe, expect, it } from 'vitest';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { AnimationMixer, Bone, Object3D, Vector3 } from 'three';
import { animationToFbx } from '../src/export/fbxAnimation';
import { fk, makePose } from '../src/core/animation';
import { BONE_NAMES, MIXAMO_PREFIX, bi } from '../src/core/skeleton';
import { makeTruthAnimation } from './synthetic';

describe('FBX export', () => {
  const anim = makeTruthAnimation(90, 30, 1.8);
  const bytes = animationToFbx(anim);

  it('writes a binary FBX 7.4 file', () => {
    const head = new TextDecoder().decode(bytes.slice(0, 18));
    expect(head).toBe('Kaydara FBX Binary');
    expect(new DataView(bytes.buffer).getUint32(23, true)).toBe(7400);
  });

  it('round-trips through three.js FBXLoader with matching poses', () => {
    const group = new FBXLoader().parse(bytes.buffer.slice(0) as ArrayBuffer, '');
    const bones: Bone[] = [];
    group.traverse((o: Object3D) => {
      if ((o as Bone).isBone) bones.push(o as Bone);
    });
    expect(bones.length).toBe(BONE_NAMES.length);
    // FBXLoader sanitizes names (drops ':')
    const byName = new Map(bones.map((b) => [b.name, b]));
    expect(byName.has((MIXAMO_PREFIX + 'Hips').replace(':', ''))).toBe(true);
    const clip = group.animations[0];
    expect(clip).toBeTruthy();
    expect(Math.abs(clip.duration - 89 / 30)).toBeLessThan(0.02);
    const mixer = new AnimationMixer(group);
    mixer.clipAction(clip).play();
    const P = makePose();
    let worst = 0;
    for (const f of [0, 20, 45, 70, 89]) {
      mixer.setTime(f / 30);
      group.updateMatrixWorld(true);
      fk(anim, f, P);
      for (const n of ['LeftHand', 'RightHand', 'LeftFoot', 'RightToe_End', 'HeadTop_End', 'LeftHandIndex4']) {
        const b = byName.get((MIXAMO_PREFIX + n).replace(':', ''))!;
        const wp = b.getWorldPosition(new Vector3());
        worst = Math.max(worst, wp.distanceTo(P.pos[bi(n)]));
      }
    }
    console.log('FBX round-trip worst joint error, m:', worst.toFixed(5));
    expect(worst).toBeLessThan(0.002);
  });
});
