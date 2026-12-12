import { append, h, icon, toast } from '../ui/dom';
import { api } from '../api';
import { memory, poseModel, saveProject } from '../state';
import { currentTake, Project, Take } from '../project';
import { checkVideo, decodeErrorItem, readMeta, CheckItem, CheckResult } from '../capture/check';
import { getLandmarkers } from '../capture/mediapipe';
import { loadVideo } from '../video/frames';
import { probeMp4 } from '../video/mp4probe';
import type { View } from '../router';

function checkList(items: CheckItem[]) {
  const order = { error: 0, warn: 1, ok: 2 };
  return h(
    'div',
    { class: 'checks' },
    [...items]
      .sort((a, b) => order[a.level] - order[b.level])
      .map((it) =>
        h(
          'div',
          { class: 'ci ' + it.level },
          icon(it.level === 'ok' ? 'check' : it.level === 'warn' ? 'warn' : 'x'),
          h('div', { class: 'title' }, it.title),
          h('div', { class: 'detail' }, it.detail),
          it.advice && it.level !== 'ok' ? h('div', { class: 'advice' }, it.advice) : null,
        ),
      ),
  );
}

export const uploadView: View = async (root, ctx) => {
  const p: Project = await api.project(ctx.params[0]);
  ctx.setSteps(p, 2);
  const side = h('div', { class: 'side' });
  const box = h('div', { class: 'video-box' });
  const video = h('video', { controls: true, muted: true, playsInline: true }) as HTMLVideoElement;
  box.appendChild(h('div', { class: 'empty', style: { border: '0' } }, icon('film'), h('div', null, 'Здесь появится видео')));
  root.appendChild(h('div', { class: 'split' }, side, h('div', { class: 'stage' }, box)));
  let disposed = false;

  const fileInput = h('input', { type: 'file', accept: 'video/*,.mp4,.mov,.m4v,.webm', class: 'hidden' }) as HTMLInputElement;
  const drop = h('div', { class: 'drop', onclick: () => fileInput.click() }, icon('upload'), h('div', null, h('b', null, 'Перетащите видео сюда'), ' или нажмите, чтобы выбрать'), h('div', { class: 'small faint' }, 'MP4 или MOV с телефона, до 30 секунд'));
  drop.addEventListener('dragover', (e) => (e.preventDefault(), drop.classList.add('over')));
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (f) onFile(f);
  });
  fileInput.addEventListener('change', () => fileInput.files?.[0] && onFile(fileInput.files[0]));

  const height = h('input', { type: 'number', min: 100, max: 230, placeholder: 'например, 178', value: p.heightCm ? String(p.heightCm) : '' }) as HTMLInputElement;
  height.addEventListener('change', () => {
    const v = Number(height.value);
    p.heightCm = v >= 100 && v <= 230 ? v : null;
    saveProject(p);
  });

  const status = h('div', { class: 'col' });
  const actions = h('div', { class: 'col' });

  append(side, [
    h('div', null, h('div', { class: 'eyebrow' }, 'Шаг 3'), h('h2', { style: { marginTop: '6px' } }, 'Загрузите видео')),
    p.plan ? null : h('div', { class: 'banner warn' }, icon('warn'), h('div', { class: 'small' }, 'Для этого проекта нет плана съёмки: обработаем без подсказок по рукам и предметам.')),
    drop,
    fileInput,
    h('label', { class: 'field' }, 'Рост человека, см (необязательно)', height),
    status,
    actions,
  ]);

  const showActions = (take: Take, res: CheckResult | null) => {
    actions.innerHTML = '';
    const hasErr = res ? !res.canProcess : false;
    const hasWarn = res ? res.items.some((i) => i.level === 'warn') : false;
    const go = h('button', { class: 'btn primary big', disabled: hasErr }, icon('arrow'), hasWarn ? 'Обработать всё равно' : 'Обработать');
    go.addEventListener('click', () => ctx.nav('#/p/' + p.id + '/process/' + take.id));
    actions.append(go);
    if (hasErr || hasWarn) actions.append(h('button', { class: 'btn ghost', onclick: () => ctx.nav('#/p/' + p.id + '/plan') }, icon('back'), 'Вернуться к плану и переснять'));
  };

  const showVideo = async (src: string) => {
    box.innerHTML = '';
    box.appendChild(video);
    await loadVideo(video, src);
  };

  async function onFile(file: File) {
    status.innerHTML = '';
    actions.innerHTML = '';
    const url = URL.createObjectURL(file);
    const n = p.takes.length + 1;
    const takeId = 't' + n + '-' + Math.random().toString(36).slice(2, 6);
    const ext = (file.name.match(/\.(mp4|mov|m4v|webm)$/i)?.[1] ?? 'mp4').toLowerCase();
    const row = (text: string) => h('div', { class: 'row small muted' }, h('div', { class: 'spinner' }), text);
    const r1 = row('Открываю видео…');
    status.appendChild(r1);
    try {
      await showVideo(url);
    } catch {
      const probe = await probeMp4(file);
      status.innerHTML = '';
      status.appendChild(checkList([decodeErrorItem(probe?.codec ?? null)]));
      return;
    }
    const meta = await readMeta(file, video);
    const take: Take = { id: takeId, n, createdAt: new Date().toISOString(), videoFile: takeId + '-video.' + ext, meta, check: null, status: 'uploaded' };
    memory.videoUrls.set(take.id, url);
    const upload = api.putFile(p.id, take.videoFile, file);
    r1.replaceWith(row('Проверяю видео: загружаю модели…'));
    let res: CheckResult;
    try {
      const lm = await getLandmarkers(poseModel(), (m, pr) => {
        status.firstElementChild?.replaceWith(row(m + (pr !== undefined ? ' ' + Math.round(pr * 100) + '%' : '')));
      });
      status.firstElementChild?.replaceWith(row('Проверяю кадры…'));
      res = await checkVideo(meta, video, p.plan, lm, (pr) => status.firstElementChild?.replaceWith(row('Проверяю кадры… ' + Math.round(pr * 100) + '%')));
    } catch (e) {
      status.innerHTML = '';
      status.appendChild(h('div', { class: 'banner error' }, icon('warn'), h('div', null, 'Не удалось проверить видео: ' + (e as Error).message)));
      return;
    }
    if (disposed) return;
    status.innerHTML = '';
    take.check = res;
    take.status = 'checked';
    const saving = row('Сохраняю видео в проект…');
    status.append(
      h('div', { class: 'row between' }, h('h3', null, 'Проверка видео'), h('span', { class: 'mono faint small' }, `${meta.width}×${meta.height} · ${meta.fps.toFixed(0)} fps · ${meta.duration.toFixed(1)} с`)),
      checkList(res.items),
      saving,
    );
    try {
      await upload;
      p.takes.push(take);
      p.currentTake = take.id;
      await saveProject(p, 0);
      ctx.setSteps(p, 2);
      saving.remove();
      showActions(take, res);
    } catch (e) {
      saving.replaceWith(h('div', { class: 'banner error' }, icon('warn'), h('div', null, 'Не удалось сохранить видео: ' + (e as Error).message)));
      toast('Не удалось сохранить видео', 'error');
    }
  }

  // returning to the page: show the last take
  const last = currentTake(p);
  if (last) {
    try {
      await showVideo(memory.videoUrls.get(last.id) ?? api.fileUrl(p.id, last.videoFile));
    } catch {
      /* video file missing */
    }
    append(status, [
      h('div', { class: 'row between' }, h('h3', null, 'Дубль ' + last.n), h('span', { class: 'mono faint small' }, `${last.meta.width}×${last.meta.height} · ${last.meta.fps.toFixed(0)} fps · ${last.meta.duration.toFixed(1)} с`)),
      last.check ? checkList(last.check.items) : null,
    ]);
    showActions(last, last.check);
    if (last.status === 'done') actions.append(h('button', { class: 'btn', onclick: () => ctx.nav('#/p/' + p.id + '/result/' + last.id) }, icon('eye'), 'Открыть результат'));
  }
  return () => {
    disposed = true;
    video.pause();
    video.removeAttribute('src');
    video.load();
  };
};
