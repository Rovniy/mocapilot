// Builds the FBX scene for a skeletal animation on the Mixamo skeleton (bones named mixamorig:*),
// 30 fps, metres (UnitScaleFactor 100), Y up, rest pose = T-pose.
import { Euler, Quaternion } from 'three';
import type { Animation } from '../core/animation';
import { BONES, BONE_COUNT, LEAF_BONES, MIXAMO_PREFIX, PARENT_INDEX } from '../core/skeleton';
import { FBX_CREATION_TIME, FBX_FILE_ID, FbxNode, P, fbxName, writeFbx } from './fbxBinary';

export const KTIME_PER_SECOND = 46186158000n;
const DEG = 180 / Math.PI;

function p70(parent: FbxNode) {
  const props = parent.add('Properties70');
  return {
    node: props,
    int: (name: string, v: number, type = 'int', label = 'Integer') => props.add('P', P.str(name), P.str(type), P.str(label), P.str(''), P.i32(v)),
    enm: (name: string, v: number) => props.add('P', P.str(name), P.str('enum'), P.str(''), P.str(''), P.i32(v)),
    dbl: (name: string, v: number) => props.add('P', P.str(name), P.str('double'), P.str('Number'), P.str(''), P.f64(v)),
    time: (name: string, v: bigint) => props.add('P', P.str(name), P.str('KTime'), P.str('Time'), P.str(''), P.i64(v)),
    str: (name: string, v: string, type = 'KString', label = '') => props.add('P', P.str(name), P.str(type), P.str(label), P.str(''), P.str(v)),
    compound: (name: string) => props.add('P', P.str(name), P.str('Compound'), P.str(''), P.str('')),
    vec: (name: string, type: string, label: string, flags: string, v: [number, number, number]) =>
      props.add('P', P.str(name), P.str(type), P.str(label), P.str(flags), P.f64(v[0]), P.f64(v[1]), P.f64(v[2])),
    num: (name: string, v: number) => props.add('P', P.str(name), P.str('Number'), P.str(''), P.str('A'), P.f64(v)),
  };
}

/** Unwrap Euler angles (radians) so each frame is closest to the previous one. */
export function eulerFilter(prev: [number, number, number], cur: [number, number, number]): [number, number, number] {
  const wrap = (a: number, ref: number) => a + 2 * Math.PI * Math.round((ref - a) / (2 * Math.PI));
  const c1: [number, number, number] = [wrap(cur[0], prev[0]), wrap(cur[1], prev[1]), wrap(cur[2], prev[2])];
  // equivalent representation for XYZ-extrinsic: (x + pi, pi - y, z + pi)
  const alt: [number, number, number] = [cur[0] + Math.PI, Math.PI - cur[1], cur[2] + Math.PI];
  const c2: [number, number, number] = [wrap(alt[0], prev[0]), wrap(alt[1], prev[1]), wrap(alt[2], prev[2])];
  const d = (c: number[]) => Math.abs(c[0] - prev[0]) + Math.abs(c[1] - prev[1]) + Math.abs(c[2] - prev[2]);
  return d(c1) <= d(c2) ? c1 : c2;
}

export interface FbxExportOptions {
  takeName?: string;
  fileName?: string;
}

export function animationToFbx(anim: Animation, opts: FbxExportOptions = {}): Uint8Array {
  const take = opts.takeName ?? 'Take 001';
  const fileName = opts.fileName ?? 'animation.fbx';
  const frames = anim.frames;
  const tPerFrame = KTIME_PER_SECOND / BigInt(anim.fps);
  const stop = tPerFrame * BigInt(Math.max(0, frames - 1));
  let nextId = 100000n;
  const id = () => ++nextId;

  const top: FbxNode[] = [];

  // Header
  const hdr = new FbxNode('FBXHeaderExtension');
  hdr.add('FBXHeaderVersion', P.i32(1003));
  hdr.add('FBXVersion', P.i32(7400));
  hdr.add('EncryptionType', P.i32(0));
  const ts = hdr.add('CreationTimeStamp');
  ts.add('Version', P.i32(1000));
  for (const [k, v] of [['Year', 1970], ['Month', 1], ['Day', 1], ['Hour', 10], ['Minute', 0], ['Second', 0], ['Millisecond', 0]] as const) ts.add(k, P.i32(v));
  hdr.add('Creator', P.str('Mocapilot 0.1 FBX exporter'));
  const si = hdr.add('SceneInfo', P.str(fbxName('GlobalInfo', 'SceneInfo')), P.str('UserData'));
  si.add('Type', P.str('UserData'));
  si.add('Version', P.i32(100));
  const md = si.add('MetaData');
  md.add('Version', P.i32(100));
  for (const k of ['Title', 'Subject', 'Author', 'Keywords', 'Revision', 'Comment']) md.add(k, P.str(''));
  const sip = p70(si);
  sip.str('DocumentUrl', fileName, 'KString', 'Url');
  sip.str('SrcDocumentUrl', fileName, 'KString', 'Url');
  sip.compound('Original');
  sip.str('Original|ApplicationVendor', 'Mocapilot');
  sip.str('Original|ApplicationName', 'Mocapilot');
  sip.str('Original|ApplicationVersion', '0.1');
  sip.str('Original|DateTime_GMT', '01/01/1970 00:00:00.000', 'DateTime');
  sip.str('Original|FileName', fileName);
  sip.compound('LastSaved');
  sip.str('LastSaved|ApplicationVendor', 'Mocapilot');
  sip.str('LastSaved|ApplicationName', 'Mocapilot');
  sip.str('LastSaved|ApplicationVersion', '0.1');
  sip.str('LastSaved|DateTime_GMT', '01/01/1970 00:00:00.000', 'DateTime');
  top.push(hdr);
  top.push(new FbxNode('FileId', [P.raw(FBX_FILE_ID)]));
  top.push(new FbxNode('CreationTime', [P.str(FBX_CREATION_TIME)]));
  top.push(new FbxNode('Creator', [P.str('Mocapilot 0.1 FBX exporter')]));

  // Global settings: Y up, Z front, X right-handed; metres
  const gs = new FbxNode('GlobalSettings');
  gs.add('Version', P.i32(1000));
  const g = p70(gs);
  g.int('UpAxis', 1);
  g.int('UpAxisSign', 1);
  g.int('FrontAxis', 2);
  g.int('FrontAxisSign', 1);
  g.int('CoordAxis', 0);
  g.int('CoordAxisSign', 1);
  g.int('OriginalUpAxis', 1);
  g.int('OriginalUpAxisSign', 1);
  g.dbl('UnitScaleFactor', 100);
  g.dbl('OriginalUnitScaleFactor', 100);
  g.vec('AmbientColor', 'ColorRGB', 'Color', '', [0, 0, 0]);
  g.str('DefaultCamera', 'Producer Perspective');
  g.enm('TimeMode', anim.fps === 60 ? 3 : anim.fps === 24 ? 11 : 6);
  g.enm('TimeProtocol', 2);
  g.enm('SnapOnFrameMode', 0);
  g.time('TimeSpanStart', 0n);
  g.time('TimeSpanStop', stop);
  g.dbl('CustomFrameRate', anim.fps);
  g.compound('TimeMarker');
  g.int('CurrentTimeMarker', -1);
  top.push(gs);

  const docId = id();
  const docs = new FbxNode('Documents');
  docs.add('Count', P.i32(1));
  const doc = docs.add('Document', P.i64(docId), P.str('Scene'), P.str('Scene'));
  const dp = p70(doc);
  dp.node.add('P', P.str('SourceObject'), P.str('object'), P.str(''), P.str(''));
  dp.str('ActiveAnimStackName', take);
  doc.add('RootNode', P.i64(0));
  top.push(docs);
  top.push(new FbxNode('References'));

  // Objects
  const objects = new FbxNode('Objects');
  const conns = new FbxNode('Connections');
  const modelIds: bigint[] = [];
  const attrIds: bigint[] = [];
  for (let b = 0; b < BONE_COUNT; b++) {
    modelIds.push(id());
    attrIds.push(id());
  }
  for (let b = 0; b < BONE_COUNT; b++) {
    const name = MIXAMO_PREFIX + BONES[b].name;
    const na = objects.add('NodeAttribute', P.i64(attrIds[b]), P.str(fbxName(name, 'NodeAttribute')), P.str('LimbNode'));
    const nap = p70(na);
    nap.dbl('Size', 1);
    na.add('TypeFlags', P.str('Skeleton'));

    const m = objects.add('Model', P.i64(modelIds[b]), P.str(fbxName(name, 'Model')), P.str('LimbNode'));
    m.add('Version', P.i32(232));
    const mp = p70(m);
    mp.int('RotationActive', 1, 'bool', '');
    mp.enm('InheritType', 1);
    mp.vec('ScalingMax', 'Vector3D', 'Vector', '', [0, 0, 0]);
    mp.int('DefaultAttributeIndex', 0);
    // rest pose: T-pose (the root keeps its rest height; animation moves it)
    const t: [number, number, number] = [anim.rest[b * 3], anim.rest[b * 3 + 1], anim.rest[b * 3 + 2]];
    mp.vec('Lcl Translation', 'Lcl Translation', '', 'A', t);
    mp.vec('Lcl Rotation', 'Lcl Rotation', '', 'A', [0, 0, 0]);
    mp.vec('Lcl Scaling', 'Lcl Scaling', '', 'A', [1, 1, 1]);
    m.add('MultiLayer', P.i32(0));
    m.add('MultiTake', P.i32(0));
    m.add('Shading', P.bool(true));
    m.add('Culling', P.str('CullingOff'));

    const parent = PARENT_INDEX[b];
    conns.add('C', P.str('OO'), P.i64(modelIds[b]), P.i64(parent < 0 ? 0n : modelIds[parent]));
    conns.add('C', P.str('OO'), P.i64(attrIds[b]), P.i64(modelIds[b]));
  }

  // Animation stack / layer
  const stackId = id();
  const layerId = id();
  const stack = objects.add('AnimationStack', P.i64(stackId), P.str(fbxName(take, 'AnimStack')), P.str(''));
  const sp = p70(stack);
  sp.time('LocalStart', 0n);
  sp.time('LocalStop', stop);
  sp.time('ReferenceStart', 0n);
  sp.time('ReferenceStop', stop);
  objects.add('AnimationLayer', P.i64(layerId), P.str(fbxName('BaseLayer', 'AnimLayer')), P.str(''));
  conns.add('C', P.str('OO'), P.i64(layerId), P.i64(stackId));

  const keyTimes = Array.from({ length: frames }, (_, i) => tPerFrame * BigInt(i));
  const addCurve = (curveNodeId: bigint, axis: 'X' | 'Y' | 'Z', values: Float32Array) => {
    const cid = id();
    const c = objects.add('AnimationCurve', P.i64(cid), P.str(fbxName('', 'AnimCurve')), P.str(''));
    c.add('Default', P.f64(values[0] ?? 0));
    c.add('KeyVer', P.i32(4008));
    c.add('KeyTime', P.i64a(keyTimes));
    c.add('KeyValueFloat', P.f32a(values));
    c.add('KeyAttrFlags', P.i32a([24836]));
    c.add('KeyAttrDataFloat', P.f32a([0, 0, 9.419963346924634e-30, 0]));
    c.add('KeyAttrRefCount', P.i32a([frames]));
    conns.add('C', P.str('OP'), P.i64(cid), P.i64(curveNodeId), P.str('d|' + axis));
  };
  const addCurveNode = (kind: 'R' | 'T', model: bigint, attr: string, xs: Float32Array, ys: Float32Array, zs: Float32Array) => {
    const cn = id();
    const n = objects.add('AnimationCurveNode', P.i64(cn), P.str(fbxName(kind, 'AnimCurveNode')), P.str(''));
    const np = p70(n);
    np.num('d|X', xs[0]);
    np.num('d|Y', ys[0]);
    np.num('d|Z', zs[0]);
    conns.add('C', P.str('OO'), P.i64(cn), P.i64(layerId));
    conns.add('C', P.str('OP'), P.i64(cn), P.i64(model), P.str(attr));
    addCurve(cn, 'X', xs);
    addCurve(cn, 'Y', ys);
    addCurve(cn, 'Z', zs);
  };

  const q = new Quaternion();
  const e = new Euler();
  let curveNodes = 0;
  for (let b = 0; b < BONE_COUNT; b++) {
    if (LEAF_BONES.has(BONES[b].name)) continue;
    const xs = new Float32Array(frames);
    const ys = new Float32Array(frames);
    const zs = new Float32Array(frames);
    let prev: [number, number, number] | null = null;
    for (let f = 0; f < frames; f++) {
      const o = (f * BONE_COUNT + b) * 4;
      q.set(anim.rot[o], anim.rot[o + 1], anim.rot[o + 2], anim.rot[o + 3]);
      // FBX eEulerXYZ (X first, extrinsic) == three.js order 'ZYX'
      e.setFromQuaternion(q, 'ZYX');
      let cur: [number, number, number] = [e.x, e.y, e.z];
      if (prev) cur = eulerFilter(prev, cur);
      prev = cur;
      xs[f] = cur[0] * DEG;
      ys[f] = cur[1] * DEG;
      zs[f] = cur[2] * DEG;
    }
    addCurveNode('R', modelIds[b], 'Lcl Rotation', xs, ys, zs);
    curveNodes++;
  }
  {
    const xs = new Float32Array(frames);
    const ys = new Float32Array(frames);
    const zs = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      xs[f] = anim.root[f * 3];
      ys[f] = anim.root[f * 3 + 1];
      zs[f] = anim.root[f * 3 + 2];
    }
    addCurveNode('T', modelIds[0], 'Lcl Translation', xs, ys, zs);
    curveNodes++;
  }

  const defs = new FbxNode('Definitions');
  defs.add('Version', P.i32(100));
  const types: [string, number][] = [
    ['GlobalSettings', 1],
    ['Model', BONE_COUNT],
    ['NodeAttribute', BONE_COUNT],
    ['AnimationStack', 1],
    ['AnimationLayer', 1],
    ['AnimationCurveNode', curveNodes],
    ['AnimationCurve', curveNodes * 3],
  ];
  defs.add('Count', P.i32(types.reduce((a, [, c]) => a + c, 0)));
  for (const [name, count] of types) defs.add('ObjectType', P.str(name)).add('Count', P.i32(count));

  top.push(defs, objects, conns);

  const takes = new FbxNode('Takes');
  takes.add('Current', P.str(take));
  const tk = takes.add('Take', P.str(take));
  tk.add('FileName', P.str(take.replace(/\s+/g, '_') + '.tak'));
  tk.add('LocalTime', P.i64(0n), P.i64(stop));
  tk.add('ReferenceTime', P.i64(0n), P.i64(stop));
  top.push(takes);

  return writeFbx(top);
}
