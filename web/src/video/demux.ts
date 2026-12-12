// Minimal MP4/MOV demuxer for the video track: codec config and the sample table, enough to feed
// WebCodecs VideoDecoder frame by frame (no seeking, so it is fast and works in background tabs).

export interface Mp4Sample {
  offset: number;
  size: number;
  /** presentation time, seconds, starting at 0 */
  t: number;
  /** timestamp for EncodedVideoChunk, microseconds */
  us: number;
  durUs: number;
  key: boolean;
}

export interface Mp4Track {
  codec: string;
  description: Uint8Array | undefined;
  codedWidth: number;
  codedHeight: number;
  rotation: number;
  timescale: number;
  samples: Mp4Sample[]; // decode order
}

const cc = (dv: DataView, o: number) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));

interface Box {
  type: string;
  start: number;
  end: number;
}
function boxes(dv: DataView, start: number, end: number): Box[] {
  const out: Box[] = [];
  let o = start;
  while (o + 8 <= end) {
    let size = dv.getUint32(o);
    const type = cc(dv, o + 4);
    let hdr = 8;
    if (size === 1) {
      size = Number(dv.getBigUint64(o + 8));
      hdr = 16;
    } else if (size === 0) size = end - o;
    if (size < hdr || o + size > end) break;
    out.push({ type, start: o + hdr, end: o + size });
    o += size;
  }
  return out;
}
const find = (dv: DataView, b: Box | undefined, type: string) => (b ? boxes(dv, b.start, b.end).find((x) => x.type === type) : undefined);

async function readMoov(file: Blob): Promise<DataView | null> {
  let o = 0;
  while (o + 8 <= file.size) {
    const h = new DataView(await file.slice(o, o + 16).arrayBuffer());
    let size = h.getUint32(0);
    const type = cc(h, 4);
    let hdr = 8;
    if (size === 1) {
      size = Number(h.getBigUint64(8));
      hdr = 16;
    } else if (size === 0) size = file.size - o;
    if (size < 8) return null;
    if (type === 'moov') return new DataView(await file.slice(o + hdr, o + size).arrayBuffer());
    o += size;
  }
  return null;
}

function hex(n: number, w = 2) {
  return n.toString(16).padStart(w, '0');
}

function avcCodec(avcC: Uint8Array) {
  return 'avc1.' + hex(avcC[1]) + hex(avcC[2]) + hex(avcC[3]);
}

function hevcCodec(type: string, h: Uint8Array) {
  const space = h[1] >> 6;
  const tier = (h[1] >> 5) & 1;
  const profile = h[1] & 0x1f;
  let compat = ((h[2] << 24) | (h[3] << 16) | (h[4] << 8) | h[5]) >>> 0;
  // reverse the 32 compatibility bits
  let rev = 0;
  for (let i = 0; i < 32; i++) {
    rev = (rev << 1) | (compat & 1);
    compat >>>= 1;
  }
  const level = h[12];
  const cons = Array.from(h.slice(6, 12));
  while (cons.length && cons[cons.length - 1] === 0) cons.pop();
  return [type, (['', 'A', 'B', 'C'][space] ?? '') + profile, (rev >>> 0).toString(16), (tier ? 'H' : 'L') + level, ...cons.map((c) => c.toString(16))].join('.');
}

export async function demuxMp4(file: Blob): Promise<Mp4Track | null> {
  const dv = await readMoov(file);
  if (!dv) return null;
  for (const trak of boxes(dv, 0, dv.byteLength).filter((b) => b.type === 'trak')) {
    const mdia = find(dv, trak, 'mdia');
    const hdlr = find(dv, mdia, 'hdlr');
    if (!hdlr || cc(dv, hdlr.start + 8) !== 'vide') continue;
    const tkhd = find(dv, trak, 'tkhd');
    let rotation = 0;
    if (tkhd) {
      const v = dv.getUint8(tkhd.start);
      const m0 = tkhd.start + (v === 1 ? 36 : 24) + 16;
      const a = dv.getInt32(m0) / 65536;
      const b = dv.getInt32(m0 + 4) / 65536;
      rotation = ((Math.round((Math.atan2(b, a) * 180) / Math.PI) % 360) + 360) % 360;
    }
    const mdhd = find(dv, mdia, 'mdhd');
    if (!mdhd) return null;
    const mv = dv.getUint8(mdhd.start);
    const timescale = mv === 1 ? dv.getUint32(mdhd.start + 20) : dv.getUint32(mdhd.start + 12);
    const stbl = find(dv, find(dv, mdia, 'minf'), 'stbl');
    if (!stbl) return null;
    const st = (t: string) => find(dv, stbl, t);
    const stsd = st('stsd');
    if (!stsd) return null;
    const entry = boxes(dv, stsd.start + 8, stsd.end)[0];
    if (!entry) return null;
    const fmt = entry.type;
    const codedWidth = dv.getUint16(entry.start + 24);
    const codedHeight = dv.getUint16(entry.start + 26);
    const kids = boxes(dv, entry.start + 78, entry.end);
    let codec = '';
    let description: Uint8Array | undefined;
    const cfg = kids.find((k) => k.type === 'avcC' || k.type === 'hvcC');
    if (cfg) description = new Uint8Array(dv.buffer, dv.byteOffset + cfg.start, cfg.end - cfg.start).slice();
    if ((fmt === 'avc1' || fmt === 'avc3') && description) codec = avcCodec(description);
    else if ((fmt === 'hvc1' || fmt === 'hev1') && description) codec = hevcCodec(fmt, description);
    else return null;

    // sample table
    const stsz = st('stsz');
    const stts = st('stts');
    const stsc = st('stsc');
    const co32 = st('stco');
    const stco = co32 ?? st('co64');
    if (!stsz || !stts || !stsc || !stco) return null;
    const fixed = dv.getUint32(stsz.start + 4);
    const count = dv.getUint32(stsz.start + 8);
    if (!count) return null;
    const sizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || dv.getUint32(stsz.start + 12 + i * 4);
    const dts = new Float64Array(count);
    const durs = new Float64Array(count);
    {
      const n = dv.getUint32(stts.start + 4);
      let k = 0;
      let t = 0;
      for (let e = 0; e < n && k < count; e++) {
        const c = dv.getUint32(stts.start + 8 + e * 8);
        const d = dv.getUint32(stts.start + 12 + e * 8);
        for (let j = 0; j < c && k < count; j++, k++) {
          dts[k] = t;
          durs[k] = d;
          t += d;
        }
      }
    }
    const cts = Float64Array.from(dts);
    const ctts = st('ctts');
    if (ctts) {
      const n = dv.getUint32(ctts.start + 4);
      let k = 0;
      for (let e = 0; e < n && k < count; e++) {
        const c = dv.getUint32(ctts.start + 8 + e * 8);
        const off = dv.getInt32(ctts.start + 12 + e * 8);
        for (let j = 0; j < c && k < count; j++, k++) cts[k] += off;
      }
    }
    const isCo64 = !co32;
    const nChunks = dv.getUint32(stco.start + 4);
    const chunkOff = (c: number) => (isCo64 ? Number(dv.getBigUint64(stco.start + 8 + c * 8)) : dv.getUint32(stco.start + 8 + c * 4));
    const offsets = new Float64Array(count);
    {
      const n = dv.getUint32(stsc.start + 4);
      const runs = Array.from({ length: n }, (_, e) => ({ first: dv.getUint32(stsc.start + 8 + e * 12) - 1, per: dv.getUint32(stsc.start + 12 + e * 12) }));
      let k = 0;
      for (let r = 0; r < runs.length; r++) {
        const last = r + 1 < runs.length ? runs[r + 1].first : nChunks;
        for (let c = runs[r].first; c < last && k < count; c++) {
          let o = chunkOff(c);
          for (let j = 0; j < runs[r].per && k < count; j++, k++) {
            offsets[k] = o;
            o += sizes[k];
          }
        }
      }
    }
    const stss = st('stss');
    const key = new Uint8Array(count).fill(stss ? 0 : 1);
    if (stss) {
      const n = dv.getUint32(stss.start + 4);
      for (let e = 0; e < n; e++) {
        const i = dv.getUint32(stss.start + 8 + e * 4) - 1;
        if (i >= 0 && i < count) key[i] = 1;
      }
    }
    let minCts = Infinity;
    for (let i = 0; i < count; i++) minCts = Math.min(minCts, cts[i]);
    const samples: Mp4Sample[] = [];
    for (let i = 0; i < count; i++) {
      const t = (cts[i] - minCts) / timescale;
      samples.push({ offset: offsets[i], size: sizes[i], t, us: Math.round(t * 1e6), durUs: Math.round((durs[i] / timescale) * 1e6), key: key[i] === 1 });
    }
    return { codec, description, codedWidth, codedHeight, rotation, timescale, samples };
  }
  return null;
}
