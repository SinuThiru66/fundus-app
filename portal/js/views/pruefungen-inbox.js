/**
 * Entscheidungs-Inbox der Prüfungen (0.3, #pruefungen?t=entscheiden|offen|erledigt): links die Liste der Prüfpunkte
 * (Folie, Kurztext, wer, Alter – rot ab 14 Tagen), rechts das Detail mit Folienvorschau (Markierungen von Gemini oder
 * Personen darüber), dem Text des Prüfers, dem Vorschlag der Session und den Knöpfen Übernehmen (A), Ablehnen (R),
 * eigene Vorgabe (E); J/K wechseln den Punkt, X markiert. Nach einer Entscheidung springt die Liste zum nächsten Punkt.
 *
 * Antworten gehen heute über POST /api/feedback {id, action: 'reopen', instruction}: der Punkt ist wieder offen und die
 * nächste Session setzt die Vorgabe um. Stapel „wie vorgeschlagen“: decideMany() – sobald die API einen Sammelaufruf
 * kennt, nur dort umstellen (BULK). Das Alter kommt aus created_at (oder aus `age_days`, wenn die API es liefert).
 */
import { el, emptyNote, badge } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { api, statusBadge } from './review-ui.js';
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
const accepted = (d) => `Wie vorgeschlagen umsetzen: ${d.resolution}`;
const REJECTED = 'Vorschlag abgelehnt: nicht umsetzen, die Folie bleibt so. Den Punkt als zurückgewiesen schliessen.';

/** Punkte flach aus GET /api/feedback (gruppiert je Folie); Folien im Papierkorb fallen weg. */
export function flatten(fb) {
  return arr(fb?.slides).filter((s) => !String(s.ref).startsWith('_trash/'))
    .flatMap((s) => arr(s.items).map((d) => ({ ...d, slide: s })));
}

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
 * mount(body, ctx, {tab, items, names, onChange}) – zeichnet Liste + Detail; onChange() lädt Zahlen und Listen neu.
 * Gibt {destroy, update(items)} zurück.
 */
export function mount(body, ctx, { tab, items, names, onChange }) {
  const decide = tab === 'entscheiden';
  const st = { items: [], sel: null, marked: new Set(), sort: 'new', busy: false };
  const listBox = el('div.ib-items', { role: 'listbox', 'aria-label': 'Prüfpunkte', tabindex: '0' });
  const tools = el('div.ib-tools');
  const detail = el('section.ib-detail', { 'aria-live': 'polite' });
  body.replaceChildren(el('div.ib-split', el('div.ib-list', tools, listBox), detail));

  const sorters = {
    new: (a, b) => String(b.created_at).localeCompare(String(a.created_at)),
    old: (a, b) => String(a.created_at).localeCompare(String(b.created_at)),
    project: (a, b) => String(a.slide.ref).localeCompare(String(b.slide.ref)) || String(b.created_at).localeCompare(String(a.created_at)),
    done: (a, b) => String(b.resolved_at ?? '').localeCompare(String(a.resolved_at ?? '')),
  };
  if (tab === 'erledigt') st.sort = 'done';

  function update(next) {
    st.items = [...arr(next)].sort(sorters[st.sort]);
    st.marked = new Set([...st.marked].filter((id) => st.items.some((d) => d.id === id)));
    if (!st.items.some((d) => d.id === st.sel)) st.sel = st.items[0]?.id ?? null;
    draw();
  }
  const cur = () => st.items.find((d) => d.id === st.sel) ?? null;
  const idx = () => st.items.findIndex((d) => d.id === st.sel);

  function drawTools() {
    const sort = el('select.ib-sort', { 'aria-label': 'Sortieren' },
      ...(tab === 'erledigt' ? [['done', 'Zuletzt erledigt']] : [['new', 'Neueste zuerst'], ['old', 'Älteste zuerst'], ['project', 'Nach Projekt']])
        .map(([v, l]) => el('option', { value: v, selected: v === st.sort }, l)));
    sort.addEventListener('change', () => { st.sort = sort.value; update(st.items); });
    const n = st.marked.size;
    const all = decide ? el('input', { type: 'checkbox', 'aria-label': 'Alle markieren', checked: n > 0 && n === st.items.length, disabled: !st.items.length }) : null;
    all?.addEventListener('change', () => { if (all.checked) st.items.forEach((d) => st.marked.add(d.id)); else st.marked.clear(); draw(); });
    if (all) all.indeterminate = n > 0 && n < st.items.length;
    const withProposal = st.items.filter((d) => st.marked.has(d.id) && d.resolution);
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
      el('span.ib-grow')].filter(Boolean));
  }

  function row(d) {
    const s = d.slide;
    const selected = d.id === st.sel;
    const box = decide ? el('input.ib-item__check', { type: 'checkbox', checked: st.marked.has(d.id), 'aria-label': 'Markieren' }) : null;
    box?.addEventListener('click', (e) => e.stopPropagation());
    box?.addEventListener('change', () => { if (box.checked) st.marked.add(d.id); else st.marked.delete(d.id); drawTools(); });
    const [p, set] = String(s.ref).split('/');
    const ask = decide ? (d.resolution || d.text) : tab === 'erledigt' ? (d.resolution || d.text) : d.text;
    const r = el('div.ib-item', { role: 'option', 'aria-selected': String(selected), data: { id: String(d.id) } },
      box,
      el('div.ib-item__main',
        el('div.ib-item__title', { title: s.title || s.ref }, s.title || s.ref),
        el('div.ib-item__ask', { title: ask }, ask),
        el('div.ib-item__meta', [d.author || WHO[d.source], names.set(p, set), d.weight === 'suggestion' ? 'Anregung' : null,
          d.status === 'in_progress' ? 'in Arbeit' : null, tab === 'erledigt' ? statusText(d.status) : null].filter(Boolean).join(' · '))),
      tab === 'erledigt' ? el('div.ib-item__age', { title: `erledigt ${stamp(d.resolved_at)}` }, ageText(d, d.resolved_at))
        : el('div.ib-item__age', { class: `ib-item__age${isStale(d) ? ' ib-red' : ''}`, title: `angelegt ${stamp(d.created_at)}` }, ageText(d)));
    r.addEventListener('click', () => { st.sel = d.id; markSel(); drawDetail(); });
    return r;
  }
  const statusText = (s) => ({ incorporated: 'eingearbeitet', answered: 'beantwortet', rejected: 'zurückgewiesen' }[s] ?? s);

  function markSel() {
    listBox.querySelectorAll('.ib-item').forEach((r) => r.setAttribute('aria-selected', String(Number(r.dataset.id) === st.sel)));
    listBox.querySelector(`.ib-item[data-id="${st.sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function draw() {
    drawTools();
    listBox.replaceChildren(...(st.items.length ? st.items.map(row)
      : [emptyNote(decide ? 'Nichts zu entscheiden.' : tab === 'offen' ? 'Keine offenen Prüfpunkte.' : 'Noch nichts erledigt.')]));
    drawDetail();
  }

  function preview(d) {
    const s = d.slide;
    const frame = el('div.ib-prev', s.preview ? el('img', { src: s.preview, alt: '', loading: 'lazy' }) : el('span.small.muted', 'keine Vorschau'));
    if (isShape(d.shape)) {
      const svg = newSvg();
      svg.append(shapeNode(d.shape, `shape${d.source === 'ai' ? ' shape--ai' : ''}`));
      const a = anchor(d.shape);
      frame.append(svg, el('span.ib-pin', { class: `ib-pin${d.source === 'ai' ? ' ib-pin--ai' : ''}`, style: { left: `${a.x * 100}%`, top: `${a.y * 100}%` } }, d.author || WHO[d.source]));
    }
    frame.addEventListener('click', () => { if (s.png || s.preview) openViewer([{ png: s.png || s.preview, preview: s.preview, title: s.title || s.ref, sub: `${s.ref} · v${s.current_version}` }], 0); });
    frame.title = 'Gross ansehen';
    return el('div.ib-prevwrap', frame,
      isShape(d.shape) && d.version !== s.current_version ? el('p.ib-note', `Markierung an v${d.version}, die Vorschau zeigt v${s.current_version}.`) : null);
  }

  function drawDetail() {
    const d = cur();
    if (!d) { detail.replaceChildren(emptyNote(st.items.length ? 'Punkt wählen.' : 'Hier erscheint der gewählte Punkt.')); return; }
    const s = d.slide;
    const [p, set, slug] = String(s.ref).split('/');
    const crumbs = el('div.ib-crumbs', el('a', { href: `#folien?p=${encodeURIComponent(p)}` }, names.project(p)), ' › ', names.set(p, set), ' › ', slug,
      ` · v${d.version} · ${d.author || WHO[d.source]} ${stamp(d.created_at)}`,
      d.resolved_by && decide ? ` · Session ${d.resolved_by} fragt` : '');
    const who = d.source === 'ai' ? 'Gemini' : d.source === 'owner' ? 'Deine Notiz' : (d.author || 'Person');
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
        el('div.ib-block__lbl', decide ? 'Vorschlag der Session' : `Antwort der Session · ${statusText(d.status)}${d.resolved_version ? ` (v${d.resolved_version})` : ''}`),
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

  /** Nach einer Antwort: Punkt aus der Liste nehmen, den nächsten wählen, Zahlen neu laden. */
  function advance(ids) {
    const i = idx();
    st.items = st.items.filter((x) => !ids.includes(x.id));
    ids.forEach((id) => st.marked.delete(id));
    st.sel = st.items[Math.min(Math.max(0, i), st.items.length - 1)]?.id ?? null;
    draw();
    onChange?.();
  }
  async function answer(d, instruction, msg) {
    if (st.busy) return;
    st.busy = true;
    try {
      await api('/api/feedback', { id: d.id, action: 'reopen', instruction });
      ctx.toast(`${msg} – die nächste Session setzt es um.`);
      ctx.refreshNav?.();
      if (tab === 'offen') { d.instruction = instruction; st.busy = false; const i = idx(); st.sel = st.items[i + 1]?.id ?? st.sel; draw(); onChange?.(); return; }
      advance([d.id]);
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
    advance(list.filter((d) => !r.failed.some((f) => f.d === d)).map((d) => d.id));
  }

  const onKey = (e) => {
    if (e.target.closest?.('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (!st.items.length) return;
    const i = idx();
    const k = e.key.toLowerCase();
    if (k === 'j' || e.key === 'ArrowDown') { st.sel = st.items[Math.min(st.items.length - 1, i + 1)].id; markSel(); drawDetail(); e.preventDefault(); }
    else if (k === 'k' || e.key === 'ArrowUp') { st.sel = st.items[Math.max(0, i - 1)].id; markSel(); drawDetail(); e.preventDefault(); }
    else if (k === 'a' && decide) { e.preventDefault(); accept(cur()); }
    else if (k === 'r' && decide) { e.preventDefault(); reject(cur()); }
    else if (k === 'e') { e.preventDefault(); detail.querySelector('.ib-own')?.focus(); }
    else if (k === 'x' && decide && cur()) { e.preventDefault(); const id = cur().id; if (st.marked.has(id)) st.marked.delete(id); else st.marked.add(id); draw(); }
  };
  document.addEventListener('keydown', onKey);
  update(items);
  return { destroy: () => document.removeEventListener('keydown', onKey), update, editing: () => detail.querySelector('.ib-own')?.value.trim() };
}
