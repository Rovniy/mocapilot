// Minimal binary FBX (7.4) writer. Node/property encoding follows the format as written by
// Blender's and Assimp's exporters; the FileId/CreationTime/footer constants are the known-good
// values those exporters use so the Autodesk FBX SDK (Unity, Maya) accepts the file.

export type FbxProp =
  | { t: 'C'; v: boolean }
  | { t: 'Y'; v: number }
  | { t: 'I'; v: number }
  | { t: 'F'; v: number }
  | { t: 'D'; v: number }
  | { t: 'L'; v: bigint }
  | { t: 'S'; v: Uint8Array }
  | { t: 'R'; v: Uint8Array }
  | { t: 'i'; v: Int32Array }
  | { t: 'l'; v: BigInt64Array }
  | { t: 'f'; v: Float32Array }
  | { t: 'd'; v: Float64Array }
  | { t: 'b'; v: Uint8Array };

export class FbxNode {
  children: FbxNode[] = [];
  constructor(
    public name: string,
    public props: FbxProp[] = [],
  ) {}
  add(name: string, ...props: FbxProp[]): FbxNode {
    const n = new FbxNode(name, props);
    this.children.push(n);
    return n;
  }
}

const enc = new TextEncoder();
export const P = {
  bool: (v: boolean): FbxProp => ({ t: 'C', v }),
  i32: (v: number): FbxProp => ({ t: 'I', v }),
  f32: (v: number): FbxProp => ({ t: 'F', v }),
  f64: (v: number): FbxProp => ({ t: 'D', v }),
  i64: (v: number | bigint): FbxProp => ({ t: 'L', v: BigInt(v) }),
  str: (v: string): FbxProp => ({ t: 'S', v: enc.encode(v) }),
  raw: (v: Uint8Array): FbxProp => ({ t: 'R', v }),
  i32a: (v: ArrayLike<number>): FbxProp => ({ t: 'i', v: Int32Array.from(v) }),
  i64a: (v: ArrayLike<number | bigint>): FbxProp => ({ t: 'l', v: BigInt64Array.from(Array.from(v, (x) => BigInt(x))) }),
  f32a: (v: ArrayLike<number>): FbxProp => ({ t: 'f', v: Float32Array.from(v) }),
  f64a: (v: ArrayLike<number>): FbxProp => ({ t: 'd', v: Float64Array.from(v) }),
};

/** "Name" + 0x00 0x01 + "Class", as used for object names in binary FBX. */
export function fbxName(name: string, cls: string) {
  return name + String.fromCharCode(0, 1) + cls;
}

const HEAD_MAGIC = [...enc.encode('Kaydara FBX Binary  '), 0x00, 0x1a, 0x00];
const FILE_ID = [0x28, 0xb3, 0x2a, 0xeb, 0xb6, 0x24, 0xcc, 0xc2, 0xbf, 0xc8, 0xb0, 0x2a, 0xa9, 0x2b, 0xfc, 0xf1];
const FOOT_ID = [0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e];
const FOOT_MAGIC = [0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b];
export const FBX_CREATION_TIME = '1970-01-01 10:00:00:000';
export const FBX_FILE_ID = new Uint8Array(FILE_ID);

const ALWAYS_SENTINEL = new Set(['AnimationStack', 'AnimationLayer']);
const SENTINEL = 13; // 7.4: three uint32 + one uint8

function propSize(p: FbxProp): number {
  switch (p.t) {
    case 'C':
      return 2;
    case 'Y':
      return 3;
    case 'I':
    case 'F':
      return 5;
    case 'D':
    case 'L':
      return 9;
    case 'S':
    case 'R':
      return 5 + p.v.byteLength;
    default:
      return 13 + p.v.byteLength;
  }
}

function needsSentinel(n: FbxNode, isLast: boolean) {
  if (n.children.length) return true;
  return (n.props.length === 0 && !isLast) || ALWAYS_SENTINEL.has(n.name);
}

function nodeSize(n: FbxNode, isLast: boolean): number {
  let s = 13 + enc.encode(n.name).byteLength;
  for (const p of n.props) s += propSize(p);
  n.children.forEach((c, i) => (s += nodeSize(c, i === n.children.length - 1)));
  if (needsSentinel(n, isLast)) s += SENTINEL;
  return s;
}

class Writer {
  buf: Uint8Array;
  dv: DataView;
  pos = 0;
  constructor(size: number) {
    this.buf = new Uint8Array(size);
    this.dv = new DataView(this.buf.buffer);
  }
  u8(v: number) {
    this.dv.setUint8(this.pos, v);
    this.pos += 1;
  }
  u32(v: number) {
    this.dv.setUint32(this.pos, v, true);
    this.pos += 4;
  }
  bytes(b: ArrayLike<number>) {
    this.buf.set(b as ArrayLike<number>, this.pos);
    this.pos += b.length;
  }
  zeros(n: number) {
    this.pos += n; // buffer is zero-initialised
  }
}

function writeProp(w: Writer, p: FbxProp) {
  w.u8(p.t.charCodeAt(0));
  switch (p.t) {
    case 'C':
      w.u8(p.v ? 1 : 0);
      return;
    case 'Y':
      w.dv.setInt16(w.pos, p.v, true);
      w.pos += 2;
      return;
    case 'I':
      w.dv.setInt32(w.pos, p.v, true);
      w.pos += 4;
      return;
    case 'F':
      w.dv.setFloat32(w.pos, p.v, true);
      w.pos += 4;
      return;
    case 'D':
      w.dv.setFloat64(w.pos, p.v, true);
      w.pos += 8;
      return;
    case 'L':
      w.dv.setBigInt64(w.pos, p.v, true);
      w.pos += 8;
      return;
    case 'S':
    case 'R':
      w.u32(p.v.byteLength);
      w.bytes(p.v);
      return;
    default: {
      const bytes = new Uint8Array(p.v.buffer, p.v.byteOffset, p.v.byteLength);
      w.u32(p.v.length);
      w.u32(0); // encoding: raw
      w.u32(bytes.byteLength);
      w.bytes(bytes);
    }
  }
}

function writeNode(w: Writer, n: FbxNode, isLast: boolean) {
  const start = w.pos;
  const size = nodeSize(n, isLast);
  const nameBytes = enc.encode(n.name);
  let propLen = 0;
  for (const p of n.props) propLen += propSize(p);
  w.u32(start + size);
  w.u32(n.props.length);
  w.u32(propLen);
  w.u8(nameBytes.byteLength);
  w.bytes(nameBytes);
  for (const p of n.props) writeProp(w, p);
  n.children.forEach((c, i) => writeNode(w, c, i === n.children.length - 1));
  if (needsSentinel(n, isLast)) w.zeros(SENTINEL);
  if (w.pos !== start + size) throw new Error('FBX size mismatch in ' + n.name);
}

/** Serialise top-level nodes into a binary FBX file. */
export function writeFbx(top: FbxNode[], version = 7400): Uint8Array {
  let body = 0;
  top.forEach((n, i) => (body += nodeSize(n, i === top.length - 1)));
  body += SENTINEL;
  const headLen = HEAD_MAGIC.length + 4;
  const afterBody = headLen + body;
  const footStart = afterBody + 16 + 4;
  let pad = ((footStart + 15) & ~15) - footStart;
  if (pad === 0) pad = 16;
  const total = footStart + pad + 4 + 120 + 16;
  const w = new Writer(total);
  w.bytes(HEAD_MAGIC);
  w.u32(version);
  top.forEach((n, i) => writeNode(w, n, i === top.length - 1));
  w.zeros(SENTINEL);
  w.bytes(FOOT_ID);
  w.zeros(4);
  w.zeros(pad);
  w.u32(version);
  w.zeros(120);
  w.bytes(FOOT_MAGIC);
  if (w.pos !== total) throw new Error('FBX total size mismatch');
  return w.buf;
}
