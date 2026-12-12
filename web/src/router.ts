import { h, icon } from './ui/dom';
import type { Project } from './project';
import { currentTake } from './project';

export interface ViewCtx {
  params: string[];
  nav: (hash: string) => void;
  setSteps: (p: Project | null, active: number) => void;
}
export type Cleanup = (() => void) | void;
export type View = (root: HTMLElement, ctx: ViewCtx) => Cleanup | Promise<Cleanup>;

export const nav = (hash: string) => {
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
};

export function renderSteps(el: HTMLElement, p: Project | null, active: number) {
  el.innerHTML = '';
  if (!p) return;
  const take = currentTake(p);
  const items = [
    { label: 'Описание', href: '#/p/' + p.id + '/plan', done: true },
    { label: 'План съёмки', href: '#/p/' + p.id + '/plan', done: !!p.plan },
    { label: 'Видео', href: p.plan ? '#/p/' + p.id + '/upload' : null, done: !!take },
    { label: 'Обработка', href: null, done: take?.status === 'done' },
    { label: 'Результат', href: take?.status === 'done' ? '#/p/' + p.id + '/result/' + take.id : null, done: false },
  ];
  items.forEach((it, i) => {
    if (i) el.appendChild(h('span', { class: 'step-sep' }));
    const cls = 'step' + (i === active ? ' active' : it.done && i < active ? ' done' : it.done ? ' done' : '');
    const inner = [h('span', { class: 'n' }, it.done && i !== active ? icon('check') : String(i + 1)), h('span', { class: 'label' }, it.label)];
    el.appendChild(it.href && i !== active ? h('a', { class: cls, href: it.href }, inner) : h('span', { class: cls }, inner));
  });
}
