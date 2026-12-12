import { h, icon, toast } from '../ui/dom';
import { api } from '../api';
import { memory, saveProject } from '../state';
import type { Project } from '../project';
import { processTake, STAGES, StageId, StageUpdate } from '../pipeline';
import { releasePlayer, takePlayer } from '../video/player';
import { HAND_LINES, POSE_LINES } from '../core/landmarks';
import type { View } from '../router';

export const processView: View = async (root, ctx) => {
  const p: Project = await api.project(ctx.params[0]);
  const take = p.takes.find((t) => t.id === ctx.params[1]);
  if (!take) {
    root.appendChild(h('div', { class: 'wrap' }, h('div', { class: 'empty' }, 'Дубль не найден.')));
    return;
  }
  ctx.setSteps(p, 3);
  const side = h('div', { class: 'side' });
  const box = h('div', { class: 'video-box' });
  let video: HTMLVideoElement | null = null;
  const preview = h('canvas', { style: { position: 'absolute' } }) as HTMLCanvasElement;
  box.append(preview);
  root.appendChild(h('div', { class: 'split' }, side, h('div', { class: 'stage' }, box)));

  const rows = new Map<StageId, { row: HTMLElement; bar: HTMLElement; msg: HTMLElement; pct: HTMLElement }>();
  const list = h('div', { class: 'stages' });
  for (const s of STAGES) {
    const bar = h('i');
    const msg = h('div', { class: 'msg' });
    const pct = h('span', { class: 'pct' });
    const row = h('div', { class: 'stage-row' }, h('span', { class: 'dot' }), h('span', null, s.label), pct, h('div', { class: 'bar' }, bar), msg);
    rows.set(s.id, { row, bar, msg, pct });
    list.appendChild(row);
  }
  const ac = new AbortController();
  const cancel = h('button', { class: 'btn ghost' }, icon('x'), 'Отменить');
  cancel.addEventListener('click', () => ac.abort());
  side.append(
    h('div', null, h('div', { class: 'eyebrow' }, 'Шаг 4 · дубль ' + take.n), h('h2', { style: { marginTop: '6px' } }, 'Обработка')),
    h('p', { class: 'small muted' }, 'Всё считается здесь, в браузере, на этом компьютере. Не закрывайте вкладку.'),
    list,
    h('div', { class: 'row' }, cancel),
  );

  let current: StageId | null = null;
  const order = STAGES.map((s) => s.id);
  const onStage = (u: StageUpdate) => {
    if (u.stage !== current) {
      const idx = order.indexOf(u.stage);
      order.forEach((id, i) => {
        const r = rows.get(id)!;
        r.row.classList.toggle('done', i < idx);
        r.row.classList.toggle('active', i === idx);
        if (i < idx) {
          r.bar.style.width = '100%';
          r.pct.textContent = '';
          const dot = r.row.querySelector('.dot')!;
          if (!dot.firstChild) dot.appendChild(icon('check'));
        }
      });
      current = u.stage;
    }
    const r = rows.get(u.stage)!;
    if (u.progress !== undefined) {
      r.bar.style.width = Math.round(u.progress * 100) + '%';
      r.pct.textContent = Math.round(u.progress * 100) + '%';
    }
    if (u.message) r.msg.textContent = u.message;
    if (u.preview) drawPreview(u.preview);
  };

  const drawPreview = (pr: NonNullable<StageUpdate['preview']>) => {
    const bw = box.clientWidth;
    const bh = box.clientHeight;
    const a = pr.width / pr.height;
    let w = bw;
    let hh = bw / a;
    if (hh > bh) {
      hh = bh;
      w = bh * a;
    }
    preview.style.left = (bw - w) / 2 + 'px';
    preview.style.top = (bh - hh) / 2 + 'px';
    if (preview.width !== Math.round(w)) preview.width = Math.round(w);
    if (preview.height !== Math.round(hh)) preview.height = Math.round(hh);
    const g = preview.getContext('2d')!;
    g.drawImage(pr.image, 0, 0, w, hh);
    g.lineWidth = 2.5;
    g.lineCap = 'round';
    const pose = pr.pose;
    if (pose)
      for (const [a2, b] of POSE_LINES) {
        const v = Math.min(pose[a2].visibility ?? 1, pose[b].visibility ?? 1);
        g.strokeStyle = v >= 0.75 ? '#d4ff3a' : v >= 0.5 ? '#ffc247' : '#ff5c5c';
        g.beginPath();
        g.moveTo(pose[a2].x * w, pose[a2].y * hh);
        g.lineTo(pose[b].x * w, pose[b].y * hh);
        g.stroke();
      }
    g.lineWidth = 1.5;
    for (const s of ['L', 'R'] as const) {
      const pts = pr.hands[s];
      if (!pts) continue;
      g.strokeStyle = s === 'L' ? '#ffab40' : '#3ad6c5';
      for (const [a2, b] of HAND_LINES) {
        g.beginPath();
        g.moveTo(pts[a2].x * w, pts[a2].y * hh);
        g.lineTo(pts[b].x * w, pts[b].y * hh);
        g.stroke();
      }
    }
  };

  let finished = false;
  (async () => {
    try {
      const sources = [memory.videoUrls.get(take.id), api.fileUrl(p.id, take.videoFile)].filter((s): s is string => !!s);
      video = await takePlayer(p.id + '/' + take.id, sources);
      box.prepend(video);
      onStage({ stage: 'models', progress: 0, message: 'Читаю видео…' });
      const file = await fetch(video.currentSrc).then((r) => (r.ok ? r.blob() : null), () => null);
      await processTake(p, take, video, file, { signal: ac.signal, onStage });
      finished = true;
      for (const r of rows.values()) {
        r.row.classList.remove('active');
        r.row.classList.add('done');
      }
      setTimeout(() => ctx.nav('#/p/' + p.id + '/result/' + take.id), 500);
    } catch (e) {
      const aborted = (e as Error).name === 'AbortError' || ac.signal.aborted;
      take.status = aborted ? 'checked' : 'error';
      take.error = aborted ? undefined : (e as Error).message;
      await saveProject(p, 0).catch(() => undefined);
      if (aborted) {
        if (location.hash.includes('/process/')) ctx.nav('#/p/' + p.id + '/upload');
        return;
      }
      console.error(e);
      if (current) {
        const r = rows.get(current)!;
        r.row.classList.add('error');
        r.msg.textContent = 'Ошибка: ' + (e as Error).message;
      }
      cancel.replaceWith(h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: () => ctx.nav('#/p/' + p.id + '/process/' + take.id) }, icon('refresh'), 'Попробовать снова'), h('button', { class: 'btn ghost', onclick: () => ctx.nav('#/p/' + p.id + '/upload') }, 'Назад')));
      toast('Обработка не удалась: ' + (e as Error).message, 'error', 8000);
    }
  })();

  return () => {
    if (finished) {
      video?.pause(); // the result view takes this player over
    } else {
      ac.abort();
      releasePlayer();
    }
  };
};
