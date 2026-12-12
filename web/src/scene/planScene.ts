// Shooting plan in 3D: mannequin in the start pose, phone on a tripod with its view cone, props,
// and a picture-in-picture of what the phone sees. The cone turns red when the person does not fit.
import * as THREE from 'three';
import { Viewport } from './viewport';
import { Mannequin } from './mannequin';
import { startPoseLocals } from './startPoses';
import { buildPropMesh } from './props';
import { PROP_TEMPLATES } from '../core/library';
import type { ShootingPlan } from '../plan/schema';
import type { StartPoseId } from '../core/library';

const DEG = Math.PI / 180;
export const PHONE_FOV_LONG = 66;

export interface FitInfo {
  fits: boolean;
  fill: number; // fraction of the frame height the person takes
  margin: string | null;
}

export function phoneFov(orientation: 'portrait' | 'landscape', fovLong = PHONE_FOV_LONG) {
  const aspect = orientation === 'portrait' ? 9 / 16 : 16 / 9;
  const tanL = Math.tan((fovLong / 2) * DEG);
  // vertical fov for three.js PerspectiveCamera
  const vfov = orientation === 'portrait' ? fovLong : (2 * Math.atan(tanL * (9 / 16))) / DEG;
  return { aspect, vfov };
}

export function phonePosition(plan: ShootingPlan): THREE.Vector3 {
  const d = plan.camera.distance_m;
  const az = plan.camera.angle === 'front' ? 0 : (plan.camera.angle === 'side' ? 90 : 45) * (plan.camera.side === 'right' ? -1 : 1);
  return new THREE.Vector3(Math.sin(az * DEG) * d, plan.camera.height_m, Math.cos(az * DEG) * d);
}

function makeTripod(top: THREE.Vector3, color = 0x3a414c): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.5 });
  const head = top.clone().add(new THREE.Vector3(0, -0.06, 0));
  const spread = Math.max(0.22, head.y * 0.32);
  const Y = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.3;
    const foot = new THREE.Vector3(head.x + Math.cos(a) * spread, 0, head.z + Math.sin(a) * spread);
    const d = head.clone().sub(foot);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.012, d.length(), 8), mat);
    leg.position.copy(foot).addScaledVector(d, 0.5);
    leg.quaternion.setFromUnitVectors(Y, d.normalize());
    leg.castShadow = true;
    g.add(leg);
  }
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 8), mat);
  knob.position.copy(head);
  g.add(knob);
  return g;
}

export class PlanScene {
  readonly vp: Viewport;
  private mannequin: Mannequin | null = null;
  private group = new THREE.Group();
  readonly phoneCam = new THREE.PerspectiveCamera(40, 9 / 16, 0.05, 50);
  private frustum = new THREE.Group();
  private pip: HTMLElement;
  onFit: ((f: FitInfo) => void) | null = null;
  plan: ShootingPlan | null = null;
  height = 1.75;

  constructor(el: HTMLElement) {
    this.vp = new Viewport(el);
    this.vp.scene.add(this.group);
    this.pip = document.createElement('div');
    this.pip.className = 'pip-frame';
    this.pip.innerHTML = '<span>Вид с телефона</span>';
    el.appendChild(this.pip);
    this.vp.onFrame = () => {
      this.vp.render();
      this.renderPip();
      return true;
    };
  }

  private renderPip() {
    if (!this.plan) return;
    const r = this.vp.renderer;
    const portrait = this.plan.orientation === 'portrait';
    const ph = Math.round(Math.min(this.vp.height * 0.42, portrait ? 300 : 180));
    const pw = Math.round(ph * this.phoneCam.aspect);
    const x = this.vp.width - pw - 14;
    const y = 14;
    this.pip.style.width = pw + 'px';
    this.pip.style.height = ph + 'px';
    this.pip.style.right = '14px';
    this.pip.style.bottom = '14px';
    this.frustum.visible = false;
    r.setScissorTest(true);
    r.setScissor(x, y, pw, ph);
    r.setViewport(x, y, pw, ph);
    r.render(this.vp.scene, this.phoneCam);
    r.setScissorTest(false);
    this.frustum.visible = true;
  }

  setPlan(plan: ShootingPlan, height = 1.75) {
    this.plan = plan;
    this.height = height;
    this.group.clear();
    this.mannequin?.dispose();
    const m = new Mannequin({ height });
    this.mannequin = m;
    const { locals, root } = startPoseLocals(plan.start_pose as StartPoseId, height);
    m.setLocals(locals, root);
    this.group.add(m.root);

    // props
    for (const p of plan.props) {
      const t = PROP_TEMPLATES[p.template];
      if (!t) continue;
      const g = buildPropMesh(t);
      const [x, y, z, yaw] = t.placement;
      g.position.set(x, y, z);
      g.rotation.y = yaw * DEG;
      this.group.add(g);
    }

    // movement path on the floor for pass-by shots
    if (plan.locomotion === 'pass_by' || plan.locomotion === 'within_frame') {
      const len = plan.locomotion === 'pass_by' ? 2.4 : 1.2;
      // the person walks forward (+Z); the plan puts the camera to the side for pass-by shots
      const pts = [new THREE.Vector3(0, 0.01, -len), new THREE.Vector3(0, 0.01, len)];
      const along = new THREE.Vector3(0, 0, 1);
      const arrow = new THREE.ArrowHelper(along, pts[0], len * 2, 0xd4ff3a, 0.25, 0.14);
      this.group.add(arrow);
    }

    // phone and tripod
    const pos = phonePosition(plan);
    const { aspect, vfov } = phoneFov(plan.orientation);
    this.phoneCam.fov = vfov;
    this.phoneCam.aspect = aspect;
    this.phoneCam.position.copy(pos);
    const aim = new THREE.Vector3(0, Math.max(0.6, height * 0.52), 0);
    this.phoneCam.lookAt(aim);
    this.phoneCam.updateProjectionMatrix();
    this.phoneCam.updateMatrixWorld();

    const phone = new THREE.Mesh(
      plan.orientation === 'portrait' ? new THREE.BoxGeometry(0.075, 0.155, 0.009) : new THREE.BoxGeometry(0.155, 0.075, 0.009),
      new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.3, metalness: 0.6 }),
    );
    phone.position.copy(pos);
    phone.quaternion.copy(this.phoneCam.quaternion);
    phone.castShadow = true;
    phone.scale.setScalar(1.6);
    phone.add(new THREE.LineSegments(new THREE.EdgesGeometry(phone.geometry), new THREE.LineBasicMaterial({ color: 0xd4ff3a })));
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.004, 16), new THREE.MeshStandardMaterial({ color: 0x3a3f48 }));
    lens.rotation.x = Math.PI / 2;
    lens.position.set(plan.orientation === 'portrait' ? 0.02 : 0.06, plan.orientation === 'portrait' ? 0.06 : 0.022, -0.006);
    phone.add(lens);
    this.group.add(phone);
    this.group.add(makeTripod(pos));

    // fit check: points that must be inside the frame, in the start pose plus the motion range
    const joints = m.jointWorld();
    const pts: THREE.Vector3[] = joints.map((j) => j.clone());
    const top = Math.max(...pts.map((p) => p.y)) + height * 0.06;
    pts.push(new THREE.Vector3(0, top, 0), new THREE.Vector3(0, 0, 0.1), new THREE.Vector3(0, 0, -0.1));
    if (plan.locomotion === 'pass_by') {
      // the whole pass must be in view: check both ends of the path
      for (const dz of [-1.6, 1.6]) pts.push(new THREE.Vector3(0, 0, dz), new THREE.Vector3(0, top, dz));
    }
    if (plan.start_pose === 'jump_ready' || /прыж/i.test(plan.motion_summary)) pts.push(new THREE.Vector3(0, top + 0.5, 0));
    let minX = 1, maxX = -1, minY = 1, maxY = -1;
    for (const p of pts) {
      const n = p.clone().project(this.phoneCam);
      minX = Math.min(minX, n.x);
      maxX = Math.max(maxX, n.x);
      minY = Math.min(minY, n.y);
      maxY = Math.max(maxY, n.y);
    }
    const lim = 0.96;
    const fits = minX > -lim && maxX < lim && minY > -lim && maxY < lim;
    const fill = (maxY - minY) / 2;
    let margin: string | null = null;
    if (!fits) margin = maxY >= lim ? 'сверху' : minY <= -lim ? 'снизу' : 'по бокам';
    this.drawFrustum(fits);
    this.onFit?.({ fits, fill, margin });

    // frame the overview camera
    const mid = pos.clone().multiplyScalar(0.5);
    mid.y = 0.9;
    this.vp.controls.target.copy(mid);
    const side = new THREE.Vector3(pos.z, 0, -pos.x).normalize();
    this.vp.camera.position.copy(mid).addScaledVector(side, Math.max(3.5, plan.camera.distance_m * 1.3)).add(new THREE.Vector3(0, 1.8, 0));
    this.vp.controls.update();
  }

  private drawFrustum(ok: boolean) {
    this.group.remove(this.frustum);
    this.frustum = new THREE.Group();
    const cam = this.phoneCam;
    const far = cam.position.length() + 1.2;
    const hh = Math.tan((cam.fov / 2) * DEG) * far;
    const hw = hh * cam.aspect;
    const corners = [
      new THREE.Vector3(-hw, -hh, -far),
      new THREE.Vector3(hw, -hh, -far),
      new THREE.Vector3(hw, hh, -far),
      new THREE.Vector3(-hw, hh, -far),
    ].map((c) => c.applyMatrix4(cam.matrixWorld));
    const o = cam.position.clone();
    const color = ok ? 0xd4ff3a : 0xff5c5c;
    const lineMat = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 });
    const pos: number[] = [];
    for (let i = 0; i < 4; i++) {
      pos.push(o.x, o.y, o.z, corners[i].x, corners[i].y, corners[i].z);
      const n = corners[(i + 1) % 4];
      pos.push(corners[i].x, corners[i].y, corners[i].z, n.x, n.y, n.z);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.frustum.add(new THREE.LineSegments(lg, lineMat));
    const fg = new THREE.BufferGeometry();
    const tri: number[] = [];
    for (let i = 0; i < 4; i++) {
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      tri.push(o.x, o.y, o.z, a.x, a.y, a.z, b.x, b.y, b.z);
    }
    fg.setAttribute('position', new THREE.Float32BufferAttribute(tri, 3));
    const fm = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false });
    this.frustum.add(new THREE.Mesh(fg, fm));
    this.group.add(this.frustum);
  }

  dispose() {
    this.mannequin?.dispose();
    this.vp.dispose();
    this.pip.remove();
  }
}
