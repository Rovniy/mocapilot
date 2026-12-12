// Frame-accurate stepping through a video element and simple image statistics.

export function waitEvent(el: EventTarget, name: string, timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      el.removeEventListener(name, on);
      reject(new Error('timeout: ' + name));
    }, timeoutMs);
    const on = () => {
      clearTimeout(t);
      el.removeEventListener(name, on);
      resolve();
    };
    el.addEventListener(name, on);
  });
}

/** Seek to t and resolve once the frame at t has been decoded (and presented, when the browser tells us). */
export function seekTo(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    let seeked = false;
    let presented = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safety);
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    const safety = setTimeout(finish, 3000);
    const hasRvfc = 'requestVideoFrameCallback' in video;
    if (hasRvfc) {
      // a paused video presents a new frame only as the result of this seek
      video.requestVideoFrameCallback(() => {
        presented = true;
        if (seeked) finish();
      });
    }
    const onSeeked = () => {
      seeked = true;
      if (!hasRvfc || presented) finish();
      else setTimeout(finish, 60); // hidden or throttled video: no frame callback will come
    };
    video.addEventListener('seeked', onSeeked);
    video.currentTime = t;
  });
}

/** Rejects after ms of the tab being visible. A hidden tab that has not played media yet does not
 * start loading new video until it is shown, so time spent in the background does not count. */
function visibleTimeout(ms: number, done: Promise<unknown>): Promise<never> {
  return new Promise<never>((_, reject) => {
    let left = ms;
    let since = 0;
    let timer = 0;
    const arm = () => {
      if (timer || document.hidden) return;
      since = performance.now();
      timer = window.setTimeout(() => reject(new Error('timeout')), left);
    };
    const disarm = () => {
      if (!timer) return;
      clearTimeout(timer);
      timer = 0;
      left -= performance.now() - since;
    };
    const onVisibility = () => (document.hidden ? disarm() : arm());
    document.addEventListener('visibilitychange', onVisibility);
    arm();
    const stop = () => {
      disarm();
      document.removeEventListener('visibilitychange', onVisibility);
    };
    done.then(stop, stop);
  });
}

export async function loadVideo(video: HTMLVideoElement, src: string): Promise<void> {
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.crossOrigin = 'anonymous';
  const ready = new Promise<void>((resolve, reject) => {
    const ok = () => {
      cleanup();
      resolve();
    };
    const bad = () => {
      cleanup();
      reject(new Error('decode'));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', ok);
      video.removeEventListener('error', bad);
    };
    video.addEventListener('loadeddata', ok);
    video.addEventListener('error', bad);
  });
  video.src = src;
  await Promise.race([ready, visibleTimeout(20000, ready)]);
  if (!video.videoWidth) throw new Error('decode');
}

export interface FrameStats {
  luma: number; // 0..1
  sharpness: number; // variance of the Laplacian on a 320px grey image
}

const statCanvas = document.createElement('canvas');
export function frameStats(video: HTMLVideoElement): FrameStats {
  const w = 320;
  const h = Math.max(1, Math.round((video.videoHeight / video.videoWidth) * w));
  statCanvas.width = w;
  statCanvas.height = h;
  const ctx = statCanvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(video, 0, 0, w, h);
  const d = ctx.getImageData(0, 0, w, h).data;
  const g = new Float32Array(w * h);
  let sum = 0;
  for (let i = 0; i < w * h; i++) {
    const y = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
    g[i] = y;
    sum += y;
  }
  let m = 0;
  let m2 = 0;
  let c = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
      m += lap;
      m2 += lap * lap;
      c++;
    }
  const mean = m / Math.max(1, c);
  return { luma: sum / (w * h), sharpness: (m2 / Math.max(1, c) - mean * mean) * 1e4 };
}
