// Quality report by timeline segments: where the model was confident, where bones were filled in,
// where hands came from the pose library or from contact points.
import { Side } from './skeleton';
import type { HandsPassResult } from './handsPass';
import type { PhaseSpan } from './hands';

export type SegLevel = 'good' | 'warn' | 'bad' | 'tracked' | 'library' | 'contact' | 'locked';

export interface Segment {
  start: number; // seconds
  end: number;
  level: SegLevel;
  label: string;
}

export interface QualityTrack {
  id: 'body' | 'handL' | 'handR' | 'feet';
  label: string;
  segments: Segment[];
}

export interface QualityReport {
  score: number;
  verdict: string;
  tracks: QualityTrack[];
  notes: string[];
}

export interface BodyQualityInput {
  fps: number;
  frames: number;
  /** per output frame: mean visibility of key body landmarks */
  conf: Float32Array;
  /** per output frame and limb: 0 ok, 1 interpolated, 2 low-confidence guess */
  limbFill: Record<'armL' | 'armR' | 'legL' | 'legR', Uint8Array>;
  footLocked: Record<Side, Uint8Array>;
}

const LIMB_LABEL = { armL: 'Левая рука', armR: 'Правая рука', legL: 'Левая нога', legR: 'Правая нога' };

function runs<T>(vals: ArrayLike<T>, fps: number, key: (v: T, i: number) => string | null) {
  const out: { start: number; end: number; key: string }[] = [];
  let cur: string | null = null;
  let s = 0;
  for (let i = 0; i <= vals.length; i++) {
    const k = i < vals.length ? key(vals[i], i) : null;
    if (k !== cur) {
      if (cur !== null) out.push({ start: s / fps, end: i / fps, key: cur });
      cur = k;
      s = i;
    }
  }
  return out;
}

const fmt = (t: number) => t.toFixed(1).replace('.', ',');

export function buildReport(body: BodyQualityInput, hands: HandsPassResult, notesIn: string[]): QualityReport {
  const { fps, frames } = body;
  const notes = [...notesIn];
  const level = new Array<SegLevel>(frames);
  let good = 0;
  let warn = 0;
  for (let f = 0; f < frames; f++) {
    const filled = (Object.keys(body.limbFill) as (keyof typeof body.limbFill)[]).some((k) => body.limbFill[k][f] > 0);
    const c = body.conf[f];
    level[f] = c >= 0.75 && !filled ? 'good' : c >= 0.45 ? 'warn' : 'bad';
    if (level[f] === 'good') good++;
    else if (level[f] === 'warn') warn++;
  }
  const bodyLabel = { good: 'тело: модель уверена', warn: 'тело: часть костей дорисована', bad: 'тело: низкая уверенность' } as const;
  const bodyTrack: QualityTrack = {
    id: 'body',
    label: 'Тело',
    segments: runs(level, fps, (v) => v).map((r) => ({ ...r, level: r.key as SegLevel, label: bodyLabel[r.key as 'good' | 'warn' | 'bad'] })),
  };

  for (const k of Object.keys(body.limbFill) as (keyof typeof body.limbFill)[]) {
    for (const r of runs(body.limbFill[k], fps, (v) => (v ? String(v) : null))) {
      if (r.end - r.start < 0.25) continue;
      notes.push(
        `${LIMB_LABEL[k]}, ${fmt(r.start)}–${fmt(r.end)} с: ${r.key === '1' ? 'точки не видны, кости дорисованы интерполяцией' : 'точки плохо видны, взята догадка модели'}`,
      );
    }
  }

  const handTrack = (s: Side): QualityTrack => {
    const src = hands.handSource[s];
    const phases: PhaseSpan[] = hands.phases[s];
    const phaseAt = (f: number) => phases.find((p) => f / fps >= p.start && f / fps < p.end);
    const segs = runs(src, fps, (v, i) => {
      if (v === 1) {
        const ph = phaseAt(i);
        return 'library:' + (ph ? ph.label : 'расслабленная');
      }
      return v === 0 ? 'tracked' : 'contact';
    }).map((r) => {
      if (r.key === 'tracked') return { start: r.start, end: r.end, level: 'tracked' as SegLevel, label: 'пальцы по точкам Hand Landmarker' };
      if (r.key === 'contact') return { start: r.start, end: r.end, level: 'contact' as SegLevel, label: 'хват по точке контакта' };
      return { start: r.start, end: r.end, level: 'library' as SegLevel, label: 'поза из библиотеки: ' + r.key.slice(8) };
    });
    return { id: s === 'L' ? 'handL' : 'handR', label: s === 'L' ? 'Левая кисть' : 'Правая кисть', segments: segs };
  };

  const feet: QualityTrack = {
    id: 'feet',
    label: 'Стопы',
    segments: (['L', 'R'] as Side[]).flatMap((s) =>
      runs(body.footLocked[s], fps, (v) => (v ? 'l' : null)).map((r) => ({
        start: r.start,
        end: r.end,
        level: 'locked' as SegLevel,
        label: (s === 'L' ? 'левая' : 'правая') + ' стопа зафиксирована на полу',
      })),
    ),
  };

  const tracked = (s: Side) => hands.handSource[s].reduce((acc, v) => acc + (v === 0 ? 1 : 0), 0) / Math.max(1, frames);
  const handNote = (s: Side) => {
    const t = tracked(s);
    const name = s === 'L' ? 'Левая кисть' : 'Правая кисть';
    if (t > 0.8) return `${name}: пальцы по точкам почти всё время.`;
    if (t > 0.2) return `${name}: пальцы по точкам ${Math.round(t * 100)}% времени, остальное из библиотеки поз.`;
    return `${name}: пальцы плохо видны, позы взяты из библиотеки по фазам.`;
  };
  notes.push(handNote('L'), handNote('R'));
  if (hands.contacts.length) notes.push(`Точек контакта с предметами: ${hands.contacts.length}. Запястья притянуты к ним через IK.`);

  const score = Math.round((100 * (good + 0.5 * warn)) / Math.max(1, frames));
  const verdict =
    score >= 85 ? 'Отличная запись: модель уверена почти везде.' : score >= 65 ? 'Хорошая запись, но есть участки, где кости дорисованы.' : 'Слабая запись: много дорисованных участков, лучше переснять по плану.';
  return { score, verdict, tracks: [bodyTrack, handTrack('L'), handTrack('R'), feet], notes };
}
