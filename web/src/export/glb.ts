// GLB export for previewing anywhere (glTF viewers, Blender): the mannequin geometry plus the baked clip.
import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { Animation } from '../core/animation';
import { BONE_COUNT } from '../core/skeleton';
import { Mannequin } from '../scene/mannequin';

export async function animationToGlb(anim: Animation, name = 'Mocapilot'): Promise<ArrayBuffer> {
  const m = new Mannequin({ height: anim.height, castShadow: false });
  const scene = new THREE.Scene();
  m.root.name = name;
  scene.add(m.root);
  const times = Float32Array.from({ length: anim.frames }, (_, i) => i / anim.fps);
  const tracks: THREE.KeyframeTrack[] = [];
  for (let b = 0; b < BONE_COUNT; b++) {
    const v = new Float32Array(anim.frames * 4);
    for (let f = 0; f < anim.frames; f++) for (let k = 0; k < 4; k++) v[f * 4 + k] = anim.rot[(f * BONE_COUNT + b) * 4 + k];
    // bone names contain ':' which PropertyBinding reserves, so bind by uuid
    tracks.push(new THREE.QuaternionKeyframeTrack(m.bones[b].uuid + '.quaternion', times, v));
  }
  tracks.push(new THREE.VectorKeyframeTrack(m.bones[0].uuid + '.position', times, anim.root.slice(0, anim.frames * 3)));
  const clip = new THREE.AnimationClip('Take 001', anim.frames / anim.fps, tracks);
  const exporter = new GLTFExporter();
  const out = await exporter.parseAsync(scene, { binary: true, animations: [clip], onlyVisible: true });
  m.dispose();
  return out as ArrayBuffer;
}
