import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { fk, makePose } from '../src/core/animation';
import { bi } from '../src/core/skeleton';
import { solveAll } from '../src/core/solve';
import { emptyEdits } from '../src/core/handsPass';
import { makeCapture, makeTruthAnimation } from './synthetic';

describe('retarget on synthetic landmarks', () => {
  const truth = makeTruthAnimation(150, 30, 1.72);
  const cap = makeCapture(truth, { distance: 3.5, cameraHeight: 1.0, width: 1920, height: 1080, fovLong: 66 });
  const res = solveAll(cap, { heightOverride: null, cameraHeight: 1.0, fovLongDeg: 66, footLock: false, plan: null, edits: emptyEdits() });

  it('estimates the height from the calibration pose and camera height', () => {
    expect(res.body.heightSource).toBe('camera');
    expect(Math.abs(res.body.height - 1.72)).toBeLessThan(0.08);
  });

  it('reproduces limb directions', () => {
    const anim = res.hands.anim;
    const Pt = makePose();
    const Ps = makePose();
    const bones = ['LeftArm', 'LeftForeArm', 'RightArm', 'RightForeArm', 'LeftUpLeg', 'LeftLeg', 'RightUpLeg', 'RightLeg', 'Spine2', 'Head'];
    const child: Record<string, string> = {
      LeftArm: 'LeftForeArm', LeftForeArm: 'LeftHand', RightArm: 'RightForeArm', RightForeArm: 'RightHand',
      LeftUpLeg: 'LeftLeg', LeftLeg: 'LeftFoot', RightUpLeg: 'RightLeg', RightLeg: 'RightFoot', Spine2: 'Neck', Head: 'HeadTop_End',
    };
    let worst = 0;
    for (let f = 5; f < anim.frames - 5; f += 7) {
      // animation frame f is at capture time t0 + f/30; truth frame index is the same here
      const tf = Math.round(res.body.t0 * 30 + f - 0.5);
      fk(truth, Math.max(0, Math.min(truth.frames - 1, tf)), Pt);
      fk(anim, f, Ps);
      for (const b of bones) {
        const dt = Pt.pos[bi(child[b])].clone().sub(Pt.pos[bi(b)]).normalize();
        const ds = Ps.pos[bi(child[b])].clone().sub(Ps.pos[bi(b)]).normalize();
        worst = Math.max(worst, (dt.angleTo(ds) * 180) / Math.PI);
      }
    }
    console.log('worst limb direction error, deg', worst.toFixed(2));
    expect(worst).toBeLessThan(12);
  });

  it('recovers root motion and keeps feet on the floor', () => {
    const anim = res.hands.anim;
    const P = makePose();
    fk(anim, anim.frames - 1, P);
    const dx = anim.root[(anim.frames - 1) * 3] - anim.root[0];
    console.log('root dx', dx.toFixed(3), 'height', res.body.height.toFixed(3));
    expect(Math.abs(dx - 1.2)).toBeLessThan(0.15);
    let minY = Infinity;
    for (let f = 0; f < anim.frames; f++) {
      fk(anim, f, P);
      minY = Math.min(minY, P.pos[bi('LeftToe_End')].y, P.pos[bi('RightToe_End')].y);
    }
    console.log('min toe height', minY.toFixed(3));
    expect(Math.abs(minY)).toBeLessThan(0.06);
  });

  it('produces a quality report', () => {
    expect(res.report.score).toBeGreaterThan(80);
    expect(res.report.tracks.length).toBe(4);
  });

  void Quaternion;
  void Vector3;
});
