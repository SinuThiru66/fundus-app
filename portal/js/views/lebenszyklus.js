/**
 * Lebenszyklus (#lebenszyklus, 0.3): Archiviert · Gesperrt · Papierkorb – je eine dichte Tabelle.
 *  - Archiviert: archivierte Folien (fundus/archive.py); markieren → „Zurückholen“ in der Auswahlleiste.
 *    GET /api/archive?q=&project=&limit=; POST /api/archive {action: 'unarchive', target: 'slide', refs}.
 *  - Gesperrt: gesperrte Foliensätze und Folien (fundus/locks.py). Entsperren nur Falk, mit eingetippter Kennung
 *    (wie bisher): GET /api/locks?list=1; POST /api/locks {action: 'unlock', set|id, confirm}.
 *  - Papierkorb: gruppiert nach Vorgang (ein Löschen eines Foliensatzes, Projekts oder einer Auswahl = eine Zeile, aufklappbar
 *    mit ihren Folien). Auswahlleiste: Wiederherstellen; „Endgültig löschen“ nur im ⋯-Menü mit Bestätigung; Leeren im
 *    ⋯-Menü des Kopfs. GET /api/trash?group=op, ?slides=<ids>; POST /api/trash {action: restore (ids) | purge (ids) | empty}.
 * #archiv und #papierkorb führen hierher (Reiter Archiviert bzw. Papierkorb).
 */
import { el, emptyNote, confirmDialog } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { openViewer } from './viewer.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const TABS = [{ value: 'archiviert', label: 'Archiviert' }, { value: 'gesperrt', label: 'Gesperrt' }, { value: 'papierkorb', label: 'Papierkorb' }];
const ALIAS = { archiv: 'archiviert', archive: 'archiviert', trash: 'papierkorb', locks: 'gesperrt' };

async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(d.error ?? `HTTP ${r.status}`);
  return d;
}
/** Wer: portal → Falk (Portal), cli → Terminal, mcp:<Session> → Session-Name. */
export function who(w) {
  if (!w) return '–';
  if (w === 'portal' || w === 'falk:portal') return 'Falk (Portal)';
  if (w === 'cli') return 'Terminal';
  if (w === 'mcp') return 'Session';
  return w.replace(/^mcp:?/, '');
}
const when = (ts) => {
  if (!ts) return '–';
  const d = new Date(String(ts).replace(' ', 'T'));
  return `${d.toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit' })}. ${d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })}`.replace('..', '.');
};
const thumb = (src) => (src ? el('img.lz-thumb', { src, alt: '', loading: 'lazy' }) : el('span.lz-thumb'));

/** Kleines Menü an einem Knopf (gleiche Gestalt wie das Kontextmenü der Seitenleiste, .ctx-menu). */
function popMenu(anchor, items) {
  document.querySelector('.ctx-menu')?.remove();
  const menu = el('div.ctx-menu', { role: 'menu' }, items.filter(Boolean).map(([label, fn, danger]) => {
    const b = el('button', { type: 'button', role: 'menuitem', class: `ctx-menu__item${danger ? ' ctx-menu__item--danger' : ''}` }, label);
    b.addEventListener('click', () => { menu.remove(); off(); fn(); });
    return b;
  }));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  menu.style.top = `${r.bottom + menu.offsetHeight + 8 > window.innerHeight ? Math.max(8, r.top - menu.offsetHeight - 4) : r.bottom + 4}px`;
  menu.querySelector('button')?.focus();
  const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !menu.contains(e.target)) { menu.remove(); off(); } };
  const off = () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', close, true); };
  setTimeout(() => { document.addEventListener('pointerdown', close, true); document.addEventListener('keydown', close, true); });
}

/** Dialog: Kennung eintippen, um zu entsperren (Falks bewusste Entscheidung). Promise<string|null>. */
function typedConfirm({ title, text, slug }) {
  return new Promise((resolve) => {
    const dlg = el('dialog.dialog');
    const input = el('input.input', { type: 'text', 'aria-label': 'Kennung', placeholder: slug, autocomplete: 'off' });
    const yes = el('button.btn.btn--primary', { type: 'button', disabled: true }, 'Entsperren');
    const no = el('button.btn', { type: 'button' }, 'Abbrechen');
    input.addEventListener('input', () => { yes.disabled = input.value.trim() !== slug; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !yes.disabled) yes.click(); });
    const done = (v) => { dlg.close(); dlg.remove(); resolve(v); };
    yes.addEventListener('click', () => done(input.value.trim()));
    no.addEventListener('click', () => done(null));
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); done(null); });
    dlg.append(el('div.dialog__body', el('h3', title), el('p.secondary', text),
      el('p.small', 'Zum Bestätigen die Kennung ', el('code', slug), ' eintippen:'), input, el('div.row.dialog__actions', no, yes)));
    document.body.append(dlg);
    dlg.showModal();
    input.focus();
  });
}

/** Auswahlleiste unten: „n markiert“, Hauptaktion, optional ⋯-Menü, ✕. */
function selectionBar(text, primary, menuItems, onClear) {
  const go = el('button.btn.btn--primary.btn--small', { type: 'button' }, primary.label);
  go.addEventListener('click', primary.fn);
  const more = menuItems ? el('button.btn.btn--small.lz-bar__more', { type: 'button', 'aria-label': 'Weitere Aktionen', title: 'Weitere Aktionen' }, '⋯') : null;
  more?.addEventListener('click', () => popMenu(more, menuItems));
  const x = el('button.btn.btn--ghost.btn--small', { type: 'button', 'aria-label': 'Auswahl aufheben', title: 'Auswahl aufheben' }, '✕');
  x.addEventListener('click', onClear);
  return el('div.lz-bar', { role: 'region', 'aria-label': 'Auswahl' }, el('span.lz-bar__text', text), go, more, x);
}

function checkbox(checked, label, onChange, { indeterminate = false, disabled = false, title = null } = {}) {
  const c = el('input.lz-check', { type: 'checkbox', checked, disabled, 'aria-label': label, title });
  c.indeterminate = indeterminate;
  c.addEventListener('click', (e) => e.stopPropagation());
  c.addEventListener('change', () => onChange(c.checked));
  return c;
}
/** Dichte Tabelle mit festen Spaltenbreiten (w in px; ohne w: der Rest). Spalten mit s: true fallen unter 1100 px weg. */
function table(head, rows) {
  const t = el('table.lz-table', el('colgroup', head.map((h) => el('col', { class: h.s ? 'lz-s' : null, style: h.w ? { width: `${h.w}px` } : null }))),
    el('thead', el('tr', head.map((h) => el('th', { class: [h.cls, h.s ? 'lz-s' : null].filter(Boolean).join(' ') || null }, h.label)))), el('tbody', rows));
  // the same small-screen class on the body cells of hidden columns
  head.forEach((h, k) => { if (h.s) t.querySelectorAll(`tbody tr:not(.lz-child) > td:nth-child(${k + 1}), tbody tr.lz-child > td:nth-child(${k + 1})`).forEach((td) => td.classList.add('lz-s')); });
  return el('div.lz-wrap', t);
}

export function render(root, ctx) {
  let alive = true;
  const h = location.hash.slice(1);
  const base = h.split('?')[0];
  const q = new URLSearchParams(h.split('?')[1] ?? '');
  let tab = base === 'papierkorb' ? 'papierkorb' : base === 'archiv' ? 'archiviert' : (ALIAS[q.get('t')] ?? q.get('t'));
  if (!TABS.some((t) => t.value === tab)) tab = 'papierkorb';
  const keep = base === 'archiv' ? ['q', 'p'].filter((k) => q.get(k)).map((k) => `&${k}=${encodeURIComponent(q.get(k))}`).join('') : '';
  history.replaceState(null, '', `#lebenszyklus?t=${tab}${keep}`);

  const counts = { archiviert: null, gesperrt: null, papierkorb: null };
  const tabsBox = el('div.ib-tabs');
  const note = el('span.lz-note');
  const headMore = el('button.btn.btn--small.lz-headmore', { type: 'button', 'aria-label': 'Papierkorb-Aktionen', title: 'Papierkorb-Aktionen', hidden: true }, '⋯');
  const body = el('div.lz-body');
  root.append(el('header.ib-head', el('h1', 'Archiv & Papierkorb'), tabsBox, note, headMore), body);
  let view = null;

  function drawTabs() {
    tabsBox.replaceChildren(el('div.seg.dk-tabs', { role: 'tablist', 'aria-label': 'Bereich' }, TABS.map((t) => {
      const b = el('button.seg__btn', { type: 'button', role: 'tab', 'aria-selected': String(t.value === tab), 'aria-checked': String(t.value === tab) },
        t.label, counts[t.value] != null ? el('span.count', fmt.int(counts[t.value])) : null);
      b.addEventListener('click', () => { if (t.value !== tab) { tab = t.value; history.replaceState(null, '', `#lebenszyklus?t=${tab}`); show(); } });
      return b;
    })));
  }
  async function loadCounts() {
    const [a, l, t] = await Promise.all([api('/api/archive?limit=1').catch(() => null), api('/api/locks?list=1').catch(() => null),
      api('/api/trash').catch(() => null)]);
    if (a) counts.archiviert = a.total ?? 0;
    if (l) counts.gesperrt = arr(l.items).length;
    if (t) counts.papierkorb = t.entries ?? 0;
    if (alive) drawTabs();
  }
  const changed = () => { loadCounts(); ctx.refreshNav?.(); };

  function show() {
    view?.destroy?.();
    drawTabs();
    headMore.style.display = tab === 'papierkorb' ? '' : 'none';
    note.textContent = tab === 'papierkorb' ? 'Einträge im Papierkorb werden nach 30 Tagen endgültig gelöscht.'
      : tab === 'archiviert' ? 'Archivierte Folien bleiben in Suche, Foliensuche und Decks auffindbar, stehen aber nicht mehr im Projekt.'
        : 'Gesperrte Folien und Foliensätze nehmen keine neue Version an. Weiterarbeiten an einer Kopie; entsperren nur du.';
    body.replaceChildren();
    view = (tab === 'papierkorb' ? trashView : tab === 'gesperrt' ? locksView : archiveView)(body, ctx, changed);
  }
  headMore.addEventListener('click', () => popMenu(headMore, [['Papierkorb leeren …', async () => {
    if (!await confirmDialog({ title: 'Papierkorb leeren?', text: 'Alles im Papierkorb wird endgültig gelöscht – Folien, Versionen, Feedback und Dateien, die keine andere Folie braucht. Das lässt sich nicht rückgängig machen.', confirmLabel: 'Endgültig löschen' })) return;
    try {
      const r = await api('/api/trash', { action: 'empty' });
      ctx.toast(`Papierkorb geleert: ${fmt.int(r.slides)} Folien endgültig gelöscht.`);
      changed(); show();
    } catch (e) { ctx.toast(`Nicht geleert: ${e.message}`, 6000); }
  }, true]]));

  drawTabs();
  show();
  loadCounts();
  ctx.setStatus?.('ok', 'verbunden');
  return () => { alive = false; view?.destroy?.(); document.querySelector('.ctx-menu')?.remove(); };
}

/* ------------------------------------------------------------------ Papierkorb */
const OP_KIND = { set: 'Foliensatz', project: 'Projekt', selection: 'Auswahl', exhibit: 'Folie' };
function opTitle(o) {
  if (o.kind === 'set') return `Foliensatz „${o.title}“ gelöscht`;
  if (o.kind === 'project') return `Projekt „${o.title}“ gelöscht`;
  if (o.kind === 'selection') return `${fmt.int(o.slides)} Folien aus ${o.sets.length > 1 ? `${o.sets.length} Foliensätzen` : `„${o.sets[0] ?? '–'}“`} gelöscht`;
  return o.title;
}
const opWhat = (o) => (o.kind === 'exhibit' ? 'Folie' : `${OP_KIND[o.kind]} · ${fmt.plural(o.slides, 'Folie', 'Folien')}`);
const endsIn = (d) => (d <= 0 ? 'heute Nacht' : d === 1 ? '1 Tag' : `${d} Tage`);

function trashView(body, ctx, changed) {
  let alive = true;
  const st = { ops: [], sel: new Set(), open: new Set(), slides: new Map() };
  const info = el('p.lz-info');
  const wrap = el('div');
  const bar = el('div.lz-barbox');
  body.append(info, wrap, bar);

  async function load() {
    try {
      const d = await api('/api/trash?group=op');
      if (!alive) return;
      st.ops = arr(d.ops);
      const ids = new Set(st.ops.flatMap((o) => o.ids));
      st.sel = new Set([...st.sel].filter((i) => ids.has(i)));
      info.textContent = d.entries ? `${fmt.plural(d.operations, 'Vorgang', 'Vorgänge')} · ${fmt.plural(d.slides, 'Folie', 'Folien')} · gelöscht aus dem Portal, im Terminal oder von Claude-Sessions` : '';
      draw();
    } catch (e) { info.textContent = `Nicht ladbar: ${e.message}`; }
  }
  async function slidesOf(o) {
    if (!st.slides.has(o.id)) st.slides.set(o.id, (await api(`/api/trash?slides=${o.ids.join(',')}`)).slides);
    return st.slides.get(o.id);
  }
  const multi = (o) => o.slides > 1 || (o.kind !== 'exhibit' && o.slides > 0);

  function draw() {
    if (!st.ops.length) { wrap.replaceChildren(emptyNote('Der Papierkorb ist leer.')); drawBar(); return; }
    const allIds = st.ops.flatMap((o) => o.ids);
    const head = [{ label: checkbox(allIds.every((i) => st.sel.has(i)), 'Alle markieren', (on) => { allIds.forEach((i) => (on ? st.sel.add(i) : st.sel.delete(i))); draw(); },
      { indeterminate: st.sel.size > 0 && st.sel.size < allIds.length }), cls: 'lz-c', w: 32 },
    { label: 'Vorgang' }, { label: 'Was', w: 150, s: true }, { label: 'Projekt', w: 190 }, { label: 'Gelöscht', w: 96 }, { label: 'Von', w: 150, s: true }, { label: 'Endet in', cls: 'num', w: 84 }];
    const rows = [];
    for (const o of st.ops) {
      const on = o.ids.every((i) => st.sel.has(i));
      const some = !on && o.ids.some((i) => st.sel.has(i));
      const open = st.open.has(o.id);
      const toggle = multi(o) ? el('button.lz-tog', { type: 'button', 'aria-expanded': String(open), 'aria-label': open ? 'Zuklappen' : 'Aufklappen' }, open ? '▾' : '▸') : el('span.lz-tog');
      const tr = el('tr', { class: `lz-op${on ? ' is-sel' : ''}`, tabindex: '0' },
        el('td.lz-c', checkbox(on, 'Vorgang markieren', (v) => { o.ids.forEach((i) => (v ? st.sel.add(i) : st.sel.delete(i))); draw(); }, { indeterminate: some })),
        el('td.lz-title', toggle, thumb(o.previews[0]), el('span', { title: opTitle(o) }, opTitle(o))),
        el('td', opWhat(o)), el('td', { title: o.project }, o.project_title || o.project), el('td.lz-nw', when(o.trashed_at)), el('td', who(o.trashed_by)),
        el('td.num', { class: `num${o.days_left < 3 ? ' lz-red' : ''}`, title: `endgültig gelöscht ab ${fmt.dateTime(String(o.expires_at).replace(' ', 'T'))}` }, endsIn(o.days_left)));
      const act = () => {
        if (multi(o)) { if (open) st.open.delete(o.id); else st.open.add(o.id); draw(); }
        else if (o.previews[0]) openViewer([{ png: o.previews[0].replace('.preview.png', '.png'), preview: o.previews[0], title: o.title, sub: o.project_title || o.project }], 0);
      };
      tr.addEventListener('click', act);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') act(); if (e.key === ' ') { e.preventDefault(); o.ids.forEach((i) => (on ? st.sel.delete(i) : st.sel.add(i))); draw(); } });
      rows.push(tr);
      if (open) rows.push(...childRows(o));
    }
    wrap.replaceChildren(table(head, rows));
    drawBar();
  }
  function childRows(o) {
    const list = st.slides.get(o.id);
    if (!list) {
      slidesOf(o).then(() => { if (alive) draw(); }).catch((e) => ctx.toast(`Folien nicht ladbar: ${e.message}`, 5000));
      return [el('tr.lz-child', el('td'), el('td', { colspan: '6' }, el('span.lz-muted', 'Lade Folien …')))];
    }
    const pics = list.filter((s) => s.preview).map((s) => ({ png: s.preview.replace('.preview.png', '.png'), preview: s.preview, title: s.title, sub: s.set || '' }));
    const out = list.map((s) => {
      const tr = el('tr.lz-child',
        el('td.lz-c', s.own_entry ? checkbox(st.sel.has(s.trash_id), 'Folie markieren', (v) => { if (v) st.sel.add(s.trash_id); else st.sel.delete(s.trash_id); draw(); }) : null),
        el('td.lz-title', el('span.lz-tog'), thumb(s.preview), el('span', { title: s.title }, s.title)),
        el('td', s.own_entry ? 'Folie' : `Folie · v${s.version}`), el('td.lz-muted', s.set || ''), el('td'), el('td'), el('td'));
      if (!s.own_entry) tr.title = 'Lässt sich nur mit dem ganzen Vorgang wiederherstellen.';
      tr.addEventListener('click', () => { const k = pics.findIndex((p) => p.preview === s.preview); if (k >= 0) openViewer(pics, k); });
      return tr;
    });
    if (o.slides > list.length) out.push(el('tr.lz-child', el('td'), el('td', { colspan: '6' }, el('span.lz-muted', `… ${fmt.int(o.slides - list.length)} weitere Folien dieses Vorgangs`))));
    return out;
  }
  function drawBar() {
    if (!st.sel.size) { bar.replaceChildren(); return; }
    const ops = st.ops.filter((o) => o.ids.some((i) => st.sel.has(i)));
    const ids = [...st.sel];
    const nSlides = ops.reduce((n, o) => n + (o.ids.every((i) => st.sel.has(i)) ? o.slides : o.ids.filter((i) => st.sel.has(i)).length), 0);
    const text = ops.length === 1 && ops[0].ids.every((i) => st.sel.has(i)) ? `Vorgang mit ${fmt.plural(nSlides, 'Folie', 'Folien')} markiert`
      : `${fmt.plural(ops.length, 'Vorgang', 'Vorgänge')} · ${fmt.plural(nSlides, 'Folie', 'Folien')} markiert`;
    bar.replaceChildren(selectionBar(text, { label: 'Wiederherstellen', fn: () => restore(ids) },
      [['Endgültig löschen …', () => purge(ids, nSlides), true]], () => { st.sel.clear(); draw(); }));
  }
  async function restore(ids) {
    try {
      const r = await api('/api/trash', { action: 'restore', ids });
      const notes = arr(r.results).flatMap((x) => arr(x.notes));
      ctx.toast(`${fmt.plural(r.restored, 'Eintrag', 'Einträge')} wiederhergestellt${notes.length ? ` (${notes.join('; ')})` : ''}${r.failed?.length ? ` · ${r.failed.length} nicht: ${r.failed[0].error}` : ''}.`, notes.length || r.failed?.length ? 7000 : 3500);
      ids.forEach((i) => st.sel.delete(i));
      st.slides.clear();
      changed(); load();
    } catch (e) { ctx.toast(`Nicht wiederhergestellt: ${e.message}`, 6000); }
  }
  async function purge(ids, nSlides) {
    if (!await confirmDialog({ title: 'Endgültig löschen?', text: `${fmt.plural(nSlides, 'Folie', 'Folien')} mit allen Versionen und Feedback werden gelöscht. Das lässt sich nicht rückgängig machen.`, confirmLabel: 'Endgültig löschen' })) return;
    try {
      const r = await api('/api/trash', { action: 'purge', ids });
      ctx.toast(`Endgültig gelöscht: ${fmt.plural(r.slides, 'Folie', 'Folien')}.`);
      ids.forEach((i) => st.sel.delete(i));
      changed(); load();
    } catch (e) { ctx.toast(`Nicht gelöscht: ${e.message}`, 6000); }
  }
  load();
  return { destroy: () => { alive = false; } };
}

/* ------------------------------------------------------------------ Archiviert */
function archiveView(body, ctx, changed) {
  let alive = true;
  const hp = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const st = { q: hp.get('q') ?? '', project: hp.get('p') ?? '', items: [], sel: new Set() };
  const q = el('input.input.lz-q', { type: 'search', placeholder: 'Im Archiv suchen (Titel, Kennung, Projekt)', value: st.q, 'aria-label': 'Im Archiv suchen' });
  const psel = el('select.input.lz-sel', { 'aria-label': 'Projekt' });
  const info = el('span.lz-info');
  const wrap = el('div');
  const bar = el('div.lz-barbox');
  body.append(el('div.lz-tools', q, psel, info), wrap, bar);
  let tmr;
  q.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => { st.q = q.value.trim(); load(); }, 300); });
  psel.addEventListener('change', () => { st.project = psel.value; load(); });

  async function load() {
    const p = new URLSearchParams({ limit: '500' });
    if (st.q) p.set('q', st.q);
    if (st.project) p.set('project', st.project);
    try {
      const r = await api(`/api/archive?${p}`);
      if (!alive) return;
      st.items = arr(r.items);
      st.sel = new Set([...st.sel].filter((id) => st.items.some((x) => x.id === id)));
      psel.replaceChildren(el('option', { value: '' }, 'Alle Projekte'),
        ...arr(r.projects).map((x) => el('option', { value: x.project }, `${x.title || x.project} (${fmt.int(x.n)})`)));
      psel.value = st.project;
      info.textContent = r.total ? `${fmt.plural(r.total, 'archivierte Folie', 'archivierte Folien')}${r.total > st.items.length ? ` (die ersten ${st.items.length})` : ''}` : '';
      draw();
    } catch (e) { info.textContent = `Nicht ladbar: ${e.message}`; }
  }
  function draw() {
    if (!st.items.length) { wrap.replaceChildren(emptyNote(st.q || st.project ? 'Nichts im Archiv für diese Auswahl.' : 'Das Archiv ist leer.')); drawBar(); return; }
    const pics = st.items.map((x) => ({ png: x.png, preview: x.preview, title: x.title || x.slug, sub: `${x.project_title || x.project} · ${x.set_title || x.set}` }));
    const ids = st.items.map((x) => x.id);
    const head = [{ label: checkbox(ids.every((i) => st.sel.has(i)), 'Alle markieren', (on) => { ids.forEach((i) => (on ? st.sel.add(i) : st.sel.delete(i))); draw(); },
      { indeterminate: st.sel.size > 0 && st.sel.size < ids.length }), cls: 'lz-c', w: 32 },
    { label: 'Folie' }, { label: 'Projekt', w: 200 }, { label: 'Foliensatz', w: 190, s: true }, { label: 'Version', cls: 'num', w: 70 }, { label: 'Archiviert', w: 96 }, { label: 'Von', w: 120, s: true }];
    wrap.replaceChildren(table(head, st.items.map((x, i) => {
      const on = st.sel.has(x.id);
      const tr = el('tr', { class: on ? 'is-sel' : null, tabindex: '0' },
        el('td.lz-c', checkbox(on, 'Folie markieren', (v) => { if (v) st.sel.add(x.id); else st.sel.delete(x.id); draw(); })),
        el('td.lz-title', thumb(x.preview), el('span', { title: x.title || x.slug }, x.title || x.slug)),
        el('td', x.project_title || x.project), el('td', x.set_title || x.set), el('td.num', `v${x.version}`),
        el('td.lz-nw', when(x.archived_at)), el('td', who(x.archived_by)));
      tr.addEventListener('click', () => openViewer(pics, i));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openViewer(pics, i); if (e.key === ' ') { e.preventDefault(); if (on) st.sel.delete(x.id); else st.sel.add(x.id); draw(); } });
      return tr;
    })));
    drawBar();
  }
  function drawBar() {
    if (!st.sel.size) { bar.replaceChildren(); return; }
    bar.replaceChildren(selectionBar(`${fmt.plural(st.sel.size, 'Folie', 'Folien')} markiert`, { label: 'Zurückholen', fn: () => unarchive([...st.sel]) }, null,
      () => { st.sel.clear(); draw(); }));
  }
  async function unarchive(ids) {
    try {
      const r = await api('/api/archive', { action: 'unarchive', target: 'slide', refs: ids.map(String) });
      ctx.toast(`${fmt.plural(r.unarchived, 'Folie', 'Folien')} zurückgeholt – wieder im Projekt gelistet.`);
      ids.forEach((id) => st.sel.delete(id));
      changed(); load();
    } catch (e) { ctx.toast(`Nicht zurückgeholt: ${e.message}`, 6000); }
  }
  load();
  return { destroy: () => { alive = false; clearTimeout(tmr); } };
}

/* ------------------------------------------------------------------ Gesperrt */
function locksView(body, ctx, changed) {
  let alive = true;
  const wrap = el('div');
  const info = el('p.lz-info');
  body.append(info, wrap);
  async function load() {
    try {
      const d = await api('/api/locks?list=1');
      if (!alive) return;
      const items = arr(d.items);
      const sets = items.filter((x) => x.target === 'set');
      info.textContent = items.length ? `${fmt.plural(sets.length, 'Foliensatz', 'Foliensätze')} und ${fmt.plural(items.length - sets.length, 'einzelne Folie', 'einzelne Folien')} gesperrt` : '';
      draw(items);
    } catch (e) { info.textContent = `Nicht ladbar: ${e.message}`; }
  }
  function draw(items) {
    if (!items.length) { wrap.replaceChildren(emptyNote('Nichts gesperrt.')); return; }
    const head = [{ label: 'Was' }, { label: 'Art', w: 140 }, { label: 'Projekt', w: 180 }, { label: 'Foliensatz', w: 160, s: true }, { label: 'Gesperrt', w: 96 },
      { label: 'Von', w: 104, s: true }, { label: 'Notiz', w: 200, s: true }, { label: '', cls: 'lz-c', w: 36 }];
    wrap.replaceChildren(table(head, items.map((x) => {
      const href = `#folien?p=${encodeURIComponent(x.project)}${x.set_id ? `&set=${x.set_id}` : ''}`;
      const more = el('button.lz-more', { type: 'button', 'aria-label': `Aktionen für ${x.title}`, title: 'Aktionen' }, '⋯');
      more.addEventListener('click', (e) => { e.stopPropagation(); popMenu(more, [['Im Projekt öffnen', () => { location.hash = href; }], ['Entsperren …', () => unlock(x), true]]); });
      const tr = el('tr', { tabindex: '0' },
        el('td.lz-title', thumb(x.preview), el('span', { title: x.title }, x.title)),
        el('td', x.target === 'set' ? `Foliensatz · ${fmt.plural(x.slides, 'Folie', 'Folien')}` : `Folie · v${x.version}`),
        el('td', x.project_title || x.project), el('td', x.target === 'set' ? '' : (x.set || '')), el('td.lz-nw', when(x.locked_at)), el('td', who(x.locked_by)),
        el('td.lz-noteclip', { title: x.note || '' }, x.note || ''), el('td.lz-c', more));
      tr.addEventListener('click', () => { location.hash = href; });
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') location.hash = href; });
      return tr;
    })));
  }
  async function unlock(x) {
    const what = x.target === 'set' ? `Foliensatz „${x.title}“` : `Folie „${x.title}“`;
    const typed = await typedConfirm({ title: `${what} entsperren?`, slug: x.slug,
      text: 'Danach kann sie wieder verändert, verschoben oder neu gerendert werden. Zum Weiterarbeiten reicht meist eine Kopie.' });
    if (typed === null) return;
    try {
      await api('/api/locks', { action: 'unlock', ...(x.target === 'set' ? { set: x.target_id } : { id: x.target_id }), confirm: typed });
      ctx.toast(`${what} entsperrt.`);
      changed(); load();
    } catch (e) { ctx.toast(`Nicht entsperrt: ${e.message}`, 6000); }
  }
  load();
  return { destroy: () => { alive = false; } };
}
