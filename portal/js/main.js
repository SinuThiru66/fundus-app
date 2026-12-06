/**
 * Fundus-Portal: eigenständige Weboberfläche des Fundus-Servers (/portal/, gleiche Herkunft wie /api/…).
 * Gestaltung aus dem Systemlandschaft-Dashboard übernommen (tokens.css, app.css, dom.js, fmt.js), aber ohne
 * Abhängigkeit davon. Bereiche: Folien (weitere folgen). Router über #hash, Theme, Toast, Status in der Seitenleiste.
 *
 * Seitenleiste „Projekte“: jedes Projekt (eigener Name oder Kennung) führt zu seinen Folien; aufgeklappt zeigt es seine
 * Foliensätze. Das aktive Projekt ist immer aufgeklappt, weitere merkt sich der Browser (localStorage). Die Reihenfolge
 * (A–Z, Z–A, neueste/älteste zuerst; gilt auch für die Foliensätze in jedem Projekt) speichert Fundus für alle Geräte: POST /api/portal/settings {project_sort}.
 */
import { el, clear, icon, append } from './lib/dom.js';
import { openMenu } from './lib/menu.js';
import { openTeamDialog } from './views/team-ui.js';

export { openMenu };
import { SORTS, sortedBy } from './lib/sort.js';
import * as fmt from './lib/fmt.js';
import * as folien from './views/folien.js';
import * as pruefungen from './views/pruefungen.js';
import * as suche from './views/suche.js';
import * as statistik from './views/statistik.js';
import * as fotos from './views/fotos.js';
import * as datenqualitaet from './views/datenqualitaet.js';
import * as daten from './views/daten.js';
import * as verwaltung from './views/verwaltung.js';
import * as austausch from './views/austausch.js';
import * as forschung from './views/forschung.js';
import * as heute from './views/heute.js';
import * as belege from './views/belege.js';
import * as lebenszyklus from './views/lebenszyklus.js';
import * as selbstreview from './views/selbstreview.js';
import './lib/palette.js';   // Befehlspalette ⌘K (window.fundusPalette)
import { autoStart as whatsNew } from './lib/whatsnew.js';   // „Was ist neu“-Tour nach einem Update (0.3.6)

const VIEWS = [{ id: 'heute', label: 'Heute', view: heute }, { id: 'folien', label: 'Folien', view: folien }, { id: 'pruefungen', label: 'Prüfungen', view: pruefungen },
  { id: 'belege', label: 'Belege', view: belege }, { id: 'lebenszyklus', label: 'Archiv & Papierkorb', view: lebenszyklus },
  { id: 'suche', label: 'Foliensuche', view: suche }, { id: 'statistik', label: 'Fundus-Statistik', view: statistik },
  { id: 'mediathek', label: 'Mediathek', view: fotos }, { id: 'fotos', label: 'Mediathek', view: fotos },   // #fotos: alte Links
  { id: 'datenqualitaet', label: 'Datenqualität', view: datenqualitaet }, { id: 'papierkorb', label: 'Papierkorb', view: lebenszyklus },
  { id: 'archiv', label: 'Archiv', view: lebenszyklus }, { id: 'daten', label: 'Datensätze', view: daten },
  { id: 'forschung', label: 'Forschung', view: forschung },
  { id: 'selbstreview', label: 'Selbst-Review', view: selbstreview },
  { id: 'erhalten', label: 'Erhaltene Foliensätze', view: austausch }, { id: 'gesendet', label: 'Gesendet', view: austausch.gesendet },

  { id: 'verwaltung', label: 'Verwaltung', view: verwaltung }];
let cleanup = null;
let overview = null;   // GET /api/exhibits: Projekte mit Foliensätzen (für die Navigation)
let fbCounts = null;   // GET /api/feedback/counts: offene Punkte und Entscheidungen
let saved = null;      // GET /api/collections: gespeicherte Suchen (eigener Bereich in der Seitenleiste)
let trashN = 0;        // GET /api/trash: Einträge im Papierkorb (Zahl in der Seitenleiste)
let archiveN = 0;      // GET /api/archive: archivierte Folien (Zahl in der Seitenleiste)
let receivedNew = 0;   // GET /api/received: neue, noch nicht angenommene Pakete (Zahl in der Seitenleiste)
let research = null;   // GET /api/research?stats=1 → Zahl der Hypothesen (Seitenleiste)

// ---------------------------------------------------------------- Theme
const THEME_KEY = 'fundus-theme';
function applyTheme(t) {
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  document.querySelectorAll('#theme-toggle button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.theme === t)));
  try { localStorage.setItem(THEME_KEY, t); } catch { /* privat */ }
}
document.getElementById('theme-toggle').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-theme]');
  if (b) applyTheme(b.dataset.theme);
});
try { applyTheme(localStorage.getItem(THEME_KEY) || 'auto'); } catch { applyTheme('auto'); }

// ---------------------------------------------------------------- Seitenleiste: Breite ziehen, ein- und ausblenden
// Breite (180–480 px) und Zustand merkt sich der Browser; schmal (≤ 760 px) liegt die Leiste oben und bleibt fest.
const SIDEBAR_KEY = 'fundus-sidebar';
const SB_MIN = 180, SB_MAX = 480;
const shell = document.getElementById('shell');
const resizer = document.getElementById('sidebar-resizer');
const sbState = (() => { try { return JSON.parse(localStorage.getItem(SIDEBAR_KEY) || '{}'); } catch { return {}; } })();
const saveSb = () => { try { localStorage.setItem(SIDEBAR_KEY, JSON.stringify(sbState)); } catch { /* privat */ } };
function setSidebarWidth(w, save = true) {
  if (w == null) { shell.style.removeProperty('--sidebar-width'); delete sbState.width; }
  else { sbState.width = Math.round(Math.min(SB_MAX, Math.max(SB_MIN, w))); shell.style.setProperty('--sidebar-width', `${sbState.width}px`); }
  resizer.setAttribute('aria-valuenow', String(sbState.width ?? 232));
  if (save) saveSb();
}
function setSidebarHidden(hidden, save = true) {
  sbState.hidden = !!hidden;
  shell.classList.toggle('shell--nosidebar', sbState.hidden);
  document.getElementById('sidebar-show').hidden = !sbState.hidden;
  if (save) saveSb();
}
resizer.setAttribute('aria-valuemin', String(SB_MIN)); resizer.setAttribute('aria-valuemax', String(SB_MAX));
if (sbState.width) setSidebarWidth(sbState.width, false); else setSidebarWidth(null, false);
setSidebarHidden(sbState.hidden, false);
resizer.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  resizer.setPointerCapture(e.pointerId);
  const left = shell.getBoundingClientRect().left;
  shell.classList.add('shell--resizing');
  const move = (ev) => setSidebarWidth(ev.clientX - left, false);
  const up = () => { shell.classList.remove('shell--resizing'); saveSb(); resizer.removeEventListener('pointermove', move); resizer.removeEventListener('pointerup', up); resizer.removeEventListener('pointercancel', up); };
  resizer.addEventListener('pointermove', move);
  resizer.addEventListener('pointerup', up);
  resizer.addEventListener('pointercancel', up);
});
resizer.addEventListener('dblclick', () => setSidebarWidth(null));
resizer.addEventListener('keydown', (e) => {
  const cur = sbState.width ?? 232;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setSidebarWidth(cur + (e.key === 'ArrowRight' ? 16 : -16)); }
  else if (e.key === 'Home') { e.preventDefault(); setSidebarWidth(SB_MIN); }
  else if (e.key === 'End') { e.preventDefault(); setSidebarWidth(SB_MAX); }
});
document.getElementById('sidebar-hide').addEventListener('click', () => { setSidebarHidden(true); document.getElementById('sidebar-show').focus(); });
document.getElementById('sidebar-show').addEventListener('click', () => { setSidebarHidden(false); document.getElementById('sidebar-hide').focus(); });
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === '\\') { e.preventDefault(); setSidebarHidden(!sbState.hidden); }
});

// ---------------------------------------------------------------- Toast
let toastTimer;
export function toast(msg, ms = 3200) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.dataset.show = 'true';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.dataset.show = 'false'; }, ms);
}

/** Statuszeile unten in der Seitenleiste: state ok|warn|crit|unknown + Text. */
export function setStatus(state, text) {
  const box = clear(document.getElementById('sidebar-status'));
  box.append(el('span.status-dot', { class: `status-dot status-dot--${state}`, 'aria-hidden': 'true' }), el('span', text));
}

// ---------------------------------------------------------------- Navigation: Projekte und Foliensätze
const OPEN_KEY = 'fundus-nav-open';
const openSet = (() => { try { return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) || '[]')); } catch { return new Set(); } })();
const saveOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...openSet])); } catch { /* privat */ } };
const arr = (v) => (Array.isArray(v) ? v : []);

function hashSel() {
  const q = new URLSearchParams(location.hash.split('?')[1] ?? '');
  return { p: q.get('p'), set: q.get('set') };
}
const projectHref = (p) => `#folien?p=${encodeURIComponent(p)}`;
const setHref = (p, id) => `#folien?p=${encodeURIComponent(p)}&set=${encodeURIComponent(id)}`;
// Daten eines Projekts: Steckbrief des Datensatzes mit dem Projekt (p) für Seitenleiste und Zurück-Link
const dataHref = (p, d) => `#daten?d=${encodeURIComponent(d.slug ?? d.id)}&p=${encodeURIComponent(p)}`;
const DATA_ICON = { table: 'ic-table', document: 'ic-doc', text: 'ic-para' };
const DATA_KIND = { table: 'Tabelle', document: 'Dokumente', text: 'Text mit Fassungen' };

function sortControl() {
  const cur = overview?.project_sort ?? 'name_asc';
  const sel = el('select.pnav__sort', { 'aria-label': 'Projekte sortieren', title: 'Reihenfolge der Projekte und ihrer Foliensätze (gilt auf allen Geräten)' },
    SORTS.map((o) => el('option', { value: o.value }, o.label)));
  sel.value = cur;
  sel.addEventListener('change', async () => {
    const prev = overview.project_sort;
    overview.project_sort = sel.value; buildNav();
    window.dispatchEvent(new CustomEvent('fundus:project-sort', { detail: sel.value }));   // Foliensatz-Leiste der Folienseite
    document.querySelector('.pnav__sort')?.focus();
    try {
      const r = await fetch('/api/portal/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project_sort: sel.value }) });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
    } catch (e) {
      overview.project_sort = prev; buildNav();
      window.dispatchEvent(new CustomEvent('fundus:project-sort', { detail: prev }));
      toast(`Sortierung nicht gespeichert: ${e.message}`, 5000);
    }
  });
  return sel;
}

// ---------------------------------------------------------------- Seitenleiste (0.3)
// Aufbau nach Häufigkeit: Suche · Arbeit (Heute, Prüfungen, gespeicherte Suchen) · Projekte (eigener Scrollbereich mit
// Filter, Angeheftet, Alle) · Bibliothek (Belege, Datensätze, Forschung, Mediathek) · Fusszeile (Lebenszyklus, Austausch,
// Erscheinungsbild, Verwaltung). Angeheftete Projekte speichert Fundus für alle Geräte: POST /api/portal/settings {project_pins}.
let pnavFilter = '';
async function savePins(pins) {
  const prev = overview.project_pins;
  overview.project_pins = pins; buildNav(); syncNav();
  try {
    const r = await fetch('/api/portal/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project_pins: pins }) });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
  } catch (e) { overview.project_pins = prev; buildNav(); syncNav(); toast(`Nicht gespeichert: ${e.message}`, 5000); }
}
/** Kontextmenü eines Projekts (Rechtsklick oder ⋯): Aktionen der Ebene Projekt an einem Ort. */
function projectMenu(p, anchor) {
  const pins = arr(overview?.project_pins);
  const pinned = pins.includes(p.project);
  const items = [
    ['Öffnen', () => { location.hash = projectHref(p.project); }],
    [pinned ? 'Lösen' : 'Anheften', () => savePins(pinned ? pins.filter((x) => x !== p.project) : [...pins, p.project])],
    ['Umbenennen …', async () => {
      const t = window.prompt(`Anzeigename für „${p.project}“ (leer: Kennung anzeigen)`, p.title || '');
      if (t === null) return;
      try {
        const r = await fetch('/api/names', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: p.project, title: t.trim() }) });
        if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? `HTTP ${r.status}`);
        toast('Umbenannt.'); refreshNav();
      } catch (e) { toast(`Nicht umbenannt: ${e.message}`, 5000); }
    }],
    ['Weitere Projektaktionen …', () => { location.hash = `${projectHref(p.project)}&menu=project`; }],
  ];
  if (!p.team) {
    items.splice(items.length - 1, 0, ['Gemeinsam bearbeiten …', () => {
      openTeamDialog({ project: p.project, title: p.title, team: null, ctx: { toast } }).then(() => { refreshNav(); syncNav(); });
    }]);
  } else {
    items.splice(items.length - 1, 0, ['Mitglieder …', () => {
      openTeamDialog({ project: p.project, title: p.title, team: { role: p.team_role }, ctx: { toast } }).then(() => { refreshNav(); syncNav(); });
    }]);
  }
  openMenu(anchor, items);
}
function projectItem(p) {
  const sets = sortedBy(arr(p.sets), overview?.project_sort);   // Foliensätze in derselben Reihenfolge wie die Projekte
  const data = arr(p.datasets);
  const subId = `pnav-sets-${p.project}`;
  const toggle = el('button.pnav__toggle', { type: 'button', 'aria-expanded': 'false', 'aria-controls': subId,
    'aria-label': `${data.length ? 'Foliensätze und Daten' : 'Foliensätze'} von ${p.title || p.project}` }, el('span.pnav__chev', { 'aria-hidden': 'true' }));
  const link = el('a.nav__link.pnav__link', { href: projectHref(p.project), data: { project: p.project },
    class: `nav__link pnav__link${p.title ? '' : ' pnav__link--untitled'}`, title: p.title ? `${p.title} (${p.project})` : `${p.project} – Titel fehlt (Rechtsklick › Umbenennen)` },
    el('span', p.title || p.project),
    p.team ? el('span.pnav__team', { title: 'Gemeinsames Projekt' }, '👥') : null,
    (p.exhibits || !data.length) ? el('span.nav__count', fmt.int(p.exhibits ?? 0)) : null);
  const more = el('button.pnav__more', { type: 'button', 'aria-label': `Aktionen für ${p.title || p.project}`, title: 'Projektaktionen' }, '⋯');
  more.addEventListener('click', (e) => { e.preventDefault(); projectMenu(p, more); });
  link.addEventListener('contextmenu', (e) => { e.preventDefault(); projectMenu(p, link); });
  const sub = el('ul.pnav__sets', { id: subId, role: 'list' }, sets.map((s) => el('li.pnav__row',
    el('a.nav__link.pnav__set', { href: setHref(p.project, s.id), data: { project: p.project, set: String(s.id) }, title: `${s.title} (${s.slug})` },
      el('span', s.title || s.slug), el('span.nav__count', fmt.int(s.exhibits ?? 0))))),
  data.map((d, i) => el('li', { class: `pnav__row${i === 0 && sets.length ? ' pnav__row--data' : ''}` },
    el('a.nav__link.pnav__set.pnav__data', { href: dataHref(p.project, d), data: { project: p.project, dataset: d.slug },
      title: `${d.title} · ${DATA_KIND[d.icon] ?? 'Daten'}${d.visibility === 'internal' ? ' · intern' : ''}` },
    icon(DATA_ICON[d.icon] ?? 'ic-table'), el('span', d.title || d.slug)))));
  const li = el('li.pnav__item', { data: { project: p.project } }, el('div.pnav__row', toggle, link, more), sub);
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    if (open) openSet.add(p.project); else openSet.delete(p.project);
    saveOpen(); setOpen(li, open);
  });
  return li;
}

function buildNav() {
  const nav = clear(document.getElementById('nav'));
  const dec = fbCounts?.decisions ?? 0;
  const link = (cls, href, label, count, opts = {}) => el(`a.nav__link.${cls}`, { href, title: opts.title },
    opts.icon ? icon(opts.icon) : null, el('span', label),
    count ? el('span.nav__count', { class: `nav__count${opts.badge ? ' badge badge--danger' : ''}`, title: opts.countTitle }, fmt.int(count)) : null);
  // Suche (⌘K öffnet die Befehlspalette, sobald sie geladen ist; sonst die Foliensuche)
  const search = el('a.nav__link.nav__search.nav__link--search', { href: '#suche', id: 'nav-search', title: 'Suchen in Folien, Belegen, Datensätzen (⌘K)' },
    icon('ic-search'), el('span.nav__search-text', 'Suchen …'), el('kbd.nav__kbd', '⌘K'));
  search.addEventListener('click', (e) => { if (window.fundusPalette) { e.preventDefault(); window.fundusPalette(); } });
  nav.append(search);
  // Arbeit
  const work = el('div.nav__block', { role: 'group', 'aria-label': 'Arbeit' },
    link('nav__link--today', '#heute', 'Heute', dec, { icon: 'ic-inbox', badge: true, countTitle: `${dec} Entscheidungen warten`, title: 'Was ich entscheiden muss, was die Agenten gemacht haben' }),
    link('nav__link--reviews', '#pruefungen', 'Prüfungen', fbCounts?.open ?? 0, { icon: 'ic-check', countTitle: 'offene Prüfpunkte', title: 'Entscheidungen, offene Punkte, laufende Prüfungen' }));
  // Favorisierte Foliensätze (★ im Kopf eines Foliensatzes) – ganz oben, auch in der iPhone-App
  const favSets = arr(overview?.set_favorites).map((id) => {
    for (const p of arr(overview?.projects)) { const s = arr(p.sets).find((x) => x.id === id); if (s) return { p, s }; }
    return null;
  }).filter(Boolean);
  favSets.forEach(({ p, s }) => work.append(el('a.nav__link.fsnav__link', { href: setHref(p.project, s.id), data: { project: p.project, set: String(s.id) },
    title: `Favorit: ${s.title || s.slug} · ${p.title || p.project}` }, icon('ic-star', 'nav__icon fsnav__star'), el('span', s.title || s.slug), el('span.nav__count', fmt.int(s.exhibits ?? 0)))));
  arr(saved).forEach((c) => work.append(el('a.nav__link.snav__link', { href: `#suche?c=${c.id}`, data: { cid: String(c.id) }, title: `Gespeicherte Suche: ${c.name}` },
    icon('ic-search'), el('span', c.name), el('span.nav__count', fmt.int(c.slides ?? 0)))));
  nav.append(work);
  // Projekte
  const ps = sortedBy(arr(overview?.projects), overview?.project_sort);
  const filter = el('input.pnav__filter', { type: 'search', placeholder: 'Projekte filtern', 'aria-label': 'Projekte filtern', value: pnavFilter });
  nav.append(el('div.pnav__head', el('span.sidebar__label', { id: 'pnav-label' }, 'Projekte'), ps.length > 1 ? sortControl() : null));
  if (ps.length > 8) nav.append(filter);
  const scroll = el('div.pnav-scroll');
  const draw = () => {
    const q = pnavFilter.trim().toLowerCase();
    const pins = arr(overview?.project_pins);
    const match = (p) => !q || `${p.title ?? ''} ${p.project}`.toLowerCase().includes(q);
    const pinned = pins.map((id) => ps.find((p) => p.project === id)).filter(Boolean).filter(match);
    const rest = ps.filter((p) => !pins.includes(p.project) && match(p));
    const out = [];
    if (pinned.length) out.push(el('div.pnav__sub', 'Angeheftet'), el('ul.pnav', { role: 'list', 'aria-label': 'Angeheftete Projekte' }, pinned.map(projectItem)));
    if (rest.length) out.push(pinned.length ? el('div.pnav__sub', 'Alle') : null, el('ul.pnav', { role: 'list', 'aria-labelledby': 'pnav-label' }, rest.map(projectItem)));
    if (!ps.length) out.push(el('p.small.muted.pnav__empty', overview ? 'Noch keine Projekte.' : 'Lade Projekte …'));
    else if (!pinned.length && !rest.length) out.push(el('p.small.muted.pnav__empty', 'Kein Projekt passt.'));
    scroll.replaceChildren(...out.filter(Boolean));
    syncNav();
  };
  filter.addEventListener('input', () => { pnavFilter = filter.value; draw(); });
  nav.append(scroll);
  draw();
  // Bibliothek
  const researchN = (research?.stats ?? research)?.hypotheses ?? null;
  const mods = overview?.modules ?? {};
  nav.append(el('div.nav__block.nav__block--lib', { role: 'group', 'aria-label': 'Bibliothek' },
    el('span.sidebar__label', 'Bibliothek'),
    link('nav__link--evidence', '#belege', 'Belege', overview?.evidence_count ?? 0, { icon: 'ic-doc', title: 'Zahlen, Fakten, Zitate, Studien und Prognosen mit Quelle' }),
    link('nav__link--data', '#daten', 'Datensätze', 0, { icon: 'ic-table', title: 'Datensätze für Analysen – gespeichert, beschrieben, abfragbar' }),
    researchN !== null && mods.research !== false ? link('nav__link--research', '#forschung', 'Forschung', researchN, { icon: 'ic-flask', title: 'Hypothesen und Findings' }) : null,
    mods.media !== false ? link('nav__link--photos', '#mediathek', 'Mediathek', 0, { icon: 'ic-photo', title: 'Fotos und Videos der Feldforschung' }) : null));
  // Fusszeile: Lebenszyklus, Austausch
  const foot = clear(document.getElementById('sidebar-links'));
  append(foot, [
    el('a.foot__link.nav__link--lifecycle', { href: '#lebenszyklus', title: 'Archiviert, gesperrt, Papierkorb' }, 'Archiv & Papierkorb', trashN ? el('span.foot__count', fmt.int(trashN)) : null),
    (receivedNew || mods.cloud) ? el('a.foot__link.nav__link--received', { href: '#erhalten', title: 'Fundus Cloud: erhaltene und gesendete Foliensätze' }, 'Austausch',
      receivedNew ? el('span.foot__count.foot__count--new', fmt.int(receivedNew)) : null) : null]);
  syncNav();
}
function setOpen(li, open) {
  li.dataset.open = String(open);
  li.querySelector('.pnav__toggle').setAttribute('aria-expanded', String(open));
}
/** Markiert Projekt und Foliensatz der aktuellen Auswahl (auch nach replaceState aus der Ansicht). */
export function syncNav() {
  const { p, set } = hashSel();
  const inReviews = location.hash.startsWith('#pruefungen');
  const inSearch = location.hash.startsWith('#suche');
  const cid = inSearch ? new URLSearchParams(location.hash.split('?')[1] ?? '').get('c') : null;
  document.querySelector('.nav__link--reviews')?.classList.toggle('active', inReviews);
  document.querySelector('.nav__link--search')?.classList.toggle('active', inSearch && !cid);
  document.querySelectorAll('.snav__link').forEach((a) => a.classList.toggle('active', a.dataset.cid === cid));
  const inStats = location.hash.startsWith('#statistik') || location.hash.startsWith('#datenqualitaet');
  document.querySelector('.nav__link--stats')?.classList.toggle('active', inStats);
  const inPhotos = location.hash.startsWith('#mediathek') || location.hash.startsWith('#fotos');
  const inTrash = location.hash.startsWith('#papierkorb');
  const inArchive = location.hash.startsWith('#archiv');
  const inData = location.hash.startsWith('#daten');
  const inAdmin = location.hash.startsWith('#verwaltung');
  const inReceived = location.hash.startsWith('#erhalten');
  const inSent = location.hash.startsWith('#gesendet');
  const inResearch = location.hash.startsWith('#forschung');
  const inToday = !location.hash || location.hash.startsWith('#heute');
  const inEvidence = location.hash.startsWith('#belege');
  const inLife = location.hash.startsWith('#lebenszyklus') || inTrash || inArchive;
  document.querySelector('.nav__link--today')?.classList.toggle('active', inToday);
  document.querySelector('.nav__link--evidence')?.classList.toggle('active', inEvidence);
  document.querySelector('.nav__link--lifecycle')?.classList.toggle('active', inLife);
  document.querySelector('.nav__link--research')?.classList.toggle('active', inResearch);
  document.querySelector('.nav__link--received')?.classList.toggle('active', inReceived);
  document.querySelector('.nav__link--sent')?.classList.toggle('active', inSent);
  document.querySelector('.nav__link--data')?.classList.toggle('active', inData);
  document.getElementById('nav-admin')?.classList.toggle('active', inAdmin);
  document.getElementById('nav-admin')?.setAttribute('aria-current', inAdmin ? 'page' : 'false');
  document.querySelector('.nav__link--archive')?.classList.toggle('active', inArchive);
  document.querySelector('.nav__link--trash')?.classList.toggle('active', inTrash);
  document.querySelector('.nav__link--photos')?.classList.toggle('active', inPhotos);
  // Steckbrief eines Datensatzes aus einem Projekt (#daten?d=<slug>&p=<projekt>): Projekt aufgeklappt, Datensatz markiert
  const dq = inData ? new URLSearchParams(location.hash.split('?')[1] ?? '') : null;
  const dataP = dq?.get('p') && dq?.get('d') ? dq.get('p') : null;
  if (dataP && document.querySelector(`.pnav__item[data-project="${CSS.escape(dataP)}"]`)) {
    document.querySelector('.nav__link--data')?.classList.remove('active');
    const d = dq.get('d');
    document.querySelectorAll('.pnav__item').forEach((li) => setOpen(li, li.dataset.project === dataP || openSet.has(li.dataset.project)));
    document.querySelectorAll('.pnav__link, .pnav__set').forEach((a) => {
      const on = a.classList.contains('pnav__data') && a.dataset.project === dataP && a.dataset.dataset === d;
      a.classList.toggle('active', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      if (a.classList.contains('pnav__link')) a.classList.toggle('pnav__link--within', a.dataset.project === dataP);
    });
    return;
  }
  if (inReviews || inSearch || inStats || inPhotos || inTrash || inArchive || inData || inAdmin || inReceived || inSent || inResearch || inToday || inEvidence || inLife) {
    document.querySelectorAll('.pnav__link, .pnav__set').forEach((a) => { a.classList.remove('active', 'pnav__link--within'); a.removeAttribute('aria-current'); });
    document.querySelectorAll('.pnav__item').forEach((li) => setOpen(li, openSet.has(li.dataset.project)));
    return;
  }
  const active = p ?? document.querySelector('.pnav__item')?.dataset.project ?? null;
  document.querySelectorAll('.pnav__item').forEach((li) => setOpen(li, li.dataset.project === active || openSet.has(li.dataset.project)));
  document.querySelectorAll('.fsnav__link').forEach((a) => a.classList.toggle('active', a.dataset.project === active && a.dataset.set === set));
  document.querySelectorAll('.pnav__link, .pnav__set').forEach((a) => {
    const on = a.dataset.project === active && (a.classList.contains('pnav__set') ? a.dataset.set === set : !set);
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    if (a.classList.contains('pnav__link')) a.classList.toggle('pnav__link--within', a.dataset.project === active && !!set);
  });
  // schmal: Projekte als waagrechte Leiste – das aktive in Sicht rollen
  if (matchMedia('(max-width: 760px)').matches) {
    const a = document.querySelector(`.pnav__link[data-project="${CSS.escape(active ?? '')}"]`);
    const bar = a?.closest('.pnav');
    if (a && bar) bar.scrollLeft = Math.max(0, a.offsetLeft - bar.offsetLeft - 16);
  }
}
/** Projekte (Namen, Foliensätze, Zahlen) neu laden, z. B. nach einer Umbenennung. */
export async function refreshNav() {
  try {
    const [r, c, s, t, a, rc, rr] = await Promise.all([fetch('/api/exhibits', { cache: 'no-store' }), fetch('/api/feedback/counts', { cache: 'no-store' }).catch(() => null),
      fetch('/api/collections', { cache: 'no-store' }).catch(() => null), fetch('/api/trash', { cache: 'no-store' }).catch(() => null),
      fetch('/api/archive?limit=1', { cache: 'no-store' }).catch(() => null), fetch('/api/received', { cache: 'no-store' }).catch(() => null),
      fetch('/api/research?stats=1', { cache: 'no-store' }).catch(() => null)]);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    overview = await r.json();
    fbCounts = c?.ok ? await c.json() : fbCounts;
    saved = s?.ok ? (await s.json()).saved_searches : saved;
    trashN = t?.ok ? ((await t.json()).entries ?? 0) : trashN;
    archiveN = a?.ok ? ((await a.json()).total ?? 0) : archiveN;
    receivedNew = rc?.ok ? ((await rc.json()).new ?? 0) : receivedNew;
    research = rr?.ok ? await rr.json().catch(() => research) : (rr && rr.status === 404 ? null : research);
    const ps = arr(overview?.projects);
    if (document.querySelector('#sidebar-status')?.textContent.includes('Verbinde')) setStatus('ok', `verbunden · ${fmt.int(ps.reduce((n, p) => n + (p.exhibits ?? 0), 0))} Folien in ${fmt.int(ps.length)} Projekten`);
  } catch { if (!overview) setStatus('crit', 'Fundus-Server antwortet nicht'); }
  buildNav();
}

// ---------------------------------------------------------------- Router
function currentView() {
  const h = (location.hash || '#heute').slice(1).split('?')[0];
  return VIEWS.find((v) => v.id === h) ?? VIEWS[0];
}
function render() {
  const v = currentView();
  if (typeof cleanup === 'function') cleanup();
  const root = clear(document.getElementById('view'));
  cleanup = v.view.render(root, { toast, setStatus, syncNav, refreshNav });
  document.title = `${v.label} · Fundus-Portal`;
  syncNav();
  // eine Portal-Ansicht zählen (Nutzungsmessung; das Polling der Seitenleiste zählt nicht)
  fetch('/api/usage', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ view: v.id }) }).catch(() => {});
}

/** Gesundheit der Suche (GET /api/health): fällt die semantische Suche aus, sagt es die Statuszeile. Liefert die
 * Fundus-Version des Servers (für „Was ist neu“) oder null. */
async function checkHealth() {
  try {
    const r = await fetch('/api/health', { cache: 'no-store' });
    if (!r.ok) return null;
    const h = await r.json();
    const sst = h.search?.state;
    if (sst === 'degraded' || sst === 'down') {
      setStatus(sst === 'down' ? 'crit' : 'warn', h.search.last_fallback?.label || h.search.label || 'Semantische Suche gestört – nur Volltext');
      document.getElementById('sidebar-status').title = `${h.search.fallbacks ?? 0} von ${h.search.searches ?? 0} Suchen der letzten ${h.search.hours ?? 24} Std. ohne Embeddings`;
    }
    return h.version ?? null;
  } catch { return null; /* Server kurz weg */ }
}
window.addEventListener('hashchange', render);

// ---------------------------------------------------------------- Telefon: Seitenleiste als Schublade (☰)
const navOpenBtn = document.getElementById('nav-open');
const scrim = document.getElementById('nav-scrim');
function setDrawer(open) {
  shell.classList.toggle('nav-open', open);
  scrim.hidden = !open;
  navOpenBtn?.setAttribute('aria-expanded', String(open));
}
navOpenBtn?.addEventListener('click', () => setDrawer(!shell.classList.contains('nav-open')));
scrim?.addEventListener('click', () => setDrawer(false));
window.addEventListener('hashchange', () => setDrawer(false));
document.getElementById('sidebar').addEventListener('click', (e) => { if (e.target.closest('a[href^="#"]') && matchMedia('(max-width: 760px)').matches) setDrawer(false); });

// ---------------------------------------------------------------- Selbst aktualisieren
// Jede Minute (und beim Zurückkehren in den Tab): neue Portal-Version (index.html nennt neue ?v=) → neu laden; neue Daten
// (Projekte, Folienzahlen, Prüfungen, Papierkorb, Archiv – was die Seitenleiste lädt) → Ansicht neu zeichnen. Beides nur,
// wenn gerade niemand arbeitet (kein Dialog offen, kein Eingabefeld aktiv, 30 s keine Eingabe); sonst ein Hinweis unten.
const verOf = (u) => (u ?? '').match(/[?&]v=(\d+)/)?.[1] ?? null;
const LOADED = { js: verOf(document.querySelector('script[src*="main.js"]')?.getAttribute('src')),
  css: verOf(document.querySelector('link[href*="portal.css"]')?.getAttribute('href')) };
let lastInput = Date.now();
for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input']) addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true });
const idle = () => Date.now() - lastInput > 30000 && !document.hidden && !document.querySelector('dialog[open]')
  && !document.activeElement?.closest?.('input, textarea, select, [contenteditable]') && !document.querySelector('.wn-pop');
const dataSig = () => JSON.stringify([arr(overview?.projects).map((p) => [p.project, p.exhibits, p.versions, p.updated_at, p.archived,
  arr(p.sets).map((x) => [x.id, x.exhibits, x.updated_at]), arr(p.datasets).map((x) => [x.id, x.title, x.icon])]), fbCounts?.open, fbCounts?.decisions, arr(saved).map((c) => [c.id, c.slides]), trashN, archiveN, receivedNew,
  (research?.stats ?? research)?.hypotheses ?? null]);
let pending = null;   // 'code' | 'data'
const banner = el('div.upd-banner', { role: 'status', hidden: true });
document.body.append(banner);
function redraw() {
  const y = window.scrollY;
  render();
  for (const t of [300, 1200]) setTimeout(() => { if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y); }, t);
}
function apply() {
  const what = pending; pending = null; banner.hidden = true;
  if (what === 'code') location.reload(); else if (what === 'data') redraw();
}
function offer(what) {
  if (pending === 'code') return;
  // im Selbst-Review nicht neu zeichnen: eigene Notizen ändern die Zahlen, die Ansicht hält sich selbst aktuell
  if (what === 'data' && currentView().id === 'selbstreview') return;
  pending = what;
  if (idle()) { apply(); return; }
  const go = el('button.btn.btn--primary.btn--small', { type: 'button' }, what === 'code' ? 'Neu laden' : 'Aktualisieren');
  const later = el('button.btn.btn--ghost.btn--small', { type: 'button', 'aria-label': 'Später' }, '✕');
  go.addEventListener('click', apply);
  later.addEventListener('click', () => { banner.hidden = true; });
  banner.replaceChildren(el('span', what === 'code' ? 'Es gibt eine neue Version des Portals.' : 'In Fundus hat sich etwas geändert.'), go, later);
  // ein offener Dialog (Grossansicht) liegt in der obersten Ebene: der Hinweis muss dort hinein, sonst ist er nicht klickbar
  const open = document.querySelectorAll('dialog[open]');
  (open[open.length - 1] ?? document.body).append(banner);
  banner.hidden = false;
}
async function checkUpdates() {
  if (document.hidden) return;
  if (pending && idle()) { apply(); return; }
  if (pending && !banner.isConnected) offer(pending);    // der Dialog mit dem Hinweis wurde geschlossen
  try {
    const html = await fetch('index.html', { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''));
    const js = html.match(/main\.js\?v=(\d+)/)?.[1], css = html.match(/portal\.css\?v=(\d+)/)?.[1];
    if ((js && LOADED.js && js !== LOADED.js) || (css && LOADED.css && css !== LOADED.css)) { offer('code'); return; }
  } catch { /* Server kurz weg: nächstes Mal */ }
  const before = dataSig();
  await refreshNav();
  if (dataSig() !== before) offer('data');
}
setInterval(checkUpdates, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkUpdates(); });

buildNav();
refreshNav().then(checkHealth).then((v) => whatsNew(v)).catch(() => {});
render();
setInterval(checkHealth, 5 * 60000);
