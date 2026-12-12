// Runs MediaPipe over every frame: body pose on the full frame, then each hand on an upscaled crop
// around the wrist (hands are tiny at 3-4 m, the crop makes Hand Landmarker work).
// Frames come from WebCodecs (sequential decode, no seeking); seeking the <video> is the fallback.
import type { NormalizedLandmark } from '@mediapipe/tasks-vision';
import type { Landmarkers } from './mediapipe';
import type { RawCapture, VideoMeta } from '../core/capture';
import { seekTo } from '../video/frames';
import { decodeFrames, openDecoder } from '../video/decode';
import { sidePL } from '../core/landmarks';

export const MAX_SECONDS = 30;

export interface CaptureProgress {
  done: number;
  total: number;
  elapsed: number;
  pose: NormalizedLandmark[] | null;
  hands: { L: NormalizedLandmark[] | null; R: NormalizedLandmark[] | null };
  time: number;
  image: CanvasImageSource;
  width: number;
  height: number;
  decoder: 'webcodecs' | 'seek';
}

let lastTs = 0;
function nextTs(t: number) {
  // MediaPipe VIDEO mode wants strictly increasing timestamps across all calls
  const ts = Math.max(lastTs + 1, Math.round(t * 1000));
  lastTs = ts;
  return ts;
}

const CROP = 256;

const yieldTask = () =>
  new Promise<void>((r) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => r();
    ch.port2.postMessage(0);
  });

export async function runCapture(
  video: HTMLVideoElement,
  file: Blob | null,
  meta: VideoMeta,
  lm: Landmarkers,
  opts: { signal?: AbortSignal; onProgress?: (p: CaptureProgress) => void },
): Promise<RawCapture> {
  const maxFps = meta.fps >= 50 ? 61 : 31;
  const dur = Math.min(meta.duration, MAX_SECONDS);
  const total = Math.max(1, Math.floor(dur * Math.min(meta.fps || 30, maxFps)));
  const cap: RawCapture = {
    version: 1,
    video: meta,
    sampleFps: 30,
    times: [],
    poseWorld: [],
    poseImage: [],
    poseVis: [],
    posePresent: [],
    hands: { L: { world: [], image: [], score: [] }, R: { world: [], image: [], score: [] } },
    model: lm.poseModel,
  };
  const crop = document.createElement('canvas');
  crop.width = crop.height = CROP;
  const cctx = crop.getContext('2d')!;
  const t0 = performance.now();
  lastTs = Math.max(lastTs, Math.round(performance.now()));
  const tsBase = lastTs + 1;
  video.pause();

  const processFrame = (image: CanvasImageSource & TexImageSource, W: number, H: number, t: number, mode: CaptureProgress['decoder']) => {
    const i = cap.times.length;
    cap.times.push(t);
    for (let k = 0; k < 99; k++) cap.poseWorld.push(0);
    for (let k = 0; k < 66; k++) cap.poseImage.push(0);
    for (let k = 0; k < 33; k++) cap.poseVis.push(0);
    cap.posePresent.push(0);
    for (const s of ['L', 'R'] as const) {
      const tr = cap.hands[s];
      for (let k = 0; k < 63; k++) tr.world.push(0);
      for (let k = 0; k < 42; k++) tr.image.push(0);
      tr.score.push(0);
    }
    const res = lm.poseVideo.detectForVideo(image, nextTs(tsBase / 1000 + t));
    let pose: NormalizedLandmark[] | null = null;
    const handsOut: CaptureProgress['hands'] = { L: null, R: null };
    if (res.landmarks.length && res.worldLandmarks.length) {
      pose = res.landmarks[0];
      const wl = res.worldLandmarks[0];
      cap.posePresent[i] = 1;
      for (let k = 0; k < 33; k++) {
        cap.poseWorld[(i * 33 + k) * 3] = wl[k].x;
        cap.poseWorld[(i * 33 + k) * 3 + 1] = wl[k].y;
        cap.poseWorld[(i * 33 + k) * 3 + 2] = wl[k].z;
        cap.poseImage[(i * 33 + k) * 2] = pose[k].x;
        cap.poseImage[(i * 33 + k) * 2 + 1] = pose[k].y;
        cap.poseVis[i * 33 + k] = Math.min(pose[k].visibility ?? 0, pose[k].presence ?? 1);
      }
      for (const s of ['L', 'R'] as const) {
        const L = sidePL(s);
        const w = pose[L.wrist];
        if ((w.visibility ?? 0) < 0.25) continue;
        const px = (p: NormalizedLandmark) => [p.x * W, p.y * H];
        const [wx, wy] = px(w);
        const [ix, iy] = px(pose[L.index]);
        const [kx, ky] = px(pose[L.pinky]);
        const [ex, ey] = px(pose[L.elbow]);
        const forearm = Math.hypot(wx - ex, wy - ey);
        const handSpan = Math.max(Math.hypot(ix - wx, iy - wy), Math.hypot(kx - wx, ky - wy));
        const size = Math.max(48, handSpan * 3.2, forearm * 0.9);
        const cx = (wx + (ix + kx) / 2) / 2;
        const cy = (wy + (iy + ky) / 2) / 2;
        const sx = cx - size / 2;
        const sy = cy - size / 2;
        cctx.fillStyle = '#000';
        cctx.fillRect(0, 0, CROP, CROP);
        cctx.drawImage(image, sx, sy, size, size, 0, 0, CROP, CROP);
        const hr = lm.hand.detect(crop);
        if (!hr.landmarks.length) continue;
        const hl = hr.landmarks[0];
        const hw = hr.worldLandmarks[0];
        const score = hr.handedness[0]?.[0]?.score ?? 0.5;
        const hwx = sx + hl[0].x * size;
        const hwy = sy + hl[0].y * size;
        const off = Math.hypot(hwx - wx, hwy - wy) / size;
        const conf = score * (off < 0.25 ? 1 : off < 0.45 ? 0.5 : 0);
        if (conf <= 0.05) continue;
        const tr = cap.hands[s];
        tr.score[i] = conf;
        const imgPts: NormalizedLandmark[] = [];
        for (let k = 0; k < 21; k++) {
          tr.world[(i * 21 + k) * 3] = hw[k].x;
          tr.world[(i * 21 + k) * 3 + 1] = hw[k].y;
          tr.world[(i * 21 + k) * 3 + 2] = hw[k].z;
          const nx = (sx + hl[k].x * size) / W;
          const ny = (sy + hl[k].y * size) / H;
          tr.image[(i * 21 + k) * 2] = nx;
          tr.image[(i * 21 + k) * 2 + 1] = ny;
          imgPts.push({ x: nx, y: ny, z: 0, visibility: conf });
        }
        handsOut[s] = imgPts;
      }
    }
    if (opts.onProgress && (i % 3 === 0 || i === total - 1)) {
      opts.onProgress({ done: i + 1, total: Math.max(total, i + 1), elapsed: (performance.now() - t0) / 1000, pose, hands: handsOut, time: t, image, width: W, height: H, decoder: mode });
    }
  };

  const dec = file ? await openDecoder(file) : null;
  if (dec && file) {
    for await (const fr of decodeFrames(file, dec, { maxSeconds: MAX_SECONDS, maxFps, signal: opts.signal })) {
      processFrame(fr.image, fr.width, fr.height, fr.t, 'webcodecs');
      // let the page breathe (paint progress, handle the cancel button) without timers, which background tabs throttle
      if (cap.times.length % 3 === 0) await yieldTask();
    }
  } else {
    const fps = Math.min(meta.fps || 30, maxFps - 1);
    const n = Math.max(1, Math.floor(dur * fps));
    for (let i = 0; i < n; i++) {
      if (opts.signal?.aborted) throw new DOMException('Обработка отменена', 'AbortError');
      const t = (i + 0.5) / fps;
      await seekTo(video, t);
      processFrame(video, video.videoWidth, video.videoHeight, t, 'seek');
    }
  }
  const n = cap.times.length;
  if (n > 1) cap.sampleFps = Math.round(((n - 1) / (cap.times[n - 1] - cap.times[0])) * 100) / 100;
  return cap;
}
