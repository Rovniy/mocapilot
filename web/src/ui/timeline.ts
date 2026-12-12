// Shared timeline: quality tracks (body, hands, feet), hand phases, playhead and in/out trim handles.
import type { QualityTrack, SegLevel } from '../core/quality';

export const LEVEL_COLOR: Record<SegLevel, string> = {
  good: '#2f6b47',
  warn: '#ffc247',
  bad: '#ff5c5c',
  tracked: '#3ad6c5',
  library: '#b388ff',
  contact: '#ff6b3d',
  locked: '#d4ff3a',
};

export interface TimelineData {
  duration: number;
  tracks: QualityTrack[];
  trim: { start: number; end: number };
}

const LABEL_W = 104;
const RULER_H = 20;
const ROW_H = 24;

export class Timeline {
  private canvas = document.createElement('canvas');
  private tip = document.createElement('div');
  private data: TimelineData | null = null;
  private time = 0;
  private drag: 'seek' | 'in' | 'out' | null = null;
  constructor(
    private el: HTMLElement,
    private cb: { onSeek: (t: number) => void; onTrim: (s: number, e: number) => void },
  ) {
    el.classList.add('timeline');
    this.tip.className = 'tl-tip hidden';
    el.append(this.canvas, this.tip);
    new ResizeObserver(() => this.draw()).observe(el);
    this.canvas.addEventListener('pointerdown', (e) => this.down(e));
    this.canvas.addEventListener('pointermove', (e) => this.move(e));
    this.canvas.addEventListener('pointerleave', () => this.tip.classList.add('hidden'));
    window.addEventListener('pointerup', () => (this.drag = null));
  }

  setData(d: TimelineData) {
    this.data = d;
    this.el.style.height = RULER_H + d.tracks.length * ROW_H + 10 + 'px';
    this.draw();
  }

  setTime(t: number) {
    this.time = t;
    this.draw();
  }

  private x(t: number) {
    const w = this.el.clientWidth - LABEL_W - 12;
    return LABEL_W + (t / Math.max(0.001, this.data!.duration)) * w;
  }

  private t(x: number) {
    const w = this.el.clientWidth - LABEL_W - 12;
    return Math.max(0, Math.min(this.data!.duration, ((x - LABEL_W) / w) * this.data!.duration));
  }

  private down(e: PointerEvent) {
    if (!this.data) return;
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const xi = this.x(this.data.trim.start);
    const xo = this.x(this.data.trim.end);
    if (y < RULER_H + 4 && Math.abs(x - xi) < 8) this.drag = 'in';
    else if (y < RULER_H + 4 && Math.abs(x - xo) < 8) this.drag = 'out';
    else {
      this.drag = 'seek';
      this.cb.onSeek(this.t(x));
    }
    this.canvas.setPointerCapture(e.pointerId);
  }

  private move(e: PointerEvent) {
    if (!this.data) return;
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const t = this.t(x);
    if (this.drag === 'seek') this.cb.onSeek(t);
    else if (this.drag === 'in') {
      this.data.trim.start = Math.min(t, this.data.trim.end - 0.2);
      this.cb.onTrim(this.data.trim.start, this.data.trim.end);
      this.draw();
    } else if (this.drag === 'out') {
      this.data.trim.end = Math.max(t, this.data.trim.start + 0.2);
      this.cb.onTrim(this.data.trim.start, this.data.trim.end);
      this.draw();
    }
    // tooltip
    const row = Math.floor((y - RULER_H) / ROW_H);
    const tr = this.data.tracks[row];
    const seg = tr?.segments.find((s) => t >= s.start && t < s.end);
    const nearHandle = y < RULER_H + 4 && (Math.abs(x - this.x(this.data.trim.start)) < 8 || Math.abs(x - this.x(this.data.trim.end)) < 8);
    this.canvas.style.cursor = nearHandle ? 'ew-resize' : 'pointer';
    if (seg && x > LABEL_W) {
      this.tip.textContent = `${seg.label} · ${seg.start.toFixed(1)}–${seg.end.toFixed(1)} с`;
      this.tip.style.left = x + 'px';
      this.tip.style.top = RULER_H + row * ROW_H + 'px';
      this.tip.classList.remove('hidden');
    } else this.tip.classList.add('hidden');
  }

  draw() {
    const d = this.data;
    const dpr = Math.min(2, devicePixelRatio);
    const W = this.el.clientWidth;
    const H = this.el.clientHeight;
    if (!W || !H) return;
    this.canvas.width = W * dpr;
    this.canvas.height = H * dpr;
    const g = this.canvas.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!d) return;
    g.font = '11px "Cascadia Mono", Consolas, monospace';
    // ruler
    const step = d.duration > 20 ? 5 : d.duration > 8 ? 2 : 1;
    g.fillStyle = '#5f6876';
    g.strokeStyle = '#2a3039';
    for (let s = 0; s <= d.duration + 1e-6; s += step / 2) {
      const x = this.x(s);
      const major = Math.abs(s / step - Math.round(s / step)) < 1e-6;
      g.beginPath();
      g.moveTo(x + 0.5, major ? 6 : 12);
      g.lineTo(x + 0.5, RULER_H);
      g.stroke();
      if (major) g.fillText(s.toFixed(0) + 'с', x + 3, 12);
    }
    // rows
    d.tracks.forEach((tr, i) => {
      const y = RULER_H + i * ROW_H;
      g.fillStyle = '#8f98a6';
      g.font = '12px "Segoe UI", system-ui, sans-serif';
      g.fillText(tr.label, 8, y + 16);
      g.fillStyle = '#191d23';
      g.fillRect(LABEL_W, y + 4, this.x(d.duration) - LABEL_W, ROW_H - 8);
      for (const s of tr.segments) {
        const x0 = this.x(s.start);
        const x1 = Math.max(x0 + 1, this.x(s.end));
        g.fillStyle = LEVEL_COLOR[s.level];
        g.globalAlpha = s.level === 'good' ? 0.9 : 0.85;
        g.fillRect(x0, y + 4, x1 - x0, ROW_H - 8);
        g.globalAlpha = 1;
        if ((tr.id === 'handL' || tr.id === 'handR') && x1 - x0 > 60) {
          g.fillStyle = s.level === 'tracked' ? '#06201d' : '#140c22';
          if (s.level === 'contact') g.fillStyle = '#2a1208';
          g.font = '11px "Segoe UI", system-ui, sans-serif';
          const txt = s.label.replace('поза из библиотеки: ', '').replace('пальцы по точкам Hand Landmarker', 'трекинг').replace('хват по точке контакта', 'хват');
          g.save();
          g.beginPath();
          g.rect(x0, y, x1 - x0 - 4, ROW_H);
          g.clip();
          g.fillText(txt, x0 + 5, y + 16);
          g.restore();
        }
      }
    });
    // trimmed-out regions
    const top = RULER_H;
    const bottom = RULER_H + d.tracks.length * ROW_H;
    g.fillStyle = 'rgba(8,9,11,0.72)';
    g.fillRect(LABEL_W, top, this.x(d.trim.start) - LABEL_W, bottom - top);
    g.fillRect(this.x(d.trim.end), top, this.x(d.duration) - this.x(d.trim.end), bottom - top);
    for (const t of [d.trim.start, d.trim.end]) {
      const x = this.x(t);
      g.fillStyle = '#e8ebef';
      g.beginPath();
      g.moveTo(x - 6, 2);
      g.lineTo(x + 6, 2);
      g.lineTo(x, 12);
      g.closePath();
      g.fill();
      g.fillRect(x - 0.5, 12, 1, bottom - 12);
    }
    // playhead
    const px = this.x(this.time);
    g.fillStyle = '#d4ff3a';
    g.fillRect(px - 1, 0, 2, bottom + 4);
  }
}
