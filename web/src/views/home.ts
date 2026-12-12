import { h, icon, confirmDialog, fmtDate, toast } from '../ui/dom';
import { api } from '../api';
import { app, memory, saveProject } from '../state';
import { newProject, currentTake, Project } from '../project';
import type { View } from '../router';

const EXAMPLES = [
  'Человек едет на велосипеде мимо камеры и машет рукой',
  'Берёт со стола стакан, пьёт и ставит обратно',
  'Бросает мяч правой рукой',
  'Садится на стул и встаёт',
  'Открывает дверь за ручку и проходит',
  'Прыгает на месте и приземляется',
];

function status(p: Project) {
  const t = currentTake(p);
  if (t?.status === 'done') return { text: 'Анимация готова', score: t.score ?? null };
  if (t?.status === 'processing') return { text: 'Обработка не закончена', score: null };
  if (t) return { text: 'Видео загружено', score: null };
  if (p.plan) return { text: 'План готов, ждёт видео', score: null };
  return { text: 'Черновик', score: null };
}

export const homeView: View = async (root, ctx) => {
  ctx.setSteps(null, 0);
  const ta = h('textarea', { placeholder: 'Опишите движение своими словами. Например: человек едет на велосипеде и машет рукой', rows: 4 }) as HTMLTextAreaElement;
  const go = h('button', { class: 'btn primary big' }, 'Составить план съёмки', icon('arrow'));
  const start = async () => {
    const text = ta.value.trim();
    if (text.length < 4) {
      ta.focus();
      toast('Опишите движение хотя бы парой слов');
      return;
    }
    go.setAttribute('disabled', '');
    try {
      const p = newProject(text);
      await saveProject(p, 0);
      memory.autoPlan.add(p.id);
      ctx.nav('#/p/' + p.id + '/plan');
    } catch (e) {
      toast('Не удалось создать проект: ' + (e as Error).message, 'error');
      go.removeAttribute('disabled');
    }
  };
  go.addEventListener('click', start);
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start();
  });
  const keyWarn = !app.config?.hasKey
    ? h('div', { class: 'banner warn', style: { marginTop: '14px' } }, icon('key'), h('div', null, 'Для плана съёмки нужен ключ Claude API. ', h('a', { href: '#/settings' }, 'Указать ключ в настройках'), '.'))
    : null;

  const grid = h('div', { class: 'projects' }, h('div', { class: 'skeleton', style: { height: '120px' } }));
  root.appendChild(
    h(
      'div',
      { class: 'page' },
      h(
        'div',
        { class: 'wrap' },
        h(
          'section',
          { class: 'hero' },
          h(
            'div',
            null,
            h('div', { class: 'eyebrow', style: { marginBottom: '14px' } }, 'Видео с телефона → FBX на скелете Mixamo'),
            h('h1', null, 'Опишите движение — ', h('em', null, 'подскажем, как его снять'), ', и сделаем анимацию для Unity'),
            h('p', { class: 'lead' }, 'Без костюма и без знаний мокапа. Один телефон на штативе, один дубль, на выходе — гуманоидная анимация 30 fps.'),
          ),
          h('div', null, h('div', { class: 'composer' }, ta, h('div', { class: 'foot' }, h('span', { class: 'faint small' }, 'Ctrl + Enter'), go)), h('div', { class: 'chips' }, EXAMPLES.map((ex) => h('button', { class: 'chip', onclick: () => ((ta.value = ex), ta.focus()) }, ex))), keyWarn),
        ),
        h(
          'section',
          { class: 'how' },
          [
            ['01', 'Описание', 'Своими словами, что должен делать персонаж.'],
            ['02', 'План съёмки', 'Где поставить телефон, какой кадр, с чего начать дубль.'],
            ['03', 'Видео', 'Снимаете и загружаете, мы сразу проверяем, подходит ли оно.'],
            ['04', 'Анимация', 'Предпросмотр с отчётом качества и FBX для Unity.'],
          ].map(([n, t, d]) => h('div', null, h('div', { class: 'eyebrow' }, n), h('h3', { style: { marginTop: '8px' } }, t), h('p', null, d))),
        ),
        h('div', { class: 'row between' }, h('h2', null, 'Проекты'), h('span', { class: 'faint small mono' }, 'data/projects')),
        grid,
      ),
    ),
  );
  setTimeout(() => ta.focus(), 50);

  try {
    const list = (await api.projects()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    grid.innerHTML = '';
    if (!list.length) grid.appendChild(h('div', { class: 'empty' }, 'Пока пусто. Опишите первое движение выше.'));
    for (const p of list) {
      const st = status(p);
      const del = h('button', { class: 'btn ghost small icon-only del', title: 'Удалить проект' }, icon('trash'));
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!(await confirmDialog('Удалить проект?', `«${p.title}» и все его видео и анимации будут удалены с диска.`))) return;
        await api.deleteProject(p.id);
        card.remove();
      });
      const t = currentTake(p);
      const href = t?.status === 'done' ? '#/p/' + p.id + '/result/' + t.id : '#/p/' + p.id + '/plan';
      const card = h(
        'div',
        { class: 'pcard', onclick: () => ctx.nav(href) },
        del,
        h('div', { class: 'eyebrow' }, fmtDate(p.updatedAt)),
        h('h3', null, p.plan?.title || p.title),
        h('div', { class: 'desc' }, p.description),
        h(
          'div',
          { class: 'row between', style: { marginTop: 'auto' } },
          h('span', { class: 'tag' }, st.text),
          st.score !== null ? h('span', { class: 'score ' + (st.score >= 75 ? 'good' : st.score >= 50 ? 'warn' : 'bad') }, st.score + '/100') : null,
        ),
      );
      grid.appendChild(card);
    }
  } catch (e) {
    grid.innerHTML = '';
    grid.appendChild(h('div', { class: 'empty' }, 'Не удалось получить список проектов: ' + (e as Error).message));
  }
};
