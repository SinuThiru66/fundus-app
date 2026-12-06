/**
 * Entscheidungs-Inbox der Prüfungen (0.3, #pruefungen?t=entscheiden|offen|erledigt): links die Liste der Prüfpunkte
 * (Folie, Kurztext, wer, Alter – rot ab 14 Tagen), rechts das Detail mit Folienvorschau (Markierungen von Gemini oder
 * Personen darüber), dem Text des Prüfers, dem Vorschlag der Session und den Knöpfen Übernehmen (A), Ablehnen (R),
 * eigene Vorgabe (E); J/K wechseln den Punkt, X markiert. Nach einer Entscheidung springt die Liste zum nächsten Punkt.
 *
 * Antworten gehen heute über POST /api/feedback {id, action: 'reopen', instruction}: der Punkt ist wieder offen und die
 * nächste Session setzt die Vorgabe um. Stapel „wie vorgeschlagen“: decideMany() – sobald die API einen Sammelaufruf
 * kennt, nur dort umstellen (BULK). Das Alter kommt aus created_at (oder aus `age_days`, wenn die API es liefert).
 *
 * 0.3.6 (Mockup 05): die Liste ist eine dichte Tabelle, gruppiert je Folie (Notizen „Zum ganzen Satz“ oben als eigene Gruppe);
 * Filter „Von: Alle · Falk (Selbst-Review) · Personen · Gemini“ und Auswahl des Selbst-Reviews – ist auf eine Quelle
 * gefiltert, fällt die Spalte „Von“ weg. Gewicht als Zeichen vor dem Text (! Fehler, ◇ Anregung). Eigene Notizen
 * (source 'owner') haben kein Übernehmen/Ablehnen, sondern Bearbeiten (E) und Zurückziehen (Z), solange sie offen sind
 * (POST /api/feedback {id, action: 'edit' | 'withdraw'}), und „Im Selbst-Review öffnen“; was die Session sieht, steht
 * zugeklappt unter „Für Sessions ▸“. Gestrichene Folien erscheinen unter „Erledigt“ als „gestrichen“.
 */
import { el, emptyNote, badge, confirmDialog } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { api, statusBadge, copyText } from './review-ui.js';
import { sessionOrder } from './selbstreview-uebersicht.js';
import { anchor, shapeNode, newSvg, isShape } from './shapes.js';
import { openViewer } from './viewer.js';

const arr = (v) => (Array.isArray(v) ? v : []);
export const STALE_DAYS = 14;
const DAY = 86400000;
/** Sammelaufruf der API, sobald es ihn gibt, z. B. { path: '/api/feedback', body: (ids, instr) => ({ action: 'reopen_many', ids, instruction: instr }) }. */
const BULK = { path: '/api/feedback', body: (ids) => ({ action: 'accept', ids }) };   // „wie vorgeschlagen“ in einem Aufruf (0.3, reviews.accept_as_proposed)

const utc = (ts) => (ts ? new Date(`${String(ts).replace(' ', 'T')}Z`) : null);
export const ageDays = (d) => (typeof d.age_days === 'number' ? d.age_days : d.created_at ? (Date.now() - utc(d.created_at).getTime()) / DAY : 0);
export const isStale = (d) => (typeof d.stale === 'boolean' ? d.stale : ageDays(d) > STALE_DAYS);
function ageText(d, at = d.created_at) {
  const ms = Date.now() - (utc(at)?.getTime() ?? Date.now());
  const h = ms / 3600000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60000))} Min.`;
  if (h < 24) return `${Math.round(h)} Std.`;
  const dd = Math.floor(h / 24);
  return dd === 1 ? '1 Tag' : `${dd} Tage`;
}
const stamp = (ts) => {
  const d = utc(ts);
  return d ? `${d.toLocaleDateString('de-CH', { day: 'numeric', month: 'numeric' })} ${d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' })}` : '';
};
const WHO = { ai: 'Gemini', person: 'Person', owner: 'Falk' };
const TOOL = { rect: 'Rahmen', ellipse: 'Kreis', arrow: 'Pfeil', pen: 'Skizze', text: 'Text auf der Folie' };
const VERDICT_WORD = { ok: 'Passt', fix: 'Überarbeiten', cut: 'Gestrichen' };
const pad2 = (n) => String(n).padStart(2, '0');
const accepted = (d) => `Wie vorgeschlagen umsetzen: ${d.resolution}`;
const REJECTED = 'Vorschlag abgelehnt: nicht umsetzen, die Folie bleibt so. Den Punkt als zurückgewiesen schliessen.';

/** Punkte flach aus GET /api/feedback (gruppiert je Folie) und die Notizen zum ganzen Satz (set_notes); Folien im
 *  Papierkorb fallen weg – ausser dem Punkt „gestrichen“ eines Selbst-Reviews. key: id oder (Pseudo-Punkt) Folie+Prüfung. */
export function flatten(fb) {
  const sets = arr(fb?.set_notes).map((d) => ({ ...d, key: String(d.id),
    slide: { ref: `${d.project ?? ''}/`, title: `Zum ganzen Satz „${d.scope_label ?? d.review_title ?? ''}“`, set: true } }));
  const slides = arr(fb?.slides).flatMap((s) => arr(s.items)
    .filter((d) => !String(s.ref).startsWith('_trash/') || d.target?.kind === 'trash')
    .map((d) => ({ ...d, key: d.id != null ? String(d.id) : `n${d.exhibit}-${d.review}`, slide: s })));
  return [...sets, ...slides];
}
export const isCut = (d) => d.target?.kind === 'trash';
const SOURCES = [{ v: 'all', l: 'Alle' }, { v: 'owner', l: 'Falk (Selbst-Review)' }, { v: 'person', l: 'Personen' }, { v: 'ai', l: 'Gemini' }];

/** Titel von Projekten und Foliensätzen aus GET /api/exhibits (für den Pfad über dem Detail). */
export function nameIndex(overview) {
  const p = new Map(), s = new Map();
  for (const x of arr(overview?.projects)) {
    p.set(x.project, x.title || x.project);
    for (const y of arr(x.sets)) s.set(`${x.project}/${y.slug}`, y.title || y.slug);
  }
  return { project: (k) => p.get(k) ?? k, set: (pk, sk) => s.get(`${pk}/${sk}`) ?? sk };
}

/** Mehrere Entscheidungen auf einmal (ein Aufruf, wenn die API es kann; sonst nacheinander). */
async function decideMany(items, instr) {
  if (BULK) {
    try { await api(BULK.path, BULK.body(items.map((d) => d.id), items.map(instr))); return { ok: items.length, failed: [] }; }
    catch (e) { return { ok: 0, failed: items.map((d) => ({ d, e })) }; }
  }
  const failed = [];
  for (const d of items) {
    try { await api('/api/feedback', { id: d.id, action: 'reopen', instruction: instr(d) }); } catch (e) { failed.push({ d, e }); }
  }
  return { ok: items.length - failed.length, failed };
}

/**
 * mount(body, ctx, {tab, items, names, reviews, onChange, setHint}) – zeichnet Filter, Tabelle + Detail; onChange() lädt Zahlen
 * und Listen neu, setHint(text) setzt die Tastenzeile im Kopf. Gibt {destroy, update(items), editing()} zurück.
 */
export function mount(body, ctx, { tab, items, names, reviews = [], onChange, setHint }) {
  const decide = tab === 'entscheiden';
  const st = { all: [], items: [], sel: null, marked: new Set(), sort: 'new', busy: false, source: 'all', review: 'all', edit: null,
    extra: new Map() };     // review id → pseudo-points „Überarbeiten ohne Notiz“ (the server lists them only per review)
  const filters = el('div.ib-filters');
  const listBox = el('div.ib-items.ib-items--table', { role: 'listbox', 'aria-label': 'Prüfpunkte', tabindex: '0' });
  const tools = el('div.ib-tools');
  const detail = el('section.ib-detail', { 'aria-live': 'polite' });
  body.replaceChildren(filters, el('div.ib-split.ib-split--table', el('div.ib-list', tools, listBox), detail));
  const reviewOf = (id) => arr(reviews).find((r) => String(r.id) === String(id)) ?? null;

  const sorters = {
    new: (a, b) => String(b.created_at).localeCompare(String(a.created_at)),
    old: (a, b) => String(a.created_at).localeCompare(String(b.created_at)),
    project: (a, b) => String(a.slide.ref).localeCompare(String(b.slide.ref)) || String(b.created_at).localeCompare(String(a.created_at)),
    done: (a, b) => String(b.resolved_at ?? '').localeCompare(String(a.resolved_at ?? '')),
  };
  if (tab === 'erledigt') st.sort = 'done';

  const passes = (d) => (st.source === 'all' || d.source === st.source) && (st.review === 'all' || String(d.review) === String(st.review));
  /** Gruppen je Folie (Satz-Notizen zuerst), in der Gruppe nach Anlegen nummeriert; Gruppen nach der gewählten Sortierung. */
  function grouped(list) {
    const groups = new Map();
    for (const d of [...list].sort(sorters[st.sort])) {
      const k = d.slide.set ? `set:${d.review}` : `ex:${d.slide.exhibit ?? d.exhibit}:${d.review_mode === 'self' ? d.review : ''}`;
      if (!groups.has(k)) groups.set(k, { key: k, set: !!d.slide.set, slide: d.slide, items: [] });
      groups.get(k).items.push(d);
    }
    const out = [...groups.values()].sort((a, b) => Number(b.set) - Number(a.set));
    for (const g of out) {
      g.items.sort((a, b) => (a.id ?? 1e12) - (b.id ?? 1e12));
      let n = 0;
      g.items.forEach((d) => { d.num = d.id == null ? '–' : g.set ? `S${++n}` : String(++n); });
    }
    return out;
  }
  const withExtra = (list) => (tab === 'offen' ? [...list, ...[...st.extra.values()].flat()] : list);
  function update(next) {
    st.base = arr(next);
    st.all = withExtra(st.base);
    applyFilter();
  }
  /** Offen + ein Selbst-Review gewählt: dessen Folien mit „Überarbeiten“ ohne Notiz als Punkte „wartet auf dich“ dazuholen. */
  async function loadPseudo(id) {
    if (tab !== 'offen' || id === 'all') return;
    try {
      const fb = await api(`/api/feedback?review=${encodeURIComponent(id)}&status=open&source=owner`);
      st.extra.set(String(id), flatten(fb).filter((d) => d.needs_owner_input));
      st.all = withExtra(st.base ?? []);
      applyFilter();
    } catch { /* ohne Pseudo-Punkte */ }
  }
  function applyFilter() {
    const groups = grouped(st.all.filter(passes));
    st.groups = groups;
    st.items = groups.flatMap((g) => g.items);
    st.marked = new Set([...st.marked].filter((k) => st.items.some((d) => d.key === k)));
    if (!st.items.some((d) => d.key === st.sel)) { st.sel = st.items[0]?.key ?? null; st.edit = null; }
    draw();
  }
  const cur = () => st.items.find((d) => d.key === st.sel) ?? null;
  const idx = () => st.items.findIndex((d) => d.key === st.sel);

  function drawFilters() {
    const count = (v) => st.all.filter((d) => v === 'all' || d.source === v).length;
    const seg = (opts, val, set, label) => el('div.seg.ib-seg', { role: 'radiogroup', 'aria-label': label }, opts.map((o) => {
      const b = el('button.seg__btn', { type: 'button', role: 'radio', 'aria-checked': String(String(o.v) === String(val)) }, o.l,
        o.n !== undefined ? el('span.count', String(o.n)) : null);
      b.addEventListener('click', () => set(o.v));
      return b;
    }));
    const von = seg(SOURCES.map((o) => ({ ...o, n: o.v === 'all' ? undefined : count(o.v) })), st.source, (v) => { st.source = v; if (v !== 'all' && v !== 'owner') st.review = 'all'; applyFilter(); }, 'Von');
    von.dataset.tour = 'inbox-von';
    const selfIds = [...new Set(st.all.filter((d) => d.review_mode === 'self' && d.review).map((d) => String(d.review)))];
    const selfOpts = selfIds.map((id) => {
      const r = reviewOf(id);
      const date = r?.created_at ? new Date(`${String(r.created_at).replace(' ', 'T')}Z`).toLocaleDateString('de-CH', { day: 'numeric', month: 'short' }) : '';
      return { v: id, l: `${r?.scope_label ?? r?.title ?? `Selbst-Review ${id}`}${date ? ` · ${date}` : ''}` };
    });
    const r = st.review !== 'all' ? reviewOf(st.review) : null;
    const order = r ? el('button.btn.btn--small', { type: 'button', title: 'Den Satz für eine Claude-Session in die Zwischenablage' }, 'Auftrag für Session kopieren') : null;
    order?.addEventListener('click', () => copyText(sessionOrder(r), ctx.toast));
    filters.replaceChildren(...[el('span.ib-flbl', 'Von'), von,
      selfOpts.length && (st.source === 'all' || st.source === 'owner') ? el('span.ib-flbl', 'Selbst-Review') : null,
      selfOpts.length && (st.source === 'all' || st.source === 'owner') ? seg([...selfOpts, { v: 'all', l: 'alle' }], st.review, (v) => { st.review = v; applyFilter(); loadPseudo(v); }, 'Selbst-Review') : null,
      el('span.ib-grow'), order].filter(Boolean));
    setHint?.(st.source === 'owner' ? 'Eigene Notizen: E bearbeiten · Z zurückziehen · J/K nächster' : null);
  }

  function drawTools() {
    const sort = el('select.ib-sort', { 'aria-label': 'Sortieren' },
      ...(tab === 'erledigt' ? [['done', 'Zuletzt erledigt']] : [['new', 'Neueste zuerst'], ['old', 'Älteste zuerst'], ['project', 'Nach Projekt']])
        .map(([v, l]) => el('option', { value: v, selected: v === st.sort }, l)));
    sort.addEventListener('change', () => { st.sort = sort.value; applyFilter(); });
    const n = st.marked.size;
    const markable = st.items.filter((d) => d.id != null);
    const all = decide ? el('input', { type: 'checkbox', 'aria-label': 'Alle markieren', checked: n > 0 && n === markable.length, disabled: !markable.length }) : null;
    all?.addEventListener('change', () => { if (all.checked) markable.forEach((d) => st.marked.add(d.key)); else st.marked.clear(); draw(); });
    if (all) all.indeterminate = n > 0 && n < markable.length;
    const withProposal = st.items.filter((d) => st.marked.has(d.key) && d.resolution && d.id != null);
    const bulk = decide && n ? el('button.btn.btn--primary.btn--small', { type: 'button', disabled: !withProposal.length || st.busy,
      title: withProposal.length < n ? `${n - withProposal.length} markierte ohne Vorschlag werden übersprungen` : 'Für alle markierten den Vorschlag der Session übernehmen' },
    `${fmt.int(withProposal.length)} markierte wie vorgeschlagen`) : null;
    bulk?.addEventListener('click', () => bulkAccept(withProposal));
    const stale = st.items.filter(isStale).length;
    if (bulk) {
      const clear = el('button.btn.btn--ghost.btn--small', { type: 'button', 'aria-label': 'Markierung aufheben', title: 'Markierung aufheben' }, '✕');
      clear.addEventListener('click', () => { st.marked.clear(); draw(); });
      tools.replaceChildren(all, el('span.ib-tools__lbl', `${fmt.int(n)} markiert`), el('span.ib-grow'), bulk, clear);
      return;
    }
    tools.replaceChildren(...[all, el('label.ib-tools__lbl', 'Sortieren: ', sort),
      stale && tab !== 'erledigt' ? el('span.ib-stale', { title: `älter als ${STALE_DAYS} Tage` }, `${fmt.int(stale)} älter als ${STALE_DAYS} Tage`) : null,
      el('span.ib-grow'), el('span.ib-tools__lbl', fmt.plural(st.items.length, 'Punkt', 'Punkte'))].filter(Boolean));
  }

  const showVon = () => st.source === 'all';
  const statusText = (d) => (isCut(d) ? 'gestrichen' : ({ incorporated: 'eingearbeitet', answered: 'beantwortet', rejected: 'zurückgewiesen', withdrawn: 'zurückgezogen' }[d.status] ?? d.status));
  function statusCell(d) {
    if (d.needs_owner_input) return badge('wartet auf dich', 'danger');
    if (isCut(d)) return badge('gestrichen', 'outline');
    return statusBadge(d.status);
  }
  function row(d) {
    const selected = d.key === st.sel;
    const box = decide ? el('input.ib-item__check', { type: 'checkbox', checked: st.marked.has(d.key), 'aria-label': 'Markieren', disabled: d.id == null }) : null;
    box?.addEventListener('click', (e) => e.stopPropagation());
    box?.addEventListener('change', () => { if (box.checked) st.marked.add(d.key); else st.marked.delete(d.key); drawTools(); });
    const ask = decide ? (d.resolution || d.text) : tab === 'erledigt' ? (isCut(d) ? d.text : (d.resolution || d.text)) : d.text;
    const age = tab === 'erledigt' ? el('td.ib-t__age', { title: `erledigt ${stamp(d.resolved_at)}` }, ageText(d, d.resolved_at))
      : el('td.ib-t__age', { class: `ib-t__age${isStale(d) ? ' ib-red' : ''}`, title: d.created_at ? `angelegt ${stamp(d.created_at)}` : '' }, d.created_at ? ageText(d) : '');
    const r = el('tr.ib-row', { role: 'option', 'aria-selected': String(selected), data: { key: d.key } },
      decide ? el('td.ib-t__chk', box) : null,
      el('td.ib-t__n', d.num ?? ''),
      showVon() ? el('td.ib-t__von', { title: d.author || WHO[d.source] }, d.source === 'owner' ? 'Falk' : (d.author || WHO[d.source])) : null,
      el('td.ib-t__tx', { title: ask }, el('span.ib-wt', { title: d.weight === 'suggestion' ? 'Anregung' : 'Fehler' }, d.weight === 'suggestion' ? '◇' : '!'), ask),
      age, el('td', statusCell(d)));
    r.addEventListener('click', () => { if (st.sel !== d.key) { st.sel = d.key; st.edit = null; markSel(); drawDetail(); } });
    return r;
  }

  function markSel() {
    listBox.querySelectorAll('.ib-row').forEach((r) => r.setAttribute('aria-selected', String(r.dataset.key === st.sel)));
    listBox.querySelector(`.ib-row[data-key="${CSS.escape(st.sel ?? '')}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function draw() {
    drawFilters();
    drawTools();
    if (!st.items.length) {
      listBox.replaceChildren(emptyNote(decide ? 'Nichts zu entscheiden.' : tab === 'offen' ? 'Keine offenen Prüfpunkte.' : 'Noch nichts erledigt.'));
    } else {
      const cols = (decide ? 1 : 0) + (showVon() ? 5 : 4);
      const groupLabel = (g) => { const pos = g.items[0]?.position ?? g.slide.position; return g.set ? g.slide.title : `${pos ? `${pad2(pos)} · ` : ''}${g.slide.title || g.slide.ref}`; };
      listBox.replaceChildren(el('table.ib-t', { class: `ib-t${showVon() ? '' : ' ib-t--novon'}${decide ? ' ib-t--chk' : ''}` },
        el('colgroup', decide ? el('col.ib-c--chk') : null, el('col.ib-c--n'), showVon() ? el('col.ib-c--von') : null, el('col'), el('col.ib-c--age'), el('col.ib-c--st')),
        el('thead', el('tr', decide ? el('th', '') : null, el('th', '#'), showVon() ? el('th', 'Von') : null, el('th', 'Punkt'), el('th', 'Alter'), el('th', 'Status'))),
        el('tbody', st.groups.flatMap((g) => [el('tr.ib-grp', el('td', { colspan: String(cols), title: g.slide.ref }, groupLabel(g))), ...g.items.map(row)]))));
    }
    drawDetail();
  }

  function preview(d) {
    const s = d.slide;
    const frame = el('div.ib-prev', s.preview ? el('img', { src: s.preview, alt: '', loading: 'lazy' }) : el('span.small.muted', 'keine Vorschau'));
    if (isShape(d.shape)) {
      const svg = newSvg();
      const own = d.source === 'owner';
      svg.append(shapeNode(d.shape, `shape${d.source === 'ai' ? ' shape--ai' : ''}${own ? ' shape--own' : ''}`));
      const a = anchor(d.shape);
      frame.append(svg, own ? el('span.ib-ownpin', { style: { left: `${a.x * 100}%`, top: `${a.y * 100}%` } }, d.num ?? '•')
        : el('span.ib-pin', { class: `ib-pin${d.source === 'ai' ? ' ib-pin--ai' : ''}`, style: { left: `${a.x * 100}%`, top: `${a.y * 100}%` } }, d.author || WHO[d.source]));
    }
    frame.addEventListener('click', () => { if (s.png || s.preview) openViewer([{ png: s.png || s.preview, preview: s.preview, title: s.title || s.ref, sub: `${s.ref} · v${s.current_version}` }], 0); });
    frame.title = 'Gross ansehen';
    return el('div.ib-prevwrap', frame,
      isShape(d.shape) && d.version !== s.current_version ? el('p.ib-note', `Markierung an v${d.version}, die Vorschau zeigt v${s.current_version}.`) : null);
  }

  /** Detail einer eigenen Notiz (Mockup 05): Bearbeiten/Zurückziehen statt Übernehmen/Ablehnen, Kurzfakten, JSON zugeklappt. */
  function ownDetail(d) {
    const s = d.slide;
    const r = d.review ? reviewOf(d.review) : null;
    const open = d.status === 'open' && d.id != null && !isCut(d);
    const pos = d.position ?? s.position;
    const where = d.slide.set ? 'Zum ganzen Satz' : `${pos ? `Folie ${pos}` : 'Folie'}${d.version ? ` · zu v${d.version}` : ''}`;
    const go = d.review && d.review_mode === 'self' ? el('a.btn.btn--small', { href: `#selbstreview?r=${d.review}${d.slide.set ? '' : `&e=${d.exhibit}`}` }, 'Im Selbst-Review öffnen') : null;
    const editB = open ? el('button.btn.btn--small', { type: 'button' }, 'Bearbeiten', el('kbd.ib-kbd', 'E')) : null;
    const wdB = open ? el('button.btn.btn--small', { type: 'button' }, 'Zurückziehen', el('kbd.ib-kbd', 'Z')) : null;
    editB?.addEventListener('click', () => startEdit(d));
    wdB?.addEventListener('click', () => withdraw(d));
    const headRow = el('div.ib-ownhead', el('span.ib-ownhead__lbl', `${d.id != null ? `F-${d.id} · ` : ''}${where}`),
      el('span.badge.ib-badge--own', d.needs_owner_input ? 'Urteil ohne Notiz' : 'Deine Notiz'), d.needs_owner_input ? badge('wartet auf dich', 'danger') : isCut(d) ? badge('gestrichen', 'outline') : statusBadge(d.status),
      el('span.ib-grow'));
    const acts = go || editB ? el('div.ib-actions', go, editB, wdB) : null;
    let text;
    if (st.edit === d.key) {
      const ta = el('textarea.input.ib-edit', { rows: 4, 'aria-label': 'Notiz bearbeiten' });
      ta.value = d.text ?? '';
      let weight = d.weight === 'suggestion' ? 'suggestion' : 'error';
      const wbtn = (v, l) => { const b = el('button.seg__btn', { type: 'button', role: 'radio', 'aria-checked': String(weight === v) }, l); b.addEventListener('click', () => { weight = v; wseg.querySelectorAll('button').forEach((x, i) => x.setAttribute('aria-checked', String((i === 0 ? 'error' : 'suggestion') === weight))); }); return b; };
      const wseg = el('div.seg', { role: 'radiogroup', 'aria-label': 'Gewicht' }, wbtn('error', 'Fehler'), wbtn('suggestion', 'Anregung'));
      const save = el('button.btn.btn--primary.btn--small', { type: 'button' }, 'Speichern');
      const cancel = el('button.btn.btn--small', { type: 'button' }, 'Abbrechen');
      save.addEventListener('click', () => saveEdit(d, ta.value, weight));
      cancel.addEventListener('click', () => { st.edit = null; drawDetail(); });
      ta.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save.click(); }
        if (e.key === 'Escape') { e.preventDefault(); cancel.click(); }
      });
      text = el('div.ib-editbox', ta, el('div.ib-actions', wseg, el('span.ib-grow'), el('span.ib-note', '⌘↵ speichern · Esc abbrechen'), cancel, save));
      setTimeout(() => { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); });
    } else {
      text = el('blockquote.ib-quote', d.text || '–');
    }
    const art = isCut(d) ? 'Folie in den Papierkorb gelegt' : `${isShape(d.shape) ? `Markierung (${TOOL[d.shape.tool] ?? d.shape.tool})` : 'Notiz'} · ${d.weight === 'suggestion' ? 'Anregung' : 'Fehler'}`;
    const session = d.needs_owner_input ? 'fragt nach, statt zu raten' : isCut(d) ? 'nichts zu tun – die Folie liegt im Papierkorb'
      : d.status === 'open' ? 'sichtbar seit dem Speichern; noch nicht übernommen'
        : d.status === 'in_progress' ? `in Arbeit${d.claimed_by ? ` von ${d.claimed_by}` : ''}${d.claimed_at ? ` seit ${stamp(d.claimed_at)}` : ''} – nur noch ein Nachtrag möglich`
          : `${statusText(d)}${d.resolved_version ? ` in v${d.resolved_version}` : ''}${d.resolution && !isCut(d) ? `: ${d.resolution}` : ''}`;
    const kv = [['Art', art], r ? ['Selbst-Review', `${r.scope_label ?? r.title}${r.created_at ? `, ${fmt.date(String(r.created_at).replace(' ', 'T'))}` : ''}${pos ? `, Folie ${pos} von ${r.slides}` : ''}`] : null,
      d.slide_verdict ? ['Urteil zur Folie', VERDICT_WORD[d.slide_verdict] ?? d.slide_verdict] : null, ['Session', session]].filter(Boolean);
    const json = Object.fromEntries(Object.entries(d).filter(([k]) => !['slide', 'key', 'num'].includes(k)));
    const nachtrag = d.status === 'in_progress' ? ownInstruction(d, 'Nachtrag für die Session … (E)', 'Nachtrag senden') : null;
    return [headRow, d.slide.set ? null : el('h2.ib-title', s.title || s.ref), acts, d.slide.set ? null : preview(d), text,
      el('dl.ib-kv', kv.flatMap(([k, v]) => [el('dt', k), el('dd', v)])), nachtrag,
      el('details.ib-json', el('summary', 'Für Sessions ▸ was ', el('code', 'fundus_feedback'), ' liefert (Text, Markierung, overlay_png)'),
        el('pre', JSON.stringify(json, null, 2)))];
  }
  function ownInstruction(d, placeholder, label) {
    const own = el('input.input.ib-own', { type: 'text', placeholder, 'aria-label': 'Eigene Vorgabe' });
    const send = el('button.btn', { type: 'button' }, label);
    send.addEventListener('click', () => { const v = own.value.trim(); if (!v) { own.focus(); return; } answer(d, v, 'Nachtrag gesendet'); });
    own.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send.click(); } if (e.key === 'Escape') own.blur(); });
    return el('div.ib-actions', own, send);
  }

  function drawDetail() {
    const d = cur();
    if (!d) { detail.replaceChildren(emptyNote(st.items.length ? 'Punkt wählen.' : 'Hier erscheint der gewählte Punkt.')); return; }
    if (d.source === 'owner') { detail.replaceChildren(...ownDetail(d).filter(Boolean)); return; }
    const s = d.slide;
    const [p, set, slug] = String(s.ref).split('/');
    const crumbs = el('div.ib-crumbs', el('a', { href: `#folien?p=${encodeURIComponent(p)}` }, names.project(p)), ' › ', names.set(p, set), ' › ', slug,
      ` · v${d.version} · ${d.author || WHO[d.source]} ${stamp(d.created_at)}`,
      d.resolved_by && decide ? ` · Session ${d.resolved_by} fragt` : '');
    const who = d.source === 'ai' ? 'Gemini' : (d.author || 'Person');
    const t = d.target;
    const reviewer = el('div.ib-block',
      el('div.ib-block__lbl', who, d.weight === 'suggestion' ? ' · Anregung' : '', d.severity ? ` · ${({ high: 'hoch', medium: 'mittel', low: 'niedrig' })[d.severity]}` : ''),
      t ? el('div.ib-block__sub', t.kind === 'document' ? `Quelle: ${t.title || t.url || `#${t.id}`}` : `${t.label ?? t.name ?? `${t.kind} ${t.id}`}${t.value !== undefined ? ` · ${t.value}${t.unit ? ` ${t.unit}` : ''}` : ''}`) : null,
      el('p', d.text || '–'),
      d.note ? el('p.ib-block__note', d.note) : null,
      d.conflict ? el('p.ib-block__note', d.conflict) : null);
    const blocks = [reviewer];
    if (d.resolution) {
      blocks.push(el('div.ib-block.ib-block--prop',
        el('div.ib-block__lbl', decide ? 'Vorschlag der Session' : `Antwort der Session · ${statusText(d)}${d.resolved_version ? ` (v${d.resolved_version})` : ''}`),
        el('p', d.resolution)));
    }
    if (d.instruction) blocks.push(el('div.ib-block', el('div.ib-block__lbl', 'Deine Vorgabe'), el('p', d.instruction)));
    if (d.status === 'in_progress') blocks.push(el('p.ib-note', `In Arbeit${d.claimed_by ? ` von ${d.claimed_by}` : ''}${d.claimed_at ? ` seit ${stamp(d.claimed_at)}` : ''}.`));

    const own = el('input.input.ib-own', { type: 'text', placeholder: decide ? 'Eigene Vorgabe … (E)' : tab === 'offen' ? 'Vorgabe für die nächste Session … (E)' : 'Was noch fehlt … (E)', 'aria-label': 'Eigene Vorgabe' });
    const send = el('button.btn', { type: 'button' }, decide ? 'Vorgabe senden' : tab === 'offen' ? 'Vorgabe ergänzen' : 'Wieder öffnen');
    send.addEventListener('click', () => { const v = own.value.trim(); if (!v) { own.focus(); return; } answer(d, v, decide ? 'Vorgabe gesendet' : tab === 'offen' ? 'Vorgabe ergänzt' : 'Wieder geöffnet'); });
    own.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send.click(); } if (e.key === 'Escape') own.blur(); });
    let actions;
    if (decide) {
      const take = el('button.btn.btn--primary', { type: 'button', disabled: !d.resolution, title: d.resolution ? '' : 'Kein Vorschlag – bitte eigene Vorgabe' }, 'Übernehmen ', el('kbd.ib-kbd', 'A'));
      const rej = el('button.btn', { type: 'button' }, 'Ablehnen ', el('kbd.ib-kbd', 'R'));
      take.addEventListener('click', () => accept(d));
      rej.addEventListener('click', () => reject(d));
      actions = el('div.ib-actions', take, rej, own, send);
    } else {
      actions = el('div.ib-actions', own, send);
    }
    const hint = el('p.ib-note', decide
      ? 'Nach der Entscheidung springt die Liste zum nächsten Punkt. Die nächste Session erhält die Antwort und rendert die Folie neu.'
      : tab === 'offen' ? 'Offene Punkte arbeitet die nächste Session ab („Schau dir das Feedback zu den Folien an und verarbeite es“). Eine Vorgabe gibt ihr die Richtung.'
        : 'Wieder öffnen: der Punkt geht mit deiner Vorgabe an die nächste Session.');
    detail.replaceChildren(crumbs, el('h2.ib-title', s.title || s.ref),
      el('div.ib-grid', preview(d), el('div.ib-side', ...blocks, statusRow(d))), actions, hint);
  }
  const statusRow = (d) => el('div.ib-status', statusBadge(d.status), d.weight === 'suggestion' ? badge('Anregung', 'outline') : null,
    el('a.small', { href: `#pruefungen?r=${d.review}`, hidden: !d.review }, 'Zur Prüfung ›'));

  /* ------------------------------------------------------------ eigene Notizen: bearbeiten, zurückziehen */
  function startEdit(d) {
    if (!d || d.source !== 'owner' || d.status !== 'open' || d.id == null || isCut(d)) return false;
    st.edit = d.key; drawDetail(); return true;
  }
  async function saveEdit(d, text, weight) {
    const t = String(text ?? '').trim();
    if (!t) return;
    try {
      const out = await api('/api/feedback', { id: d.id, action: 'edit', text: t, weight });
      Object.assign(d, { text: out.text ?? t, weight: out.weight ?? weight });
      st.edit = null;
      ctx.toast('Notiz geändert – die Session sieht die neue Fassung.');
      draw(); onChange?.();
    } catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 6000); }
  }
  async function withdraw(d) {
    if (!d || d.source !== 'owner' || d.status !== 'open' || d.id == null || isCut(d)) return;
    if (!await confirmDialog({ title: 'Notiz zurückziehen?', text: `„${(d.text ?? '').slice(0, 140)}“ – die Session bekommt den Punkt nicht mehr.`, confirmLabel: 'Zurückziehen' })) return;
    try {
      await api('/api/feedback', { id: d.id, action: 'withdraw' });
      ctx.toast('Notiz zurückgezogen.');
      ctx.refreshNav?.();
      advance([d.key]);
    } catch (e) { ctx.toast(`Nicht zurückgezogen: ${e.message}`, 6000); }
  }

  /** Nach einer Antwort: Punkt aus der Liste nehmen, den nächsten wählen, Zahlen neu laden. */
  function advance(keys) {
    const i = idx();
    st.all = st.all.filter((x) => !keys.includes(x.key));
    keys.forEach((k) => st.marked.delete(k));
    const rest = st.items.filter((x) => !keys.includes(x.key));
    st.sel = rest[Math.min(Math.max(0, i), rest.length - 1)]?.key ?? null;
    applyFilter();
    onChange?.();
  }
  async function answer(d, instruction, msg) {
    if (st.busy || d.id == null) return;
    st.busy = true;
    try {
      await api('/api/feedback', { id: d.id, action: 'reopen', instruction });
      ctx.toast(`${msg} – die nächste Session setzt es um.`);
      ctx.refreshNav?.();
      if (tab === 'offen') { d.instruction = instruction; st.busy = false; const i = idx(); st.sel = st.items[i + 1]?.key ?? st.sel; draw(); onChange?.(); return; }
      advance([d.key]);
    } catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 6000); } finally { st.busy = false; }
  }
  const accept = (d) => { if (d?.resolution) answer(d, accepted(d), 'Übernommen'); };
  const reject = (d) => { if (d) answer(d, REJECTED, 'Abgelehnt'); };
  async function bulkAccept(list) {
    if (!list.length || st.busy) return;
    st.busy = true; drawTools();
    const r = await decideMany(list, accepted);
    st.busy = false;
    ctx.toast(r.failed.length ? `${fmt.int(r.ok)} übernommen, ${fmt.int(r.failed.length)} nicht gespeichert (${r.failed[0].e.message}).`
      : `${fmt.int(r.ok)} Punkte wie vorgeschlagen weitergegeben.`, r.failed.length ? 6000 : 3500);
    ctx.refreshNav?.();
    advance(list.filter((d) => !r.failed.some((f) => f.d === d)).map((d) => d.key));
  }

  const onKey = (e) => {
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (!st.items.length) return;
    const i = idx();
    const k = e.key.toLowerCase();
    const d = cur();
    const ownPt = d?.source === 'owner';
    if (k === 'j' || e.key === 'ArrowDown') { st.sel = st.items[Math.min(st.items.length - 1, i + 1)].key; st.edit = null; markSel(); drawDetail(); e.preventDefault(); }
    else if (k === 'k' || e.key === 'ArrowUp') { st.sel = st.items[Math.max(0, i - 1)].key; st.edit = null; markSel(); drawDetail(); e.preventDefault(); }
    else if (k === 'a' && decide && !ownPt) { e.preventDefault(); accept(d); }
    else if (k === 'r' && decide && !ownPt) { e.preventDefault(); reject(d); }
    else if (k === 'e') { e.preventDefault(); if (!(ownPt && startEdit(d))) detail.querySelector('.ib-own')?.focus(); }
    else if (k === 'z' && ownPt) { e.preventDefault(); withdraw(d); }
    else if (k === 'x' && decide && d && d.id != null) { e.preventDefault(); if (st.marked.has(d.key)) st.marked.delete(d.key); else st.marked.add(d.key); draw(); }
  };
  document.addEventListener('keydown', onKey);
  update(items);
  return { destroy: () => { document.removeEventListener('keydown', onKey); setHint?.(null); }, update,
    editing: () => st.edit != null || detail.querySelector('.ib-own')?.value.trim() };
}
