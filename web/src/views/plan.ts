import { h, icon, toast } from '../ui/dom';
import { api } from '../api';
import { app, memory, model, refreshConfig, saveProject } from '../state';
import { requestPlan, PlanError } from '../plan/llm';
import { PlanScene } from '../scene/planScene';
import { HAND_POSES, PROP_TEMPLATES, START_POSES } from '../core/library';
import type { ShootingPlan } from '../plan/schema';
import type { Project } from '../project';
import type { View } from '../router';
import { keyForm } from './settings';

const ANGLE = { front: 'Спереди', three_quarter: '3/4 спереди, ≈45°', side: 'Сбоку, 90°' } as const;
const LOCO = { in_place: 'На месте', within_frame: 'В пределах кадра', pass_by: 'Проход мимо камеры' } as const;
const ORIENT = { landscape: 'Горизонтально', portrait: 'Вертикально' } as const;
const HAND = { left: 'Левая', right: 'Правая', both: 'Обе' } as const;

function planCard(plan: ShootingPlan) {
  const cam = plan.camera;
  const side = cam.angle === 'front' ? '' : cam.side === 'left' ? ', слева от человека' : ', справа от человека';
  return h(
    'div',
    { class: 'card' },
    h('div', { class: 'row between', style: { marginBottom: '12px' } }, h('h3', { style: { margin: 0 } }, 'Настройки съёмки'), h('span', { class: 'tag accent' }, plan.duration_s.toFixed(0) + ' с')),
    h(
      'dl',
      { class: 'kv', style: { margin: 0 } },
      [
        ['Расстояние', cam.distance_m.toFixed(1).replace('.', ',') + ' м'],
        ['Высота телефона', cam.height_m.toFixed(1).replace('.', ',') + ' м от пола'],
        ['Ракурс', ANGLE[cam.angle] + side],
        ['Кадр', ORIENT[plan.orientation] + ', ' + (plan.resolution === '4k' ? '4K' : plan.resolution)],
        ['Частота', plan.fps + ' fps'],
        ['Движение', LOCO[plan.locomotion]],
        ['Стартовая поза', START_POSES[plan.start_pose as keyof typeof START_POSES] ?? plan.start_pose],
      ].map(([k, v]) => [h('dt', null, k), h('dd', null, v)]),
    ),
    h('p', { class: 'small muted', style: { marginTop: '12px' } }, cam.placement_note),
  );
}

function listCard(title: string, items: string[], cls: 'warn' | 'tips', ic: 'warn' | 'check') {
  if (!items.length) return null;
  return h('div', { class: 'card' }, h('h3', null, title), h('ul', { class: 'list ' + cls }, items.map((t) => h('li', null, icon(ic), h('span', null, t)))));
}

function handsCard(plan: ShootingPlan) {
  const phases = plan.hand_phases;
  const props = plan.props;
  if (!phases.length && !props.length && !plan.needs_hands && !plan.extra_takes.length) return null;
  return h(
    'div',
    { class: 'card' },
    h('h3', null, 'Руки и предметы'),
    props.length
      ? h(
          'div',
          { class: 'col', style: { gap: '6px', marginBottom: '10px' } },
          props.map((p) =>
            h(
              'div',
              null,
              h('div', { class: 'row' }, h('span', { class: 'tag accent' }, PROP_TEMPLATES[p.template]?.label ?? p.template), h('span', { class: 'small' }, p.label)),
              p.contacts.length
                ? h('div', { class: 'small muted', style: { marginTop: '4px' } }, p.contacts.map((c) => (PROP_TEMPLATES[p.template]?.points.find((x) => x.id === c.point)?.label ?? c.point) + ' — ' + HAND[c.hand].toLowerCase() + ' рука').join('; '))
                : null,
            ),
          ),
        )
      : null,
    phases.length
      ? h(
          'div',
          null,
          phases.map((ph, i) =>
            h('div', { class: 'phase' }, h('span', { class: 't' }, String(i + 1).padStart(2, '0')), h('span', { class: 'grow' }, ph.label), h('span', { class: 'tag ' + (ph.hand === 'left' ? 'L' : ph.hand === 'right' ? 'R' : '') }, HAND[ph.hand]), h('span', { class: 'tag', title: HAND_POSES[ph.pose as keyof typeof HAND_POSES] }, HAND_POSES[ph.pose as keyof typeof HAND_POSES]?.split(' (')[0] ?? ph.pose)),
          ),
        )
      : null,
    plan.extra_takes.length
      ? h(
          'div',
          { class: 'banner info', style: { marginTop: '12px' } },
          icon('hand'),
          h('div', { class: 'small' }, h('b', null, 'Рекомендация. '), plan.extra_takes.map((t) => t.instructions).join(' '), ' В этой версии обрабатывается один дубль: снимайте руки как можно крупнее в основном видео; если пальцы не распознаются, они возьмутся из библиотеки поз по фазам.'),
        )
      : null,
  );
}

export const planView: View = async (root, ctx) => {
  const id = ctx.params[0];
  let p: Project;
  try {
    p = await api.project(id);
  } catch {
    root.appendChild(h('div', { class: 'wrap' }, h('div', { class: 'empty' }, 'Проект не найден.')));
    return;
  }
  ctx.setSteps(p, 1);
  const side = h('div', { class: 'side' });
  const stage = h('div', { class: 'stage' });
  const vpEl = h('div', { class: 'viewport' });
  stage.appendChild(vpEl);
  root.appendChild(h('div', { class: 'split' }, side, stage));
  let scene: PlanScene | null = null;
  let disposed = false;
  let fitBadge: HTMLElement | null = null;

  const showScene = (plan: ShootingPlan) => {
    if (!scene) {
      scene = new PlanScene(vpEl);
      scene.onFit = (f) => {
        fitBadge?.remove();
        fitBadge = h(
          'div',
          { class: 'fit ' + (f.fits ? 'ok' : 'bad') },
          icon(f.fits ? 'check' : 'warn'),
          f.fits ? `Человек целиком в кадре · ${Math.round(f.fill * 100)}% высоты` : `Человек выходит за кадр ${f.margin}: отойдите дальше`,
        );
        stage.appendChild(fitBadge);
      };
      stage.appendChild(h('div', { class: 'legend' }, h('span', null, h('i', { style: { background: 'var(--left)' } }), 'левая сторона'), h('span', null, h('i', { style: { background: 'var(--right)' } }), 'правая сторона'), h('span', null, h('i', { style: { background: 'var(--accent)' } }), 'обзор камеры')));
    }
    scene.setPlan(plan, p.heightCm ? p.heightCm / 100 : 1.75);
  };

  const descBox = () => {
    const ta = h('textarea', { rows: 3 }, p.description) as HTMLTextAreaElement;
    ta.value = p.description;
    const btn = h('button', { class: 'btn small' }, icon('refresh'), p.plan ? 'Перестроить план' : 'Составить план');
    btn.addEventListener('click', async () => {
      const v = ta.value.trim();
      if (v.length < 4) return ta.focus();
      p.description = v;
      p.title = v.slice(0, 60);
      await saveProject(p, 0);
      makePlan();
    });
    return h('div', { class: 'col', style: { gap: '8px' } }, h('div', { class: 'eyebrow' }, 'Описание'), ta, h('div', { class: 'row end' }, btn));
  };

  const render = (state: 'idle' | 'loading' | 'error' | 'nokey', err?: string) => {
    side.innerHTML = '';
    side.appendChild(h('div', { class: 'bubble user' }, p.description));
    if (state === 'loading') {
      const t0 = performance.now();
      const el = h('span', { class: 'mono faint' }, '0 с');
      const iv = setInterval(() => (disposed ? clearInterval(iv) : (el.textContent = Math.round((performance.now() - t0) / 1000) + ' с')), 500);
      side.appendChild(h('div', { class: 'thinking' }, h('div', { class: 'spinner' }), h('div', { class: 'grow' }, h('div', null, 'Claude составляет план съёмки…'), h('div', { class: 'small faint' }, 'Обычно 15–60 секунд')), el));
      side.appendChild(h('div', { class: 'col' }, [80, 60, 90, 45].map((w) => h('div', { class: 'skeleton', style: { width: w + '%' } }))));
      return;
    }
    if (state === 'nokey') {
      side.appendChild(h('div', { class: 'banner warn' }, icon('key'), h('div', null, h('b', null, 'Нужен ключ Claude API. '), 'План съёмки составляет Claude, без ключа план не строится.')));
      side.appendChild(h('div', { class: 'card' }, keyForm(() => makePlan())));
      return;
    }
    if (state === 'error') {
      side.appendChild(h('div', { class: 'banner error' }, icon('warn'), h('div', null, err ?? 'Ошибка')));
      side.appendChild(descBox());
      return;
    }
    const plan = p.plan;
    if (!plan) {
      side.appendChild(descBox());
      return;
    }
    side.appendChild(h('div', { class: 'bubble ai' }, h('div', { class: 'reply' }, plan.reply), h('div', null, plan.motion_summary)));
    for (const n of p.planNotes) side.appendChild(h('div', { class: 'banner info small' }, icon('spark'), h('div', null, n)));
    side.appendChild(planCard(plan));
    if (plan.in_frame.length) side.appendChild(h('div', { class: 'card' }, h('h3', null, 'В кадре должно быть'), h('div', { class: 'row flexwrap' }, plan.in_frame.map((t) => h('span', { class: 'tag' }, t)))));
    side.appendChild(
      h('div', { class: 'banner info' }, icon('target'), h('div', { class: 'small' }, h('b', null, 'Начало дубля: '), 'первые 2 секунды стойте ровно лицом к камере, руки вдоль тела. По этой позе считаются рост и масштаб.')),
    );
    const hc = handsCard(plan);
    if (hc) side.appendChild(hc);
    const w = listCard('Что может пойти не так', plan.warnings, 'warn', 'warn');
    if (w) side.appendChild(w);
    const t = listCard('Советы', plan.tips, 'tips', 'check');
    if (t) side.appendChild(t);
    const height = h('input', { type: 'number', min: 100, max: 230, placeholder: 'например, 178', value: p.heightCm ? String(p.heightCm) : '' }) as HTMLInputElement;
    height.addEventListener('change', async () => {
      const v = Number(height.value);
      p.heightCm = v >= 100 && v <= 230 ? v : null;
      await saveProject(p);
      showScene(plan);
    });
    side.appendChild(h('div', { class: 'card' }, h('label', { class: 'field' }, 'Рост человека в кадре, см (необязательно: без него рост оценим по видео)', height)));
    side.appendChild(h('div', { class: 'row', style: { position: 'sticky', bottom: '-22px', background: 'var(--panel)', padding: '12px 0', marginTop: 'auto' } }, h('button', { class: 'btn primary big grow', onclick: () => ctx.nav('#/p/' + p.id + '/upload') }, icon('upload'), 'Снял, загрузить видео')));
    side.appendChild(h('details', { class: 'small muted' }, h('summary', null, 'Изменить описание'), h('div', { style: { marginTop: '10px' } }, descBox())));
    if (p.planModel) side.appendChild(h('div', { class: 'faint small mono' }, 'План: ' + p.planModel));
    showScene(plan);
  };

  const makePlan = async () => {
    await refreshConfig();
    if (!app.config?.hasKey) return render('nokey');
    render('loading');
    try {
      const res = await requestPlan(p.description, model());
      if (disposed) return;
      p.plan = res.plan;
      p.planModel = res.model;
      p.planNotes = res.notes;
      if (res.plan.title) p.title = res.plan.title;
      await saveProject(p, 0);
      ctx.setSteps(p, 1);
      render('idle');
    } catch (e) {
      if (disposed) return;
      const pe = e as PlanError;
      if (pe.kind === 'auth') {
        await refreshConfig();
        if (!app.config?.hasKey) return render('nokey');
      }
      render('error', pe.message);
      toast(pe.message, 'error');
    }
  };

  if (!p.plan && memory.autoPlan.has(p.id)) {
    memory.autoPlan.delete(p.id);
    makePlan();
  } else if (!p.plan && !app.config?.hasKey) render('nokey');
  else render('idle');

  return () => {
    disposed = true;
    scene?.dispose();
  };
};
