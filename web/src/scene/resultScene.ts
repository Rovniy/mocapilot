// Result preview: the solved animation on the mannequin, props with their contact points, foot locks.
// Contact points can be dragged over the prop surface or added; the view reports edits upward.
import * as THREE from 'three';
import { Viewport } from './viewport';
import { Mannequin } from './mannequin';
import { buildPropMesh, pointMarker } from './props';
import { PROP_TEMPLATES } from '../core/library';
import type { Animation } from '../core/animation';
import type { HandsPassResult } from '../core/handsPass';
import { bi } from '../core/skeleton';
import type { Vec3 } from '../core/library';

export type EditMode = 'view' | 'move' | 'add';

interface PropView {
  index: number;
  group: THREE.Group;
  meshes: THREE.Mesh[];
  markers: Map<string, THREE.Mesh>;
}

export class ResultScene {
  readonly vp: Viewport;
  private mannequin: Mannequin | null = null;
  private anim: Animation | null = null;
  private hands: HandsPassResult | null = null;
  private props: PropView[] = [];
  private footMarks: Record<'L' | 'R', THREE.Mesh>;
  private footLocked: Record<'L' | 'R', Uint8Array> | null = null;
  private raycaster = new THREE.Raycaster();
  private dragging: { prop: number; id: string } | null = null;
  selected: { prop: number; id: string } | null = null;
  mode: EditMode = 'view';
  follow = true;
  frame = 0;
  onSelect: ((sel: { prop: number; id: string } | null) => void) | null = null;
  onMoved: ((prop: number, id: string, pos: Vec3) => void) | null = null;
  onAdd: ((prop: number, pos: Vec3) => void) | null = null;

  constructor(el: HTMLElement) {
    this.vp = new Viewport(el);
    const disc = () => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.075, 32), new THREE.MeshBasicMaterial({ color: 0xd4ff3a, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      this.vp.scene.add(m);
      return m;
    };
    this.footMarks = { L: disc(), R: disc() };
    const c = this.vp.renderer.domElement;
    c.addEventListener('pointerdown', (e) => this.pointerDown(e));
    c.addEventListener('pointermove', (e) => this.pointerMove(e));
    window.addEventListener('pointerup', this.pointerUp);
    this.vp.onFrame = () => {
      this.updateFollow();
    };
  }

  setResult(anim: Animation, hands: HandsPassResult, footLocked: Record<'L' | 'R', Uint8Array>) {
    const first = !this.mannequin;
    if (!this.mannequin || Math.abs(this.mannequin.height - anim.height) > 1e-3) {
      if (this.mannequin) {
        this.vp.scene.remove(this.mannequin.root);
        this.mannequin.dispose();
      }
      this.mannequin = new Mannequin({ height: anim.height });
      this.vp.scene.add(this.mannequin.root);
    }
    this.anim = anim;
    this.hands = hands;
    this.footLocked = footLocked;
    for (const p of this.props) this.vp.scene.remove(p.group);
    this.props = [];
    for (const pt of hands.props) {
      const t = PROP_TEMPLATES[pt.template];
      if (!t) continue;
      const group = buildPropMesh(t);
      const meshes = group.children.filter((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh[];
      const markers = new Map<string, THREE.Mesh>();
      for (const p of pt.points) {
        if (p.limb !== 'hand') continue;
        const m = pointMarker(p.added ? 0xb388ff : 0xffffff, 0.02);
        m.position.set(p.pos[0], p.pos[1], p.pos[2]);
        m.userData = { prop: pt.index, id: p.id };
        group.add(m);
        markers.set(p.id, m);
      }
      this.vp.scene.add(group);
      this.props.push({ index: pt.index, group, meshes, markers });
    }
    if (first) {
      const r = new THREE.Vector3(anim.root[0], 0.9, anim.root[2]);
      this.vp.controls.target.copy(r);
      this.vp.camera.position.set(r.x + 2.2, 1.6, r.z + 3.2);
    }
    this.setFrame(this.frame);
  }

  setFrame(f: number) {
    if (!this.anim || !this.mannequin || !this.hands) return;
    this.frame = Math.max(0, Math.min(this.anim.frames - 1, f));
    this.mannequin.setFrame(this.anim, this.frame);
    const fi = Math.round(this.frame);
    for (const pv of this.props) {
      const pt = this.hands.props.find((p) => p.index === pv.index);
      if (!pt) continue;
      const o = fi * 7;
      pv.group.position.set(pt.xf[o], pt.xf[o + 1], pt.xf[o + 2]);
      pv.group.quaternion.set(pt.xf[o + 3], pt.xf[o + 4], pt.xf[o + 5], pt.xf[o + 6]);
      for (const [id, m] of pv.markers) {
        const active = this.hands.contacts.some((c) => c.prop === pv.index && c.point === id && fi >= c.start && fi < c.end);
        const sel = this.selected?.prop === pv.index && this.selected?.id === id;
        const mat = m.material as THREE.MeshBasicMaterial;
        const pdef = pt.points.find((p) => p.id === id);
        mat.color.set(sel ? 0xd4ff3a : active ? 0xff6b3d : pdef?.added ? 0xb388ff : 0xffffff);
        m.scale.setScalar(sel ? 1.5 : active ? 1.25 : 1);
      }
    }
    // foot lock rings
    this.mannequin.root.updateMatrixWorld(true);
    for (const s of ['L', 'R'] as const) {
      const b = this.mannequin.bones[bi(s === 'L' ? 'LeftToeBase' : 'RightToeBase')];
      const p = new THREE.Vector3().setFromMatrixPosition(b.matrixWorld);
      const m = this.footMarks[s];
      m.position.set(p.x, 0.004, p.z - 0.02);
      m.visible = !!this.footLocked && this.footLocked[s][fi] === 1;
    }
  }

  private updateFollow() {
    if (!this.follow || !this.mannequin || this.dragging) return;
    const hips = this.mannequin.bones[0].position;
    const t = this.vp.controls.target;
    const dx = hips.x - t.x;
    const dz = hips.z - t.z;
    if (Math.abs(dx) + Math.abs(dz) < 1e-4) return;
    t.x += dx * 0.15;
    t.z += dz * 0.15;
    this.vp.camera.position.x += dx * 0.15;
    this.vp.camera.position.z += dz * 0.15;
  }

  private markerList() {
    return this.props.flatMap((p) => [...p.markers.values()]);
  }

  private pointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    this.raycaster.setFromCamera(this.vp.ndc(e), this.vp.camera);
    const hit = this.raycaster.intersectObjects(this.markerList(), false)[0];
    if (hit) {
      const { prop, id } = hit.object.userData as { prop: number; id: string };
      this.selected = { prop, id };
      this.onSelect?.(this.selected);
      if (this.mode === 'move') {
        this.dragging = { prop, id };
        this.vp.controls.enabled = false;
      }
      this.setFrame(this.frame);
      return;
    }
    if (this.mode === 'add') {
      for (const pv of this.props) {
        const h = this.raycaster.intersectObjects(pv.meshes, false)[0];
        if (h) {
          const local = pv.group.worldToLocal(h.point.clone());
          this.onAdd?.(pv.index, [local.x, local.y, local.z]);
          return;
        }
      }
    }
  }

  private pointerMove(e: PointerEvent) {
    if (!this.dragging) {
      if (this.mode !== 'view') {
        this.raycaster.setFromCamera(this.vp.ndc(e), this.vp.camera);
        const over = this.raycaster.intersectObjects(this.markerList(), false).length > 0;
        this.vp.renderer.domElement.style.cursor = over ? 'grab' : this.mode === 'add' ? 'crosshair' : '';
      }
      return;
    }
    const pv = this.props.find((p) => p.index === this.dragging!.prop);
    if (!pv) return;
    this.raycaster.setFromCamera(this.vp.ndc(e), this.vp.camera);
    const h = this.raycaster.intersectObjects(pv.meshes, false)[0];
    if (!h) return;
    const local = pv.group.worldToLocal(h.point.clone());
    pv.markers.get(this.dragging.id)?.position.copy(local);
  }

  private pointerUp = () => {
    if (!this.dragging) return;
    const pv = this.props.find((p) => p.index === this.dragging!.prop);
    const m = pv?.markers.get(this.dragging.id);
    if (m) this.onMoved?.(this.dragging.prop, this.dragging.id, [m.position.x, m.position.y, m.position.z]);
    this.dragging = null;
    this.vp.controls.enabled = true;
  };

  dispose() {
    window.removeEventListener('pointerup', this.pointerUp);
    this.mannequin?.dispose();
    this.vp.dispose();
  }
}
