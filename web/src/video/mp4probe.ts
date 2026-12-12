// Reads container metadata (ISO BMFF: mp4/mov) straight from the file: frame rate, codec,
// rotation and size. Plays the role ffprobe has in the HLD, without any native tool.

export interface Mp4Info {
  durationS: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  rotation: number;
  codec: string | null;
  sampleCount: number | null;
}

async function readBytes(f: Blob, start: number, len: number): Promise<DataView> {
  const buf = await f.slice(start, start + len).arrayBuffer();
  return new DataView(buf);
}

const fourcc = (dv: DataView, o: number) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));

interface Box {
  type: string;
  start: number; // payload start (relative to dv)
  end: number;
}

function children(dv: DataView, start: number, end: number): Box[] {
  const out: Box[] = [];
  let o = start;
  while (o + 8 <= end) {
    let size = dv.getUint32(o);
    const type = fourcc(dv, o + 4);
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

export async function probeMp4(file: Blob): Promise<Mp4Info | null> {
  try {
    // locate moov among top-level boxes without reading mdat
    let o = 0;
    let moov: DataView | null = null;
    while (o + 8 <= file.size) {
      const h = await readBytes(file, o, 16);
      let size = h.getUint32(0);
      const type = fourcc(h, 4);
      let hdr = 8;
      if (size === 1) {
        size = Number(h.getBigUint64(8));
        hdr = 16;
      } else if (size === 0) size = file.size - o;
      if (size < 8) return null;
      if (type === 'moov') {
        if (size > 200 * 1024 * 1024) return null;
        moov = await readBytes(file, o + hdr, size - hdr);
        break;
      }
      o += size;
    }
    if (!moov) return null;
    const info: Mp4Info = { durationS: null, fps: null, width: null, height: null, rotation: 0, codec: null, sampleCount: null };
    const top = children(moov, 0, moov.byteLength);
    const mvhd = top.find((b) => b.type === 'mvhd');
    if (mvhd) {
      const v = moov.getUint8(mvhd.start);
      const ts = v === 1 ? moov.getUint32(mvhd.start + 20) : moov.getUint32(mvhd.start + 12);
      const dur = v === 1 ? Number(moov.getBigUint64(mvhd.start + 24)) : moov.getUint32(mvhd.start + 16);
      if (ts) info.durationS = dur / ts;
    }
    for (const trak of top.filter((b) => b.type === 'trak')) {
      const tk = children(moov, trak.start, trak.end);
      const mdia = tk.find((b) => b.type === 'mdia');
      if (!mdia) continue;
      const md = children(moov, mdia.start, mdia.end);
      const hdlr = md.find((b) => b.type === 'hdlr');
      if (!hdlr || fourcc(moov, hdlr.start + 8) !== 'vide') continue;
      const tkhd = tk.find((b) => b.type === 'tkhd');
      if (tkhd) {
        const v = moov.getUint8(tkhd.start);
        const m0 = tkhd.start + (v === 1 ? 4 + 8 + 8 + 4 + 4 + 8 : 4 + 4 + 4 + 4 + 4 + 4) + 8 + 2 + 2 + 2 + 2;
        const a = moov.getInt32(m0) / 65536;
        const b = moov.getInt32(m0 + 4) / 65536;
        info.rotation = ((Math.round((Math.atan2(b, a) * 180) / Math.PI) % 360) + 360) % 360;
        info.width = moov.getUint32(m0 + 36) / 65536;
        info.height = moov.getUint32(m0 + 40) / 65536;
      }
      const mdhd = md.find((b) => b.type === 'mdhd');
      let timescale = 0;
      let mediaDur = 0;
      if (mdhd) {
        const v = moov.getUint8(mdhd.start);
        timescale = v === 1 ? moov.getUint32(mdhd.start + 20) : moov.getUint32(mdhd.start + 12);
        mediaDur = v === 1 ? Number(moov.getBigUint64(mdhd.start + 24)) : moov.getUint32(mdhd.start + 16);
      }
      const minf = md.find((b) => b.type === 'minf');
      const stbl = minf && children(moov, minf.start, minf.end).find((b) => b.type === 'stbl');
      if (stbl) {
        const st = children(moov, stbl.start, stbl.end);
        const stsd = st.find((b) => b.type === 'stsd');
        if (stsd && moov.getUint32(stsd.start + 4) > 0) info.codec = fourcc(moov, stsd.start + 12);
        const stts = st.find((b) => b.type === 'stts');
        if (stts && timescale) {
          const count = moov.getUint32(stts.start + 4);
          let samples = 0;
          let best = 0;
          let bestDelta = 0;
          for (let i = 0; i < count; i++) {
            const c = moov.getUint32(stts.start + 8 + i * 8);
            const d = moov.getUint32(stts.start + 12 + i * 8);
            samples += c;
            if (c > best) {
              best = c;
              bestDelta = d;
            }
          }
          info.sampleCount = samples;
          const avg = mediaDur ? samples / (mediaDur / timescale) : 0;
          const mode = bestDelta ? timescale / bestDelta : 0;
          // variable frame rate phones: prefer the average when it disagrees a lot with the mode
          info.fps = mode && Math.abs(mode - avg) / Math.max(1, avg) < 0.15 ? mode : avg || mode;
          if (mediaDur) info.durationS = mediaDur / timescale;
        }
      }
      break;
    }
    return info;
  } catch {
    return null;
  }
}

/** Fallback for containers we cannot parse (webm): measure presented frame times while playing. */
export async function measureFps(video: HTMLVideoElement, seconds = 0.6): Promise<number | null> {
  if (!('requestVideoFrameCallback' in video)) return null;
  const times: number[] = [];
  const wasMuted = video.muted;
  video.muted = true;
  const start = video.currentTime;
  await new Promise<void>((resolve) => {
    const stopAt = performance.now() + seconds * 1000 + 400;
    const cb = (_now: number, meta: { mediaTime: number }) => {
      times.push(meta.mediaTime);
      if (performance.now() < stopAt) video.requestVideoFrameCallback(cb);
      else resolve();
    };
    video.requestVideoFrameCallback(cb);
    video.play().catch(() => resolve());
    setTimeout(resolve, seconds * 1000 + 1500);
  });
  video.pause();
  video.muted = wasMuted;
  video.currentTime = start;
  const d: number[] = [];
  for (let i = 1; i < times.length; i++) if (times[i] > times[i - 1]) d.push(times[i] - times[i - 1]);
  if (d.length < 3) return null;
  d.sort((a, b) => a - b);
  const med = d[Math.floor(d.length / 2)];
  return med > 0 ? 1 / med : null;
}
