/**
 * Selbst-Review (0.3.6, #selbstreview?r=<id>&n=<position>[&e=<exhibit>][&o=1]): Falk geht einen Foliensatz selbst durch.
 * Arbeitsmodus ohne Seitenleiste: Leiste oben (‹ Foliensatz, ← n/N →, Werkzeuge, Fortschritt, Übersicht, Anordnung, ⋯),
 * Folienleiste links (Nummer, eigene Notizen, Urteilsfarbe), Bühne mit der neuesten Version der Folie (review-kit/draw.js),
 * direkt darunter die Urteilsleiste, Notizbereich unten oder rechts (review-kit/panel.js) mit den Reitern Folie, Zum ganzen
 * Satz, Quellen, Daten und dem klebenden Textfeld (review-kit/notefield.js). UX-CONCEPT §3.2–3.4, Mockups 02–04 und 06.
 *
 * Daten: GET /api/reviews/<id> (slides_list mit current_png, self {pos, verdicts, counts, done, notes}),
 * POST /api/reviews/<id> {action: self_verdict | self_undo | self_pos | close}, GET /api/feedback?review=<id>&status=all&source=owner
 * (eigene Notizen je Folie und zum ganzen Satz), GET /api/slide-review/<exhibit> (alle Beiträge, Quellen, Daten),
 * GET /api/exhibits/<exhibit> (Versionen, Decks), POST /api/feedback (neu | edit | withdraw).
 *
 * Tasten (keys.js; nicht im Textfeld): J/→ K/← blättern, N Notiz, 1/2/3 Urteil + nächste Folie, ⌘Z/Strg+Z rückgängig,
 * V R C A P T Werkzeuge (C = Kreis; O ist die Übersicht), H Markierungen ausblenden solange gedrückt, G andere Beiträge,
 * L Anordnung, O Übersicht. Esc verlässt den Modus nie.
 */
import { el } from '../lib/dom.js';
import { openMenu } from '../lib/menu.js';
import { createDraw, shortText } from '../review-kit/draw.js';
import { createPanel } from '../review-kit/panel.js';
import { createNoteField } from '../review-kit/notefield.js';
import { bindKeys } from '../review-kit/keys.js';
import { undoToast } from '../review-kit/toast.js';
import { anchor, shapeNode, newSvg, isShape } from '../review-kit/shapes.js';
import { stageBadge, copyText } from './review-ui.js';
import { renderOverview, sessionOrder } from './selbstreview-uebersicht.js';
import { when } from './selbstreview-start.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const kids = (...a) => a.filter((x) => x !== null && x !== undefined && x !== false);

async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

export const TOOLS = [
  { t: null, key: 'v', label: 'Zeiger', ic: 'v' },
  { t: 'rect', key: 'r', label: 'Rahmen', ic: 'r' },
  { t: 'ellipse', key: 'c', label: 'Kreis', ic: 'o' },
  { t: 'arrow', key: 'a', label: 'Pfeil', ic: 'a' },
  { t: 'pen', key: 'p', label: 'Stift', ic: 'p' },
  { t: 'text', key: 't', label: 'Text', ic: 't' },
];
const TOOL_WORD = { rect: 'Rahmen', ellipse: 'Kreis', arrow: 'Pfeil', pen: 'Skizze', text: 'Text auf der Folie' };
export const VERDICT = { ok: ['Passt', 'ok'], fix: ['Überarbeiten', 'fix'], cut: ['Gestrichen', 'cut'] };
const OWN_STATUS = {
  open: ['offen', 'warning'], in_progress: ['in Arbeit', 'accent'], incorporated: ['eingearbeitet', 'success'],
  answered: ['beantwortet', 'outline'], rejected: ['zurückgewiesen', 'outline'], decision: ['deine Entscheidung', 'danger'],
};
const isOwn = (d) => d.source === 'owner' && d.target?.kind !== 'trash' && d.status !== 'withdrawn';

function statusChip(d) {
  const [t, tone] = OWN_STATUS[d.status] ?? [d.status, 'outline'];
  const word = d.status === 'incorporated' && d.resolved_version ? `${t} in v${d.resolved_version}` : t;
  return el('span.badge', { class: `badge badge--${tone}` }, word);
}
const weightSign = (d) => el('span.sr-wt', { title: d.weight === 'suggestion' ? 'Anregung' : 'Fehler' }, d.weight === 'suggestion' ? '◇' : '!');

export function render(root, ctxIn) {
  // plain notices replace a visible undo notice instead of overlapping it
  const ctx = { ...ctxIn, toast: (t, ms) => { st?.toast?.dismiss(); ctxIn.toast(t, ms); } };
  const hp = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const rid = hp.get('r');
  const shell = document.getElementById('shell');
  shell?.classList.add('shell--focus');
  root.classList.add('sr');
  let alive = true;
  const cleanups = [];
  const done = () => { alive = false; cleanups.forEach((f) => { try { f(); } catch { /* weiter aufräumen */ } }); shell?.classList.remove('shell--focus'); root.classList.remove('sr'); };
  if (!rid) {
    root.append(el('div.sr-empty', el('h1', 'Selbst-Review'), el('p', 'Kein Selbst-Review gewählt. Starten in ', el('a', { href: '#folien' }, 'Folien'), ' über „Prüfen ▾“.')));
    return done;
  }

  const st = {
    review: null, slides: [], self: { verdicts: {}, counts: {} }, n: Number(hp.get('n')) || null, wantEx: hp.get('e'),
    mode: hp.get('o') ? 'overview' : 'review', tab: 'slide', tool: null, sel: null, pending: null,
    showOthers: false, hide: false, setNotes: [], ownCount: new Map(), slideData: new Map(), exData: new Map(), viewVersion: null,
    undo: [], toast: null,
  };

  // ------------------------------------------------------------------ Gerüst
  const bar = el('header.sr-bar');
  const strip = el('nav.sr-strip', { 'aria-label': 'Folien' });
  const pane = el('div.sr-pane');
  const work = el('div.sr-work', strip, pane);
  root.append(bar, work);

  const img = el('img.sr-img', { alt: '', draggable: 'false' });
  const marks = newSvg();
  marks.classList.add('rk-layer', 'sr-marks');
  const pins = el('div.sr-pins');
  const verBanner = el('div.sr-verbanner', { hidden: true });
  const frame = el('div.rk-frame', img, marks, pins, verBanner);
  const stage = el('div.sr-stage', frame);
  const verdict = el('div.sr-verdict', { role: 'toolbar', 'aria-label': 'Urteil zur Folie', 'data-tour': 'sr-verdict' });
  const notesHead = el('div.sr-notes__head');
  const tabs = el('div.rk-tabs', { role: 'tablist', 'aria-label': 'Notizbereich' });
  const collapsedLine = el('div.rk-collapsed');
  const list = el('div.rk-list', { role: 'list' });
  const notes = el('div.sr-notes', { 'data-tour': 'sr-notes' }, notesHead, tabs, collapsedLine, list);
  const fieldWrap = el('div.sr-fieldwrap');
  const main = el('div.sr-main');
  const overviewBox = el('div.sr-overview', { hidden: true });
  pane.append(main, overviewBox);
  main.append(stage, verdict, notes, fieldWrap);

  let panel = null;
  let field = null;
  let fieldKey = null;
  const draw = createDraw({
    frame, img,
    strings: { done: 'Fertig', discard: 'Verwerfen', undo: 'Letzten Strich zurück', bar: 'Skizze' },
    onShape: (shape) => onShape(shape),
    onCancel: () => {},
  });
  cleanups.push(() => draw.destroy());
  // Fokus ins Textfeld schliesst eine laufende Skizze ab (eine aktive Eingabe)
  fieldWrap.addEventListener('focusin', () => { if (draw.tool === 'pen') draw.finalize(); });
  fieldWrap.addEventListener('input', () => { if (st.pending?.tool === 'text') drawMarks(); });

  // ------------------------------------------------------------------ Daten
  const cur = () => st.slides.find((s) => s.position === st.n) ?? st.slides[0] ?? null;
  const total = () => st.slides.length;
  const verdictOf = (pos) => st.self.verdicts?.[pos] ?? st.self.verdicts?.[String(pos)] ?? null;
  const doneCount = () => Object.keys(st.self.verdicts ?? {}).length;

  async function loadReview() {
    const r = await api(`/api/reviews/${rid}`);
    st.review = r;
    st.slides = arr(r.slides_list);
    st.self = r.self ?? { verdicts: {}, counts: {} };
    if (st.wantEx) {
      const s = st.slides.find((x) => String(x.id) === String(st.wantEx));
      if (s) st.n = s.position;
      st.wantEx = null;
    }
    if (!st.n || !st.slides.some((s) => s.position === st.n)) st.n = st.self.pos || st.slides[0]?.position || 1;
  }
  async function loadOwn() {
    const fb = await api(`/api/feedback?review=${rid}&status=all&source=owner`);
    st.setNotes = arr(fb.set_notes).filter(isOwn);
    st.ownCount = new Map(arr(fb.slides).map((s) => [s.exhibit, arr(s.items).filter((d) => d.id && isOwn(d)).length]));
  }
  async function slideData(eid, fresh = false) {
    if (!fresh && st.slideData.has(eid)) return st.slideData.get(eid);
    const d = await api(`/api/slide-review/${eid}`);
    st.slideData.set(eid, d);
    return d;
  }
  async function exData(eid) {
    if (st.exData.has(eid)) return st.exData.get(eid);
    const d = await api(`/api/exhibits/${eid}`).catch(() => null);
    st.exData.set(eid, d);
    return d;
  }
  /** Beiträge zur Folie: eigene (nummeriert in Reihenfolge des Anlegens) und andere (Gemini, Personen). */
  function itemsOf(eid) {
    const d = st.slideData.get(eid);
    const items = arr(d?.feedback).flatMap((s) => arr(s.items));
    const own = items.filter(isOwn).sort((a, b) => a.id - b.id).map((x, i) => ({ ...x, number: i + 1 }));
    const others = items.filter((x) => x.source !== 'owner');
    return { own, others };
  }

  // ------------------------------------------------------------------ Leiste oben
  function drawBar() {
    const r = st.review;
    const s = cur();
    const backHref = r ? `#folien?p=${encodeURIComponent(r.project)}${r.set_id ? `&set=${r.set_id}` : ''}${s ? `&e=${s.id}` : ''}` : '#folien';
    const prev = el('button.btn.btn--small.sr-nav', { type: 'button', title: 'Vorige Folie (K, ←)', 'aria-label': 'Vorige Folie', disabled: st.n <= (st.slides[0]?.position ?? 1) }, '←');
    const next = el('button.btn.btn--small.sr-nav', { type: 'button', title: 'Nächste Folie (J, →)', 'aria-label': 'Nächste Folie', disabled: st.n >= (st.slides[st.slides.length - 1]?.position ?? 1) }, '→');
    prev.addEventListener('click', () => go(-1, true));
    next.addEventListener('click', () => go(1, true));
    const tools = el('div.sr-tools', { role: 'group', 'aria-label': 'Werkzeuge', 'data-tour': 'sr-tools' }, TOOLS.map((x) => {
      const b = el('button.sr-tool', { type: 'button', 'aria-pressed': String(st.tool === x.t), title: `${x.label} (${x.key.toUpperCase()})`, disabled: st.mode !== 'review' || st.tab === 'set' && x.t !== null },
        el('i', { class: `sr-tic sr-tic--${x.ic}`, 'aria-hidden': 'true' }), el('span.sr-tool__l', x.label), el('kbd', x.key.toUpperCase()));
      b.addEventListener('click', () => setTool(x.t));
      return b;
    }));
    const n = doneCount();
    const prog = el('span.sr-prog', { title: `${n} von ${total()} Folien durchgesehen` },
      el('i', { style: { '--p': `${Math.round(100 * n / Math.max(1, total()))}%` } }), el('span.sr-prog__long', `${n} von ${total()} durchgesehen`), el('span.sr-prog__short', `${n}/${total()}`));
    const ov = el('button.btn.btn--small', { type: 'button', title: 'Übersicht und Abschluss (O)', class: `btn btn--small${st.mode === 'overview' ? ' btn--primary' : ''}` }, 'Übersicht');
    ov.addEventListener('click', () => setMode(st.mode === 'overview' ? 'review' : 'overview'));
    const lay = panel?.mode ?? 'dock';
    const side = el('button.sr-lay', { type: 'button', 'aria-pressed': String(lay === 'side'), title: 'Notizen rechts (L)', 'aria-label': 'Notizen rechts' }, '▥');
    const dock = el('button.sr-lay', { type: 'button', 'aria-pressed': String(lay === 'dock'), title: 'Notizen unten (L)', 'aria-label': 'Notizen unten' }, '▤');
    side.addEventListener('click', () => setLayout('side'));
    dock.addEventListener('click', () => setLayout('dock'));
    const more = el('button.btn.btn--small', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'Mehr', title: 'Abschliessen, Auftrag, Tasten' }, '⋯');
    more.addEventListener('click', () => openMenu(more, [
      ['Übersicht und Abschluss', () => setMode('overview'), false, { kbd: 'O' }],
      ['Auftrag für Session kopieren', () => copyOrder()],
      ['Tasten …', () => keyHelp()],
      ['—'],
      ['Selbst-Review abschliessen', () => setMode('overview')],
    ]));
    bar.replaceChildren(
      el('a.btn.btn--ghost.btn--small.sr-back', { href: backHref, title: 'Zurück zum Foliensatz' }, '‹ Foliensatz'),
      el('span.sr-crumb', el('span.sr-crumb__lbl', 'Selbst-Review'), el('b', { title: r?.title ?? '' }, r ? (r.scope_label ?? r.title) : '…')),
      el('span.sr-sep'), prev, el('span.sr-pos', `${st.n ?? '–'} / ${total() || '–'}`), next, el('span.sr-sep'),
      tools, el('span.sr-grow'), prog, ov, el('span.sr-layseg', { role: 'group', 'aria-label': 'Anordnung' }, side, dock), more);
  }

  // ------------------------------------------------------------------ Folienleiste
  function drawStrip() {
    strip.replaceChildren(...st.slides.map((s) => {
      const v = verdictOf(s.position);
      const c = st.ownCount.get(s.id) ?? 0;
      const b = el('button.sr-th', { type: 'button', class: `sr-th${s.position === st.n ? ' is-cur' : ''}${v === 'cut' ? ' is-cut' : ''}`,
        title: `Folie ${s.position}: ${s.title || s.slug}${v ? ` · ${VERDICT[v][0]}` : ''}`, 'aria-current': s.position === st.n ? 'true' : null, data: { pos: String(s.position) } },
      el('img', { src: s.current_preview || s.preview || '', alt: '', loading: 'lazy', draggable: 'false' }),
      el('span.sr-th__n', String(s.position)),
      c ? el('span.sr-th__c', String(c)) : null,
      v ? el('span.sr-th__v', { class: `sr-th__v sr-v--${v}`, 'aria-hidden': 'true' }) : null);
      b.addEventListener('click', () => goTo(s.position));
      return b;
    }));
    strip.querySelector('.is-cur')?.scrollIntoView({ block: 'nearest' });
  }

  // ------------------------------------------------------------------ Urteilsleiste
  function drawVerdict() {
    const s = cur();
    const v = s ? verdictOf(s.position) : null;
    const vb = (key, code, label, title, extra = null) => {
      const b = el('button.sr-vb', { type: 'button', class: `sr-vb sr-vb--${code}${v === code ? ' is-on' : ''}`, 'aria-pressed': String(v === code), title },
        el('kbd', key), extra, label);
      b.addEventListener('click', () => setVerdict(code));
      return b;
    };
    verdict.replaceChildren(
      el('span.sr-verdict__lbl', `Folie ${s?.position ?? '–'}`),
      vb('1', 'ok', 'Passt', 'Durchgesehen – ändert keine Prüfstufe'),
      vb('2', 'fix', 'Überarbeiten', 'Durchgesehen mit Merker – die Notiz ist nicht Pflicht'),
      vb('3', 'cut', 'Streichen', 'In den Papierkorb (30 Tage wiederherstellbar)', el('span.sr-vb__ic', { 'aria-hidden': 'true' }, '🗑')),
      el('span.sr-grow'),
      el('span.sr-hint', st.tool === 'pen' || st.pending?.tool === 'pen' ? '✎ Pencil, Maus oder Finger zeichnen · ' : '',
        'Urteil → nächste Folie · ', el('kbd', 'N'), ' Notiz · ', el('kbd', 'J'), ' nächste · ', el('kbd', 'K'), ' vorige'));
  }

  // ------------------------------------------------------------------ Bühne und Markierungen
  async function showImage() {
    const s = cur();
    if (!s) return;
    let src = s.current_png || s.png || s.current_preview || '';
    verBanner.hidden = true;
    if (st.viewVersion && st.viewVersion !== s.current) {
      const ex = await exData(s.id);
      const v = arr(ex?.versions).find((x) => x.n === st.viewVersion);
      if (v?.urls?.png || v?.urls?.preview) {
        src = v.urls.png || v.urls.preview;
        const back = el('button.btn.btn--small', { type: 'button' }, `zurück zu v${s.current}`);
        back.addEventListener('click', () => { st.viewVersion = null; showImage(); drawMarks(); });
        verBanner.replaceChildren(el('span', `zeigt v${st.viewVersion} – die Markierung gehört zu dieser Version`), back);
        verBanner.hidden = false;
      }
    }
    if (img.getAttribute('src') !== src) img.src = src;
    img.alt = s.title || s.slug || '';
    frame.classList.toggle('sr-frame--cut', verdictOf(s.position) === 'cut');
  }
  const shownVersion = () => st.viewVersion ?? cur()?.current;

  function pin(x, y, label, cls = '', onClick = null, text = null) {
    const p = el('span.rk-pin', { class: `rk-pin ${cls}`.trim(), style: { left: `${x * 100}%`, top: `${y * 100}%` } }, label);
    if (onClick) { p.classList.add('sr-pin--click'); p.addEventListener('click', (e) => { e.stopPropagation(); onClick(); }); }
    const out = [p];
    if (text) out.push(el('span.rk-plabel', { class: `rk-plabel ${cls}`.trim(), style: { left: `${x * 100}%`, top: `${y * 100}%` } }, text));
    return out;
  }
  function drawMarks() {
    marks.replaceChildren();
    pins.replaceChildren();
    const s = cur();
    if (!s) return;
    frame.classList.toggle('sr-frame--hide', st.hide);
    if (st.tab === 'set') return;
    const { own, others } = itemsOf(s.id);
    const v = shownVersion();
    if (st.showOthers) {
      others.filter((d) => isShape(d.shape) && d.version === v).forEach((d) => {
        const c = d.source === 'ai' ? 'shape--ai' : 'shape--person';
        marks.append(shapeNode(d.shape, `shape ${c}`));
        const a = anchor(d.shape);
        pins.append(...pin(a.x, a.y, d.source === 'ai' ? 'G' : 'P', `sr-pin--${d.source === 'ai' ? 'ai' : 'person'}`));
      });
    }
    own.filter((d) => isShape(d.shape) && d.version === v).forEach((d) => {
      marks.append(shapeNode(d.shape, `shape${d.id === st.sel ? ' is-sel' : ''}`));
      const a = anchor(d.shape);
      pins.append(...pin(a.x, a.y, String(d.number), d.id === st.sel ? 'is-sel' : '', () => selectNote(d), d.shape.tool === 'text' ? shortText(d.text) : null));
    });
    if (st.pending && !st.viewVersion) {
      marks.append(shapeNode(st.pending, 'shape sr-pending'));
      const a = anchor(st.pending);
      const t = st.pending.tool === 'text' ? shortText(field?.value) || 'Text …' : null;
      pins.append(...pin(a.x, a.y, String(own.length + 1), 'sr-pin--pending', null, t));
    }
  }

  // ------------------------------------------------------------------ Notizbereich
  function drawTabs(d, own) {
    const counts = { slide: own.length, set: st.setNotes.length, src: arr(d?.sources).length, data: arr(d?.data).length + arr(d?.numbers).length };
    const tab = (id, label) => {
      const t = el('span', { role: 'tab', tabindex: '0', 'aria-selected': String(st.tab === id), class: st.tab === id ? 'on' : null }, label, el('span.sr-tabc', String(counts[id])));
      const pick = () => setTab(id);
      t.addEventListener('click', pick);
      t.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      return t;
    };
    tabs.replaceChildren(tab('slide', 'Folie'), tab('set', 'Zum ganzen Satz'), tab('src', 'Quellen'), tab('data', 'Daten'));
    const listBtn = el('button.btn.btn--small', { type: 'button' }, 'Liste ▾');
    listBtn.addEventListener('click', () => { notes.classList.remove('rk-notes--collapsed'); });
    const others = itemsOf(cur()?.id).others.length;
    collapsedLine.replaceChildren(el('span.sr-verdict__lbl', `Folie ${st.n}`),
      el('span', `${own.length} ${own.length === 1 ? 'Notiz' : 'Notizen'}${others ? ` · ${others} andere` : ''}`), el('span.sr-grow'), listBtn);
  }
  async function drawNotes() {
    const s = cur();
    if (!s) return;
    const d = st.slideData.get(s.id);
    const { own, others } = itemsOf(s.id);
    const ex = st.exData.get(s.id);
    const curV = arr(ex?.versions).find((x) => x.n === s.current);
    notesHead.replaceChildren(el('div.sr-notes__meta', `Folie ${s.position} · v${s.current}${s.current > s.version && curV?.created_at ? ` · neu seit ${when(curV.created_at)}` : s.current > s.version ? ` · neu seit Beginn (v${s.version})` : ''}`),
      el('div.sr-notes__title', s.title || s.slug));
    drawTabs(d, own);
    if (!d) { list.replaceChildren(el('p.sr-muted.sr-pad', 'Lade Notizen …')); return; }
    if (st.tab === 'slide') {
      const rows = [...own.map(ownRow), ...others.map(otherRow)];
      list.replaceChildren(...(rows.length ? rows : [el('p.sr-muted.sr-pad', 'Noch keine Notiz zu dieser Folie. Schreiben unten – oder mit R, C, A, P, T auf der Folie markieren.')]));
    } else if (st.tab === 'set') {
      const rows = st.setNotes.map((x, i) => ownRow({ ...x, number: `S${i + 1}` }));
      list.replaceChildren(...(rows.length ? rows : [el('p.sr-muted.sr-pad', 'Notizen ohne Folie, z. B. „Kapitel 2 vor 3“ – unten schreiben.')]));
    } else if (st.tab === 'src') {
      const srcs = arr(d.sources);
      list.replaceChildren(...(srcs.length ? srcs.map((x) => el('div.sr-row.sr-row--plain',
        el('div.sr-row__main', el('div.sr-row__tx', x.url ? el('a', { href: x.url, target: '_blank', rel: 'noopener' }, x.title || x.url) : (x.title ?? `Quelle ${x.id}`)),
          el('div.sr-row__meta', [x.authors, x.journal, x.publisher, x.published, x.locator ? `Fundstelle: ${x.locator}` : null].filter(Boolean).join(' · ') || ' ')),
        stageBadge(x.verification)))
        : [el('p.sr-muted.sr-pad', d.sources_text ? `Quellenzeile: ${d.sources_text} – noch keinem Fundus-Dokument zugeordnet.` : 'Keine Quellen zugeordnet.')]));
    } else {
      const rows = [
        ...arr(d.numbers).map((x) => el('div.sr-row.sr-row--plain', el('div.sr-row__main', el('div.sr-row__tx', el('strong', x.number), x.claim ? ` – ${x.claim}` : ''),
          el('div.sr-row__meta', `Zahl der Folie · ${x.verdict ?? ''}${x.note ? ` · ${x.note}` : ''}`)))),
        ...arr(d.data).map((x) => el('div.sr-row.sr-row--plain', el('div.sr-row__main',
          el('div.sr-row__tx', `${x.label ?? x.name ?? `${x.kind} ${x.id}`}${x.value !== undefined ? ` · ${x.value}${x.unit ? ` ${x.unit}` : ''}` : ''}${x.period ? ` (${x.period})` : ''}`),
          el('div.sr-row__meta', x.source?.title ?? ' ')), stageBadge(x.verification))),
      ];
      list.replaceChildren(...(rows.length ? rows : [el('p.sr-muted.sr-pad', 'Keine Datenpunkte verknüpft.')]));
    }
  }
  function ownRow(d) {
    const s = cur();
    const older = st.tab === 'slide' && d.version && s && d.version !== s.current;
    const what = d.shape?.tool ? TOOL_WORD[d.shape.tool] ?? d.shape.tool : 'Notiz';
    const meta = [older ? `${what} zu v${d.version}` : what, 'Falk', when(d.created_at)].filter(Boolean).join(' · ');
    const r = el('div.sr-row', { role: 'listitem', tabindex: '0', class: `sr-row${d.id === st.sel ? ' is-sel' : ''}`, title: d.status === 'open' ? 'Klicken: diese Notiz bearbeiten' : '' },
      el('span.sr-num', { class: `sr-num${older ? ' sr-num--old' : ''}${st.tab === 'set' ? ' sr-num--set' : ''}` }, String(d.number)),
      el('div.sr-row__main', el('div.sr-row__tx', weightSign(d), d.text), el('div.sr-row__meta', meta)),
      statusChip(d));
    r.addEventListener('click', () => selectNote(d));
    r.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); selectNote(d); } });
    r.addEventListener('mouseenter', () => pins.querySelectorAll('.rk-pin').forEach((p) => p.classList.toggle('is-hover', p.textContent === String(d.number))));
    r.addEventListener('mouseleave', () => pins.querySelectorAll('.is-hover').forEach((p) => p.classList.remove('is-hover')));
    return r;
  }
  function otherRow(d) {
    const who = d.source === 'ai' ? 'Gemini' : (d.author || 'Person');
    return el('div.sr-row.sr-row--other', { role: 'listitem' },
      el('span.sr-num', { class: `sr-num sr-num--${d.source === 'ai' ? 'ai' : 'person'}` }, d.source === 'ai' ? 'G' : 'P'),
      el('div.sr-row__main', el('div.sr-row__tx', d.text), el('div.sr-row__meta', [who, when(d.created_at), isShape(d.shape) ? `auf der Folie ${st.showOthers ? 'eingeblendet' : 'ausgeblendet'} (G)` : null].filter(Boolean).join(' · '))),
      el('span.badge.badge--outline', 'andere'));
  }

  // ------------------------------------------------------------------ Textfeld
  function makeField(force = false) {
    const s = cur();
    const key = st.tab === 'set' ? `sr:${rid}:set` : `sr:${rid}:${s?.id}`;
    if (field && fieldKey === key && !force) return;
    field?.destroy();
    fieldKey = key;
    field = createNoteField({
      strings: { newNote: st.tab === 'set' ? 'Neue Notiz zum ganzen Satz' : 'Neue Notiz', editNote: st.tab === 'set' ? 'Notiz S{n} bearbeiten' : 'Notiz {n} bearbeiten',
        chip: { rect: 'Rahmen', ellipse: 'Kreis', arrow: 'Pfeil', pen: 'Skizze', text: 'Text' } },
      draftKey: key,
      onSave: (v) => saveNote(v),
      onCancel: () => {},
    });
    fieldWrap.replaceChildren(field.root);
    const ta = field.root.querySelector('textarea');
    ta.placeholder = st.tab === 'set' ? 'Notiz zum ganzen Foliensatz, z. B. „Kapitel 2 vor 3“ …' : 'Was soll sich an der Folie ändern? N fokussiert, ⌘↵ speichert …';
    // einen gespeicherten Entwurf gleich zeigen (das Feld lädt ihn beim Fokus)
    try { if (localStorage.getItem(`fundus-review-draft:${key}`)) { ta.focus({ preventScroll: true }); ta.blur(); } } catch { /* privat */ }
    if (st.pending) field.attach(st.pending);
  }
  function selectNote(d) {
    st.sel = d.id === st.sel ? null : d.id;
    const s = cur();
    if (st.sel && st.tab === 'slide' && d.version && s && d.version !== s.current && isShape(d.shape)) st.viewVersion = d.version;
    else st.viewVersion = null;
    if (st.sel && d.status === 'open') {
      st.pending = null;
      makeField();
      field.edit({ number: String(d.number).replace(/^S/, ''), text: d.text, weight: d.weight, shape: d.shape ?? null });
      if (!d.shape) field.attach(null);
    } else {
      makeField(true);
    }
    showImage(); drawMarks(); drawNotes();
  }
  async function saveNote({ text, weight, saveAndNext }) {
    const s = cur();
    const editing = st.sel && (st.tab === 'set' ? st.setNotes : itemsOf(s?.id).own).find((x) => x.id === st.sel && x.status === 'open');
    try {
      let saved;
      if (editing) {
        saved = await api('/api/feedback', { id: editing.id, action: 'edit', text, weight, ...(st.pending ? { shape: st.pending } : {}) });
        ctx.toast(`Notiz ${st.tab === 'set' ? 'S' : ''}${editing.number} geändert.`);
      } else if (st.tab === 'set') {
        saved = await api('/api/feedback', { scope: 'set', review: Number(rid), text, weight, kind: 'comment' });
        const entry = { type: 'note', id: saved.id };
        st.undo.push(entry);
        st.toast?.dismiss(); st.toast = undoToast('Notiz zum ganzen Satz gespeichert.', () => undoEntry(entry));
      } else {
        saved = await api('/api/feedback', { exhibit: s.id, version: s.current, review: Number(rid), text, weight,
          kind: st.pending ? 'shape' : 'comment', ...(st.pending ? { shape: st.pending } : {}) });
        const entry = { type: 'note', id: saved.id };
        st.undo.push(entry);
        st.toast?.dismiss(); st.toast = undoToast('Notiz gespeichert – Sessions sehen sie sofort.', () => undoEntry(entry));
      }
    } catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 6000); return; }
    st.pending = null; st.sel = null;
    await refreshSlide();
    makeField(true);
    if (saveAndNext) go(1, true);
  }

  // ------------------------------------------------------------------ Zeichnen
  function setTool(t) {
    if (st.mode !== 'review') return;
    st.tool = t;
    draw.setTool(t);
    drawBar(); drawVerdict();
  }
  function onShape(shape) {
    if (!isShape(shape) || st.tab === 'set') return;
    st.viewVersion = null;
    if (st.sel) { st.sel = null; makeField(true); }   // eine neue Markierung startet immer eine neue Notiz
    st.pending = shape;
    st.undo.push({ type: 'shape' });
    makeField();
    field.attach(shape);
    showImage(); drawMarks(); drawNotes();
    if (!navigating) field.focus();
  }

  // ------------------------------------------------------------------ Navigation
  let navigating = false;
  let posTimer = null;
  async function leaveSlide() {
    navigating = true;
    try { draw.finalize(); } finally { navigating = false; }
    if (st.pending) {
      const text = field?.value.trim();
      if (text) await saveNote({ text, weight: 'error', saveAndNext: false });
      else { st.pending = null; ctx.toast('Markierung ohne Text verworfen.'); }
    }
    st.sel = null; st.viewVersion = null;
  }
  async function goTo(pos) {
    if (!st.slides.some((s) => s.position === pos) || (pos === st.n && st.mode === 'review')) { if (st.mode !== 'review') setMode('review'); return; }
    await leaveSlide();
    st.n = pos;
    if (st.mode !== 'review') { setMode('review'); return; }
    syncUrl();
    clearTimeout(posTimer);
    posTimer = setTimeout(() => api(`/api/reviews/${rid}`, { action: 'self_pos', position: pos }).catch(() => {}), 600);
    showSlide();
  }
  function go(d) {
    const i = st.slides.findIndex((s) => s.position === st.n);
    const j = Math.max(0, Math.min(st.slides.length - 1, i + d));
    if (j !== i) goTo(st.slides[j].position);
  }
  function syncUrl() {
    const h = `#selbstreview?r=${rid}&n=${st.n}${st.mode === 'overview' ? '&o=1' : ''}`;
    if (location.hash !== h) history.replaceState(null, '', h);
  }
  async function refreshSlide() {
    const s = cur();
    if (!s) return;
    await Promise.all([slideData(s.id, true).catch(() => null), loadOwn().catch(() => null)]);
    if (!alive) return;
    drawStrip(); drawMarks(); drawNotes();
  }
  async function showSlide() {
    const s = cur();
    if (!s) return;
    drawBar(); drawStrip(); drawVerdict();
    makeField();
    showImage(); drawMarks();
    drawNotes();
    await Promise.all([slideData(s.id).catch(() => null), exData(s.id)]);
    if (!alive || cur() !== s) return;
    drawMarks(); drawNotes(); showImage();
    // die nächste Folie vorladen
    const nx = st.slides[st.slides.indexOf(s) + 1];
    if (nx) { slideData(nx.id).catch(() => null); const im = new Image(); im.src = nx.current_png || nx.png || ''; }
  }
  function setTab(t) {
    if (st.tab === t) return;
    if (t === 'set' && st.pending) { ctx.toast('Erst die Markierung als Notiz speichern oder mit ⌘Z verwerfen.', 4000); return; }
    st.tab = t; st.sel = null; st.viewVersion = null;
    if (t === 'set') { draw.setTool(null); st.tool = null; }
    makeField();
    drawBar(); drawMarks(); drawNotes(); showImage();
  }
  function setLayout(m) { panel?.setMode(m); drawBar(); }

  // ------------------------------------------------------------------ Urteile
  async function setVerdict(v) {
    const s = cur();
    if (!s || st.mode !== 'review') return;
    await leaveSlide();
    const prev = verdictOf(s.position);
    if (prev === v) { advanceAfterVerdict(s.position); return; }
    let out;
    try {
      if (prev === 'cut') await api(`/api/reviews/${rid}`, { action: 'self_undo', position: s.position });
      out = await api(`/api/reviews/${rid}`, { action: 'self_verdict', position: s.position, verdict: v });
    } catch (e) { ctx.toast(`Urteil nicht gespeichert: ${e.message}`, 6000); return; }
    st.self = { ...st.self, ...out };
    if (v === 'cut') s.trashed = true;
    const entry = { type: 'verdict', pos: s.position, prev: prev === 'cut' ? null : prev, v };
    st.undo.push(entry);
    st.toast?.dismiss();
    let text = `Folie ${s.position}: ${VERDICT[v][0]}`;
    if (v === 'cut') {
      const decks = [...new Set(arr(st.exData.get(s.id)?.decks).map((k) => k.deck))];
      text = `Folie ${s.position} in den Papierkorb gelegt${decks.length ? ` – auch aus Deck „${decks.slice(0, 2).join('“, „')}“` : ''} (30 Tage wiederherstellbar)`;
    }
    st.toast = undoToast(text, () => undoEntry(entry));
    advanceAfterVerdict(s.position);
  }
  function advanceAfterVerdict(pos) {
    const i = st.slides.findIndex((x) => x.position === pos);
    if (i >= st.slides.length - 1) { drawBar(); drawStrip(); setMode('overview'); return; }
    goTo(st.slides[i + 1].position);
  }
  async function undoEntry(entry) {
    const k = st.undo.indexOf(entry);
    if (k >= 0) st.undo.splice(k, 1);
    try {
      if (entry.type === 'verdict') {
        const out = await api(`/api/reviews/${rid}`, { action: 'self_undo', position: entry.pos });
        st.self = { ...st.self, ...out };
        if (entry.prev) st.self = { ...st.self, ...(await api(`/api/reviews/${rid}`, { action: 'self_verdict', position: entry.pos, verdict: entry.prev })) };
        const s = st.slides.find((x) => x.position === entry.pos);
        if (s) s.trashed = false;
        ctx.toast(entry.v === 'cut' ? `Folie ${entry.pos} wiederhergestellt.` : `Urteil zu Folie ${entry.pos} zurückgenommen.`);
        if (st.mode === 'review') goTo(entry.pos); else renderOv();
      } else if (entry.type === 'note') {
        await api('/api/feedback', { id: entry.id, action: 'withdraw' });
        ctx.toast('Notiz zurückgezogen.');
        await refreshSlide();
      } else if (entry.type === 'shape') {
        st.pending = null; field?.attach(null); drawMarks();
      }
    } catch (e) { ctx.toast(`Nicht rückgängig: ${e.message}`, 6000); }
    drawBar(); drawStrip(); drawVerdict();
  }
  function undoLast() {
    const entry = st.undo[st.undo.length - 1];
    if (!entry) { ctx.toast('Nichts rückgängig zu machen.'); return; }
    st.toast?.dismiss();
    undoEntry(entry);
  }

  // ------------------------------------------------------------------ Übersicht
  let ovCleanup = null;
  function renderOv() {
    ovCleanup?.();
    ovCleanup = renderOverview(overviewBox, {
      rid, review: st.review, toast: ctx.toast,
      onOpen: (pos) => { st.n = pos; setMode('review'); },
      onBack: () => setMode('review'),
      onChange: async () => { await loadReview().catch(() => null); drawBar(); drawStrip(); },
    });
  }
  function setMode(m) {
    st.mode = m;
    if (m === 'overview') {
      draw.setTool(null); st.tool = null;
      main.hidden = true; overviewBox.hidden = false;
      renderOv();
    } else {
      ovCleanup?.(); ovCleanup = null;
      overviewBox.hidden = true; main.hidden = false;
      window.dispatchEvent(new Event('resize'));   // das Panel misst die nun sichtbare Fläche neu
      showSlide();
    }
    root.classList.toggle('sr--overview', m === 'overview');
    syncUrl();
    drawBar();
  }
  async function copyOrder() {
    const r = st.review;
    await copyText(sessionOrder(r), ctx.toast);
  }
  function keyHelp() {
    const rows = [['J / →', 'nächste Folie'], ['K / ←', 'vorige Folie'], ['N', 'neue Notiz (Fokus ins Textfeld)'], ['1 / 2 / 3', 'Passt / Überarbeiten / Streichen, dann nächste Folie'],
      ['⌘Z / Strg+Z', 'letzte Aktion rückgängig'], ['V R C A P T', 'Zeiger, Rahmen, Kreis, Pfeil, Stift, Text'], ['H (halten)', 'Markierungen ausblenden'],
      ['G', 'andere Beiträge auf der Folie ein/aus'], ['L', 'Notizen unten ↔ rechts'], ['O', 'Übersicht'], ['⌘↵ / ⌘⇧↵', 'im Textfeld: speichern / speichern und weiter'],
      ['Esc', 'im Textfeld: Feld verlassen (Entwurf bleibt)']];
    const dlg = el('dialog.dialog.sr-help', { 'aria-label': 'Tasten im Selbst-Review' },
      el('div.dialog__body', el('h3', 'Tasten im Selbst-Review'), el('table.sr-help__t', rows.map(([k, v]) => el('tr', el('td', el('kbd', k)), el('td', v)))),
        el('p.sr-muted', 'Tasten wirken nicht, solange das Textfeld den Fokus hat. Esc verlässt das Selbst-Review nie – zurück geht es über „‹ Foliensatz“.')));
    const close = el('button.btn', { type: 'button' }, 'Schliessen');
    close.addEventListener('click', () => dlg.close());
    dlg.querySelector('.dialog__body').append(el('div.row.dialog__actions', close));
    dlg.addEventListener('close', () => dlg.remove());
    document.body.append(dlg);
    dlg.showModal?.();
  }

  // ------------------------------------------------------------------ Tasten
  const inField = (e) => e.target?.closest?.('input, textarea, select, [contenteditable]');
  const busy = () => !!document.querySelector('dialog[open], .ctx-menu');
  const map = {
    j: () => go(1), ArrowRight: () => go(1), k: () => go(-1), ArrowLeft: () => go(-1),
    n: () => { if (st.mode === 'review') field?.focus(); },
    1: () => setVerdict('ok'), 2: () => setVerdict('fix'), 3: () => setVerdict('cut'),
    'meta+z': () => undoLast(),
    g: () => { st.showOthers = !st.showOthers; drawMarks(); drawNotes(); ctx.toast(st.showOthers ? 'Andere Beiträge auf der Folie eingeblendet (G).' : 'Andere Beiträge ausgeblendet (G).', 1800); },
    l: () => setLayout(panel?.mode === 'dock' ? 'side' : 'dock'),
    o: () => setMode(st.mode === 'overview' ? 'review' : 'overview'),
    h: () => { if (!st.hide) { st.hide = true; drawMarks(); } },
  };
  for (const x of TOOLS) map[x.key] = () => setTool(x.t);
  // in der Übersicht wirken nur O (zurück) und ⌘Z
  const ovKey = (e) => e.key.toLowerCase() === 'o' || (e.metaKey && e.key.toLowerCase() === 'z');
  const unbind = bindKeys(map, { except: (e) => busy() || (st.mode === 'overview' && !ovKey(e)) });
  const onKeyUp = (e) => { if (e.key.toLowerCase() === 'h' && st.hide) { st.hide = false; drawMarks(); } };
  const onCtrlZ = (e) => { if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'z' && !inField(e) && !busy()) { e.preventDefault(); undoLast(); } };
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('keydown', onCtrlZ);
  const onBlur = () => { if (st.hide) { st.hide = false; drawMarks(); } };
  window.addEventListener('blur', onBlur);
  cleanups.push(unbind, () => window.removeEventListener('keyup', onKeyUp), () => window.removeEventListener('keydown', onCtrlZ),
    () => window.removeEventListener('blur', onBlur), () => clearTimeout(posTimer), () => st.toast?.dismiss(), () => ovCleanup?.(),
    () => field?.destroy(), () => panel?.destroy());

  // Finger: waagrecht wischen blättert (die Bühne lässt pan-y dem Browser)
  let x0 = null;
  stage.addEventListener('touchstart', (e) => {
    // with a drawing tool chosen the finger draws – no page turn then
    x0 = e.touches.length === 1 && !stage.querySelector('.rk-frame--draw') ? e.touches[0].clientX : null;
  }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 60) go(dx < 0 ? 1 : -1);
  });

  // ------------------------------------------------------------------ Start
  bar.append(el('span.sr-muted', 'Lade Selbst-Review …'));
  Promise.all([loadReview(), loadOwn()]).then(() => {
    if (!alive) return;
    if (st.review.mode !== 'self') {
      main.replaceChildren(el('div.sr-empty', el('p', 'Diese Prüfung ist kein Selbst-Review. ', el('a', { href: `#pruefungen?r=${rid}` }, 'Zur Prüfung ›'))));
      return;
    }
    document.title = `Selbst-Review · ${st.review.scope_label ?? st.review.title} · Fundus-Portal`;
    // the work area follows the visible height: with an on-screen keyboard (iPad) field and „Speichern“ stay above it
    const fitViewport = () => root.style.setProperty('--sr-vvh', `${Math.round(window.visualViewport?.height ?? window.innerHeight)}px`);
    window.visualViewport?.addEventListener('resize', fitViewport);
    window.addEventListener('resize', fitViewport);
    fitViewport();
    cleanups.push(() => { window.visualViewport?.removeEventListener('resize', fitViewport); window.removeEventListener('resize', fitViewport); root.style.removeProperty('--sr-vvh'); });
    panel = createPanel({ root: main, stage, verdict, notes, field: fieldWrap,
      strings: { resize: 'Griff ziehen – Doppelklick: „Notizen gross“' }, layout: { strip: 0, bar: 0 } });
    if (st.review.status === 'closed') ctx.toast('Dieses Selbst-Review ist abgeschlossen – Notizen gehen weiter.', 4000);
    if (st.mode === 'overview') setMode('overview'); else showSlide();
    syncUrl();
    ctx.setStatus?.('ok', 'verbunden');
  }).catch((e) => {
    if (!alive) return;
    bar.replaceChildren(el('a.btn.btn--ghost.btn--small', { href: '#folien' }, '‹ Folien'));
    main.replaceChildren(el('div.alert.alert--error', el('strong', 'Selbst-Review nicht ladbar. '), e.message));
  });

  return done;
}

