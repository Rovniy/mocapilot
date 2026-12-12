// Skeleton overlay on top of the source video, coloured by landmark confidence.
import type { RawCapture } from '../core/capture';
import { HAND_LINES, POSE_LINES } from '../core/landmarks';

export function fitRect(video: HTMLVideoElement, box: HTMLElement) {
  const bw = box.clientWidth;
  const bh = box.clientHeight;
  const va = (video.videoWidth || 16) / (video.videoHeight || 9);
  let w = bw;
  let h = bw / va;
  if (h > bh) {
    h = bh;
    w = bh * va;
  }
  return { x: (bw - w) / 2, y: (bh - h) / 2, w, h };
}

export function nearestSample(times: number[], t: number) {
  let lo = 0;
  let hi = times.length - 1;
  if (hi < 0) return -1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (times[m] <= t) lo = m;
    else hi = m;
  }
  return Math.abs(times[lo] - t) <= Math.abs(times[hi] - t) ? lo : hi;
}

const colorFor = (v: number) => (v >= 0.75 ? '#d4ff3a' : v >= 0.5 ? '#ffc247' : '#ff5c5c');

export function drawOverlay(canvas: HTMLCanvasElement, video: HTMLVideoElement, box: HTMLElement, cap: RawCapture | null, opts: { hands: boolean }) {
  const r = fitRect(video, box);
  const dpr = Math.min(2, devicePixelRatio);
  canvas.style.left = r.x + 'px';
  canvas.style.top = r.y + 'px';
  canvas.style.width = r.w + 'px';
  canvas.style.height = r.h + 'px';
  if (canvas.width !== Math.round(r.w * dpr) || canvas.height !== Math.round(r.h * dpr)) {
    canvas.width = Math.round(r.w * dpr);
    canvas.height = Math.round(r.h * dpr);
  }
  const g = canvas.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, r.w, r.h);
  if (!cap) return;
  const i = nearestSample(cap.times, video.currentTime);
  if (i < 0 || Math.abs(cap.times[i] - video.currentTime) > 0.1 || !cap.posePresent[i]) return;
  const P = (k: number) => [cap.poseImage[(i * 33 + k) * 2] * r.w, cap.poseImage[(i * 33 + k) * 2 + 1] * r.h];
  const V = (k: number) => cap.poseVis[i * 33 + k];
  g.lineWidth = 2.5;
  g.lineCap = 'round';
  for (const [a, b] of POSE_LINES) {
    const [ax, ay] = P(a);
    const [bx, by] = P(b);
    g.strokeStyle = colorFor(Math.min(V(a), V(b)));
    g.globalAlpha = 0.9;
    g.beginPath();
    g.moveTo(ax, ay);
    g.lineTo(bx, by);
    g.stroke();
  }
  for (let k = 0; k < 33; k++) {
    if (k > 0 && k < 11) continue;
    const [x, y] = P(k);
    g.fillStyle = colorFor(V(k));
    g.beginPath();
    g.arc(x, y, 3.2, 0, Math.PI * 2);
    g.fill();
  }
  if (opts.hands) {
    for (const s of ['L', 'R'] as const) {
      const tr = cap.hands[s];
      if (!(tr.score[i] > 0)) continue;
      g.strokeStyle = s === 'L' ? '#ffab40' : '#3ad6c5';
      g.lineWidth = 1.5;
      g.globalAlpha = 0.6 + 0.4 * tr.score[i];
      const H = (k: number) => [tr.image[(i * 21 + k) * 2] * r.w, tr.image[(i * 21 + k) * 2 + 1] * r.h];
      for (const [a, b] of HAND_LINES) {
        const [ax, ay] = H(a);
        const [bx, by] = H(b);
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(bx, by);
        g.stroke();
      }
    }
  }
  g.globalAlpha = 1;
}

/** Live preview during processing: draws landmarks returned by MediaPipe on a canvas copy of the frame. */
export function drawLive(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  pose: { x: number; y: number; visibility?: number }[] | null,
  hands: { L: { x: number; y: number }[] | null; R: { x: number; y: number }[] | null },
) {
  const maxW = canvas.parentElement ? canvas.parentElement.clientWidth : 800;
  const maxH = canvas.parentElement ? canvas.parentElement.clientHeight : 600;
  const va = video.videoWidth / video.videoHeight;
  let w = maxW;
  let h = w / va;
  if (h > maxH) {
    h = maxH;
    w = h * va;
  }
  canvas.width = Math.round(w);
  canvas.height = Math.round(h);
  const g = canvas.getContext('2d')!;
  g.drawImage(video, 0, 0, w, h);
  g.fillStyle = 'rgba(0,0,0,0.25)';
  g.fillRect(0, 0, w, h);
  if (pose) {
    g.lineWidth = 2.5;
    for (const [a, b] of POSE_LINES) {
      g.strokeStyle = colorFor(Math.min(pose[a].visibility ?? 1, pose[b].visibility ?? 1));
      g.beginPath();
      g.moveTo(pose[a].x * w, pose[a].y * h);
      g.lineTo(pose[b].x * w, pose[b].y * h);
      g.stroke();
    }
  }
  for (const s of ['L', 'R'] as const) {
    const pts = hands[s];
    if (!pts) continue;
    g.strokeStyle = s === 'L' ? '#ffab40' : '#3ad6c5';
    g.lineWidth = 1.5;
    for (const [a, b] of HAND_LINES) {
      g.beginPath();
      g.moveTo(pts[a].x * w, pts[a].y * h);
      g.lineTo(pts[b].x * w, pts[b].y * h);
      g.stroke();
    }
  }
}
