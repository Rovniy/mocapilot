import './styles.css';
import { h, icon, svg } from './ui/dom';
import { app, refreshConfig } from './state';
import { nav, renderSteps, View, Cleanup } from './router';
import { homeView } from './views/home';
import { settingsView } from './views/settings';
import { planView } from './views/plan';
import { uploadView } from './views/upload';
import { processView } from './views/process';
import { resultView } from './views/result';

const MARK = '<svg viewBox="0 0 32 32"><circle cx="16" cy="8" r="3" fill="#12150a"/><path d="M16 12v8M9 15l7 1 7-1M16 20l-5 7M16 20l5 7" stroke="#12150a" stroke-width="2.4" stroke-linecap="round" fill="none"/></svg>';

const steps = h('nav', { class: 'steps' });
const dot = h('span', { class: 'status-dot', title: 'Локальный сервер' });
const top = h(
  'header',
  { class: 'topbar' },
  h('a', { class: 'brand', href: '#/' }, h('span', { class: 'brand-mark' }, svg(MARK, '')), 'Mocapilot'),
  steps,
  h('span', { class: 'spacer' }),
  dot,
  h('a', { class: 'btn ghost small', href: '#/settings', title: 'Настройки' }, icon('gear'), 'Настройки'),
);
const main = h('main', { style: { flex: '1', display: 'flex', flexDirection: 'column', minHeight: '0' } });
document.getElementById('app')!.append(top, main);

const routes: [RegExp, View][] = [
  [/^#?\/?$/, homeView],
  [/^#\/settings$/, settingsView],
  [/^#\/p\/([\w-]+)\/plan$/, planView],
  [/^#\/p\/([\w-]+)\/upload$/, uploadView],
  [/^#\/p\/([\w-]+)\/process\/([\w-]+)$/, processView],
  [/^#\/p\/([\w-]+)\/result\/([\w-]+)$/, resultView],
];

let cleanup: Cleanup = undefined;
let seq = 0;
async function route() {
  const my = ++seq;
  try {
    if (typeof cleanup === 'function') cleanup();
  } catch (e) {
    console.error(e);
  }
  cleanup = undefined;
  main.innerHTML = '';
  const hash = location.hash || '#/';
  for (const [re, view] of routes) {
    const m = hash.match(re);
    if (!m) continue;
    try {
      const c = await view(main, { params: m.slice(1), nav, setSteps: (p, a) => renderSteps(steps, p, a) });
      if (my !== seq) {
        if (typeof c === 'function') c();
      } else cleanup = c;
    } catch (e) {
      console.error(e);
      main.appendChild(h('div', { class: 'wrap' }, h('div', { class: 'banner error' }, icon('warn'), h('div', null, 'Ошибка: ' + (e as Error).message))));
    }
    return;
  }
  nav('#/');
}

async function boot() {
  await refreshConfig();
  dot.classList.toggle('ok', app.online);
  dot.classList.toggle('bad', !app.online);
  if (!app.online) {
    main.appendChild(
      h('div', { class: 'wrap' }, h('div', { class: 'banner error' }, icon('warn'), h('div', null, h('b', null, 'Нет связи с локальным сервером. '), 'Запустите его командой npm start в папке приложения и обновите страницу.'))),
    );
    return;
  }
  window.addEventListener('hashchange', route);
  route();
  setInterval(async () => {
    try {
      const r = await fetch('api/health', { cache: 'no-store' });
      dot.classList.toggle('ok', r.ok);
      dot.classList.toggle('bad', !r.ok);
    } catch {
      dot.classList.remove('ok');
      dot.classList.add('bad');
    }
  }, 10000);
}
boot();
