import { append, download, fmtTime, h, icon, toast } from '../ui/dom';
import { api } from '../api';
import { memory, saveProject } from '../state';
import type { Project } from '../project';
import { takeFile } from '../project';
import { exportFbx, exportGlb, exportRange, loadCapture, solveCapture } from '../pipeline';
import { solveHands, FullSolve } from '../core/solve';
import { ResultScene, EditMode } from '../scene/resultScene';
import { Timeline } from '../ui/timeline';
import { drawOverlay } from '../ui/overlay';
import { takePlayer } from '../video/player';
import { HAND_POSES, HAND_POSE_IDS, PROP_TEMPLATES } from '../core/library';
import type { HandPoseId } from '../core/library';
import type { RawCapture } from '../core/capture';
import type { View } from '../router';

const scoreCls = (s: number) => (s >= 75 ? 'good' : s >= 50 ? 'warn' : 'bad');

export const resultView: View = async (root, ctx) => {
  const p: Project = await api.project(ctx.params[0]);
  const take = p.takes.find((t) => t.id === ctx.params[1]);
  if (!take) {
    root.appendChild(h('div', { class: 'wrap' }, h('div', { class: 'empty' }, 'Дубль не найден.')));
    return;
  }
  p.currentTake = take.id;
  ctx.setSteps(p, 4);
  const loading = h('div', { class: 'wrap' }, h('div', { class: 'thinking' }, h('div', { class: 'spinner' }), 'Загружаю результат…'));
  root.appendChild(loading);

  let cap: RawCapture;
  let solve: FullSolve;
  try {
    cap = await loadCapture(p, take);
    solve = memory.solves.get(take.id) ?? solveCapture(p, cap);
    memory.solves.set(take.id, solve);
  } catch (e) {
    loading.replaceWith(h('div', { class: 'wrap' }, h('div', { class: 'banner error' }, icon('warn'), h('div', null, 'Не удалось открыть результат: ' + (e as Error).message, '. ', h('a', { href: '#/p/' + p.id + '/process/' + take.id }, 'Обработать заново')))));
    return;
  }
  loading.remove();

  const fps = solve.hands.anim.fps;
  const duration = (solve.hands.anim.frames - 1) / fps;
  if (!p.trim || p.trim.end > duration + 0.01) p.trim = { start: 0, end: duration };

  // ---- layout
  const videoPane = h('div', { class: 'pane' });
  const scenePane = h('div', { class: 'pane' });
  const vbox = h('div', { class: 'video-box' });
  let video = h('video', { muted: true, playsInline: true }) as HTMLVideoElement;
  const overlay = h('canvas', { style: { position: 'absolute', pointerEvents: 'none' } }) as HTMLCanvasElement;
  vbox.append(video, overlay);
  videoPane.append(vbox, h('div', { class: 'label tag' }, icon('film'), 'Видео · дубль ' + take.n));
  const vpEl = h('div', { class: 'viewport' });
  scenePane.append(vpEl, h('div', { class: 'label tag' }, icon('eye'), 'Манекен Mixamo'));
  const side = h('div', { class: 'side' });
  const tlEl = h('div');
  const playBtn = h('button', { class: 'btn icon-only' }, icon('play'));
  const timecode = h('span', { class: 'timecode' }, '0:00.0');
  const speed = h('select', { style: { height: '30px', padding: '0 8px' } }, ['0.25', '0.5', '1'].map((s) => h('option', { value: s, selected: s === '1' }, s + '×'))) as HTMLSelectElement;
  const showSkel = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const showHands = h('input', { type: 'checkbox', checked: true }) as HTMLInputElement;
  const transport = h(
    'div',
    { class: 'transport' },
    h('div', { class: 'ctrl' }, playBtn, timecode, speed, h('span', { class: 'grow' }), h('label', { class: 'check' }, showSkel, 'Скелет на видео'), h('label', { class: 'check' }, showHands, 'Руки')),
    tlEl,
  );
  root.appendChild(h('div', { class: 'result' }, h('div', { class: 'panes' }, videoPane, scenePane), transport, side));

  // ---- 3D
  const scene = new ResultScene(vpEl);
  scene.setResult(solve.hands.anim, solve.hands, solve.body.footLocked);
  const modeSeg = h('div', { class: 'seg' });
  const setMode = (m: EditMode) => {
    scene.mode = m;
    [...modeSeg.children].forEach((b) => b.classList.toggle('on', (b as HTMLElement).dataset.mode === m));
    renderContacts();
  };
  ([['view', 'eye', 'Смотреть'], ['move', 'move', 'Двигать точку'], ['add', 'plus', 'Добавить точку']] as const).forEach(([m, ic, l]) =>
    modeSeg.appendChild(h('button', { dataset: { mode: m }, class: m === 'view' ? 'on' : '', onclick: () => setMode(m), title: l }, icon(ic), h('span', null, l))),
  );
  const followBtn = h('button', { class: 'btn small icon-only', title: 'Камера следует за персонажем' }, icon('follow'));
  followBtn.classList.toggle('primary', scene.follow);
  followBtn.addEventListener('click', () => {
    scene.follow = !scene.follow;
    followBtn.classList.toggle('primary', scene.follow);
  });
  scenePane.appendChild(h('div', { class: 'tools' }, solve.hands.props.length ? modeSeg : null, followBtn));

  // ---- clock
  const t0 = solve.body.t0;
  let time = p.trim.start;
  let playing = false;
  let hasVideo = true;
  const live = new AbortController(); // listeners on the shared player end with this view
  try {
    const sources = [memory.videoUrls.get(take.id), api.fileUrl(p.id, take.videoFile)].filter((s): s is string => !!s);
    const el = await takePlayer(p.id + '/' + take.id, sources);
    video.replaceWith(el);
    video = el;
  } catch (e) {
    console.warn('video load failed', e);
    hasVideo = false;
    vbox.innerHTML = '';
    vbox.appendChild(h('div', { class: 'empty', style: { border: 0 } }, 'Видео не найдено в проекте'));
  }
  const timeline = new Timeline(tlEl, {
    onSeek: (t) => seek(t),
    onTrim: (s, e) => {
      p.trim = { start: s, end: e };
      renderExport();
      saveProject(p, 600);
    },
  });
  const refreshTimeline = () => timeline.setData({ duration, tracks: solve.report.tracks, trim: p.trim! });
  refreshTimeline();

  const showFrame = () => {
    scene.setFrame(time * fps);
    timeline.setTime(time);
    timecode.textContent = fmtTime(time) + ' / ' + fmtTime(duration);
    if (hasVideo) {
      if (showSkel.checked) drawOverlay(overlay, video, vbox, cap, { hands: showHands.checked });
      else overlay.getContext('2d')!.clearRect(0, 0, overlay.width, overlay.height);
    }
  };
  const seek = (t: number) => {
    time = Math.max(0, Math.min(duration, t));
    if (hasVideo) video.currentTime = t0 + time;
    showFrame();
  };
  video.addEventListener('seeked', () => !playing && showFrame(), { signal: live.signal });
  const play = (on: boolean) => {
    playing = on;
    playBtn.innerHTML = '';
    playBtn.appendChild(icon(on ? 'pause' : 'play'));
    if (on) {
      if (time >= p.trim!.end - 0.02) seek(p.trim!.start);
      if (hasVideo) {
        video.playbackRate = Number(speed.value);
        video.play().catch(() => undefined);
      }
    } else if (hasVideo) video.pause();
  };
  playBtn.addEventListener('click', () => play(!playing));
  speed.addEventListener('change', () => (video.playbackRate = Number(speed.value)));
  showSkel.addEventListener('change', showFrame);
  showHands.addEventListener('change', showFrame);
  let last = performance.now();
  let raf = 0;
  const loop = () => {
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    const dt = (now - last) / 1000;
    last = now;
    if (!playing) return;
    if (hasVideo) time = video.currentTime - t0;
    else time += dt * Number(speed.value);
    if (time >= p.trim!.end) {
      time = p.trim!.start;
      if (hasVideo) video.currentTime = t0 + time;
    }
    showFrame();
  };
  loop();
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      play(!playing);
    } else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
      e.preventDefault();
      play(false);
      seek(time + (e.code === 'ArrowRight' ? 1 : -1) / fps);
    }
  };
  window.addEventListener('keydown', onKey);
  seek(time);

  // ---- side: report
  const reportBox = h('div', { class: 'card' });
  const renderReport = () => {
    const r = solve.report;
    reportBox.innerHTML = '';
    append(reportBox, [
      h('div', { class: 'eyebrow', style: { marginBottom: '8px' } }, 'Отчёт качества'),
      h('div', { class: 'big-score' }, h('span', { class: 'score ' + scoreCls(r.score) }, String(r.score)), h('span', { class: 'faint mono' }, '/ 100')),
      h('p', { style: { margin: '8px 0 10px' } }, r.verdict),
      r.notes.length ? h('ul', { class: 'notes' }, r.notes.slice(0, 12).map((n) => h('li', null, n))) : null,
      h(
        'div',
        { class: 'row flexwrap small', style: { marginTop: '12px', gap: '6px' } },
        [
          ['#2f6b47', 'уверенно'],
          ['#ffc247', 'дорисовано'],
          ['#ff5c5c', 'низкая уверенность'],
          ['#3ad6c5', 'пальцы по трекингу'],
          ['#b388ff', 'поза из библиотеки'],
          ['#ff6b3d', 'хват'],
          ['#d4ff3a', 'стопа зафиксирована'],
        ].map(([c, l]) => h('span', { class: 'tag' }, h('i', { style: { width: '8px', height: '8px', borderRadius: '2px', background: c, display: 'inline-block' } }), l)),
      ),
    ]);
  };
  renderReport();

  // ---- side: contacts
  const contactsBox = h('div', { class: 'card' });
  const addSide = h('select', null, h('option', { value: 'R' }, 'Правая рука'), h('option', { value: 'L' }, 'Левая рука')) as HTMLSelectElement;
  const addGrip = h('select', null, HAND_POSE_IDS.map((id) => h('option', { value: id, selected: id === 'cylinder' }, HAND_POSES[id]))) as HTMLSelectElement;
  const addDur = h('input', { type: 'number', min: 0.2, max: 30, step: 0.1, value: '1.0', style: { width: '80px' } }) as HTMLInputElement;

  const recomputeHands = () => {
    const t1 = performance.now();
    const res = solveHands(solve.body, p.plan, p.edits);
    solve = { body: solve.body, hands: res.hands, report: res.report };
    memory.solves.set(take.id, solve);
    scene.setResult(solve.hands.anim, solve.hands, solve.body.footLocked);
    refreshTimeline();
    renderReport();
    renderContacts();
    showFrame();
    saveProject(p);
    toast(`Руки пересчитаны за ${Math.round(performance.now() - t1)} мс`, 'ok', 2000);
  };

  scene.onSelect = () => renderContacts();
  scene.onMoved = (prop, id, pos) => {
    const added = p.edits.added.find((a) => a.prop === prop && a.id === id);
    if (added) added.pos = pos;
    else p.edits.moved[prop + ':' + id] = pos;
    recomputeHands();
  };
  scene.onAdd = (prop, pos) => {
    const n = p.edits.added.length + 1;
    const dur = Math.max(0.2, Number(addDur.value) || 1);
    p.edits.added.push({ prop, id: 'added_' + n + '_' + Math.random().toString(36).slice(2, 5), pos, side: addSide.value as 'L' | 'R', start: time, end: Math.min(duration, time + dur), grip: addGrip.value as HandPoseId });
    recomputeHands();
  };

  function renderContacts() {
    contactsBox.innerHTML = '';
    const props = solve.hands.props;
    contactsBox.appendChild(h('div', { class: 'eyebrow', style: { marginBottom: '8px' } }, 'Точки контакта'));
    if (!props.length) {
      contactsBox.appendChild(h('p', { class: 'small muted' }, 'В плане нет предметов, кисти взяты из трекинга и библиотеки поз по фазам.'));
      return;
    }
    const hint =
      scene.mode === 'move'
        ? 'Перетащите белую точку по поверхности предмета. Руки пересчитаются сами.'
        : scene.mode === 'add'
          ? 'Нажмите на предмет, чтобы поставить новую точку с текущего момента.'
          : 'Белые точки — контакты из шаблона, оранжевые — активные сейчас, фиолетовые — добавленные вами.';
    contactsBox.appendChild(h('p', { class: 'small muted', style: { marginBottom: '8px' } }, hint));
    if (scene.mode === 'add')
      contactsBox.appendChild(h('div', { class: 'col', style: { gap: '8px', marginBottom: '10px' } }, addSide, addGrip, h('label', { class: 'row small muted' }, 'Длительность, с', addDur)));
    for (const pt of props) {
      contactsBox.appendChild(h('div', { class: 'small', style: { fontWeight: 600, margin: '6px 0 2px' } }, PROP_TEMPLATES[pt.template]?.label ?? pt.label, h('span', { class: 'faint' }, ' · ' + pt.label)));
      for (const pv of pt.points.filter((x) => x.limb === 'hand')) {
        const sel = scene.selected?.prop === pt.index && scene.selected?.id === pv.id;
        const moved = !!p.edits.moved[pt.index + ':' + pv.id];
        const spans = solve.hands.contacts.filter((c) => c.prop === pt.index && c.point === pv.id && c.end > c.start);
        const row = h(
          'div',
          { class: 'pt-row' + (sel ? ' sel' : '') },
          h('span', { class: 'sw' + (pv.added ? ' added' : '') }),
          h('span', { class: 'grow' }, pv.label),
          pv.side ? h('span', { class: 'tag ' + pv.side }, pv.side === 'L' ? 'Л' : 'П') : null,
          spans.length ? h('span', { class: 'mono faint', style: { fontSize: '11px' } }, spans.map((s) => (s.start / fps).toFixed(1) + '–' + (s.end / fps).toFixed(1)).join(', ')) : h('span', { class: 'faint', style: { fontSize: '11px' } }, 'не используется'),
          moved || pv.added
            ? h(
                'button',
                {
                  class: 'btn ghost small icon-only',
                  title: pv.added ? 'Удалить точку' : 'Вернуть на место',
                  onclick: (e: Event) => {
                    e.stopPropagation();
                    if (pv.added) p.edits.added = p.edits.added.filter((a) => !(a.prop === pt.index && a.id === pv.id));
                    else delete p.edits.moved[pt.index + ':' + pv.id];
                    recomputeHands();
                  },
                },
                icon(pv.added ? 'trash' : 'refresh'),
              )
            : null,
        );
        row.addEventListener('click', () => {
          scene.selected = { prop: pt.index, id: pv.id };
          if (spans.length) {
            play(false);
            seek(spans[0].start / fps);
          } else scene.setFrame(time * fps);
          renderContacts();
        });
        contactsBox.appendChild(row);
      }
    }
  }
  renderContacts();

  // ---- side: body
  const heightIn = h('input', { type: 'number', min: 100, max: 230, value: String(p.heightCm ?? Math.round(solve.body.height * 100)), style: { width: '90px' } }) as HTMLInputElement;
  const resolveBtn = h('button', { class: 'btn small' }, icon('refresh'), 'Пересчитать');
  resolveBtn.addEventListener('click', () => {
    const v = Number(heightIn.value);
    p.heightCm = v >= 100 && v <= 230 ? v : null;
    solve = solveCapture(p, cap);
    memory.solves.set(take.id, solve);
    scene.setResult(solve.hands.anim, solve.hands, solve.body.footLocked);
    refreshTimeline();
    renderReport();
    renderContacts();
    showFrame();
    saveProject(p);
    toast('Анимация пересчитана', 'ok', 2000);
  });
  const bodyBox = h(
    'div',
    { class: 'card' },
    h('div', { class: 'eyebrow', style: { marginBottom: '8px' } }, 'Тело'),
    h('div', { class: 'row' }, h('span', { class: 'small muted grow' }, 'Рост, см'), heightIn, resolveBtn),
    h('p', { class: 'small faint', style: { marginTop: '8px' } }, solve.body.heightSource === 'user' ? 'Рост задан вручную.' : solve.body.heightSource === 'camera' ? 'Рост оценён по калибровочной позе.' : 'Рост по умолчанию: калибровочная поза не найдена.'),
  );

  // ---- side: export
  const exportBox = h('div', { class: 'card' });
  const name = (p.plan?.title || p.title || 'animation').replace(/[^\p{L}\p{N}]+/gu, '_').replace(/^_|_$/g, '').slice(0, 40) || 'animation';
  function renderExport() {
    const r = exportRange(p, solve);
    exportBox.innerHTML = '';
    const fbxBtn = h('button', { class: 'btn primary' }, icon('download'), 'Скачать FBX');
    const glbBtn = h('button', { class: 'btn' }, icon('download'), 'Скачать GLB');
    fbxBtn.addEventListener('click', async () => {
      const data = exportFbx(p, solve);
      download(data, name + '.fbx');
      api.putFile(p.id, takeFile(take!, 'animation.fbx'), data).catch(() => undefined);
    });
    glbBtn.addEventListener('click', async () => {
      glbBtn.setAttribute('disabled', '');
      try {
        const data = await exportGlb(p, solve);
        download(data, name + '.glb', 'model/gltf-binary');
        api.putFile(p.id, takeFile(take!, 'animation.glb'), data).catch(() => undefined);
      } finally {
        glbBtn.removeAttribute('disabled');
      }
    });
    append(exportBox, [
      h('div', { class: 'eyebrow', style: { marginBottom: '8px' } }, 'Экспорт'),
      h('p', { class: 'small muted', style: { marginBottom: '10px' } }, `Фрагмент ${(r.start / fps).toFixed(1)}–${(r.end / fps).toFixed(1)} с · ${r.end - r.start + 1} кадров · 30 fps. Границы двигаются треугольниками на шкале времени.`),
      h('div', { class: 'dl' }, fbxBtn, glbBtn),
      h('p', { class: 'small faint', style: { marginTop: '10px' } }, 'В Unity: Import Settings → Rig → Animation Type: Humanoid. Скелет Mixamo (mixamorig:), метры, Y вверх.'),
      h('button', { class: 'btn ghost', style: { marginTop: '6px' }, onclick: () => ctx.nav('#/p/' + p.id + '/plan') }, icon('camera'), 'Переснять'),
    ]);
  }
  renderExport();

  side.append(reportBox, contactsBox, bodyBox, exportBox);

  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey);
    live.abort();
    video.pause(); // kept loaded for the next visit (see video/player.ts)
    scene.dispose();
    saveProject(p, 0).catch(() => undefined);
  };
};
