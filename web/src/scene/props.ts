import * as THREE from 'three';
import type { PropTemplate, Vec3 } from '../core/library';

const DEG = Math.PI / 180;

export function buildPropMesh(t: PropTemplate, opts: { opacity?: number } = {}): THREE.Group {
  const g = new THREE.Group();
  g.name = 'prop:' + t.id;
  for (const p of t.primitives) {
    let geo: THREE.BufferGeometry;
    switch (p.type) {
      case 'box':
        geo = new THREE.BoxGeometry(p.size[0], p.size[1], p.size[2]);
        break;
      case 'cylinder':
        geo = new THREE.CylinderGeometry(p.size[0], p.size[2] ?? p.size[0], p.size[1], 24);
        break;
      case 'torus':
        geo = new THREE.TorusGeometry(p.size[0], p.size[1], 12, 48);
        break;
      default:
        geo = new THREE.SphereGeometry(p.size[0], 24, 16);
    }
    const mat = new THREE.MeshStandardMaterial({ color: p.color ?? '#8a93a0', roughness: 0.6, metalness: 0.15 });
    if (opts.opacity !== undefined && opts.opacity < 1) {
      mat.transparent = true;
      mat.opacity = opts.opacity;
    }
    const m = new THREE.Mesh(geo, mat);
    m.position.set(...p.pos);
    if (p.rot) m.rotation.set(p.rot[0] * DEG, p.rot[1] * DEG, p.rot[2] * DEG, 'XYZ');
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }
  return g;
}

export function pointMarker(color: number, r = 0.022): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.SphereGeometry(r, 16, 12),
    new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }),
  );
  m.renderOrder = 10;
  return m;
}

export const v3 = (v: Vec3) => new THREE.Vector3(v[0], v[1], v[2]);
