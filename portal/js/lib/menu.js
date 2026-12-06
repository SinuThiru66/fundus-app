/**
 * Kontextmenü (0.3) für Projekt, Foliensatz, Folie und Auswahl: openMenu(anchor, [[label, fn, danger], ['—'], …]).
 */
import { el } from './dom.js';

/** Kleines Kontextmenü an einem Element; schliesst bei Klick daneben oder Esc. */
export function openMenu(anchor, items) {
  document.querySelector('.ctx-menu')?.remove();
  const menu = el('div.ctx-menu', { role: 'menu' }, items.filter(Boolean).map(([label, fn, danger]) => {
    if (label === '—') return el('div.ctx-menu__sep', { role: 'separator' });
    const b = el('button.ctx-menu__item', { type: 'button', role: 'menuitem', class: `ctx-menu__item${danger ? ' ctx-menu__item--danger' : ''}` }, label);
    b.addEventListener('click', () => { menu.remove(); fn(); });
    return b;
  }));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  menu.style.left = `${Math.min(window.innerWidth - mw - 8, r.left)}px`;
  menu.style.top = `${r.bottom + mh + 8 > window.innerHeight ? Math.max(8, r.top - mh - 4) : r.bottom + 4}px`;
  menu.querySelector('button')?.focus();
  const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !menu.contains(e.target)) { menu.remove(); off(); if (e.type === 'keydown') { e.stopPropagation(); anchor.focus?.(); } } };
  const off = () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', close, true); };
  setTimeout(() => { document.addEventListener('pointerdown', close, true); document.addEventListener('keydown', close, true); });
  menu.addEventListener('keydown', (e) => {
    const bs = [...menu.querySelectorAll('button')]; const i = bs.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); bs[(i + 1) % bs.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length].focus(); }
  });
  return menu;
}

