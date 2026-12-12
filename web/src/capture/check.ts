// Upload check: container metadata plus a pose pass over a handful of frames. Every problem comes with a
// concrete reason and advice, not a generic error.
import type { Landmarkers } from './mediapipe';
import type { VideoMeta } from '../core/capture';
import type { ShootingPlan } from '../plan/schema';
import { probeMp4, measureFps } from '../video/mp4probe';
import { frameStats, seekTo } from '../video/frames';
import { MAX_SECONDS } from './run';

export type CheckLevel = 'ok' | 'warn' | 'error';

export interface CheckItem {
  id: string;
  level: CheckLevel;
  title: string;
  detail: string;
  advice?: string;
}

export interface CheckResult {
  meta: VideoMeta;
  items: CheckItem[];
  canProcess: boolean;
  checkedAt: string;
}

const codecName = (c: string | null) =>
  !c ? 'неизвестный' : c.startsWith('avc') ? 'H.264' : c.startsWith('hvc') || c.startsWith('hev') ? 'HEVC (H.265)' : c.startsWith('av01') ? 'AV1' : c.startsWith('vp09') ? 'VP9' : c;

export function decodeErrorItem(codec: string | null): CheckItem {
  const hevc = !!codec && (codec.startsWith('hvc') || codec.startsWith('hev'));
  return {
    id: 'decode',
    level: 'error',
    title: 'Браузер не может открыть видео',
    detail: `Кодек: ${codecName(codec)}. Браузер не умеет его декодировать на этом компьютере.`,
    advice: hevc
      ? 'На iPhone включите «Настройки → Камера → Форматы → Наиболее совместимый» (H.264) и переснимите, либо перекодируйте файл в H.264.'
      : 'Сохраните видео в MP4 с кодеком H.264 и загрузите снова.',
  };
}

export async function readMeta(file: File, video: HTMLVideoElement): Promise<VideoMeta> {
  const probe = await probeMp4(file);
  let fps = probe?.fps ?? null;
  if (!fps || !Number.isFinite(fps)) fps = await measureFps(video);
  return {
    width: video.videoWidth,
    height: video.videoHeight,
    duration: Number.isFinite(video.duration) ? video.duration : (probe?.durationS ?? 0),
    fps: fps ? Math.round(fps * 100) / 100 : 30,
    rotation: probe?.rotation ?? 0,
    codec: probe?.codec ?? null,
    fileName: file.name,
    fileSize: file.size,
  };
}

export async function checkVideo(
  meta: VideoMeta,
  video: HTMLVideoElement,
  plan: ShootingPlan | null,
  lm: Landmarkers,
  onProgress?: (p: number) => void,
): Promise<CheckResult> {
  const items: CheckItem[] = [];
  const add = (it: CheckItem) => items.push(it);
  const short = Math.min(meta.width, meta.height);
  const portrait = meta.height > meta.width;

  // duration
  if (meta.duration < 2) add({ id: 'duration', level: 'error', title: 'Слишком короткое видео', detail: `Длительность ${meta.duration.toFixed(1)} с.`, advice: 'Нужно хотя бы 2 секунды калибровки и само движение.' });
  else if (meta.duration > MAX_SECONDS + 0.5)
    add({ id: 'duration', level: 'warn', title: 'Видео длиннее 30 секунд', detail: `Длительность ${meta.duration.toFixed(1)} с. Обработаем только первые 30 секунд.`, advice: 'Обрежьте видео или снимите движение короче.' });
  else add({ id: 'duration', level: 'ok', title: 'Длительность', detail: `${meta.duration.toFixed(1)} с` });

  // resolution
  const resLabel = `${meta.width}×${meta.height}`;
  if (short < 480) add({ id: 'resolution', level: 'error', title: 'Слишком низкое разрешение', detail: resLabel, advice: 'Снимайте в 1080p.' });
  else if (short < 720) add({ id: 'resolution', level: 'warn', title: 'Низкое разрешение', detail: resLabel + ': точки будут дрожать сильнее.', advice: 'Лучше 1080p.' });
  else if (plan?.resolution === '4k' && short < 2000)
    add({ id: 'resolution', level: 'warn', title: 'План просил 4K', detail: resLabel + ': для пальцев на общем плане 4K заметно лучше.', advice: 'Если пальцы важны, переснимите в 4K или крупнее.' });
  else add({ id: 'resolution', level: 'ok', title: 'Разрешение', detail: resLabel });

  // fps
  if (meta.fps < 20) add({ id: 'fps', level: 'error', title: 'Слишком мало кадров в секунду', detail: `${meta.fps.toFixed(0)} fps`, advice: 'Снимайте 30 или 60 fps.' });
  else if (plan && plan.fps === 60 && meta.fps < 50)
    add({ id: 'fps', level: 'warn', title: 'План просил 60 fps', detail: `В видео ${meta.fps.toFixed(0)} fps: быстрые фазы движения смажутся.`, advice: 'Переключите камеру на 60 fps и переснимите.' });
  else add({ id: 'fps', level: 'ok', title: 'Частота кадров', detail: `${meta.fps.toFixed(meta.fps % 1 ? 2 : 0)} fps` });

  // orientation
  if (plan) {
    const want = plan.orientation === 'portrait';
    if (want !== portrait)
      add({ id: 'orientation', level: 'warn', title: 'Ориентация не как в плане', detail: `План: ${want ? 'вертикально' : 'горизонтально'}, видео: ${portrait ? 'вертикальное' : 'горизонтальное'}.`, advice: 'Проверьте, что человек целиком в кадре на всём движении.' });
    else add({ id: 'orientation', level: 'ok', title: 'Ориентация', detail: portrait ? 'вертикальная' : 'горизонтальная' });
  }

  // frames: light, sharpness, person
  const dur = Math.min(meta.duration, MAX_SECONDS);
  const times = [0.3, 1.0, 1.7, ...Array.from({ length: 9 }, (_, i) => 2 + ((dur - 2.2) * (i + 0.5)) / 9)].filter((t) => t < dur - 0.05);
  let lumaSum = 0;
  let sharpSum = 0;
  let found = 0;
  let multi = 0;
  let full = 0;
  const cuts = { top: 0, bottom: 0, left: 0, right: 0 };
  const sizes: number[] = [];
  const calib: { facing: boolean; still: number[] }[] = [];
  let k = 0;
  for (const t of times) {
    await seekTo(video, t);
    const st = frameStats(video);
    lumaSum += st.luma;
    sharpSum += st.sharpness;
    const r = lm.poseImage.detect(video);
    if (r.landmarks.length) {
      found++;
      const p = r.landmarks[0];
      if (r.landmarks.length > 1) {
        const q = r.landmarks[1];
        const vis = q.filter((x) => (x.visibility ?? 0) > 0.6).length;
        if (vis > 12) multi++;
      }
      const need = [0, 15, 16, 27, 28, 29, 30, 31, 32];
      let inside = true;
      for (const i of need) {
        const x = p[i];
        if (x.y < 0.01) (cuts.top++, (inside = false));
        if (x.y > 0.99) (cuts.bottom++, (inside = false));
        if (x.x < 0.01) (cuts.left++, (inside = false));
        if (x.x > 0.99) (cuts.right++, (inside = false));
      }
      // headroom above the nose ~ 1/8 of body height
      const top = Math.min(...p.map((x) => x.y));
      const bottom = Math.max(p[29].y, p[30].y, p[31].y, p[32].y);
      const bodyH = bottom - top;
      if (p[0].y - bodyH * 0.1 < 0) (cuts.top++, (inside = false));
      if (inside) full++;
      sizes.push(bodyH);
      if (t < 2) {
        const sh = Math.abs(p[11].x - p[12].x) * meta.width;
        const hip = Math.abs(p[23].x - p[24].x) * meta.width;
        const torso = Math.abs((p[11].y + p[12].y) / 2 - (p[23].y + p[24].y) / 2) * meta.height;
        calib.push({ facing: sh > torso * 0.45 && hip > torso * 0.2, still: [p[15].x, p[15].y, p[16].x, p[16].y] });
      }
    }
    onProgress?.(++k / times.length);
  }
  const nT = Math.max(1, times.length);
  const luma = lumaSum / nT;
  const sharp = sharpSum / nT;
  if (luma < 0.22) add({ id: 'light', level: 'warn', title: 'Темно', detail: 'Кадр тёмный: будет смаз и шум.', advice: 'Добавьте света или снимайте у окна днём.' });
  else add({ id: 'light', level: 'ok', title: 'Освещение', detail: 'достаточно светло' });
  if (sharp < 2.0) add({ id: 'blur', level: 'warn', title: 'Нерезкое видео', detail: 'Похоже на смаз или расфокус.', advice: 'Больше света, 60 fps, телефон на штативе.' });

  const foundFrac = found / nT;
  if (foundFrac < 0.5)
    add({ id: 'person', level: 'error', title: 'Человек не найден', detail: `Человек виден только в ${Math.round(foundFrac * 100)}% проверенных кадров.`, advice: 'Человек должен быть в кадре целиком на всём видео, фон контрастнее одежды.' });
  else {
    if (multi / Math.max(1, found) > 0.3)
      add({ id: 'people', level: 'warn', title: 'В кадре несколько человек', detail: 'Модель может перепутать людей.', advice: 'Уберите из кадра посторонних.' });
    else add({ id: 'people', level: 'ok', title: 'В кадре один человек', detail: 'посторонних не видно' });
    const fullFrac = full / Math.max(1, found);
    if (fullFrac < 0.85) {
      const worst = (Object.entries(cuts) as [keyof typeof cuts, number][]).sort((a, b) => b[1] - a[1])[0][0];
      const where = { top: 'сверху (голова или руки над головой)', bottom: 'снизу (стопы)', left: 'слева', right: 'справа' }[worst];
      add({
        id: 'framing',
        level: fullFrac < 0.5 ? 'error' : 'warn',
        title: 'Человек не целиком в кадре',
        detail: `Целиком виден в ${Math.round(fullFrac * 100)}% кадров, чаще обрезано ${where}.`,
        advice: worst === 'top' || worst === 'bottom' ? 'Отойдите дальше от камеры или поставьте телефон вертикально.' : 'Двигайтесь в пределах кадра или поставьте камеру дальше.',
      });
    } else add({ id: 'framing', level: 'ok', title: 'Человек целиком в кадре', detail: 'с запасом сверху и снизу' });
    const avgSize = sizes.reduce((a, b) => a + b, 0) / Math.max(1, sizes.length);
    if (avgSize < 0.3) add({ id: 'size', level: 'warn', title: 'Человек далеко', detail: `Занимает ${Math.round(avgSize * 100)}% высоты кадра.`, advice: 'Подойдите ближе, чтобы человек занимал хотя бы половину высоты кадра.' });
    if (calib.length >= 2) {
      const facing = calib.filter((c) => c.facing).length / calib.length;
      const a = calib[0].still;
      const b = calib[calib.length - 1].still;
      const moved = Math.hypot(a[0] - b[0], a[1] - b[1]) + Math.hypot(a[2] - b[2], a[3] - b[3]);
      if (facing < 0.5 || moved > 0.08)
        add({ id: 'calib', level: 'warn', title: 'Нет калибровочной позы', detail: 'В первые 2 секунды человек не стоит ровно лицом к камере.', advice: 'Начинайте дубль с 2 секунд неподвижной стойки лицом к камере, или укажите рост вручную.' });
      else add({ id: 'calib', level: 'ok', title: 'Калибровочная поза', detail: 'первые 2 секунды стоит ровно' });
    }
  }
  return { meta, items, canProcess: !items.some((i) => i.level === 'error'), checkedAt: new Date().toISOString() };
}
