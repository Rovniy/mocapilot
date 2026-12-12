// Sequential frame decoding with WebCodecs. Frames come out in presentation order, upright
// (container rotation applied), as a canvas MediaPipe can read.
import { demuxMp4, Mp4Track } from './demux';

export interface DecodedFrame {
  /** presentation time, seconds */
  t: number;
  /** upright image of the frame (reused between frames: read it before asking for the next one) */
  image: OffscreenCanvas;
  width: number;
  height: number;
}

export async function openDecoder(file: Blob): Promise<{ track: Mp4Track; config: VideoDecoderConfig } | null> {
  if (typeof VideoDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  const track = await demuxMp4(file);
  if (!track || !track.samples.length) return null;
  const config: VideoDecoderConfig = {
    codec: track.codec,
    description: track.description,
    codedWidth: track.codedWidth,
    codedHeight: track.codedHeight,
    optimizeForLatency: false,
  };
  try {
    const s = await VideoDecoder.isConfigSupported(config);
    if (!s.supported) return null;
  } catch {
    return null;
  }
  return { track, config };
}

export async function* decodeFrames(
  file: Blob,
  dec: { track: Mp4Track; config: VideoDecoderConfig },
  opts: { maxSeconds: number; maxFps: number; signal?: AbortSignal },
): AsyncGenerator<DecodedFrame> {
  const { track, config } = dec;
  const queue: VideoFrame[] = [];
  let error: unknown = null;
  let wake: (() => void) | null = null;
  const poke = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  const decoder = new VideoDecoder({
    output: (f) => {
      queue.push(f);
      poke();
    },
    error: (e) => {
      error = e;
      poke();
    },
  });
  decoder.addEventListener('dequeue', poke);
  decoder.configure(config);
  const rot = track.rotation;
  const swap = rot === 90 || rot === 270;
  let canvas: OffscreenCanvas | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | null = null;
  const samples = track.samples;
  // stop feeding after the last keyframe group that covers maxSeconds
  let lastNeeded = samples.length;
  for (let i = 0; i < samples.length; i++) if (samples[i].key && samples[i].t > opts.maxSeconds + 0.1) {
    lastNeeded = i;
    break;
  }
  let next = 0;
  let flushing: Promise<void> | null = null;
  let flushed = false;
  let lastT = -Infinity;
  const minDt = 1 / opts.maxFps - 1e-4;
  // read compressed data in larger contiguous blocks
  let blockStart = 0;
  let block: Uint8Array | null = null;
  const readSample = async (i: number) => {
    const s = samples[i];
    if (!block || s.offset < blockStart || s.offset + s.size > blockStart + block.byteLength) {
      blockStart = s.offset;
      let end = s.offset + s.size;
      for (let j = i + 1; j < Math.min(lastNeeded, i + 64); j++) {
        if (samples[j].offset < end || samples[j].offset > end + 65536 || samples[j].offset + samples[j].size - blockStart > 8 * 1024 * 1024) break;
        end = samples[j].offset + samples[j].size;
      }
      block = new Uint8Array(await file.slice(blockStart, end).arrayBuffer());
    }
    return block.subarray(s.offset - blockStart, s.offset - blockStart + s.size);
  };
  try {
    for (;;) {
      if (opts.signal?.aborted) throw new DOMException('Обработка отменена', 'AbortError');
      if (error) throw error;
      while (next < lastNeeded && decoder.decodeQueueSize < 6 && queue.length < 4) {
        const s = samples[next];
        const data = await readSample(next);
        decoder.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: s.us, duration: s.durUs, data }));
        next++;
      }
      if (next >= lastNeeded && !flushing) flushing = decoder.flush().then(() => {
        flushed = true;
        poke();
      }, (e) => {
        error = e;
        poke();
      });
      const f = queue.shift();
      if (f) {
        const t = f.timestamp / 1e6;
        if (t > opts.maxSeconds || t - lastT < minDt) {
          f.close();
          continue;
        }
        lastT = t;
        const w = f.displayWidth;
        const h = f.displayHeight;
        const W = swap ? h : w;
        const H = swap ? w : h;
        if (!canvas || canvas.width !== W || canvas.height !== H) {
          canvas = new OffscreenCanvas(W, H);
          ctx = canvas.getContext('2d')!;
        }
        ctx!.setTransform(1, 0, 0, 1, 0, 0);
        if (rot === 90) ctx!.setTransform(0, 1, -1, 0, W, 0);
        else if (rot === 180) ctx!.setTransform(-1, 0, 0, -1, W, H);
        else if (rot === 270) ctx!.setTransform(0, -1, 1, 0, 0, H);
        ctx!.drawImage(f, 0, 0, w, h);
        f.close();
        yield { t, image: canvas, width: W, height: H };
        continue;
      }
      if (flushed) break;
      await new Promise<void>((r) => {
        wake = r;
        // the decoder always calls back (output, dequeue or flush); the timer is only a safety net
        setTimeout(r, 1000);
      });
    }
  } finally {
    for (const f of queue) f.close();
    if (decoder.state !== 'closed') decoder.close();
  }
}
