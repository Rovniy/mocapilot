import { h, icon, toast } from '../ui/dom';
import { api } from '../api';
import { app, refreshConfig } from '../state';
import { MODELS, DEFAULT_MODEL } from '../plan/llm';
import type { View } from '../router';

export function keyForm(onSaved?: () => void) {
  const input = h('input', { type: 'password', placeholder: 'sk-ant-…', autocomplete: 'off', style: { flex: '1' } }) as HTMLInputElement;
  const save = h('button', { class: 'btn primary' }, 'Сохранить ключ');
  const src = app.config?.keySource;
  const info = h(
    'p',
    { class: 'small muted' },
    src === 'env'
      ? 'Сейчас используется ключ из переменной окружения ANTHROPIC_API_KEY (' + (app.config?.keyHint || '') + '). Он важнее ключа из настроек.'
      : src === 'file'
        ? 'Ключ сохранён: ' + (app.config?.keyHint || '') + '. Он хранится локально в data/config.json и не попадает в git.'
        : 'Ключ хранится только на этом компьютере, в data/config.json (папка data/ не попадает в git). В браузер он не передаётся: запросы к Claude идут через локальный сервер.',
  );
  save.addEventListener('click', async () => {
    const v = input.value.trim();
    if (!v) return input.focus();
    save.setAttribute('disabled', '');
    try {
      await api.saveConfig({ apiKey: v });
      await refreshConfig();
      input.value = '';
      toast('Ключ сохранён', 'ok');
      onSaved?.();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      save.removeAttribute('disabled');
    }
  });
  const remove =
    src === 'file'
      ? h('button', {
          class: 'btn ghost small',
          onclick: async () => {
            await api.saveConfig({ apiKey: '' });
            await refreshConfig();
            toast('Ключ удалён');
            onSaved?.();
          },
        }, 'Удалить сохранённый ключ')
      : null;
  return h(
    'div',
    { class: 'col' },
    h('div', { class: 'row' }, input, save),
    info,
    h('p', { class: 'small faint' }, 'Ключ можно создать в консоли Anthropic: console.anthropic.com → API Keys.'),
    remove,
  );
}

export const settingsView: View = async (root, ctx) => {
  ctx.setSteps(null, 0);
  await refreshConfig();
  const c = app.config;
  const modelSel = h('select', null, MODELS.map((m) => h('option', { value: m.id, selected: (c?.model || DEFAULT_MODEL) === m.id }, m.label))) as HTMLSelectElement;
  const poseSel = h(
    'select',
    null,
    [
      ['heavy', 'Heavy — точнее всего (по умолчанию)'],
      ['full', 'Full — быстрее'],
      ['lite', 'Lite — для слабых компьютеров'],
    ].map(([v, l]) => h('option', { value: v, selected: (c?.poseModel || 'heavy') === v }, l)),
  ) as HTMLSelectElement;
  const fov = h('input', { type: 'number', min: 40, max: 110, step: 1, value: String(c?.fovDeg || 66) }) as HTMLInputElement;
  const saveOther = h('button', { class: 'btn' }, 'Сохранить');
  saveOther.addEventListener('click', async () => {
    try {
      await api.saveConfig({ model: modelSel.value, poseModel: poseSel.value as 'heavy', fovDeg: Number(fov.value) || 66 });
      await refreshConfig();
      toast('Настройки сохранены', 'ok');
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  });
  const models = h('div', { class: 'col small muted' }, 'Проверяю…');
  root.appendChild(
    h(
      'div',
      { class: 'page' },
      h(
        'div',
        { class: 'wrap settings col', style: { gap: '18px' } },
        h('a', { href: '#/', class: 'row small', style: { color: 'var(--muted)' } }, icon('back'), 'На главную'),
        h('h1', { style: { fontSize: '28px' } }, 'Настройки'),
        h('div', { class: 'card' }, h('h3', null, 'Ключ Claude API'), keyForm(() => ctx.nav('#/settings'))),
        h(
          'div',
          { class: 'card' },
          h('h3', null, 'Обработка'),
          h('label', { class: 'field' }, 'Модель Claude для плана съёмки', modelSel),
          h('label', { class: 'field' }, 'Модель позы MediaPipe', poseSel),
          h('label', { class: 'field' }, 'Угол обзора камеры телефона по длинной стороне, градусы (основная камера обычно 63–70°)', fov),
          h('div', { class: 'row end' }, saveOther),
        ),
        h('div', { class: 'card' }, h('h3', null, 'Модели MediaPipe'), h('p', { class: 'small muted' }, 'Веса не хранятся в git: сервер скачивает их в папку models/ при первом запуске.'), models),
      ),
    ),
  );
  try {
    const st = await api.models();
    models.innerHTML = '';
    for (const [name, s] of Object.entries(st)) {
      const pct = s.total ? Math.round(((s.received ?? 0) / s.total) * 100) + '%' : '';
      models.appendChild(h('div', { class: 'row between' }, h('span', { class: 'mono' }, name), h('span', { class: 'tag ' + (s.status === 'ready' ? 'accent' : '') }, s.status === 'ready' ? 'готова' : s.status === 'downloading' ? 'скачивается ' + pct : s.status === 'missing' ? 'скачается при первом использовании' : s.status)));
    }
  } catch (e) {
    models.textContent = (e as Error).message;
  }
};
