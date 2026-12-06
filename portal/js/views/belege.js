/**
 * Ansicht „Belege“ (#belege, 0.3): alle Zahlen, Fakten, Zitate, Studien, Praxisbeispiele und Prognosen in einer dichten
 * Tabelle. Links Facetten (Art, Status – unabhängig geprüft vs. durch eine Session –, Branche, Thema, Region, Projekt, Jahr,
 * Verwendung auf Folien, Sichtbarkeit), oben Suche (hybrid: Volltext + semantisch), Spalten und CSV-Export, rechts der
 * Inspector mit Kontext, Fundstelle, Quelle, Prüfungen und Folien. GET /api/evidence (fundus/evidence_api.py).
 * #belege?due=1 zeigt die Reihen (und Datensätze), deren neue Ausgabe fällig ist.
 * Zustand in der Adresse (#belege?q=…&kind=…&sel=quote:12), damit Links und Zurück funktionieren.
 * Tasten: / Suche · J/K oder ↑/↓ Zeile · Enter Inspector · Esc schliessen · C Zitat kopieren.
 */
import { el, emptyNote, badge } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { copyText } from './daten-lib.js';
import { openViewer } from './viewer.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const PAGE = 100;
export const KIND_LABEL = { observation: 'Zahl', fact: 'Fakt', quote: 'Zitat', study: 'Studie', practice: 'Praxis', forecast: 'Prognose' };
const KIND_FACET = { observation: 'Zahl / Beobachtung', fact: 'Fakt', quote: 'Zitat', study: 'Studie', practice: 'Praxisbeispiel', forecast: 'Prognose' };
export const STATUS = {
  verified_independent: ['unabhängig geprüft', 'confirmed', 'Status verifiziert und von einer Person oder Gemini unabhängig bestätigt'],
  verified_session: ['durch Session', 'session', 'Als verifiziert markiert von einer Claude-Session, einem Import oder der Kommandozeile – noch ohne unabhängige Prüfung'],
  unverified: ['ungeprüft', 'un', 'Noch nicht gegen die Quelle geprüft'],
  disputed: ['umstritten', 'open', 'Eine Prüfung hat Zweifel angemeldet'],
  retracted: ['zurückgezogen', 'decide', 'Zurückgezogen (Dublette, falsch, ersetzt)'],
};
const FACET_TITLE = { industry: 'Branche', topic: 'Thema', region: 'Region', project: 'Projekt' };
const COLS = [
  { id: 'kind', label: 'Art', sort: 'kind', fixed: false },
  { id: 'label', label: 'Kennzahl / Aussage', sort: 'label', fixed: true },
  { id: 'value', label: 'Wert', sort: 'value', num: true },
  { id: 'unit', label: 'Einheit' },
  { id: 'period', label: 'Periode', sort: 'period' },
  { id: 'geo', label: 'Region' },
  { id: 'source', label: 'Quelle · Herausgeber', sort: 'source' },
  { id: 'status', label: 'Status', sort: 'status' },
  { id: 'slides', label: 'Folien', sort: 'slides', num: true },
];
const COLS_KEY = 'fundus-belege-cols';
const nf = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 2 });

async function api(path) {
  const r = await fetch(path, { cache: 'no-store' });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}
/** Kleines Menü (gleiche Gestaltung wie das Kontextmenü der Seitenleiste; main.js wird hier nicht importiert, weil es
 *  unter einer anderen Adresse (?v=) geladen ist und sonst ein zweites Mal liefe). */
export function popMenu(anchor, items) {
  document.querySelector('.ctx-menu')?.remove();
  const menu = el('div.ctx-menu', { role: 'menu' }, items.map(([label, fn]) => {
    const b = el('button.ctx-menu__item', { type: 'button', role: 'menuitem' }, label);
    b.addEventListener('click', () => { menu.remove(); off(); fn(); });
    return b;
  }));
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.left))}px`;
  menu.style.top = `${r.bottom + 4}px`;
  menu.querySelector('button')?.focus();
  const close = (e) => { if (e.type === 'keydown' ? e.key === 'Escape' : !menu.contains(e.target)) { menu.remove(); off(); } };
  const off = () => { document.removeEventListener('pointerdown', close, true); document.removeEventListener('keydown', close, true); };
  setTimeout(() => { document.addEventListener('pointerdown', close, true); document.addEventListener('keydown', close, true); });
  return menu;
}
function params() { return new URLSearchParams(location.hash.split('?')[1] ?? ''); }
const multi = (p, k) => (p.get(k) ? p.get(k).split(',').filter(Boolean) : []);

/** Wert mit Einheit für Zelle und Inspector. */
export function valueText(it) {
  if (it.value === null || it.value === undefined) return it.value_text ?? '';
  return nf.format(it.value);
}
const SHORT = { verified_independent: 'unabhängig', verified_session: 'Session', retracted: 'zurückgez.' };
export function statusMark(s, short = false) {
  const [word, tone, title] = STATUS[s] ?? [s, 'un', ''];
  return el('span.bl-st', { class: `bl-st bl-st--${tone}`, title: `${word}: ${title}` }, el('span.bl-st__dot', { 'aria-hidden': 'true' }), el('span', short ? (SHORT[s] ?? word) : word));
}
function srcText(s) {
  if (!s) return '';
  return [s.title, s.publisher].filter(Boolean).join(' · ');
}

export function render(root, ctx) {
  let alive = true;
  const p0 = params();
  const st = {
    q: p0.get('q') ?? '', kind: multi(p0, 'kind'), status: multi(p0, 'status'), industry: multi(p0, 'industry'), topic: multi(p0, 'topic'),
    region: multi(p0, 'region'), project: multi(p0, 'project'), year_from: p0.get('year_from') ?? '', year_to: p0.get('year_to') ?? '',
    used: p0.get('used') ?? '', visibility: p0.get('visibility') ?? '', sort: p0.get('sort') ?? '', dir: p0.get('dir') ?? '',
    page: Number(p0.get('page') || 0), sel: p0.get('sel') ?? '', due: p0.get('due') === '1',
    data: null, cursor: -1, more: new Set(), facetsOpen: false,
  };
  let hidden = new Set();
  try { hidden = new Set(JSON.parse(localStorage.getItem(COLS_KEY) || '[]')); } catch { /* privat */ }

  const head = el('div.bl-head');
  const body = el('div.bl-body');
  const facets = el('aside.bl-facets', { 'aria-label': 'Filter' });
  const tableWrap = el('div.bl-tablewrap');
  const main = el('div.bl-main', tableWrap);
  const insp = el('aside.bl-insp', { 'aria-label': 'Beleg im Detail', hidden: true });
  body.append(facets, main, insp);
  root.append(el('div.bl', head, body));
  root.closest('.main__inner')?.classList.add('main__inner--wide');

  // ------------------------------------------------------------ Adresse
  function query(extra = {}) {
    const n = new URLSearchParams();
    if (st.q) n.set('q', st.q);
    for (const k of ['kind', 'status', 'industry', 'topic', 'region', 'project']) if (st[k].length) n.set(k, st[k].join(','));
    for (const k of ['year_from', 'year_to', 'used', 'visibility', 'sort', 'dir']) if (st[k]) n.set(k, st[k]);
    for (const [k, v] of Object.entries(extra)) if (v !== null && v !== undefined && v !== '') n.set(k, v);
    return n;
  }
  function syncHash() {
    const n = query({ page: st.page || '', sel: st.sel || '', due: st.due ? '1' : '' });
    history.replaceState(null, '', `#belege${n.toString() ? `?${n}` : ''}`);
  }

  // ------------------------------------------------------------ Kopf
  const search = el('input.input.bl-search__input', { type: 'search', value: st.q, placeholder: 'Suchen oder fragen: „Kunden im Autohandel nutzen KI“', 'aria-label': 'Belege durchsuchen' });
  const modeHint = el('span.bl-search__hint', 'semantisch + Volltext');
  const meta = el('span.bl-meta');
  const colsBtn = el('button.btn.btn--small', { type: 'button', 'aria-haspopup': 'menu' }, 'Spalten ▾');
  const csvBtn = el('a.btn.btn--small', { href: '#', download: 'fundus-belege.csv' }, 'Export CSV');
  const filterBtn = el('button.btn.btn--small.bl-filterbtn', { type: 'button', 'aria-expanded': 'false' }, 'Filter');
  const dueLink = el('a.bl-due', { href: '#belege?due=1' });
  const searchBox = el('label.bl-search', el('span.bl-search__icon', { 'aria-hidden': 'true' }, '⌕'), search, modeHint);
  head.append(el('h1', 'Belege'), meta, searchBox,
    el('div.bl-tools', dueLink, filterBtn, colsBtn, csvBtn));
  let timer = null;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { st.q = search.value.trim(); st.page = 0; st.sort = ''; load(); }, 350); });
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); st.q = search.value.trim(); st.page = 0; load(); } });
  colsBtn.addEventListener('click', () => {
    popMenu(colsBtn, COLS.filter((c) => !c.fixed).map((c) => [`${hidden.has(c.id) ? '☐' : '☑'} ${c.label}`, () => {
      if (hidden.has(c.id)) hidden.delete(c.id); else hidden.add(c.id);
      try { localStorage.setItem(COLS_KEY, JSON.stringify([...hidden])); } catch { /* privat */ }
      drawTable();
    }]));
  });
  filterBtn.addEventListener('click', () => { st.facetsOpen = !st.facetsOpen; body.classList.toggle('bl-body--facets', st.facetsOpen); filterBtn.setAttribute('aria-expanded', String(st.facetsOpen)); });
  csvBtn.addEventListener('click', () => { csvBtn.href = `/api/evidence?${query({ format: 'csv' })}`; });

  // ------------------------------------------------------------ Laden
  let loadId = 0;
  async function load() {
    syncHash();
    if (st.due) return loadDue();
    const me = ++loadId;
    tableWrap.classList.add('is-loading');
    try {
      const d = await api(`/api/evidence?${query({ offset: st.page * PAGE, limit: PAGE })}`);
      if (!alive || me !== loadId) return;
      st.data = d;
      st.cursor = Math.max(-1, arr(d.items).findIndex((x) => x.ref === st.sel));
      drawHead(); drawFacets(); drawTable();
      ctx.setStatus('ok', `verbunden · ${fmt.int(d.all)} Belege`);
      if (st.sel) openInspector(st.sel, false);
    } catch (e) {
      if (alive && me === loadId) tableWrap.replaceChildren(el('div.alert.alert--error', `Belege nicht ladbar: ${e.message}`));
    } finally { tableWrap.classList.remove('is-loading'); }
  }

  function drawHead() {
    const d = st.data;
    meta.textContent = d ? `${fmt.int(d.all)} · Zahlen, Fakten, Zitate, Studien, Prognosen` : '';
    modeHint.textContent = !st.q ? 'semantisch + Volltext' : d?.fallback ? 'nur Volltext' : d?.mode === 'lexical' ? 'Volltext' : 'semantisch + Volltext';
    modeHint.title = d?.fallback ? `Semantische Suche nicht verfügbar: ${d.fallback}` : '';
    modeHint.classList.toggle('bl-search__hint--warn', !!d?.fallback);
    dueLink.textContent = st.due ? '‹ Alle Belege' : 'Fällige Ausgaben';
    dueLink.href = st.due ? '#belege' : '#belege?due=1';
    csvBtn.hidden = st.due; colsBtn.hidden = st.due; filterBtn.hidden = st.due; searchBox.hidden = st.due;
  }

  // ------------------------------------------------------------ Facetten
  function drawFacets() {
    const f = st.data?.facets;
    if (!f) { facets.replaceChildren(); return; }
    const sec = (title, ...kids) => el('section.bl-fsec', el('h3.bl-fsec__t', title), ...kids);
    const box = (key, value, label, n, title) => {
      const on = st[key].includes(value);
      const cb = el('input', { type: 'checkbox', checked: on });
      cb.addEventListener('change', () => {
        st[key] = cb.checked ? [...st[key], value] : st[key].filter((v) => v !== value);
        st.page = 0; load();
      });
      return el('label.bl-fopt', { title: title ?? label, class: `bl-fopt${n ? '' : ' is-zero'}` }, cb, el('span.bl-fopt__l', label), el('span.bl-fopt__n', fmt.int(n)));
    };
    const radio = (key, value, label, n) => {
      const cb = el('input', { type: 'checkbox', checked: st[key] === value });
      cb.addEventListener('change', () => { st[key] = cb.checked ? value : ''; st.page = 0; load(); });
      return el('label.bl-fopt', { class: `bl-fopt${n ? '' : ' is-zero'}` }, cb, el('span.bl-fopt__l', label), el('span.bl-fopt__n', fmt.int(n)));
    };
    const tagSec = (facet) => {
      const vals = arr(f[facet]);
      const chosen = st[facet].filter((v) => !vals.some((x) => x.value === v)).map((v) => ({ value: v, label: v, n: 0 }));
      const all = [...vals.filter((x) => st[facet].includes(x.value)), ...chosen, ...vals.filter((x) => !st[facet].includes(x.value))];
      const open = st.more.has(facet);
      const shown = open ? all : all.slice(0, Math.max(6, st[facet].length));
      const more = all.length > shown.length || open ? el('button.bl-fmore', { type: 'button' }, open ? 'weniger' : `alle ${all.length}`) : null;
      more?.addEventListener('click', () => { if (open) st.more.delete(facet); else st.more.add(facet); drawFacets(); });
      return all.length ? sec(FACET_TITLE[facet], ...shown.map((x) => box(facet, x.value, x.label, x.n, `${x.label} (${x.value})`)), more) : null;
    };
    const years = arr(f.year).map((y) => y.value);
    const ysel = (key, label) => {
      const s = el('select.bl-fyear', { 'aria-label': label }, el('option', { value: '' }, label === 'von' ? 'ab' : 'bis'),
        [...years].sort().map((y) => el('option', { value: y, selected: st[key] === y }, y)));
      s.addEventListener('change', () => { st[key] = s.value; st.page = 0; load(); });
      return s;
    };
    const active = ['kind', 'status', 'industry', 'topic', 'region', 'project'].some((k) => st[k].length) || st.year_from || st.year_to || st.used || st.visibility;
    const nAct = ['kind', 'status', 'industry', 'topic', 'region', 'project'].reduce((n, k) => n + st[k].length, 0) + (st.year_from || st.year_to ? 1 : 0) + (st.used ? 1 : 0) + (st.visibility ? 1 : 0);
    filterBtn.textContent = nAct ? `Filter · ${nAct}` : 'Filter';
    const reset = active ? el('button.bl-fmore.bl-freset', { type: 'button' }, 'Filter zurücksetzen') : null;
    reset?.addEventListener('click', () => {
      for (const k of ['kind', 'status', 'industry', 'topic', 'region', 'project']) st[k] = [];
      st.year_from = st.year_to = st.used = st.visibility = ''; st.page = 0; load();
    });
    const vis = arr(f.visibility).find((x) => x.value === 'internal');
    const used = Object.fromEntries(arr(f.used).map((x) => [x.value, x.n]));
    facets.replaceChildren(...[
      reset,
      sec('Art', ...arr(f.kind).map((x) => box('kind', x.value, KIND_FACET[x.value] ?? x.value, x.n))),
      sec('Status', ...arr(f.status).map((x) => box('status', x.value, STATUS[x.value]?.[0] ?? x.value, x.n, STATUS[x.value]?.[2]))),
      sec('Verwendung', radio('used', '1', 'auf Folien verwendet', used['1'] ?? 0), radio('used', '0', 'nicht verwendet', used['0'] ?? 0)),
      years.length ? sec('Jahr', el('div.bl-fyears', ysel('year_from', 'von'), el('span', '–'), ysel('year_to', 'bis'))) : null,
      tagSec('industry'), tagSec('topic'), tagSec('region'), tagSec('project'),
      vis?.n ? sec('Sichtbarkeit', radio('visibility', 'internal', 'nur intern', vis.n), radio('visibility', 'public', 'nur öffentlich', arr(f.visibility).find((x) => x.value === 'public')?.n ?? 0)) : null].filter(Boolean));
  }

  // ------------------------------------------------------------ Tabelle
  function cell(c, it) {
    switch (c.id) {
      case 'kind': return el('td.bl-c-kind', el('span.bl-kind', { class: `bl-kind bl-kind--${it.kind}` }, KIND_LABEL[it.kind] ?? it.kind));
      case 'label': return el('td.bl-c-label', { title: it.label + (it.sub ? ` – ${it.sub}` : '') },
        el('span.bl-label', it.label), it.sub ? el('span.bl-sub', ` · ${it.sub}`) : null,
        it.visibility === 'internal' ? el('span.bl-int', { title: 'Intern – nur im eigenen Projekt sichtbar' }, 'intern') : null);
      case 'value': return el('td.num.bl-c-value', valueText(it));
      case 'unit': return el('td.bl-c-unit', { title: it.unit ?? '' }, it.unit ?? '');
      case 'period': return el('td.bl-c-period', { title: it.period ?? '' }, it.period ?? it.year ?? '');
      case 'geo': return el('td.bl-c-geo', it.geo ?? '');
      case 'source': return el('td.bl-c-source', { title: srcText(it.source) },
        it.source?.title ? el('span.bl-src', it.source.title) : el('span.muted', '–'), it.source?.publisher ? el('span.bl-sub', ` · ${it.source.publisher}`) : null);
      case 'status': return el('td.bl-c-status', statusMark(it.status, true));
      case 'slides': return el('td.num.bl-c-slides', { title: arr(it.slide_refs).map((s) => s.title).join('\n') }, it.slides ? fmt.int(it.slides) : '–');
      default: return el('td');
    }
  }
  function drawTable() {
    const d = st.data;
    if (!d) return;
    const cols = COLS.filter((c) => c.fixed || !hidden.has(c.id));
    const sortBy = d.sort;
    const ths = cols.map((c) => {
      const active = c.sort && c.sort === sortBy;
      const th = el('th', { class: `bl-c-${c.id}${c.num ? ' num' : ''}${c.sort ? ' is-sortable' : ''}`, scope: 'col',
        'aria-sort': active ? (d.dir === 'desc' ? 'descending' : 'ascending') : null }, c.label, active ? el('span.bl-sortmark', d.dir === 'desc' ? ' ↓' : ' ↑') : null);
      if (c.sort) th.addEventListener('click', () => { st.dir = active && d.dir === 'asc' ? 'desc' : active ? 'asc' : ''; st.sort = c.sort; st.page = 0; load(); });
      return th;
    });
    const items = arr(d.items);
    const rows = items.map((it, i) => {
      const tr = el('tr', { class: `bl-row${it.ref === st.sel ? ' is-sel' : ''}${it.status === 'retracted' ? ' is-retracted' : ''}`, data: { i: String(i) }, tabindex: '-1' },
        cols.map((c) => cell(c, it)));
      tr.addEventListener('click', () => { st.cursor = i; select(it.ref); });
      return tr;
    });
    const table = el('table.bl-table', el('thead', el('tr', ths)), el('tbody', rows));
    const from = d.total ? d.offset + 1 : 0;
    const to = d.offset + items.length;
    const prev = el('button.btn.btn--small', { type: 'button', disabled: st.page === 0 }, '‹ Zurück');
    const next = el('button.btn.btn--small', { type: 'button', disabled: to >= d.total }, 'Weiter ›');
    prev.addEventListener('click', () => { st.page -= 1; load(); tableWrap.scrollTop = 0; });
    next.addEventListener('click', () => { st.page += 1; load(); tableWrap.scrollTop = 0; });
    const info = el('span.bl-meta', d.total ? `${fmt.int(from)}–${fmt.int(to)} von ${fmt.int(d.total)}${d.capped ? ' (Suche: beste 200)' : ''}` : 'keine Treffer',
      d.query && d.match === 'any' ? ' · nicht alle Wörter gefunden' : '');
    const foot = el('div.bl-foot', info, el('span.bl-grow'), el('span.bl-keys', 'J/K wählen · Enter Details · C Zitat kopieren'), prev, next);
    tableWrap.replaceChildren(items.length ? table : emptyNote(d.query ? 'Keine Belege zu dieser Suche mit diesen Filtern.' : 'Keine Belege mit diesen Filtern.'));
    main.querySelector('.bl-foot')?.remove();
    main.append(foot);
  }
  function markCursor() {
    tableWrap.querySelectorAll('tr.bl-row').forEach((r) => r.classList.toggle('is-sel', Number(r.dataset.i) === st.cursor));
    tableWrap.querySelector(`tr.bl-row[data-i="${st.cursor}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  function select(ref) {
    st.sel = ref; markCursor(); syncHash(); openInspector(ref, true);
  }

  // ------------------------------------------------------------ Inspector
  let inspId = 0;
  async function openInspector(ref, focus) {
    const [kind, id] = ref.split(':');
    if (!kind || !id) return;
    const me = ++inspId;
    insp.hidden = false; body.classList.add('bl-body--insp');
    insp.replaceChildren(el('p.muted.bl-pad', 'Lade …'));
    let d;
    try { d = await api(`/api/evidence/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`); } catch (e) {
      if (me === inspId) insp.replaceChildren(el('div.bl-pad', el('div.alert.alert--error', e.message), closeBtn()));
      return;
    }
    if (!alive || me !== inspId) return;
    insp.replaceChildren(inspector(d));
    if (focus) insp.querySelector('.bl-insp__close')?.focus({ preventScroll: true });
  }
  function closeBtn() {
    const b = el('button.btn.btn--ghost.btn--small.bl-insp__close', { type: 'button', 'aria-label': 'Details schliessen', title: 'Schliessen (Esc)' }, '✕');
    b.addEventListener('click', closeInspector);
    return b;
  }
  function closeInspector() {
    insp.hidden = true; body.classList.remove('bl-body--insp'); st.sel = ''; syncHash(); markCursor();
  }
  function inspector(d) {
    const label = d.text ?? d.metric ?? d.statement ?? d.finding ?? d.what ?? d.title ?? '';
    const doc = d.document ?? {};
    const pub = doc.publisher?.name ?? '';
    const vt = valueText(d);
    const row = (k, v) => (v === null || v === undefined || v === '' ? null : [el('dt', k), el('dd', v)]);
    const copyBtn = el('button.btn.btn--primary.btn--small', { type: 'button', title: `Kopiert die Aussage mit Quellenangabe:\n${d.copy_text}` }, 'Zitat kopieren');
    copyBtn.addEventListener('click', async () => ctx.toast(await copyText(d.copy_text) ? 'Kopiert – mit Quellenangabe.' : 'Kopieren nicht möglich.'));
    const citeBtn = el('button.btn.btn--small', { type: 'button', title: d.citation }, 'Zitierzeile');
    citeBtn.addEventListener('click', async () => ctx.toast(await copyText(d.citation) ? 'Zitierzeile kopiert.' : 'Kopieren nicht möglich.'));
    const refBtn = el('button.btn.btn--small', { type: 'button', title: `Für mck.page(…, fundus=['${d.ref}'])` }, d.ref);
    refBtn.addEventListener('click', async () => ctx.toast(await copyText(d.ref) ? `${d.ref} kopiert.` : 'Kopieren nicht möglich.'));
    const open = doc.url ? el('a.btn.btn--small', { href: doc.url, target: '_blank', rel: 'noopener noreferrer' }, 'Quelle öffnen ↗') : el('button.btn.btn--small', { type: 'button', disabled: true, title: 'Keine URL hinterlegt' }, 'Quelle öffnen');
    const tags = d.tags ?? {};
    const tagLine = ['industry', 'topic', 'region', 'project'].flatMap((f) => arr(tags[f]).map((v) => el('span.bl-tag', { title: FACET_TITLE[f] }, v)));
    const checks = arr(d.checks);
    const slides = arr(d.slides);
    const slideList = slides.map((s, i) => {
      const b = el('button.bl-slide', { type: 'button', title: `${s.title}\n${s.ref}` },
        s.preview_url ? el('img', { src: s.preview_url, alt: '', loading: 'lazy' }) : el('span.bl-slide__ph'),
        el('span.bl-slide__t', s.title || s.ref), el('span.bl-sub', `${s.project}${s.set_title ? ` · ${s.set_title}` : ''}`));
      b.addEventListener('click', () => openViewer(slides.map((x) => ({ preview: x.preview_url, png: x.preview_url, title: x.title, sub: x.ref,
        href: `#folien?p=${encodeURIComponent(x.project)}` })), i));
      return b;
    });
    const quoteCtx = d.quote_context || d.original || d.context;
    return el('div.bl-insp__in',
      el('div.bl-insp__top', el('span.bl-kind', { class: `bl-kind bl-kind--${d.kind}` }, KIND_LABEL[d.kind] ?? d.kind),
        el('span.bl-meta', d.ref), d.visibility === 'internal' ? badge('intern', 'warning') : null, el('span.bl-grow'), closeBtn()),
      el('h2.bl-insp__title', label),
      vt ? el('div.bl-insp__value', vt, d.unit ? el('span.bl-insp__unit', ` ${d.unit}`) : null) : null,
      quoteCtx ? el('blockquote.bl-quote', `„${quoteCtx}“`) : null,
      el('div.bl-insp__btns', copyBtn, citeBtn, open, refBtn),
      el('dl.bl-dl',
        row('Status', el('span', statusMark(d.status_class), checks.length ? el('span.bl-sub', ` · ${checks.length} ${checks.length === 1 ? 'Prüfung' : 'Prüfungen'}`) : null)),
        row(d.kind === 'forecast' ? 'Zieljahr' : 'Periode', d.period ?? d.target_period ?? d.said_on ?? d.year ?? d.date),
        row('Region', d.geo ?? d.region ?? d.country),
        row('Kategorie', d.category),
        row('Sprecher', d.kind === 'quote' ? [d.speaker, d.role, d.organisation].filter(Boolean).join(', ') : null),
        row('Organisation', d.kind === 'practice' ? d.organisation : null),
        row('Prognose von', d.forecaster),
        row('Design', d.design), row('n', d.n != null ? fmt.int(d.n) : null),
        row('Wirkung', d.effect), row('Ergebnis', d.result), row('Bedeutung', d.implication),
        row('Beschreibung', d.kind === 'fact' ? d.what : null),
        row('Fundstelle', d.locator),
        row('Quelle', doc.title ? el('span', doc.url ? el('a', { href: doc.url, target: '_blank', rel: 'noopener noreferrer' }, doc.title) : doc.title,
          el('span.bl-sub', [pub, doc.published].filter(Boolean).length ? ` · ${[pub, doc.published].filter(Boolean).join(' · ')}` : '')) : el('span.muted', 'ohne Quelle')),
        row('Reihe', d.series_id ? el('span.bl-mono', d.series_id) : null),
        row('Notiz', d.notes),
        row('Tags', tagLine.length ? el('span.bl-tags', tagLine) : null),
        row('Erfasst', d.created_at ? `${fmt.dateTime(d.created_at.replace(' ', 'T') + 'Z')}${arr(d.history).find((h) => h.action === 'insert')?.actor ? ` · ${arr(d.history).find((h) => h.action === 'insert').actor}` : ''}` : null),
        row('Zuletzt', arr(d.history)[0] && arr(d.history)[0].action !== 'insert' ? `${arr(d.history)[0].action} · ${arr(d.history)[0].actor ?? ''} · ${fmt.date(arr(d.history)[0].ts?.replace(' ', 'T'))}` : null)),
      checks.length ? el('section.bl-isec', el('h3', 'Unabhängige Prüfungen'), el('ul.bl-checks', checks.map((c) => el('li',
        el('span', { class: `bl-verdict bl-verdict--${c.verdict}` }, { ok: 'bestätigt', doubt: 'Zweifel', wrong: 'falsch' }[c.verdict] ?? c.verdict),
        ` ${c.reviewer || (c.reviewer_kind === 'ai' ? 'KI' : 'Person')} · ${fmt.date(c.created_at?.replace(' ', 'T'))}`,
        c.note ? el('div.bl-sub', c.note) : null)))) : null,
      el('section.bl-isec', el('h3', `Auf Folien${d.slides_total ? ` (${fmt.int(d.slides_total)})` : ''}`),
        slideList.length ? el('div.bl-slides', slideList) : el('p.muted.small', 'Auf keiner Folie verwendet.')),
      el('p.bl-cite', el('span.bl-sub', 'Zitierzeile: '), d.citation));
  }

  // ------------------------------------------------------------ Fällige Ausgaben (#belege?due=1)
  async function loadDue() {
    drawHead();
    facets.replaceChildren(el('section.bl-fsec', el('h3.bl-fsec__t', 'Fällige Ausgaben'),
      el('p.small.muted', 'Reihen, deren nächste Ausgabe erschienen sein sollte, nie geprüfte und lange nicht geprüfte Reihen. Neue Werte trägt eine Session mit fundus_add (series_id) ein; danach fundus_update_targets(action=„mark_checked“).')));
    insp.hidden = true; body.classList.remove('bl-body--insp');
    tableWrap.replaceChildren(el('p.muted.bl-pad', 'Lade …'));
    main.querySelector('.bl-foot')?.remove();
    let d;
    try { d = await api('/api/evidence?due=1'); } catch (e) { tableWrap.replaceChildren(el('div.alert.alert--error', e.message)); return; }
    if (!alive) return;
    ctx.setStatus('ok', 'verbunden');
    meta.textContent = `${fmt.int(d.total)} Reihen${d.datasets_total ? ` · ${fmt.int(d.datasets_total)} Datensätze` : ''} mit fälliger Ausgabe`;
    const REASON = { overdue: ['überfällig', 'decide'], never_checked: ['nie geprüft', 'un'], stale_check: ['lange nicht geprüft', 'open'] };
    const rows = arr(d.targets).map((t) => el('tr.bl-row',
      el('td.bl-c-label', { title: `${t.name}\n${t.update_hint ?? ''}` }, el('span.bl-label', t.name), el('span.bl-sub', ` · ${t.id}`)),
      el('td.bl-c-source', t.publisher ?? ''), el('td', t.frequency ?? ''), el('td', t.last_period ?? ''), el('td', t.next_expected ?? ''),
      el('td', t.last_checked ? fmt.date(t.last_checked) : '–'),
      el('td', el('span.bl-st', { class: `bl-st bl-st--${REASON[t.reason]?.[1] ?? 'un'}` }, el('span.bl-st__dot'), el('span', REASON[t.reason]?.[0] ?? t.reason)))));
    const DREASON = { overdue: 'überfällig', inputs_updated: 'Eingangsdaten neu', stale_check: 'lange nicht geprüft', never_checked: 'nie geprüft' };
    const ds = arr(d.datasets).map((x) => el('tr.bl-row',
      el('td.bl-c-label', { title: x.update_hint ?? '' }, el('a', { href: `#daten?d=${String(x.ref).split(':')[1]}` }, x.title ?? x.ref), el('span.bl-sub', ` · ${x.ref}`)),
      el('td.bl-c-source', x.publisher ?? ''), el('td', x.frequency ?? ''), el('td', x.version ? `Fassung ${x.version}` : ''),
      el('td', x.next_expected ?? ''), el('td', x.last_checked ? fmt.date(x.last_checked) : '–'),
      el('td', el('span.bl-st.bl-st--open', el('span.bl-st__dot'), el('span', DREASON[x.reason] ?? x.reason)))));
    const thead = el('thead', el('tr', ['Reihe', 'Herausgeber', 'Rhythmus', 'letzte Periode', 'erwartet', 'zuletzt geprüft', 'Grund'].map((h) => el('th', h))));
    tableWrap.replaceChildren(el('table.bl-table.bl-table--due', thead, el('tbody', rows,
      ds.length ? el('tr.bl-grouprow', el('td', { colspan: '7' }, `Datensätze mit fälligem Update (${fmt.int(d.datasets_total)})`)) : null, ds)));
  }

  // ------------------------------------------------------------ Tasten
  const onKey = (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const inField = e.target.closest('input, textarea, select, [contenteditable]');
    if (e.key === 'Escape') {
      if (inField === search && search.value) return;
      if (!insp.hidden && !document.querySelector('dialog[open]')) { e.preventDefault(); closeInspector(); }
      return;
    }
    if (inField || document.querySelector('dialog[open], .ctx-menu')) return;
    const items = arr(st.data?.items);
    if (e.key === '/') { e.preventDefault(); search.focus(); search.select(); return; }
    if (!items.length || st.due) return;
    if (e.key === 'j' || e.key === 'ArrowDown') { e.preventDefault(); st.cursor = Math.min(items.length - 1, st.cursor + 1); markCursor(); if (!insp.hidden) select(items[st.cursor].ref); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { e.preventDefault(); st.cursor = Math.max(0, st.cursor - 1); markCursor(); if (!insp.hidden) select(items[st.cursor].ref); }
    else if (e.key === 'Enter' && st.cursor >= 0) { e.preventDefault(); select(items[st.cursor].ref); }
    else if (e.key === 'c' && !insp.hidden) { insp.querySelector('.bl-insp__btns .btn--primary')?.click(); }
  };
  document.addEventListener('keydown', onKey);
  load();
  return () => { alive = false; clearTimeout(timer); document.removeEventListener('keydown', onKey); root.closest('.main__inner')?.classList.remove('main__inner--wide'); };
}
