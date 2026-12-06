/**
 * Bereich „Folien“ des Fundus-Portals: Folien und Grafiken je Projekt und Foliensatz.
 * Daten: GET /api/exhibits (Projekte, Foliensätze), GET /api/exhibits?project=p[&set=id] (Folien, Decks),
 * GET /api/exhibits/<id> (Versionen); Sichtbarkeit: POST /api/exhibits/sharing {project|set|id, sharing}.
 *
 * Sichtbarkeit für andere Projekte, drei Ebenen: Folie > Foliensatz > Projekt > Grundregel des Archivs.
 * „für alle Projekte“ = andere Projekte und Sitzungen finden die Folie in der Fundus-Suche und dürfen sie übernehmen;
 * „nur im Projekt“ = nur das eigene Projekt sieht sie. Ohne eigene Einstellung erbt jede Ebene die nächsthöhere.
 *
 * Reihenfolge: gibt es geordnete Decks (fundus/decks.py: von der Session mitgegeben oder aus dem Deck-PDF gelesen),
 * zeigt die Ansicht das neueste davon in seiner Folge; sonst alle Folien, neueste zuerst. Auswahl: „seq:<id>“ (geordnetes
 * Deck), „deck:<ordner>“ (Deck-Ordner mit nummerierten Kopien), „all“ (neueste zuerst), leer = Standard.
 * Auswahl (Projekt, Foliensatz, Reihenfolge) steht im Hash (#folien?p=…&set=…&deck=…); Projekt und Foliensatz wählt man in der
 * Seitenleiste (schmal: Foliensatz zusätzlich hier). Eigene Namen für Projekt und Foliensatz: POST /api/names – die
 * Kennungen (Projekt-Slug, Foliensatz-Id/Slug) bleiben. Bilder der Grossansicht laden mit src=gallery: Blättern im Portal
 * zählt in Fundus nicht als Wiederverwendung.
 *
 * Prüfungen: Folien lassen sich mit dem Kästchen an der Kachel markieren (Umschalt-Klick: Bereich; der Browser merkt sich die
 * Auswahl je Projekt). „Mit Gemini prüfen“ und „Personen einladen“ geben die Auswahl, das Deck oder den Foliensatz frei
 * (review-ui.js). Kacheln zeigen offene Feedback-Punkte (GET /api/feedback/counts), die Grossansicht Feedback, Quellen,
 * Datenpunkte mit Prüfstufe und das Änderungsprotokoll (GET /api/slide-review/<id>).
 *
 * Sperre (fundus/locks.py; früher „Archiv-Sperre“ genannt): ein Foliensatz (Einstellungen) oder eine Folie (Grossansicht) lässt sich sperren –
 * dann keine neue Version, kein Verschieben, keine Änderung an Ordnern, Name und Deck-Reihenfolge. Entsperren nur hier
 * mit Bestätigung (Kennung eintippen): POST /api/locks {action: lock|unlock, set|id, confirm}. Kopien sind frei.
 *
 * Verschieben und Löschen (move-ui.js, fundus/trash.py): markierte Folien und die Folie der Grossansicht in einen anderen
 * Foliensatz (auch eines anderen Projekts) oder in den Papierkorb; Foliensatz und Projekt in den Einstellungen.
 *
 * Archiv (fundus/archive.py, Ansicht #archiv): archivierte Folien fehlen in dieser Ansicht, bleiben aber über Suche,
 * Foliensuche und Decks auffindbar. Archivieren: markierte Folien, Grossansicht, Foliensatz/Projekt in den Einstellungen.
 */
import { el, pageHead, card, emptyNote, dl, segmented, badge, mark, icon, fullscreenToggle, dialogKeys, confirmDialog } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { sortedBy } from '../lib/sort.js';
import { openReviewDialog, showCreated, slidePanel, stageChip, stageWhy, progressRow, REVIEW_STATUS } from './review-ui.js';
import { anchor, shapeNode, newSvg, isShape } from './shapes.js';
import { STAGE_KEYS, STAGE_NAME, stageKey, symbol, tileSymbols } from './stage-icons.js';
import { moveDialog, trashAsk, moveRun } from './move-ui.js';
import { favButton } from './fav.js';
import { openShareDialog } from './cloud-ui.js';
import { openMenu } from '../lib/menu.js';
import { vorname, lockInfo, lockLine, lockBadgeText, teamApi } from './team-ui.js';
import { openSelfReviews, matchScope, describe, continueHref, startSelfReview, closeSelfReview } from './selbstreview-start.js';

const KIND = { chart: 'Chart', slide: 'Folie', section: 'Abschnitt', poster: 'Poster' };
const KIND_FILTER = [{ value: 'all', label: 'Alle' }, { value: 'chart', label: 'Charts' }, { value: 'slide', label: 'Folien' }, { value: 'section', label: 'Abschnitte' }, { value: 'poster', label: 'Poster' }];
const DENSITY = { OK: ['ok', 'Dichte OK'], CHECK: ['warn', 'Dichte prüfen'], SPLIT: ['crit', 'aufteilen'] };
const POLICY = { share_everything: 'alles für alle Projekte', internal_default: 'nur im Projekt, ausser freigegeben', auto_sources: 'nach Quellen' };
const STATUS = { draft: 'Entwurf', final: 'final', presented: 'präsentiert' };
const PALETTE = { hsg: 'HSG-Grün', blue: 'Blau', zhaw: 'Blau mit ZHAW-Logo' };
const VIS = { public: 'für alle Projekte sichtbar', internal: 'nur im Projekt sichtbar' };
const DATA_ICON = { table: 'ic-table', document: 'ic-doc', text: 'ic-para' };
const DATA_KIND = { table: 'Tabelle', document: 'Dokumente', text: 'Text mit Fassungen' };
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const arr = (v) => (Array.isArray(v) ? v : []);
/** replaceChildren() schreibt null als Text – Lücken vorher entfernen. */
const kids = (...a) => a.filter((x) => x !== null && x !== undefined && x !== false);
const withSrc = (u) => (u ? `${u}${u.includes('?') ? '&' : '?'}src=gallery` : null);

async function api(path, body, base = '/api/exhibits') {
  const opt = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' };
  const r = await fetch(`${base}${path}`, opt);
  let data = null; try { data = await r.json(); } catch { /* kein JSON */ }
  if (!r.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${r.status}`), { status: r.status });
  return data;
}
function hashParams() { return new URLSearchParams((location.hash.split('?')[1]) ?? ''); }
function setHash(p) {
  const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== null && v !== undefined && v !== ''));
  history.replaceState(null, '', `#folien${q.toString() ? `?${q}` : ''}`);
}
const nameOf = (p) => p?.title || p?.project || '';
const setName = (s) => s?.title || s?.slug || '';
const lockWhen = (l) => (l?.locked_at ? fmt.dateTime(l.locked_at.replace(' ', 'T')) : '');
/** Sperren mit einem Klick; Entsperren fragt nach der Kennung (bewusste Entscheidung, nicht aus Versehen). */
async function toggleLock(ctx, { set, id, slug, locked, what }) {
  let body = { action: locked ? 'unlock' : 'lock', ...(set ? { set } : { id }) };
  if (locked) {
    const typed = window.prompt(`${what} entsperren? Danach kann sie wieder verändert, verschoben oder neu gerendert werden.\nZum Bestätigen die Kennung „${slug}“ eintippen:`);
    if (typed === null) return false;
    if (typed.trim() !== slug) { ctx.toast('Kennung stimmt nicht – nichts geändert.', 4000); return false; }
    body = { ...body, confirm: typed.trim() };
  }
  try {
    await api('', body, '/api/locks');
    ctx.toast(`${what} ${locked ? 'entsperrt' : 'gesperrt'}.`);
    return true;
  } catch (e) { ctx.toast(`Nicht geändert: ${e.message}`, 5000); return false; }
}

/** Text in die Zwischenablage. Das Portal läuft über http im Tailnet (kein sicherer Kontext): dann fehlt
 *  navigator.clipboard, und der klassische Weg über ein unsichtbares Textfeld (execCommand) übernimmt. */
async function copyText(text) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; } } catch { /* Rückfall */ }
  // iPad/Safari: nicht readonly (sonst keine Auswahl), 16 px (sonst zoomt Safari), fokussiert vor der Auswahl
  const ta = el('textarea', { style: { position: 'fixed', top: '0', left: '0', width: '1px', height: '1px', opacity: '0', fontSize: '16px' } });
  ta.value = text;
  (document.querySelector('dialog[open]') ?? document.body).append(ta);   // im offenen Dialog, sonst blockiert ihn showModal
  ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  return ok;
}
/** Kennung mit Kopier-Symbol: kopiert die eindeutige Referenz projekt/foliensatz/folie (für Sessions und fundus_exhibit). */
function refWithCopy(ctx, shown, ref) {
  const b = el('button.fg-copy', { type: 'button', title: `Kennung kopieren: ${ref}`, 'aria-label': `Kennung ${ref} kopieren` }, icon('ic-copy', 'fg-copy__ic'));
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ok = await copyText(ref);
    ctx.toast(ok ? `Kennung kopiert: ${ref}` : `Nicht kopiert – Kennung: ${ref}`, ok ? 2500 : 6000);
    if (ok) { b.classList.add('is-done'); setTimeout(() => b.classList.remove('is-done'), 1200); }
  });
  return el('span.fg-ref', el('span', shown), b);
}

/** Feld für einen eigenen Namen; speichert mit Enter oder „Speichern“. onSave(text) wirft bei Fehlern. */
function nameField(value, placeholder, onSave, label) {
  const input = el('input.input.fg-name__input', { type: 'text', value: value ?? '', placeholder, maxlength: 120, 'aria-label': label });
  const btn = el('button.btn.fg-name__save', { type: 'button', disabled: true }, 'Speichern');
  let saved = value ?? '';
  const dirty = () => input.value.trim().replace(/\s+/g, ' ') !== saved;
  input.addEventListener('input', () => { btn.disabled = !dirty(); });
  const save = async () => {
    if (!dirty()) return;
    btn.disabled = true;
    try { await onSave(input.value.trim().replace(/\s+/g, ' ')); saved = input.value.trim().replace(/\s+/g, ' '); }
    catch { btn.disabled = !dirty(); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Escape') { input.value = saved; btn.disabled = true; } });
  btn.addEventListener('click', save);
  return el('div.fg-name', input, btn);
}

/** Auswahl für eine Sichtbarkeits-Ebene; inheritLabel nennt, was ohne eigene Einstellung gilt. */
function sharingControl(value, inheritLabel, onChange, label) {
  const opts = [{ value: 'inherit', label: inheritLabel }, { value: 'shared', label: 'für alle Projekte' }, { value: 'project', label: 'nur im Projekt' }];
  let cur = value ?? 'inherit';
  const seg = segmented(opts, cur, async (v) => {
    if (v === cur) return;
    try { await onChange(v); cur = v; } catch { seg.set(cur); }   // Fehler meldet onChange selbst (Toast)
  }, label);
  return seg;
}

// Gemini ein/aus (Verwaltung → Gemini): aus → kein Knopf „Mit Gemini prüfen“. Je Ansicht einmal frisch geholt.
let geminiOn = null;

export function render(root, ctx) {
  fetch('/api/reviews/models', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((d) => {
    const on = d ? d.enabled !== false : null;
    if (on !== geminiOn) { geminiOn = on; if (root.isConnected && typeof drawTools === 'function') try { drawTools(); } catch { /* noch nicht bereit */ } }
  }).catch(() => {});
  let alive = true;
  // 0.3: Kopf mit Pfad (Projekt › Foliensatz ▾ › Deck), eine Werkzeugzeile, Raster oder Tabelle, Auswahlleiste unten,
  // Inspector rechts statt Vollbild-Dialog. Aktionen je Ebene: Projekt (Seitenleiste ⋯), Foliensatz/Deck (⋯ im Kopf),
  // Auswahl (Leiste unten), Folie (Inspector ⋯).
  const head = el('header.fh');
  const tools = el('div.fg-tools');
  // Name und Sichtbarkeit (Projekt oder Foliensatz) – über das Menü ⋯ der jeweiligen Ebene
  const share = el('div.fg-share');
  const settingsDlg = el('dialog.dialog.fg-settings', { 'aria-label': 'Name und Sichtbarkeit' });
  const settingsClose = el('button.btn', { type: 'button' }, 'Schliessen');
  settingsDlg.append(el('div.dialog__body', share, el('div.row.dialog__actions', settingsClose)));
  settingsClose.addEventListener('click', () => settingsDlg.close());
  settingsDlg.addEventListener('click', (e) => { if (e.target === settingsDlg) settingsDlg.close(); });
  document.body.append(settingsDlg);
  const openSettings = (mode) => { drawShare(mode); if (typeof settingsDlg.showModal === 'function') settingsDlg.showModal(); else settingsDlg.setAttribute('open', ''); };
  const running = el('div.fg-running');
  const body = el('div.fg-body', { 'aria-live': 'polite' });
  const insp = el('aside.fg-insp', { 'aria-label': 'Folie', hidden: true });
  const selbar = el('div.fg-selbar', { role: 'toolbar', 'aria-label': 'Markierte Folien', hidden: true });
  root.append(head, tools, running, el('div.fg-work', body, insp), selbar);

  const hp = hashParams();
  const st = { project: hp.get('p'), set: hp.get('set'), deck: hp.get('deck') || '', kind: 'all', q: '', data: null, overview: null,
    sel: new Set(), counts: {}, status: {}, trust: 'all', last: null, wantSettings: hp.get('settings') === '1' || hp.get('menu') === 'project', fav: hp.get('fav') === '1',
    view: (() => { try { return localStorage.getItem('fundus-fg-view') || 'grid'; } catch { return 'grid'; } })(), focus: null, inspId: null, wantSlide: hp.get('e'), locksOnly: false };
  const selKey = () => `fundus-sel:${st.project}`;
  const loadSel = () => { try { st.sel = new Set(JSON.parse(localStorage.getItem(selKey()) || '[]')); } catch { st.sel = new Set(); } };
  const saveSel = () => { try { localStorage.setItem(selKey(), JSON.stringify([...st.sel])); } catch { /* privat */ } };

  const fail = (e, where) => {
    if (!alive) return;
    ctx.setStatus('crit', 'Fundus-Server antwortet nicht');
    body.replaceChildren(el('div.alert.alert--error', mark('crit'), el('div', el('strong', `${where} nicht ladbar. `),
      `${e.message}. Prüfen: systemctl --user status fundus-mcp auf dem Spark.`)));
  };

  function loadOverview() {
    return api('').then((ov) => {
      if (!alive) return;
      st.overview = ov;
      const ps = arr(ov.projects);
      const tot = ps.reduce((s, p) => s + (p.exhibits ?? 0), 0);
      ctx.setStatus('ok', `verbunden · ${fmt.int(tot)} Folien in ${fmt.int(ps.length)} Projekten`);
      if (!ps.length) { body.replaceChildren(card({}, emptyNote('Fundus enthält noch keine Folien.'))); return false; }
      if (!ps.some((p) => p.project === st.project)) st.project = ps[0].project;
      return true;
    });
  }
  function loadProject() {
    body.replaceChildren(card({}, emptyNote('Lade Folien …')));
    const q = `?project=${encodeURIComponent(st.project)}${st.set ? `&set=${encodeURIComponent(st.set)}` : ''}`;
    const counts = api(`/counts?project=${encodeURIComponent(st.project)}`, null, '/api/feedback').catch(() => ({ exhibits: {} }));
    return Promise.all([api(q), counts]).then(([d, c]) => {
      if (!alive) return;
      st.data = d;
      st.counts = c?.exhibits ?? {};
      st.status = c?.status ?? {};
      loadSel();
      const known = new Set(arr(d.exhibits).map((x) => x.id));
      st.sel = new Set([...st.sel].filter((id) => known.has(id)));
      if (arr(d.sets).length && !arr(d.sets).some((s) => String(s.id) === String(st.set))) st.set = d.set != null ? String(d.set) : null;
      if (!st.set && arr(d.sets).length === 1) st.set = String(d.sets[0].id);   // einziger Foliensatz: vorausgewählt
      if (st.deck && st.deck !== 'all' && !st.deck.includes(':')) st.deck = `deck:${st.deck}`;   // alte Links (#…&deck=<ordner>)
      if (st.deck && st.deck !== 'all' && !ordersOf().some((o) => o.key === st.deck)) st.deck = '';
      st.foreign = new Map();
      drawHead(); drawTools(); drawGrid(); drawRunning();
      if (st.wantSettings) { st.wantSettings = false; openSettings(st.set ? 'set' : 'project'); }
      if (st.wantSlide) {      // Direktlink auf eine Folie: #folien?p=…&e=<id> (Palette, Belege, Heute)
        const want = st.wantSlide; st.wantSlide = null;
        let i = visible().findIndex((x) => String(x.id) === want);
        if (i < 0 && orderNow()) { st.deck = 'all'; drawHead(); drawTools(); drawGrid(); i = visible().findIndex((x) => String(x.id) === want); }
        if (i >= 0) focusSlide(i, true);
      }
      return loadForeign();
    }).catch((e) => fail(e, 'Folien'));
  }
  /** Decks eines Foliensatzes können Folien aus anderen Foliensätzen des Projekts enthalten (z. B. Daten-Exhibits):
   *  diese nachladen, damit das Deck vollständig erscheint – markiert mit ihrem Foliensatz. */
  function loadForeign() {
    if (!st.set) return null;
    const own = new Set(arr(st.data.exhibits).map((x) => x.id));
    if (!ordersOf().some((o) => o.slides.some((s) => !own.has(s.id)))) return null;
    return api(`?project=${encodeURIComponent(st.project)}`).then((all) => {
      if (!alive) return;
      st.foreign = new Map(arr(all.exhibits).filter((x) => !own.has(x.id)).map((x) => [x.id, x]));
      drawGrid();
    }).catch(() => null);
  }
  loadOverview().then((ok) => ok && loadProject()).catch((e) => fail(e, 'Projekte'));

  const projectOf = () => arr(st.overview?.projects).find((p) => p.project === st.project) ?? null;
  // Foliensätze in der Reihenfolge, die für die Projekte gewählt ist (A–Z, neueste zuerst …)
  const setsOf = () => sortedBy(arr(st.data?.sets).length ? arr(st.data.sets) : arr(projectOf()?.sets), st.overview?.project_sort);
  const setOf = () => setsOf().find((s) => String(s.id) === String(st.set)) ?? null;
  const decksOf = () => arr(st.data?.decks).filter((x) => !st.set || x.set_id === undefined || String(x.set_id) === String(st.set));
  /** Reihenfolgen: geordnete Decks (neueste zuerst), dann Deck-Ordner. slides: [{id, slot}] in Folienfolge. */
  const ordersOf = () => [
    ...arr(st.data?.sequences).filter((q) => !st.set || !q.set_id || String(q.set_id) === String(st.set)).map((q) => ({
      key: `seq:${q.id}`, id: q.id, label: q.title || q.name, kind: 'seq', source: q.source, updated: q.updated_at,
      shortLabel: q.short_label ?? null, isDefault: !!q.is_default,
      slides: arr(q.slides).map((x) => ({ id: x.id, slot: String(x.position), version: x.version, preview: x.preview, png: x.png, html: x.html })) })),
    ...decksOf().map((x) => ({ key: `deck:${x.deck}`, label: x.deck, kind: 'deck', slides: arr(x.slides) })),
  ];
  /** Folien, die nach dem Deck entstanden und nicht darin sind: das Deck ist dann nicht nachgeführt. */
  const newerOutside = (o) => {
    if (!o?.updated) return 0;
    const inOrder = new Set(o.slides.map((s) => s.id));
    return arr(st.data?.exhibits).filter((x) => !inOrder.has(x.id) && (x.updated_at ?? '') > o.updated).length;
  };
  /** Gewählte Reihenfolge; ohne Wahl das neueste geordnete Deck, ausser es ist veraltet (neuere Folien fehlen darin);
   *  null = alle Folien, neueste zuerst. */
  const orderNow = () => {
    if (st.deck === 'all') return null;
    const os = ordersOf();
    if (st.deck) return os.find((o) => o.key === st.deck) ?? null;
    const seq = os.find((o) => o.kind === 'seq') ?? null;
    return seq && newerOutside(seq) ? null : seq;
  };

  /** Kopf (0.3): Pfad Projekt › Foliensatz ▾, Überschrift = aktuelle Ebene, rechts „Prüfen ▾“ und das Menü ⋯ dieser Ebene. */
  function drawHead() {
    const d = st.data;
    const proj = { project: st.project, title: d.title ?? projectOf()?.title };
    const set = setOf();
    const sets = setsOf();
    const items = arr(d.exhibits);
    const ver = items.reduce((s2, x) => s2 + (x.versions ?? 1), 0);
    const order = orderNow();
    const setBtn = el('button.fh-crumb__btn', { type: 'button', 'aria-haspopup': 'menu', title: 'Foliensatz wechseln' }, set ? setName(set) : (sets.length ? 'Alle Foliensätze' : 'Foliensatz'), ' ▾');
    setBtn.addEventListener('click', () => openMenu(setBtn, [
      sets.length > 1 ? ['Alle Foliensätze', () => { st.set = null; st.deck = ''; loadProject(); }] : null,
      ...sets.map((x) => [`${setName(x)} (${fmt.int(x.exhibits ?? 0)})`, () => { st.set = String(x.id); st.deck = ''; loadProject(); }]),
    ]));
    const crumb = el('nav.fh-crumb', { 'aria-label': 'Pfad' },
      el('a', { href: `#folien?p=${encodeURIComponent(st.project)}`, title: proj.title ? `Kennung ${st.project}` : '' }, nameOf(proj)), el('span.fh-sep', '›'), setBtn,
      order ? el('span.fh-sep', '›') : null, order ? el('span.fh-crumb__deck', `Deck ${order.label}`) : null);
    const review = el('button.btn.btn--small', { type: 'button', 'aria-haspopup': 'menu', 'data-tour': 'pruefen' }, 'Prüfen ▾');
    review.addEventListener('click', () => reviewMenu(review));
    const more = el('button.btn.btn--small', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': set ? 'Aktionen für diesen Foliensatz' : 'Aktionen für dieses Projekt' }, '⋯');
    more.addEventListener('click', () => openMenu(more, set ? setActions(set) : projectActions(proj)));
    const nArch = (set ? set.archived : projectOf()?.archived) ?? 0;
    const meta = isDataOnly() ? `noch keine Folien · ${fmt.int(arr(d.datasets).length)} Datensätze`
      : `${fmt.int(items.length)} Folien · ${fmt.int(ver)} Versionen${set ? '' : ` · ${fmt.int(sets.length)} Foliensätze`}`;
    const favs = arr(st.overview?.set_favorites);
    const isFav = set && favs.includes(Number(set.id));
    const star = set ? el('button.fh-star', { type: 'button', 'aria-pressed': String(!!isFav), class: `fh-star${isFav ? ' is-on' : ''}`,
      title: isFav ? 'Favorit entfernen' : 'Foliensatz als Favorit: steht oben in der Seitenleiste und in der iPhone-App', 'aria-label': 'Foliensatz als Favorit' }, icon('ic-star', 'fh-star__ic')) : null;
    star?.addEventListener('click', async () => {
      const next = isFav ? favs.filter((x) => x !== Number(set.id)) : [...favs, Number(set.id)];
      try {
        await api('', { set_favorites: next }, '/api/portal/settings');
        st.overview.set_favorites = next; drawHead(); ctx.refreshNav?.();
        ctx.toast(isFav ? 'Favorit entfernt.' : 'Als Favorit oben in der Seitenleiste.');
      } catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 5000); }
    });
    head.replaceChildren(crumb, el('div.fh-row', el('h1', set ? setName(set) : nameOf(proj)), star, el('span.fh-meta', meta,
      nArch ? el('span', ' · ', el('a', { href: `#lebenszyklus?t=archiv&p=${encodeURIComponent(st.project)}` }, `${fmt.int(nArch)} archiviert`)) : null,
      set?.locked ? el('span.fh-lock', ' · ', icon('ic-lock', 'fg-lock__icon'), ` gesperrt seit ${lockWhen(set.locked)}`) : null,
      teamLocksMeta()),
    el('span.fg-tools__grow'), isDataOnly() ? null : review, more));
    document.title = `${set ? `${setName(set)} · ` : ''}${nameOf(proj)} · Fundus-Portal`;
  }
  /** „N Folien gesperrt (Sinu 2, du 1)“ des Teams – nur wenn das Projekt gemeinsam bearbeitet wird. */
  function teamLocksMeta() {
    const locks = st.data?.team?.locks;
    if (!locks?.locked) return null;
    const mine = (st.data?.exhibits ?? []).find((x) => x.team?.lock?.mine)?.team?.lock?.email ?? null;
    const parts = Object.entries(locks.by ?? {}).map(([email, n]) => [email === mine ? 'du' : vorname(email), n]);
    return el('span.fh-lock.fh-lock--team', ` · ${fmt.int(locks.locked)} ${locks.locked === 1 ? 'Folie' : 'Folien'} gesperrt (${parts.map(([w, n]) => `${w} ${n}`).join(', ')})`);
  }
  /** PowerPoint-Export (WP-5): das gezeigte Deck (geordnete Reihenfolge) oder der Foliensatz als .pptx – im neuen
   *  Tab heruntergeladen. Rückfrage, ob nur Folien mit Prüfstand ≥ 2 (finale Decks) exportiert werden. */
  const exportPptx = (set) => {
    const ready = window.confirm('Nur Folien mit Prüfstand ≥ 2 exportieren (für finale Decks)?\n\nOK: nur geprüfte Folien · Abbrechen: alle Folien');
    const order = orderNow();
    const isDeck = order && order.kind === 'seq';
    const target = isDeck ? `deck=${encodeURIComponent(order.key.slice(4))}` : `set=${encodeURIComponent(set.id)}`;
    const url = `/api/exhibits/export.pptx?${target}&version=${isDeck ? 'deck' : 'current'}${ready ? '&only_ready=1' : ''}`;
    window.open(url, '_blank');
    ctx.toast(ready ? 'PowerPoint-Export (nur geprüfte Folien) gestartet.' : 'PowerPoint-Export gestartet.');
  };
  /** Menü ⋯ eines Foliensatzes: nur Aktionen dieser Ebene, Gefährliches zuletzt. */
  function setActions(set) {
    const lk = set.locked;
    return [
      ['Name und Sichtbarkeit …', () => openSettings('set')],
      [lk ? 'Entsperren …' : 'Foliensatz sperren', async () => { if (await toggleLock(ctx, { set: set.id, slug: set.slug, locked: !!lk, what: `Foliensatz „${setName(set)}“` })) { await loadOverview(); await loadProject(); } }],
      ['Teilen über Fundus Cloud …', () => startShare(true)],
      ['Kennung kopieren', () => copyText(`${st.project}/${set.slug}`).then(() => ctx.toast('Kennung kopiert.'))],
      ['Als PowerPoint exportieren …', () => exportPptx(set)],
      ['—'],
      ['In anderes Projekt verschieben …', async () => {
        const to = await moveDialog({ mode: 'set', projects: st.overview?.projects, from: { project: st.project, set: set.id } });
        if (to && await moveRun(ctx, { target: 'set', refs: [String(set.id)], to })) { st.set = null; await afterChange(); }
      }],
      ['Foliensatz archivieren', async () => { if (await archiveRun('set', [set.id], `Foliensatz „${setName(set)}“`)) { st.set = null; await afterChange(); } }, true],
      ['Foliensatz löschen …', async () => { if (await trashAsk(ctx, { target: 'set', refs: [String(set.id)], label: setName(set) })) { st.set = null; await afterChange(); } }, true],
    ];
  }
  /** Menü ⋯ eines Projekts (gleich wie das Kontextmenü in der Seitenleiste, dort „Weitere Projektaktionen“). */
  function projectActions(proj) {
    const label = nameOf(proj);
    return [
      ['Name und Sichtbarkeit …', () => openSettings('project')],
      ['Teilen über Fundus Cloud …', () => startShare(true)],
      ['Kennung kopieren', () => copyText(st.project).then(() => ctx.toast('Kennung kopiert.'))],
      ['—'],
      ['In anderes Projekt übernehmen …', async () => {
        const to = await moveDialog({ mode: 'project', projects: st.overview?.projects, from: { project: st.project } });
        if (to && await moveRun(ctx, { target: 'project', refs: [st.project], to })) { st.project = to; st.set = null; await afterChange(); }
      }],
      ['Projekt archivieren', async () => { if (await archiveRun('project', [st.project], `Projekt „${label}“`)) await afterChange(); }, true],
      ['Projekt löschen …', async () => { if (await trashAsk(ctx, { target: 'project', refs: [st.project], label })) { st.project = null; st.set = null; await afterChange(); } }, true],
    ];
  }

  /** Menü ⋯ neben „Deck wählen“ (0.3.7): Kurzname (für die iPhone-App, höchstens 24 Zeichen) und Standard-Deck des
   *  Foliensatzes. POST /api/decks/<id> {short_label | default}; danach die Projektdaten neu laden. */
  function deckMenuButton(order) {
    const b = el('button.btn.btn--small.fg-deckmenu', { type: 'button', 'aria-label': 'Aktionen für dieses Deck', 'data-tour': 'deck-menu' }, '⋯');
    b.addEventListener('click', () => openMenu(b, [
      [order.shortLabel ? `Kurzname „${order.shortLabel}“ ändern …` : 'Kurzname …', () => deckLabelDialog(order)],
      [order.isDefault ? 'Standard aufheben' : 'Als Standard-Deck', () => saveDeck(order, { default: !order.isDefault },
        order.isDefault ? 'Standard aufgehoben.' : 'Als Standard-Deck gesetzt.')],
    ]));
    return b;
  }
  async function saveDeck(order, body, done) {
    try {
      await api(`/${order.id}`, body, '/api/decks');
      ctx.toast(done);
      loadProject();
      return true;
    } catch (e) {
      ctx.toast(e.status === 403 ? 'Foliensatz ist archiviert – erst entsperren.' : `Nicht gespeichert: ${e.message}`, 6000);
      return false;
    }
  }
  function deckLabelDialog(order) {
    const MAX = 24;
    const dlg = el('dialog.dialog.fg-deckdlg', { 'aria-label': 'Kurzname des Decks' });
    const inp = el('input.input', { type: 'text', id: 'fg-deck-label', maxlength: String(MAX), value: order.shortLabel ?? '', placeholder: 'z. B. Handout', autocomplete: 'off' });
    const count = el('span.small.muted.fg-deckdlg__count', { 'aria-live': 'polite' });
    const upd = () => { count.textContent = `${inp.value.length} / ${MAX}`; };
    upd();
    inp.addEventListener('input', upd);
    const save = el('button.btn.btn--primary', { type: 'submit' }, 'Speichern');
    const cancel = el('button.btn', { type: 'button' }, 'Abbrechen');
    const form = el('form.dialog__body', el('h3', 'Kurzname'),
      el('p.small.muted', `Kurzer Name für „${order.label}“ in der iPhone-App. Leer lassen: die App leitet einen ab.`),
      el('label.cl-field', { for: 'fg-deck-label' }, el('span.label', 'Kurzname'), inp), count,
      el('div.row.dialog__actions', cancel, save));
    const close = () => { if (dlg.open) dlg.close(); dlg.remove(); };
    cancel.addEventListener('click', close);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      save.disabled = true;
      const text = inp.value.trim();
      if (await saveDeck(order, { short_label: text || null }, text ? 'Kurzname gespeichert.' : 'Kurzname entfernt.')) close();
      else save.disabled = false;
    });
    dlg.append(form);
    document.body.append(dlg);
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    inp.focus();
  }
  /** Eine Werkzeugzeile: Reihenfolge (Deck | Alle Folien), Filter, Art, Prüfstand, Favoriten, Raster | Tabelle, Dichte. */
  function drawTools() {
    setHash({ p: st.project, set: st.set, deck: st.deck, fav: st.fav ? '1' : '' });
    ctx.syncNav?.();
    if (isDataOnly()) { tools.replaceChildren(); tools.style.display = 'none'; return; }
    tools.style.display = '';
    const os = ordersOf();
    const order = orderNow();
    const items = [];
    if (os.length) {
      const mode = segmented([{ value: 'deck', label: 'Deck' }, { value: 'all', label: `Alle Folien (${fmt.int(arr(st.data?.exhibits).length)})` }], order ? 'deck' : 'all',
        (v) => { st.deck = v === 'all' ? 'all' : (os.find((o) => o.kind === 'seq') ?? os[0]).key; drawHead(); drawTools(); drawGrid(); }, 'Reihenfolge');
      items.push(mode.el);
      if (order) {
        const sel = el('select.input.fg-select', { 'aria-label': 'Deck wählen' }, os.map((o) => el('option', { value: o.key },
          `${o.label} (${fmt.int(o.slides.length)})${o.source === 'pdf' ? ' · aus PDF' : ''}${o.kind === 'deck' ? ' · Ordner' : ''}${o.isDefault ? ' · Standard' : ''}`)));
        sel.value = order.key;
        sel.addEventListener('change', () => { st.deck = sel.value; drawHead(); drawTools(); drawGrid(); });
        items.push(sel);
        if (order.kind === 'seq') items.push(deckMenuButton(order));
      }
    }
    const q = el('input.input.fg-search', { type: 'search', placeholder: 'Filtern (/)', 'aria-label': 'Folien filtern', value: st.q });
    q.addEventListener('input', () => { st.q = q.value; drawGrid(); });
    const kind = el('select.input.fg-select.fg-kind', { 'aria-label': 'Art' }, KIND_FILTER.map((k) => el('option', { value: k.value }, k.value === 'all' ? 'Art: alle' : k.label)));
    kind.value = st.kind;
    kind.addEventListener('change', () => { st.kind = kind.value; drawGrid(); });
    const nFav = arr(st.data?.exhibits).filter((x) => x.favorite).length;
    const favT = nFav || st.fav ? el('button.btn.btn--small.fv-filter', { type: 'button', 'aria-pressed': String(st.fav), class: st.fav ? 'btn btn--small fv-filter is-on' : 'btn btn--small fv-filter',
      title: st.fav ? 'Wieder alle Folien zeigen' : 'Nur Folien mit Stern zeigen' }, icon('ic-star', 'fv-star__ic'), fmt.int(nFav)) : null;
    favT?.addEventListener('click', () => { st.fav = !st.fav; drawTools(); drawGrid(); });
    const nLocked = arr(st.data?.exhibits).filter((x) => x.team?.lock).length;
    const lockChip = st.data?.team ? el('button.btn.btn--small.fg-lock-filter', { type: 'button', 'aria-pressed': String(st.locksOnly),
      class: `btn btn--small fg-lock-filter${st.locksOnly ? ' is-on' : ''}`,
      title: st.locksOnly ? 'Wieder alle Folien zeigen' : 'Nur gesperrte Folien zeigen' }, icon('ic-lock', 'fg-lock__icon'), `gesperrt ${fmt.int(nLocked)}`) : null;
    lockChip?.addEventListener('click', () => { st.locksOnly = !st.locksOnly; drawTools(); drawGrid(); });
    const view = segmented([{ value: 'grid', label: 'Raster' }, { value: 'table', label: 'Tabelle' }], st.view, (v) => setView(v), 'Ansicht');
    const dens = segmented([{ value: 'S', label: 'S' }, { value: 'M', label: 'M' }, { value: 'L', label: 'L' }], densityNow(), (v) => { setDensity(v); drawGrid(); }, 'Dichte');
    dens.el.title = 'Grösse der Vorschauen bzw. Zeilenhöhe (1/2/3)';
    tools.replaceChildren(el('div.fg-tools__row', ...items, q, kind, stageSlot, favT ?? '', lockChip ?? '', el('span.fg-tools__grow'), view.el, dens.el));
  }
  const stageSlot = el('span.fg-stage-slot');
  function setView(v) { st.view = v; try { localStorage.setItem('fundus-fg-view', v); } catch { /* privat */ } drawTools(); drawGrid(); }

  /** Projekt ohne Foliensätze und Folien, nur mit zugeordneten Daten. */
  function isDataOnly() {
    return !arr(st.data?.exhibits).length && !arr(st.data?.sets).length && arr(st.data?.datasets).length > 0;
  }

  /** Auswahlleiste (0.3): erscheint nur, wenn Folien markiert sind, und gilt nur für die Markierung. */
  function drawSelbar() {
    const n = st.sel.size;
    selbar.hidden = !n;
    if (!n) { selbar.replaceChildren(); return; }
    const ids = () => [...st.sel];
    const b = (label, fn, cls = '', key = '') => {
      const x = el('button.fg-selbar__btn', { type: 'button', class: `fg-selbar__btn${cls ? ` ${cls}` : ''}`, title: key ? `Taste ${key}` : '' }, label, key ? el('kbd', key) : null);
      x.addEventListener('click', fn);
      return x;
    };
    const vis = visible().length;
    const more = b('⋯', () => openMenu(more, [
      ['Teilen über Fundus Cloud …', () => startShare(false)],
      ...teamMenuEntries(),
      [`Alle ${fmt.int(vis)} sichtbaren markieren`, () => { visible().forEach((x) => st.sel.add(x.id)); saveSel(); drawGrid(); }],
      ['—'],
      ['Archivieren', () => archiveSlides(ids()), true],
      ['In den Papierkorb', () => trashSlides(ids(), `${fmt.int(n)} markierte Folien`), true],
    ]));
    const clear = b('✕', () => { st.sel.clear(); saveSel(); drawGrid(); }, 'fg-selbar__x', 'Esc');
    clear.setAttribute('aria-label', 'Auswahl aufheben');
    selbar.replaceChildren(el('strong.fg-selbar__n', `${fmt.int(n)} markiert`),
      geminiOn === false ? '' : b('Mit Gemini prüfen', () => startReview('gemini'), 'fg-selbar__btn--primary', 'G'),
      b('Personen einladen', () => startReview('people'), '', 'P'),
      b('Favorit', () => favSelection(), '', 'S'),
      b('Verschieben …', () => moveSlides(ids(), `${fmt.int(n)} Folien`), '', 'M'),
      more, el('span.fg-selbar__sep'), clear);
  }
  async function favSelection() {
    const items = arr(st.data?.exhibits).filter((x) => st.sel.has(x.id));
    const on = items.some((x) => !x.favorite);
    try {
      await api('', { refs: items.map((x) => String(x.id)), on }, '/api/favorites');
      items.forEach((x) => favSync(x.id, on));
      ctx.toast(on ? `${fmt.int(items.length)} Favoriten gesetzt.` : 'Favoriten entfernt.');
      drawTools(); drawGrid();
    } catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 5000); }
  }

  /** Nach Verschieben oder Löschen: Auswahl leeren, Projekte und Folien neu laden (das Projekt kann weg sein). */
  async function afterChange(ids) {
    for (const id of ids ?? []) st.sel.delete(id);
    saveSel();
    document.querySelector('dialog.fg-lightbox')?.close();
    await loadOverview(); await loadProject(); await ctx.refreshNav?.();
  }
  async function moveSlides(ids, what) {
    const to = await moveDialog({ mode: 'slides', projects: st.overview?.projects, from: { project: st.project, set: st.set }, what });
    if (to && await moveRun(ctx, { target: 'slide', refs: ids.map(String), to })) await afterChange(ids);
  }
  async function archiveRun(target, refs, what) {
    try {
      const r = await api('', { action: 'archive', target, refs: refs.map(String) }, '/api/archive');
      ctx.toast(`${what} archiviert (${fmt.int(r.archived)} ${r.archived === 1 ? 'Folie' : 'Folien'}) – zu finden unter „Archiv“ und in der Suche.`, 5000);
      return true;
    } catch (e) { ctx.toast(`Nicht archiviert: ${e.message}`, 6000); return false; }
  }
  async function archiveSlides(ids) {
    if (await archiveRun('slide', ids, ids.length === 1 ? 'Folie' : `${fmt.int(ids.length)} Folien`)) await afterChange(ids);
  }
  async function trashSlides(ids, label) {
    if (await trashAsk(ctx, { target: 'slide', refs: ids.map(String), label })) await afterChange(ids);
  }

  /* ------------------------------------------------------------ Selbst-Review (0.3.6) */
  /** Umfang eines Selbst-Reviews: markierte Folien › Deck › Foliensatz › die Folien dieser Ansicht. here=true: ohne Markierung. */
  function selfScope(here = false) {
    const order = orderNow();
    const seq = order && order.kind === 'seq' ? order.key.slice(4) : null;
    const set = setOf();
    const shown = visible().map((x) => x.id);
    const selection = here ? [] : [...shown.filter((id) => st.sel.has(id)), ...[...st.sel].filter((id) => !shown.includes(id))];
    if (selection.length) return { slides: selection, label: selection.length === 1 ? '1 markierte Folie' : `${fmt.int(selection.length)} markierte Folien` };
    if (seq) return { deck: seq, label: `Deck „${order.label}“ · ${fmt.int(order.slides.length)} Folien` };
    if (set) return { set: set.id, label: `Foliensatz „${setName(set)}“ · ${fmt.int(set.exhibits ?? arr(st.data?.exhibits).length)} Folien` };
    return { slides: shown, label: `${fmt.int(shown.length)} Folien dieser Ansicht` };
  }
  async function startSelf(sc, at = null) {
    if (!arr(sc.slides).length && !sc.deck && !sc.set) { ctx.toast('Keine Folien für ein Selbst-Review.', 4000); return; }
    try { await startSelfReview({ project: st.project, slides: sc.slides ?? null, deck: sc.deck ?? null, set: sc.set ?? null, at }); }
    catch (e) { ctx.toast(`Selbst-Review nicht gestartet: ${e.message}`, 6000); }
  }
  async function restartSelf(open, sc) {
    const d = describe(open);
    if (!await confirmDialog({ title: 'Neues Selbst-Review beginnen?', text: `Das offene Selbst-Review (${d.at}) wird abgeschlossen; seine Notizen bleiben im Eingang und bei den Sessions.`, confirmLabel: 'Neu beginnen' })) return;
    try { await closeSelfReview(open.id); } catch (e) { ctx.toast(`Nicht abgeschlossen: ${e.message}`, 6000); return; }
    startSelf(sc);
  }
  /** Taste D und „Selbst-Review ab hier“: das offene des Umfangs fortsetzen oder ein neues beginnen – an dieser Folie. */
  function selfHere(x) { startSelf(selfScope(true), x?.id ?? null); }
  /** „Prüfen ▾“: Gruppe Selbst-Review (fortsetzen als Hauptpunkt, sonst starten mit Umfang im Klartext), dann unabhängig prüfen. */
  async function reviewMenu(anchor) {
    const sc = selfScope();
    const order = orderNow();
    const set = setOf();
    let open = [];
    try { open = await openSelfReviews(st.project); } catch { /* ohne Liste: nur starten */ }
    const match = sc.slides ? null : matchScope(open, sc);
    const items = [{ head: 'Selbst-Review' }];
    if (match) {
      const d = describe(match);
      items.push([`Selbst-Review fortsetzen – ${d.at}`, () => { location.hash = continueHref(match); }, false, { primary: true, sub: d.sub, kbd: 'D' }]);
      items.push(['Neues Selbst-Review beginnen …', () => restartSelf(match, sc), false, { small: true }]);
    } else {
      items.push(['Selbst-Review starten', () => startSelf(sc), false, { primary: true, sub: sc.label, kbd: 'D' }]);
    }
    items.push({ head: 'Unabhängig prüfen' },
      geminiOn === false ? null : [`Mit Gemini prüfen${st.sel.size ? ` (${st.sel.size} markiert)` : order ? ' (Deck)' : set ? ' (Foliensatz)' : ''}`, () => startReview('gemini')],
      [`Personen einladen${st.sel.size ? ` (${st.sel.size} markiert)` : ''}`, () => startReview('people')]);
    openMenu(anchor, items);
  }

  async function startReview(mode) {
    const order = orderNow();
    const seq = order && order.kind === 'seq' ? { id: order.key.slice(4), label: order.label } : null;
    const set = setOf();
    const shown = visible().map((x) => x.id);
    const selection = [...shown.filter((id) => st.sel.has(id)), ...[...st.sel].filter((id) => !shown.includes(id))];
    if (!selection.length && !seq && !set) { ctx.toast('Markiere Folien oder wähle einen Foliensatz.', 4000); return; }
    const proj = { project: st.project, title: st.data.title ?? projectOf()?.title };
    const r = await openReviewDialog({ project: st.project, projectName: nameOf(proj), set: set ? { id: set.id, name: setName(set) } : null,
      order: seq, selection, mode, ctx });
    if (!r) return;
    showCreated(r, ctx);
    st.sel.clear(); saveSel();
    drawGrid(); ctx.refreshNav?.();
  }

  /** Teilen über Fundus Cloud (cloud-ui.js): Auswahl, Foliensatz oder Projekt an andere Fundus-Installationen. */
  async function startShare(whole = false) {
    const set = setOf();
    const shown = visible().map((x) => x.id);
    const selection = whole ? [] : [...shown.filter((id) => st.sel.has(id)), ...[...st.sel].filter((id) => !shown.includes(id))];
    const proj = { project: st.project, title: st.data.title ?? projectOf()?.title };
    await openShareDialog({ project: st.project, projectName: nameOf(proj), set: set ? { id: set.id, name: setName(set) } : null, selection, ctx });
  }

  /** Abgelaufene Sperre lösen (jedes Mitglied): Bestätigung, dann POST release_expired. */
  async function releaseExpired(x) {
    const team = st.data?.team;
    if (!team) return;
    const ok = window.confirm(`Abgelaufene Sperre auf „${x.title || x.slug}“ lösen? Sie wird freigegeben – für alle Mitglieder.`);
    if (!ok) return;
    try {
      await teamApi('release_expired', { team: team.id, refs: [x.team?.gid ?? x.id], confirm: true });
      ctx.toast('Abgelaufene Sperre gelöst.');
    } catch (e) { ctx.toast(`Nicht gelöst: ${e.message}`, 6000); }
    loadProject();
  }

  /** Team-Aktion (Auschecken / Einchecken / Sperre lösen / abgelaufene Sperre lösen) für gewählte Folien. */
  async function teamAction(kind, slides) {
    const team = st.data?.team;
    if (!team || !slides.length) return;
    const refs = slides.map((x) => x.team?.gid ?? x.id);
    try {
      if (kind === 'release_expired') {
        const ok = window.confirm(`Abgelaufene Sperren lösen? Betrifft andere Personen – nur wirklich abgelaufene Sperren.`);
        if (!ok) return;
        await teamApi('release_expired', { team: team.id, refs, confirm: true });
      } else {
        await teamApi(kind, { refs });
      }
      const verbs = { checkout: 'ausgecheckt', checkin: 'eingecheckt', release: 'Sperre gelöst', release_expired: 'abgelaufene Sperre gelöst' };
      const v = verbs[kind] ?? 'erledigt';
      ctx.toast(slides.length === 1 ? `Folie ${v}.` : `${fmt.int(slides.length)} Folien ${v}.`);
    } catch (e) { ctx.toast(`Nicht geändert: ${e.message}`, 6000); }
    loadProject();
  }

  /** Menü-Einträge für gewählte Team-Folien (aus dem Auswahlmenü „⋯“). */
  function teamMenuEntries() {
    const by = new Map(arr(st.data?.exhibits).map((x) => [x.id, x]));
    const teamSlides = [...st.sel].map((id) => by.get(id)).filter((x) => x?.team);
    if (!teamSlides.length) return [];
    const mine = teamSlides.filter((x) => x.team.lock?.mine && !x.team.lock?.expired);
    const expired = teamSlides.filter((x) => x.team.lock?.expired);
    const entries = [['Auschecken', () => teamAction('checkout', teamSlides)]];
    if (mine.length) entries.push(['Einchecken', () => teamAction('checkin', mine)]);
    if (mine.length) entries.push(['Sperre lösen', () => teamAction('release', mine)]);
    if (expired.length) entries.push(['Abgelaufene Sperre lösen', () => teamAction('release_expired', expired)]);
    return entries;
  }

  /** Laufende Prüfungen dieses Projekts bzw. Foliensatzes: wer prüft, wie weit jede Person ist. */
  function drawRunning() {
    api(`?project=${encodeURIComponent(st.project)}`, null, '/api/reviews').then((d) => {
      if (!alive) return;
      const rs = arr(d.reviews).filter((r) => r.status !== 'closed' && arr(r.progress).length && (!st.set || !r.set_id || String(r.set_id) === String(st.set)));
      running.replaceChildren(...(rs.length ? [card({ title: 'Laufende Prüfungen', accent: 'Prüfungen', cls: 'fg-running__card',
        sub: 'Wer die Folien gerade prüft und wie weit jede Person ist (durchgesehene Folien). Details unter „Prüfungen“.' },
      ...rs.map((r) => el('div.fg-running__review',
        el('div.fg-running__head', el('a', { href: `#pruefungen?r=${r.id}` }, el('strong', r.title)),
          badge(...(REVIEW_STATUS[r.status] ?? [r.status, 'outline'])), el('span.small.muted', `${fmt.int(r.slides)} Folien · ${fmt.int(r.feedback.open)} offene Punkte`)),
        el('div.rv-progress-list', arr(r.progress).map((p) => progressRow(p, { compact: true }))))))] : []));
    }).catch(() => running.replaceChildren());
  }

  /** Dialog „Name und Sichtbarkeit“ einer Ebene (mode 'project' | 'set'). Verschieben, Archivieren und Löschen stehen im
   *  Menü ⋯ derselben Ebene, nicht mehr hier. */
  function drawShare(mode = 'project') {
    const d = st.data;
    const items = arr(d.exhibits);
    const internal = items.filter((x) => x.visibility === 'internal').length;
    const own = items.filter((x) => x.sharing).length;
    const policy = POLICY[st.overview?.policy] ?? st.overview?.policy;
    const save = async (payload, what) => {
      try {
        const r = await api('/sharing', payload);
        ctx.toast(`${what}: ${isNum(r.changed) ? `${fmt.int(r.changed)} Folien geändert` : 'gespeichert'}.`);
      } catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 5000); throw e; }
      await loadOverview(); await loadProject();
    };
    const rename = async (payload, what) => {
      let r;
      try { r = await api('', payload, '/api/names'); }
      catch (e) { ctx.toast(`Name nicht gespeichert: ${e.message}`, 5000); throw e; }
      ctx.toast(r.changed === false ? 'Name unverändert.' : `${what}: ${r.title ? `heisst jetzt „${r.title}“` : 'eigener Name entfernt'}.`);
      await loadOverview(); await loadProject(); await ctx.refreshNav?.();
    };
    const rows = [];
    const proj = { project: st.project, title: d.title ?? projectOf()?.title };
    const set = setOf();
    if (mode === 'set' && set) {
      const sc = sharingControl(set.sharing, 'wie Projekt', (v) => save({ set: set.id, sharing: v }, `Foliensatz ${setName(set)}`), 'Sichtbarkeit des Foliensatzes');
      rows.push(el('div.fg-share__row',
        el('div.fg-share__label', 'Foliensatz', el('small', `Kennung ${set.slug}${set.is_default ? ' (Standard)' : ''}`)),
        el('div.fg-share__ctl', nameField(set.title, set.slug, (t) => {
          if (!t) { ctx.toast('Ein Foliensatz braucht einen Namen.', 4000); return Promise.reject(new Error('leer')); }
          return rename({ set: set.id, title: t }, 'Foliensatz');
        }, 'Eigener Name des Foliensatzes'), sc.el)));
    } else {
      const pc = sharingControl(d.sharing, `wie Grundregel (${policy})`, (v) => save({ project: st.project, sharing: v }, `Projekt ${nameOf(proj)}`), 'Sichtbarkeit des Projekts');
      rows.push(el('div.fg-share__row',
        el('div.fg-share__label', 'Projekt', el('small', `Kennung ${st.project}`)),
        el('div.fg-share__ctl', nameField(proj.title, st.project, (t) => rename({ project: st.project, title: t }, 'Projekt'), 'Eigener Name des Projekts'), pc.el)));
    }
    share.replaceChildren(card({ title: mode === 'set' ? 'Foliensatz: Name und Sichtbarkeit' : 'Projekt: Name und Sichtbarkeit', cls: 'fg-share__card', flat: true,
      sub: `Eigene Namen ändern nur die Anzeige, die Kennungen bleiben. Sichtbarkeit für andere Projekte gilt für alle Folien ohne eigene Einstellung. Stand: ${fmt.int(items.length - internal)} von ${fmt.int(items.length)} Folien für alle Projekte sichtbar, ${fmt.int(internal)} nur im Projekt${own ? `, ${fmt.int(own)} mit eigener Einstellung` : ''}.` }, ...rows));
  }

  /** Stern auch im geladenen Projekt nachführen (Deck-Reihenfolgen zeigen Kopien der Einträge). */
  function favSync(id, on) { const o = arr(st.data?.exhibits).find((y) => y.id === id); if (o) o.favorite = on || undefined; }

  /** Sichtbare Folien in Anzeige-Reihenfolge (Deck-Reihenfolge oder neueste zuerst), gefiltert. */
  function visible(withStage = true) {
    const byId = new Map(arr(st.data.exhibits).map((x) => [x.id, x]));
    const order = orderNow();
    if (order && st.foreign?.size) {
      for (const s of order.slides) {
        const f = !byId.has(s.id) && st.foreign.get(s.id);
        if (f) byId.set(s.id, { ...f, otherSet: setName(setsOf().find((z) => String(z.id) === String(f.set_id)) ?? { slug: '?' }) });
      }
    }
    let list;
    if (order) {
      // die Version, die in diesem Deck steckt (ältere Decks zeigen ihre älteren Folien)
      list = order.slides.map((s) => (byId.has(s.id) ? { ...byId.get(s.id), slot: s.slot,
        ...(s.png && s.version !== byId.get(s.id).version ? { version: s.version, current: byId.get(s.id).version, preview: s.preview, png: s.png, html: s.html ?? null } : {}) } : null)).filter(Boolean);
    } else list = arr(st.data.exhibits);
    const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    const lvl = (x) => st.status[x.id] ?? st.status[String(x.id)];
    const trustOk = (x) => !withStage || st.trust === 'all' || stageKey(x, lvl(x)) === st.trust;
    return list.filter((x) => trustOk(x) && (st.kind === 'all' || x.kind === st.kind) && (!st.fav || x.favorite)
      && (!st.locksOnly || x.team?.lock)
      && words.every((w) => `${x.title ?? ''} ${x.eyebrow ?? ''} ${x.so_what ?? ''} ${x.slug} ${x.chart_types ?? ''}`.toLowerCase().includes(w)));
  }

  /** Übersicht der Prüfstände (Symbol + Anzahl) über dem Raster; ein Klick zeigt nur diese Folien, ein zweiter alle. */
  function stageBar() {
    const base = visible(false);
    const n = Object.fromEntries(STAGE_KEYS.map((k) => [k, 0]));
    for (const x of base) n[stageKey(x, st.status[x.id] ?? st.status[String(x.id)])] += 1;
    const keys = STAGE_KEYS.filter((k) => n[k] || st.trust === k);
    if (!keys.length) return null;
    return el('div.st-bar', { role: 'group', 'aria-label': 'Prüfstand filtern' }, keys.map((k) => {
      const on = st.trust === k;
      const b = el('button.st-bar__btn', { type: 'button', 'aria-pressed': String(on), class: on ? 'st-bar__btn is-on' : 'st-bar__btn',
        data: { tip: `${STAGE_NAME[k]}: ${n[k]} Folien\n${on ? 'Klick: wieder alle zeigen' : 'Klick: nur diese zeigen'}` },
        'aria-label': `${STAGE_NAME[k]}: ${n[k]} Folien` }, symbol(`st-${k}`), el('span', `${fmt.int(n[k])} ${STAGE_SHORT[k] ?? ''}`));
      b.addEventListener('click', () => { st.trust = on ? 'all' : k; drawGrid(); });
      return b;
    }));
  }

  /** Kleiner Hinweis, wenn das gezeigte Deck nicht alle Folien enthält oder älter als neue Folien ist. */
  function outsideNote() {
    const order = orderNow();
    if (!order) {
      const seq = st.deck ? null : ordersOf().find((o) => o.kind === 'seq');
      const n = seq ? newerOutside(seq) : 0;
      if (!n) return null;
      const btn = el('button.fg-chip', { type: 'button', title: `Das Deck „${seq.label}“ ist älter als ${n} neue Folien` }, `Deck „${seq.label}“ veraltet · trotzdem zeigen ▸`);
      btn.addEventListener('click', () => { st.deck = seq.key; drawHead(); drawTools(); drawGrid(); });
      return btn;
    }
    const inOrder = new Set(order.slides.map((s2) => s2.id));
    const rest = arr(st.data.exhibits).filter((x) => !inOrder.has(x.id)).length;
    const own = new Set(arr(st.data.exhibits).map((x) => x.id));
    const other = st.set ? order.slides.filter((s2) => !own.has(s2.id)).length : 0;
    const out = [];
    if (other) out.push(el('span.fg-chip.fg-chip--info', `${fmt.int(other)} aus anderen Foliensätzen`));
    if (rest) {
      const btn = el('button.fg-chip', { type: 'button' }, `${fmt.int(rest)} nicht im Deck ▸`);
      btn.addEventListener('click', () => { st.deck = 'all'; drawHead(); drawTools(); drawGrid(); });
      out.push(btn);
    }
    return out.length ? el('span.fg-chips', out) : null;
  }

  function drawGrid() {
    applyTileSize();
    const list = visible();
    st.list = list;
    const all = arr(st.data.exhibits).length;
    const toggle = (x, i, on, shift) => {
      if (shift && st.last !== null) {
        const [a, b] = [Math.min(st.last, i), Math.max(st.last, i)];
        list.slice(a, b + 1).forEach((y) => (on ? st.sel.add(y.id) : st.sel.delete(y.id)));
      } else if (on) st.sel.add(x.id); else st.sel.delete(x.id);
      st.last = i; saveSel(); drawGrid();
    };
    let view;
    if (st.view === 'table') view = slideTable(list, toggle);
    else {
      view = el('div.fg-grid', { role: 'list' });
      list.forEach((x, i) => view.append(tile(x, () => focusSlide(i, true), {
        selected: st.sel.has(x.id), focused: st.inspId === x.id, open: st.counts[x.id] ?? st.counts[String(x.id)], status: st.status[x.id] ?? st.status[String(x.id)],
        ctx, onFav: (on) => { favSync(x.id, on); drawTools(); if (st.fav) drawGrid(); },
        onBig: () => openLightbox(list, i, { full: true }), onToggle: (on, shift) => toggle(x, i, on, shift),
        onReleaseExpired: (x2) => releaseExpired(x2) })));
    }
    const set = setOf();
    stageSlot.replaceChildren(stageBar() ?? '');
    const dataOnly = isDataOnly();
    const order = orderNow();
    const count = el('span.small.muted.fg-count', order ? `${fmt.int(list.length)} von ${fmt.int(order.slides.length)} im Deck`
      : `${fmt.int(list.length)} von ${fmt.int(all)} Folien${set ? '' : ' aller Foliensätze'}, neueste zuerst`, st.fav ? ' · nur Favoriten' : '', st.kind !== 'all' || st.q ? ' · gefiltert' : '', st.locksOnly ? ' · nur gesperrte' : '');
    body.replaceChildren(...kids(
      dataOnly ? null : el('div.fg-statusline', count, outsideNote()),
      dataOnly ? null : list.length ? view : card({}, emptyNote(st.fav ? 'Keine Favoriten in dieser Auswahl.' : 'Keine Folie passt zu dieser Auswahl.')),
      dataSection()));
    drawSelbar();
    if (st.inspId != null) {
      const j = list.findIndex((x) => x.id === st.inspId);
      if (j < 0) closeInspector(); else st.focus = j;
    }
  }

  /** Tabellenansicht: eine Zeile je Folie mit Prüfstand, offenen Punkten, Version, Stand, Quellen. */
  function slideTable(list, toggle) {
    const tb = el('tbody');
    list.forEach((x, i) => {
      const stx = st.status[x.id] ?? st.status[String(x.id)];
      const key = stageKey(x, stx);
      const fb = st.counts[x.id] ?? st.counts[String(x.id)];
      const openN = (fb?.open ?? 0) + (fb?.decision ?? 0);
      const box = el('input', { type: 'checkbox', checked: st.sel.has(x.id), 'aria-label': `${x.title ?? x.slug} markieren` });
      box.addEventListener('click', (e) => { e.stopPropagation(); toggle(x, i, box.checked, e.shiftKey); });
      const srcN = x.sources ? String(x.sources).split(' · ').filter(Boolean).length : 0;
      const tr = el('tr', { class: `${st.sel.has(x.id) ? 'is-sel' : ''}${st.inspId === x.id ? ' is-focus' : ''}`, data: { i: String(i) }, tabindex: '-1' },
        el('td.fg-t__chk', box),
        el('td.fg-t__n', x.slot ?? String(i + 1)),
        el('td.fg-t__img', { title: 'Folie im Vollbild', on: { click: (e) => { e.stopPropagation(); openLightbox(list, i, { full: true }); } } },
          x.preview ? el('img', { src: x.preview, alt: '', loading: 'lazy' }) : ''),
        el('td.fg-t__title', { title: x.title ?? x.slug }, x.title || x.slug, x.otherSet ? el('span.fg-tag', ` aus ${x.otherSet}`) : null),
        el('td', KIND[x.kind] ?? x.kind),
        el('td.fg-t__stage', symbol(`st-${key}`), el('span', STAGE_SHORT[key] ?? '')),
        (() => {
          const i = lockInfo(x);
          if (!i) return el('td.fg-t__lock', '–');
          const tone = i.expired ? 'expired' : i.mine ? 'mine' : 'other';
          return el('td.fg-t__lock', { class: `fg-t__lock fg-t__lock--${tone}`, title: i.mine ? 'Deine Sperre' : `Gehalten von ${vorname(i.email)}` }, lockLine(x));
        })(),
        el('td.fg-t__num', { class: `fg-t__num${openN ? ' fg-t__open' : ''}` }, openN ? fmt.int(openN) : '–'),
        el('td.fg-t__num', isNum(x.version) ? `v${x.version}/${x.versions ?? x.version}` : ''),
        el('td.fg-t__num', x.updated_at ? fmt.dateTime(x.updated_at.replace(' ', 'T')) : ''),
        el('td.fg-t__num', srcN ? fmt.int(srcN) : '–'));
      tr.addEventListener('click', () => focusSlide(i, true));
      tr.addEventListener('dblclick', () => openLightbox(list, i, { full: true }));
      tb.append(tr);
    });
    return el('div.fg-tablewrap', el('table.fg-table',
      el('thead', el('tr', el('th', ''), el('th', '#'), el('th', ''), el('th', 'Titel'), el('th', 'Art'), el('th', 'Prüfstand'),
        el('th', 'Sperre'),
        el('th.fg-t__num', 'Offen'), el('th.fg-t__num', 'Version'), el('th.fg-t__num', 'Stand'), el('th.fg-t__num', 'Quellen'))), tb));
  }

  /* ------------------------------------------------------------ Inspector (0.3) */
  /** Folie i der sichtbaren Liste fokussieren; open=true öffnet den Inspector. */
  function focusSlide(i, open = false) {
    const list = st.list ?? visible();
    if (!list.length) return;
    st.focus = Math.max(0, Math.min(list.length - 1, i));
    const x = list[st.focus];
    body.querySelectorAll('.fg-tile-wrap, .fg-table tr').forEach((n) => n.classList.remove('is-focus'));
    const node = st.view === 'table' ? body.querySelector(`.fg-table tr[data-i="${st.focus}"]`) : body.querySelectorAll('.fg-tile-wrap')[st.focus];
    node?.classList.add('is-focus');
    node?.scrollIntoView({ block: 'nearest' });
    if (open || st.inspId != null) openInspector(x);
  }
  function closeInspector() { st.inspId = null; insp.hidden = true; insp.replaceChildren(); root.classList.remove('fg--insp'); }
  let inspSeq = 0;
  function openInspector(x) {
    st.inspId = x.id;
    insp.hidden = false;
    root.classList.add('fg--insp');
    const my = ++inspSeq;
    const list = st.list ?? visible();
    const i = list.findIndex((y) => y.id === x.id);
    const stx = st.status[x.id] ?? st.status[String(x.id)];
    const set = setsOf().find((z) => String(z.id) === String(x.set_id)) ?? null;
    const big = el('button.btn.btn--small', { type: 'button', title: 'Grosse Vorschau (Leertaste)' }, 'Gross');
    big.addEventListener('click', () => openLightbox(list, i));
    const review = el('button.btn.btn--small.btn--primary', { type: 'button', hidden: geminiOn === false }, 'Prüfen ▾');
    review.addEventListener('click', () => openMenu(review, [
      geminiOn === false ? null : ['Diese Folie mit Gemini prüfen', () => { st.sel = new Set([x.id]); startReview('gemini'); }],
      ['Personen einladen', () => { st.sel = new Set([x.id]); startReview('people'); }],
    ]));
    const more = el('button.btn.btn--small', { type: 'button', 'aria-label': 'Aktionen für diese Folie' }, '⋯');
    more.addEventListener('click', () => openMenu(more, slideActions(x, set)));
    const selfBtn = el('button.btn.btn--small.btn--primary', { type: 'button', title: 'Selbst-Review an dieser Folie – setzt das offene fort oder beginnt ein neues (D)' },
      'Selbst-Review ab hier ', el('kbd.ib-kbd', 'D'));
    selfBtn.addEventListener('click', () => selfHere(x));
    const closeB = el('button.btn.btn--ghost.btn--small', { type: 'button', 'aria-label': 'Inspector schliessen (Esc)' }, '✕');
    closeB.addEventListener('click', () => { closeInspector(); drawGrid(); });
    const img = el('img.fg-insp__img', { src: x.preview ?? '', alt: x.title ?? '' });
    img.addEventListener('click', () => openLightbox(list, i, { full: true }));
    const versions = el('div.fg-insp__versions', el('span.small.muted', 'Versionen werden geladen …'));
    const notesBox = el('div.fg-insp__notes', { 'data-tour': 'insp-notes' });
    insp.replaceChildren(
      el('div.fg-insp__bar', el('span.small.muted', `${i + 1} von ${list.length} · #${x.id}`), el('span.fg-tools__grow'), big, review, more, closeB),
        el('div.fg-insp__body',
        img,
        el('h3.fg-insp__title', x.title || x.slug),
        el('div.fg-insp__acts', selfBtn),
        lockLineEl(x, 'fg-insp__lock'),
        stx?.stage ? el('div.fg-insp__stage', stageChip(stx, { long: true }), el('p.small.muted', stageWhy(stx))) : null,
        versions,
        el('div.fg-insp__panel', slidePanel(x.id, ctx, () => { loadProject(); }, () => {})),
        dl([['Kennung', refWithCopy(ctx, `${x.slug}`, `${st.project}/${set?.slug ?? 'main'}/${x.slug}`)], ['Foliensatz', set ? setName(set) : null],
          ['Art', KIND[x.kind] ?? x.kind], ['Stand', x.updated_at ? fmt.dateTime(x.updated_at.replace(' ', 'T')) : null],
          ['Sichtbarkeit', VIS[x.visibility] ?? x.visibility], x.locked ? ['Sperre', `gesperrt seit ${lockWhen(x.locked)}`] : null].filter(Boolean)),
        notesBox,
        el('p.small.muted.fg-insp__keys', 'Klick aufs Bild oder F: Vollbild · J/K oder ↑↓ nächste · X markieren · Leertaste gross · C Versionen vergleichen · D Selbst-Review · Esc schliessen')));
    api(`/${x.id}`).then((d) => {
      if (my !== inspSeq) return;
      if (d && Object.prototype.hasOwnProperty.call(d, 'speaker_notes')) notesBox.replaceChildren(...notesEditor(x.id, d.speaker_notes));
      const vs = arr(d.versions);
      const decks = [...new Set(arr(d.decks).map((k) => k.deck))];
      const verified = stx?.verified_version ?? null;
      let cmp = false;
      const cur = vs.find((v) => v.n === x.version) ?? vs[vs.length - 1];
      let pick = verified && vs.find((v) => v.n === verified.version) ? vs.find((v) => v.n === verified.version) : (vs.length > 1 ? vs[vs.length - 2] : null);
      const area = el('div');
      const draw = () => {
        const strip = el('div.fg-insp__vstrip', vs.slice(-8).map((v) => {
          const isVer = verified && v.n === verified.version;
          const bt = el('button.fg-insp__v', { type: 'button', 'aria-pressed': String(v === (cmp ? pick : cur)), class: `fg-insp__v${isVer ? ' is-verified' : ''}${v === cur ? ' is-cur' : ''}`,
            title: `Version ${v.n}${v.created_at ? ` · ${v.created_at}` : ''}${isVer ? ' · geprüft' : ''}` }, `v${v.n}${isVer ? ' ✓' : ''}`);
          bt.addEventListener('click', () => { pick = v; cmp = v !== cur; draw(); });
          return bt;
        }));
        const cmpB = vs.length > 1 ? el('button.btn.btn--ghost.btn--small', { type: 'button' }, cmp ? 'Vergleich schliessen' : 'Vergleichen (C)') : null;
        cmpB?.addEventListener('click', () => { cmp = !cmp; if (cmp && !pick) pick = vs[vs.length - 2]; draw(); });
        area.replaceChildren(el('div.fg-insp__vhead', el('span.label', `Versionen (${vs.length})`), strip, cmpB ?? ''),
          cmp && pick ? el('div.fg-insp__cmp',
            el('figure', el('img', { src: pick.urls?.preview ?? '', alt: `Version ${pick.n}` }), el('figcaption', `v${pick.n}${verified && pick.n === verified.version ? ' · geprüft' : ''}${pick.created_at ? ` · ${fmt.dateTime(pick.created_at.replace(' ', 'T'))}` : ''}`)),
            el('figure', el('img', { src: cur?.urls?.preview ?? x.preview ?? '', alt: `Version ${cur?.n}` }), el('figcaption', `v${cur?.n} · aktuell${cur?.created_at ? ` · ${fmt.dateTime(cur.created_at.replace(' ', 'T'))}` : ''}`))) : '',
          decks.length ? el('p.small', el('strong', 'In Decks: '), decks.join(' · ')) : '');
      };
      insp.compare = () => { if (vs.length > 1) { cmp = !cmp; if (cmp && !pick) pick = vs[vs.length - 2]; draw(); } };
      draw();
      versions.replaceChildren(area);
    }).catch(() => { if (my === inspSeq) versions.replaceChildren(el('span.small.muted', 'Versionen nicht ladbar.')); });
  }
  /** Sprechernotiz im Inspector (0.3.7): speichert beim Verlassen des Felds, nur wenn geändert (POST /api/exhibit-notes). */
  function notesEditor(id, notes) {
    const MAX = 4000;
    let saved = notes ?? '';
    const ta = el('textarea.input.fg-insp__notes-ta', { id: `fg-notes-${id}`, rows: '5', maxlength: String(MAX), placeholder: 'Was du zu dieser Folie sagen willst – erscheint in der iPhone-App.' });
    ta.value = saved;
    const count = el('span.small.muted');
    const msg = el('span.small', { 'aria-live': 'polite' });
    const upd = () => { count.textContent = `${fmt.int(ta.value.length)} / ${fmt.int(MAX)}`; };
    upd();
    ta.addEventListener('input', () => { upd(); msg.textContent = ''; msg.className = 'small'; });
    ta.addEventListener('blur', async () => {
      const text = ta.value;
      if (text === saved) return;
      msg.textContent = 'Speichere …'; msg.className = 'small muted';
      try {
        const r = await api('', { id: Number(id), speaker_notes: text.trim() ? text : null }, '/api/exhibit-notes');
        if (r?.speaker_notes == null) ta.value = '';   // blank text clears the note
        saved = ta.value;
        upd();
        msg.textContent = 'Gespeichert'; msg.className = 'small muted';
      } catch (e) { msg.textContent = `Nicht gespeichert: ${e.message}`; msg.className = 'small rv-err'; }
    });
    return [el('div.fg-insp__notes-head', el('label.label', { for: ta.id }, 'Sprechernotiz'), el('span.fg-tools__grow'), msg, count), ta];
  }
  /** Menü ⋯ einer Folie: Aktionen der Ebene Folie, Gefährliches zuletzt. */
  function slideActions(x, set) {
    const l = x.locked;
    return [
      ['Grosse Vorschau', () => openLightbox(st.list ?? visible(), Math.max(0, (st.list ?? []).findIndex((y) => y.id === x.id)))],
      [x.favorite ? 'Favorit entfernen' : 'Als Favorit markieren', async () => {
        try { await api('', { refs: [String(x.id)], on: !x.favorite }, '/api/favorites'); favSync(x.id, !x.favorite); drawTools(); drawGrid(); openInspector(x); }
        catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 5000); }
      }],
      ['Kennung kopieren', () => copyText(`${st.project}/${set?.slug ?? 'main'}/${x.slug}`).then(() => ctx.toast('Kennung kopiert.'))],
      ['Sichtbarkeit: für alle Projekte', async () => { await api('/sharing', { id: x.id, sharing: 'shared' }); ctx.toast('Gespeichert.'); loadProject(); }],
      ['Sichtbarkeit: nur im Projekt', async () => { await api('/sharing', { id: x.id, sharing: 'project' }); ctx.toast('Gespeichert.'); loadProject(); }],
      l?.target === 'set' ? null : [l ? 'Folie entsperren …' : 'Folie sperren', async () => { if (await toggleLock(ctx, { id: x.id, slug: x.slug, locked: !!l, what: 'Folie' })) loadProject(); }],
      ['—'],
      ['Verschieben …', () => moveSlides([x.id], 'Folie')],
      ['Archivieren', () => archiveSlides([x.id]), true],
      ['In den Papierkorb', () => trashSlides([x.id], x.title || x.slug), true],
    ];
  }

  /** Tastatur (0.3): J/K bewegen, X markieren, Umschalt+J/K erweitern, ⌘A alle, Esc, Leertaste/Enter gross, I Inspector,
   *  T Raster/Tabelle, 1–3 Dichte, G Gemini, P Personen, S Favorit, M Verschieben, C Versionen vergleichen, / Filter. */
  const onKey = (e) => {
    if (!st.data || document.querySelector('dialog[open]') || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
    if (e.altKey) return;
    const list = st.list ?? [];
    const k = e.key;
    if ((e.metaKey || e.ctrlKey) && k.toLowerCase() === 'a') { e.preventDefault(); list.forEach((x) => st.sel.add(x.id)); saveSel(); drawGrid(); return; }
    if (e.metaKey || e.ctrlKey) return;
    const cur = st.focus ?? -1;
    const step = st.view === 'grid' ? 1 : 1;
    if (k === 'j' || k === 'J' || k === 'ArrowDown' || (k === 'ArrowRight' && st.view === 'grid')) {
      e.preventDefault(); const n = Math.min(list.length - 1, cur + step);
      if (e.shiftKey && list[n]) { st.sel.add(list[n].id); if (list[cur]) st.sel.add(list[cur].id); saveSel(); drawGrid(); }
      focusSlide(n);
    } else if (k === 'k' || k === 'K' || k === 'ArrowUp' || (k === 'ArrowLeft' && st.view === 'grid')) {
      e.preventDefault(); const n = Math.max(0, cur - step);
      if (e.shiftKey && list[n]) { st.sel.add(list[n].id); if (list[cur]) st.sel.add(list[cur].id); saveSel(); drawGrid(); }
      focusSlide(n);
    } else if (k === 'x' && list[cur]) {
      e.preventDefault(); const id = list[cur].id;
      if (st.sel.has(id)) st.sel.delete(id); else st.sel.add(id);
      saveSel(); drawGrid(); focusSlide(cur);
    } else if (k === 'Escape') {
      if (st.inspId != null) { closeInspector(); drawGrid(); } else if (st.sel.size) { st.sel.clear(); saveSel(); drawGrid(); }
    } else if ((k === ' ' || k === 'Enter') && list[cur]) { e.preventDefault(); openLightbox(list, cur); }
    else if ((k === 'f' || k === 'F') && list[cur >= 0 ? cur : 0]) { e.preventDefault(); openLightbox(list, cur >= 0 ? cur : 0, { full: true }); }
    else if (k === 'i' && list[cur >= 0 ? cur : 0]) { if (st.inspId != null) { closeInspector(); drawGrid(); } else focusSlide(cur >= 0 ? cur : 0, true); }
    else if (k === 't') setView(st.view === 'grid' ? 'table' : 'grid');
    else if (k === '1' || k === '2' || k === '3') { setDensity(['S', 'M', 'L'][Number(k) - 1]); drawTools(); drawGrid(); }
    else if (k === 'g' && st.sel.size && geminiOn !== false) startReview('gemini');
    else if (k === 'p' && st.sel.size) startReview('people');
    else if (k === 's' && st.sel.size) favSelection();
    else if (k === 'm' && st.sel.size) moveSlides([...st.sel], `${fmt.int(st.sel.size)} Folien`);
    else if (k === 'c' && insp.compare) insp.compare();
    else if (k === 'd' && list.length) { e.preventDefault(); selfHere(list[cur >= 0 ? cur : 0]); }
    else if (k === '/') { e.preventDefault(); tools.querySelector('.fg-search')?.focus(); }
  };
  document.addEventListener('keydown', onKey);

  /** Daten des Projekts (Tabellen, Dokumente wie Interview-Transkripte, Texte mit Fassungen) – unter den Folien, nur wenn es welche gibt. */
  function dataSection() {
    const ds = arr(st.data?.datasets);
    if (!ds.length) return null;
    const amount = (d) => (d.icon === 'table' ? (d.holding === 'reference' ? 'Referenz' : `${fmt.int(d.rows ?? 0)} Zeilen${(d.tables ?? 0) > 1 ? ` · ${fmt.int(d.tables)} Tabellen` : ''}`)
      : d.icon === 'text' ? `${d.version > 1 ? `${fmt.int(d.version)} Fassungen` : '1 Fassung'}`
        : `${fmt.int(d.documents_n ?? 0)} ${(d.documents_n ?? 0) === 1 ? 'Dokument' : 'Dokumente'}`);
    const rows = ds.map((d) => el('li.fg-data__row',
      el('a.fg-data__link', { href: `#daten?d=${encodeURIComponent(d.slug ?? d.id)}&p=${encodeURIComponent(st.project)}` },
        icon(DATA_ICON[d.icon] ?? 'ic-table', 'fg-data__icon'), el('span.fg-data__title', d.title)),
      el('span.small.muted.fg-data__meta', kids(DATA_KIND[d.icon] ?? 'Daten', amount(d), d.status === 'new' ? 'wird beschrieben' : null).join(' · ')),
      d.visibility === 'internal' ? badge('intern') : null));
    return el('section.fg-data', { 'aria-labelledby': 'fg-data-h' },
      el('h2.fg-data__head', { id: 'fg-data-h' }, 'Daten', el('span.small.muted', ` ${fmt.int(ds.length)}`)),
      el('ul.fg-data__list', { role: 'list' }, rows));
  }

  /* ------------------------------------------------------------ Grossansicht */
  function openLightbox(list, start, { full = false } = {}) {
    document.querySelector('dialog.fg-lightbox')?.remove();
    let i = start;
    const dlg = el('dialog.fg-lightbox', { 'aria-label': 'Folie gross' });
    const img = el('img.fg-lb__img', { alt: '' });
    const side = el('div.fg-lb__side');
    const prev = el('button.btn.fg-lb__nav', { type: 'button', 'aria-label': 'Vorherige Folie' }, '←');
    const next = el('button.btn.fg-lb__nav', { type: 'button', 'aria-label': 'Nächste Folie' }, '→');
    const close = el('button.btn.fg-lb__close', { type: 'button', 'aria-label': 'Schliessen' }, '✕');
    const pos = el('span.small.muted');
    const shapesBox = el('div.fg-lb__shapes', { 'aria-hidden': 'true' });
    const shapesSvg = newSvg();
    let shapes = [];
    let shownVersion = null;
    /** Markierungen (Rahmen, Kreis, Pfeil, Stift; von Gemini oder Personen) der angezeigten Version über der Folie. */
    const drawShapes = () => {
      const list = shapes.filter((d) => d.version === shownVersion && isShape(d.shape));
      shapesSvg.replaceChildren(...list.map((d) => shapeNode(d.shape, `shape${d.source === 'ai' ? ' shape--ai' : ''}`)));
      shapesBox.replaceChildren(...list.map((d, k) => {
        const p = anchor(d.shape);
        return el('span.fg-lb__pin', { title: `${d.author}: ${d.text}`, class: `fg-lb__pin${d.source === 'ai' ? ' fg-lb__pin--ai' : ''}`,
          style: { left: `${p.x * 100}%`, top: `${p.y * 100}%` } }, String(k + 1));
      }));
    };
    const fs = fullscreenToggle(dlg, 'fg-lightbox--full');
    const num = el('span.fg-lb__num', { 'aria-hidden': 'true' });    // eindeutige Folien-ID, auch im Vollbild (Foliendurchsprache)
    const frame = el('div.fg-lb__frame', img, shapesSvg, shapesBox, num);
    fs.corner(frame, img);
    const selfB = el('button.btn.btn--small', { type: 'button', title: 'Selbst-Review an dieser Folie (D)' }, 'Selbst-Review');
    selfB.addEventListener('click', () => { const x = list[i]; dlg.close(); selfHere(x); });
    dlg.append(el('div.fg-lb', el('div.fg-lb__bar', prev, pos, next, el('span.fg-tools__grow'), selfB, fs, close),
      el('div.fg-lb__main', el('div.fg-lb__stage', frame), side)));
    let seq = 0;
    let changed = false;

    function show() {
      const x = list[i];
      const my = ++seq;
      pos.textContent = `${i + 1} / ${list.length}`;
      num.textContent = `#${x.id}`;
      num.title = `Folien-ID ${x.id} – eindeutig in Fundus (Suche: #${x.id})`;
      prev.disabled = i === 0; next.disabled = i === list.length - 1;
      img.src = withSrc(x.png) ?? x.preview ?? '';
      shownVersion = x.version; shapes = []; drawShapes();
      img.alt = x.title ?? x.slug;
      const set = setsOf().find((s) => String(s.id) === String(x.set_id)) ?? null;
      const links = el('div.row.fg-lb__links');
      /** Knöpfe PNG/HTML/Skript für die angezeigte Version (urls: {png, html, script}). */
      const drawLinks = (u) => links.replaceChildren(...kids(
        u.png ? el('a.btn', { href: withSrc(u.png), target: '_blank', rel: 'noopener' }, 'PNG öffnen') : null,
        u.html ? el('a.btn', { href: withSrc(u.html), target: '_blank', rel: 'noopener' }, 'HTML öffnen') : null,
        u.script ? el('a.btn', { href: withSrc(u.script), target: '_blank', rel: 'noopener', title: 'Erzeugendes Python-Skript' }, 'Skript') : null));
      drawLinks({ png: x.png, html: x.html });
      const stx = st.status[x.id] ?? st.status[String(x.id)];
      side.replaceChildren(...kids(
        stx?.stage ? el('div.fg-lb__stage-info', stageChip(stx, { long: true }), el('p.small.muted.fg-lb__why', stageWhy(stx))) : null,
        x.eyebrow ? el('span.label', x.eyebrow) : null,
        el('h3.fg-lb__title', x.title || x.slug),
        lockLineEl(x, 'fg-lb__lock'),
        el('div.row.fv-lb', favButton(x, ctx, (on) => { favSync(x.id, on); changed = true; drawTools(); }, 'btn')),
        tags(x, false),
        x.so_what ? el('p.secondary.fg-lb__sowhat', x.so_what) : null,
        el('p.small.muted', 'Sichtbarkeit, Sperre, Verschieben und Löschen: im Menü ⋯ der Folie (Inspector).'),
        dl([['Kennung', refWithCopy(ctx, `${x.slug} (#${x.id})`, `${st.project}/${set?.slug ?? 'main'}/${x.slug}`)], ['Foliensatz', set ? set.title || set.slug : null], ['Version', isNum(x.version) ? `${x.version} von ${x.versions}${isNum(x.current) ? ` (in diesem Deck; aktuell: ${x.current})` : ''}` : null],
          ['Stand', x.updated_at ? fmt.dateTime(x.updated_at.replace(' ', 'T')) : null], ['Grafiktypen', x.chart_types ?? null],
          ['Status', STATUS[x.status] ?? x.status ?? null], ['Format', x.size ?? null]]),
        links,
        el('div.fg-lb__versions', el('span.small.muted', 'Versionen werden geladen …')),
        slidePanel(x.id, ctx, () => { changed = true; }, (list2) => { if (my === seq) { shapes = list2; drawShapes(); } })));
      api(`/${x.id}`).then((d) => {
        if (my !== seq) return;
        const box = side.querySelector('.fg-lb__versions');
        const vs = arr(d.versions);
        const cur = vs.find((v) => v.n === x.version) ?? vs[vs.length - 1];
        if (cur?.urls) drawLinks(cur.urls);
        const decks = [...new Set(arr(d.decks).map((k) => k.deck))];
        const shown = el('p.small.muted.fg-ver__shown');
        const showLine = (v) => shown.replaceChildren(`Angezeigt: Version ${v.n}${v.n === (x.current ?? x.version) ? ' (aktuell)' : ''}${isNum(x.current) && v.n === x.version ? ' (in diesem Deck)' : ''}${v.created_at ? ` vom ${fmt.dateTime(v.created_at.replace(' ', 'T'))}` : ''}`);
        if (cur) showLine(cur);
        box.replaceChildren(...kids(
          decks.length ? el('p.small', el('strong', 'In Decks: '), decks.join(' · ')) : null,
          vs.length > 1 ? el('span.label', `Versionen (${vs.length})`) : null,
          vs.length > 1 ? shown : null,
          vs.length > 1 ? el('div.fg-vers', [...vs].reverse().map((v) => {
            const b = el('button.fg-ver', { type: 'button', title: `Version ${v.n} · ${v.created_at ?? ''}${v.palette ? ` · ${PALETTE[v.palette] ?? v.palette}` : ''}`, 'aria-pressed': String(v === cur) },
              v.urls?.preview ? el('img', { src: v.urls.preview, alt: '', loading: 'lazy' }) : null, el('span', `v${v.n}${v.palette ? ` · ${PALETTE[v.palette] ?? v.palette}` : ''}`));
            b.addEventListener('click', () => {
              img.src = withSrc(v.urls?.png) ?? v.urls?.preview ?? img.src;
              box.querySelectorAll('.fg-ver').forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
              if (v.urls) drawLinks(v.urls);
              showLine(v);
              shownVersion = v.n; drawShapes();
            });
            return b;
          })) : null));
      }).catch(() => { if (my === seq) side.querySelector('.fg-lb__versions').replaceChildren(el('span.small.muted', 'Versionen nicht ladbar.')); });
    }
    const go = (d) => { const j = i + d; if (j >= 0 && j < list.length) { i = j; show(); } };
    prev.addEventListener('click', () => go(-1));
    next.addEventListener('click', () => go(1));
    close.addEventListener('click', () => dlg.close());
    // Im Deck-Modus zeigt die Grossansicht Kopien der Folien: nach einer Änderung den Stand vom Server holen.
    dlg.addEventListener('close', () => { dlg.remove(); if (changed && alive) loadProject(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    dialogKeys(dlg, (e) => {   // am Dokument: auch wenn Safari den Fokus aus dem Dialog nimmt
      // Pfeiltasten blättern – nicht in Auswahlen und nicht beim Schreiben (Feedback-Feld, Notizen)
      if (e.target.closest?.('.seg, input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      if (e.key.toLowerCase() === 'd') { e.preventDefault(); selfB.click(); }
    });
    // Wischen auf der ganzen Bühne (iPad, Handy; im Vollbild auch auf dem Rand neben der Folie): nach links = nächste
    let touch = null;
    frame.parentElement.addEventListener('touchstart', (e) => {
      touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
    }, { passive: true });
    frame.parentElement.addEventListener('touchmove', (e) => { if (e.touches.length > 1) touch = null; }, { passive: true });
    frame.parentElement.addEventListener('touchend', (e) => {
      if (!touch || window.visualViewport?.scale > 1.05) { touch = null; return; }   // gezoomt: Wischen verschiebt das Bild
      const t = e.changedTouches[0], dx = t.clientX - touch.x, dy = t.clientY - touch.y;
      if (Math.abs(dx) > 50 && Math.abs(dx) > 1.5 * Math.abs(dy) && Date.now() - touch.t < 800) go(dx < 0 ? 1 : -1);
      touch = null;
    }, { passive: true });
    document.body.append(dlg);
    dlg.showModal();
    show();
    close.focus();
    if (full) fs.toggle();      // Klick auf das Folienbild: gleich ganzer Bildschirm
  }

  // neue Sortierung in der Seitenleiste: Foliensätze sofort in derselben Reihenfolge zeigen
  const onSort = (e) => { if (st.overview) { st.overview.project_sort = e.detail; if (st.project) drawTools(); } };
  window.addEventListener('fundus:project-sort', onSort);
  return () => { alive = false; window.removeEventListener('fundus:project-sort', onSort); document.removeEventListener('keydown', onKey); document.querySelector('dialog.fg-lightbox')?.remove(); settingsDlg.remove(); };
}

/* Grösse der Kacheln bzw. Zeilen (Dichte S/M/L), je Browser gemerkt */
const DENS_PX = { S: 170, M: 250, L: 420 };

/** Sperre als Zeile: tone 'other' | 'mine' | 'expired' – Inspektor, Grossansicht (u. a.). */
function lockLineEl(x, cls) {
  const i = lockInfo(x);
  if (!i) return null;
  const tone = i.expired ? 'expired' : i.mine ? 'mine' : 'other';
  return el('div.fg-lockline', { class: `${cls} ${cls}--${tone}`,
    title: i.expired ? 'Abgelaufene Sperre – freigeben über das Folienmenü oder die Kachel' : i.mine ? 'Deine Sperre' : `Gehalten von ${vorname(i.email)}` },
    lockLine(x));
}
function densityNow() { const px = tileSize(); return px <= 200 ? 'S' : px >= 380 ? 'L' : 'M'; }
function setDensity(v) { setTileSize(DENS_PX[v] ?? 250); document.documentElement.dataset.rows = v; }
const STAGE_SHORT = { conf: 'bestätigt', ok: 'geprüft', old: 'geändert', open: 'offen', dec: 'Entscheidung', un: 'ungeprüft', nosrc: 'ohne Quelle', na: 'kein Prüfbedarf' };
const ZOOM_KEY = 'fundus-tile-size';
function tileSize() { try { return Number(localStorage.getItem(ZOOM_KEY)) || 250; } catch { return 250; } }
function applyTileSize(px = tileSize()) {
  document.documentElement.style.setProperty('--fg-tile', `${px}px`);
  document.documentElement.dataset.tiles = px < 190 ? 'small' : px > 420 ? 'large' : 'normal';
}
function setTileSize(px) { try { localStorage.setItem(ZOOM_KEY, String(px)); } catch { /* privat */ } applyTileSize(px); }

function tile(x, open, { selected = false, focused = false, open: fb = null, status = null, onToggle, ctx = null, onFav, onBig, onReleaseExpired } = {}) {
  const lock = lockInfo(x);
  const lockCls = lock ? (lock.expired ? 'tile--locked-expired' : lock.mine ? 'tile--locked-mine' : 'tile--locked-other') : '';
  const t = el(`button.fg-tile${lockCls ? `.${lockCls}` : ''}`, { type: 'button', 'aria-label': `${KIND[x.kind] ?? x.kind}: ${x.title ?? x.slug}` });
  const fig = el('span.fg-tile__img');
  if (x.preview) fig.append(el('img', { src: x.preview, alt: '', loading: 'lazy', decoding: 'async', width: 640, height: 360 }));
  else fig.append(el('span.small.muted', 'keine Vorschau'));
  if (x.slot) fig.append(el('span.fg-tile__slot', x.slot));
  t.append(fig);
  t.append(el('span.fg-tile__title', { title: x.title ?? x.slug }, x.title || x.slug));
  t.append(tags(x, true));
  t.addEventListener('click', open);
  if (onBig) {        // Klick auf das Bild: Folie gleich im Vollbild; Klick auf Titel/Angaben: Inspector
    fig.title = 'Folie im Vollbild (F)';
    fig.addEventListener('click', (e) => { e.stopPropagation(); onBig(); });
  }
  const box = el('input.fg-check__box', { type: 'checkbox', checked: selected, 'aria-label': `${x.title ?? x.slug} markieren` });
  box.addEventListener('click', (e) => { onToggle?.(box.checked, e.shiftKey); });
  const wrap = el('div.fg-tile-wrap', { role: 'listitem',
    class: `fg-tile-wrap${selected ? ' fg-tile-wrap--sel' : ''}${focused ? ' is-focus' : ''}${lock ? ' fg-tile-wrap--locked' : ''}` },
    t, tileSymbols(x, status), favButton(x, ctx, onFav), el('label.fg-check', { title: 'Für eine Prüfung markieren' }, box));
  if (lock) {
    const tone = lock.expired ? 'expired' : lock.mine ? 'mine' : 'other';
    const b = lock.expired
      ? el('button.fg-lock-badge.fg-lock-badge--expired', { type: 'button', title: 'Abgelaufene Sperre lösen – jetzt freigegeben (nur abgelaufene)', 'aria-label': 'Abgelaufene Sperre lösen' }, '🔒 abgelaufen – lösen')
      : el(`span.fg-lock-badge.fg-lock-badge--${tone}`, { title: lock.mine ? 'Deine Sperre – Auschecken/Einchecken/Lösen über das Folienmenü' : `Gehalten von ${vorname(lock.email)} – seit ${lock.since}` }, lockBadgeText(x));
    if (lock.expired) b.addEventListener('click', (e) => { e.stopPropagation(); onReleaseExpired?.(x); });
    wrap.append(b);
  }
  if (x.team?.new_from) wrap.append(el('span.tile__new', { title: `Neue Version von ${vorname(x.team.new_from)} – siehe Abgleich` }, `● neu von ${vorname(x.team.new_from)}`));
  return wrap;
}
function tags(x, compact) {
  const row = el('span.fg-tags');
  row.append(badge(KIND[x.kind] ?? x.kind, 'outline'));
  if (x.team?.state === 'draft') row.append(badge('Entwurf', 'muted'));
  else if (x.team?.state === 'conflict') row.append(badge('Konflikt', 'muted'));
  if (x.otherSet) row.append(el('span.fg-tag', { title: `Diese Folie gehört zum Foliensatz ${x.otherSet}; das Deck verwendet sie.` }, `aus ${x.otherSet}`));
  if (isNum(x.versions) && x.versions > 1) row.append(el('span.fg-tag', { title: `${x.versions} Versionen` }, `v${x.version ?? x.versions} von ${x.versions}`));
  const d = DENSITY[x.density];
  if (d && (x.density !== 'OK' || !compact)) row.append(el('span.fg-tag', { title: `Dichteprüfung: ${x.density}` }, mark(d[0]), d[1]));
  if (x.locked && !compact) row.append(el('span.fg-tag.fg-tag--lock', { title: `gesperrt seit ${lockWhen(x.locked)}` }, icon('ic-lock', 'fg-lock__icon'), 'gesperrt'));
  if (x.visibility === 'internal') row.append(badge(`nur im Projekt${x.sharing ? ' · eigene' : ''}`, 'warning'));
  else if (x.sharing) row.append(badge('für alle · eigene', 'outline'));
  if (!compact && x.palette) row.append(el('span.fg-tag', PALETTE[x.palette] ?? x.palette));
  return row;
}
