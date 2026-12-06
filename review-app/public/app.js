/**
 * Fundus Review – die öffentliche Prüfseite. Eine eingeladene Person öffnet ihren persönlichen Link /r/<token>; sie gibt
 * nichts ein. Ablauf: anonym bei Firebase anmelden → access/<sha256(token)> lesen (Name, Prüfung, gültig bis) →
 * claims/<uid> anlegen → Prüfung, Folien, Prüfende, Fortschritt und Beiträge live lesen (Firestore-Regeln prüfen jeden Zugriff).
 * Beiträge: Kommentar (optional mit einer Markierung auf der Folie: Rahmen, Kreis, Pfeil, Skizze mit mehreren Strichen,
 * Textnadel), Urteil zu Quellen und Datenpunkten (korrekt / fraglich / falsch, Notiz oder bessere Quelle), „Folie durchgesehen“.
 * Die Spark holt sie ab (synced) und schreibt Antwort und Status zurück. Sprachen: Englisch (Standard), Deutsch, Ukrainisch
 * (i18n.js). Gestaltung: Circle-Design des Portals. Seit 0.3.6 kommen Bühne, Zeichnen, Notizbereich (unten oder rechts,
 * ziehbar) und Textfeld aus dem gemeinsamen review-kit des Portals (vendor/review-kit/); diese Datei ist nur der Adapter
 * (Firestore, Link-Token, Texte); statt der Urteile des Selbst-Reviews bleibt „Folie durchgesehen“.
 */
import { firebaseConfig, SDK } from './config.js';
import { t, lang, locale, LANGS, setLang } from './i18n.js';
import { TOOLS, anchor, shapeNode, newSvg, isShape, clampShape } from './shapes.js';
// das gemeinsame review-kit des Portals (build.sh kopiert portal/js/review-kit/ nach public/vendor/review-kit/)
import { createDraw, shortText } from './vendor/review-kit/draw.js';
import { createPanel } from './vendor/review-kit/panel.js';
import { createNoteField } from './vendor/review-kit/notefield.js';
import { bindKeys } from './vendor/review-kit/keys.js';

// die drei SDK-Module parallel laden (index.html lädt sie per modulepreload schon vor)
const [{ initializeApp }, { getAuth, signInAnonymously, signOut, onAuthStateChanged }, fs] = await Promise.all([
  import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore.js`)]);
const { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, getDoc, setDoc, addDoc, deleteDoc,
  collection, onSnapshot, query, orderBy, serverTimestamp } = fs;

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
// Zwischenspeicher im Browser: beim zweiten Öffnen stehen die Folien sofort da, der Server liefert nur Änderungen nach
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch { db = getFirestore(app); }

/* ------------------------------------------------------------------ kleine DOM-Helfer */
function el(spec, attrs, ...kids) {
  if (attrs && (attrs instanceof Node || typeof attrs === 'string' || Array.isArray(attrs))) { kids.unshift(attrs); attrs = null; }
  const [tag, ...cls] = spec.split('.');
  const n = document.createElement(tag || 'div');
  cls.forEach((c) => n.classList.add(c));
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'on') Object.entries(v).forEach(([e, f]) => n.addEventListener(e, f));
    else if (k === 'style') Object.assign(n.style, v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
const $ = (id) => document.getElementById(id);
const arr = (v) => (Array.isArray(v) ? v : []);
let toastT;
function toast(msg, ms = 3200) { const x = $('toast'); x.textContent = msg; x.dataset.show = 'true'; clearTimeout(toastT); toastT = setTimeout(() => { x.dataset.show = 'false'; }, ms); }
const badge = (text, tone) => el(`span.badge${tone ? `.badge--${tone}` : ''}`, text);
const dfmt = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' });
const tfmt = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const asDate = (x) => (x?.toDate ? x.toDate() : x ? new Date(x) : null);

const VERDICT = { ok: 'success', doubt: 'warning', wrong: 'danger' };
const verdict = (v) => [t(`v_${v}`), VERDICT[v] ?? 'outline'];
const STATUS = { open: 'warning', in_progress: 'accent', incorporated: 'success', answered: 'outline', rejected: 'outline', decision: 'outline', recorded: 'outline' };
const STAGE = { unchecked: 'outline', verified: 'success', confirmed: 'success', disputed: 'danger' };
const NUM = { sourced: 'success', derived: 'outline', wrong: 'danger', unverified: 'danger' };

/* ------------------------------------------------------------------ Sprache */
document.documentElement.lang = lang;
$('who').textContent = t('checking_link');
$('title').textContent = t('review_slides');
const picker = el('select.input.rva-lang', { 'aria-label': t('language') }, LANGS.map((l) => el('option', { value: l.id, selected: l.id === lang }, l.label)));
picker.addEventListener('change', () => { setLang(picker.value); location.reload(); });
document.querySelector('.rva-head').append(picker);

/** Ladeanzeige mit Text, bis die erste Folie steht (sonst sieht es aus, als lade nichts). */
function phase(text) {
  const m = $('main');
  if (!m.querySelector('.rva-stage')) m.replaceChildren(el('div.rva-loading', el('span.rva-spinner', { 'aria-hidden': 'true' }), el('p.small.muted', text)));
}

function fail(title, text) {
  $('who').textContent = t('no_access');
  $('title').textContent = title;
  $('main').replaceChildren(el('div.card.rva-msg', el('p', text)));
}

async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/* ------------------------------------------------------------------ Zugang */
const token = (location.pathname.match(/^\/r\/([A-Za-z0-9_-]{20,})/) ?? [])[1];
if (!token) fail('Fundus Review', t('open_via_link'));
else start().catch((e) => fail(t('not_loadable'), t('not_loadable_text', { err: e.code ?? e.message })));

async function start() {
  phase(t('checking_link'));
  const [hash] = await Promise.all([sha256(token), signInAnonymously(auth)]);
  await new Promise((res) => { const off = onAuthStateChanged(auth, (u) => { if (u) { off(); res(); } }); });
  const cref = doc(db, 'claims', auth.currentUser.uid);
  // Link und eigene Anmeldung gleichzeitig lesen (eine Runde zum Server statt zwei)
  const [acc, have] = await Promise.all([getDoc(doc(db, 'access', hash)), getDoc(cref).catch(() => null)]);
  if (!acc.exists()) { fail(t('link_invalid'), t('link_invalid_text')); return; }
  const a = acc.data();
  if (!a.active || asDate(a.expires) < new Date()) { fail(t('link_expired'), t('link_expired_text')); return; }
  // Eine anonyme Anmeldung gehört zu genau einem Link (Regeln: claims nur anlegen, nie ändern). Wurde in diesem Browser
  // schon ein anderer Link geöffnet, zeigt die gespeicherte Anmeldung noch auf jene Prüfung: neu anonym anmelden.
  if (have?.exists() && have.data().hash !== hash) {
    await signOut(auth);
    await signInAnonymously(auth);
    await setDoc(doc(db, 'claims', auth.currentUser.uid), { hash, review: a.review, reviewer: a.reviewer });
  } else if (!have?.exists()) await setDoc(cref, { hash, review: a.review, reviewer: a.reviewer });
  phase(t('loading_slides'));
  const me = { id: a.reviewer, name: a.name };
  $('who').textContent = t('signed_in_as', { name: me.name });
  run(a.review, me, a, hash);
}


/* ------------------------------------------------------------------ Formen über Firestore
 * Firestore speichert keine Listen in Listen. Der Stift mit mehreren Strichen ({tool:'pen', strokes:[[x1, y1, …], …]})
 * geht deshalb als ein Text je Strich ("0.12,0.4,0.125,0.41") hinaus; die Regeln lassen darin nur Zahlen von 0 bis 1
 * mit höchstens 3 Nachkommastellen zu. review_sync macht daraus wieder Zahlenlisten (feedback.shape wie im Portal). */
const r3 = (v) => Math.round(v * 1000) / 1000;
function toWire(s) {
  const c = clampShape(s);
  if (c?.tool === 'pen') return { tool: 'pen', strokes: c.strokes.map((st) => st.map((v) => String(r3(v))).join(',')) };
  return c;
}
function fromWire(s) {
  if (s?.tool !== 'pen' || !Array.isArray(s.strokes)) return s;
  const strokes = s.strokes.map((st) => (typeof st === 'string' ? st.split(',').map(Number) : Array.isArray(st) ? st : []))
    .filter((st) => st.length >= 2 && st.every((v) => typeof v === 'number' && Number.isFinite(v)));
  return { tool: 'pen', strokes };
}

/* ------------------------------------------------------------------ Prüfung */
function run(rid, me, access, hash) {
  const S = { review: null, slides: [], people: new Map(), items: [], pos: 1, tab: 'comments', tool: null, rect: null,
    done: new Set(), progress: new Map(), finished: !!access.finished, showAll: null, first: null };
  const main = $('main');
  const appRoot = $('app');

  // ---------------------------------------------------------------- Gerüst: Leiste, Folienleiste, Bühne, Notizbereich, Feld
  const prev = el('button.btn.btn--small.rva-nav', { type: 'button', 'aria-label': t('prev_slide'), title: `${t('prev_slide')} (K, ←)` }, '←');
  const next = el('button.btn.btn--small.rva-nav', { type: 'button', 'aria-label': t('next_slide'), title: `${t('next_slide')} (J, →)` }, '→');
  const posEl = el('span.rva-pos');
  const TOOL_DEFS = [
    { t: null, key: 'v', ic: 'v', label: t('tool_pointer'), title: t('tool_pointer_title') },
    { t: 'rect', key: 'r', ic: 'r', label: t('tool_rect'), title: t('tool_rect_title') },
    { t: 'ellipse', key: 'c', ic: 'o', label: t('tool_ellipse'), title: t('tool_ellipse_title') },
    { t: 'arrow', key: 'a', ic: 'a', label: t('tool_arrow'), title: t('tool_arrow_title') },
    { t: 'pen', key: 'p', ic: 'p', label: t('tool_pen'), title: t('tool_pen_title') },
    { t: 'text', key: 't', ic: 't', label: t('tool_text'), title: t('tool_text_title') },
  ].filter((x) => x.t === null || TOOLS.includes(x.t));
  const toolBtns = TOOL_DEFS.map((x) => {
    const b = el('button.rva-tool', { type: 'button', 'aria-pressed': 'false', 'data-tool': x.t ?? 'pointer', title: `${x.title} (${x.key.toUpperCase()})` },
      el('i', { class: `rva-tic rva-tic--${x.ic}`, 'aria-hidden': 'true' }), el('span.rva-tool__l', x.label), el('kbd', x.key.toUpperCase()));
    b.addEventListener('click', () => setTool(x.t));
    return b;
  });
  const tools = el('div.rva-tools', { role: 'group', 'aria-label': t('mark_area') }, toolBtns);
  const mine = el('span.rva-prog');
  const laySide = el('button.rva-lay', { type: 'button', 'aria-pressed': 'false', title: t('layout_side'), 'aria-label': t('layout_side') }, '▥');
  const layDock = el('button.rva-lay', { type: 'button', 'aria-pressed': 'false', title: t('layout_dock'), 'aria-label': t('layout_dock') }, '▤');
  laySide.addEventListener('click', () => setLayout('side'));
  layDock.addEventListener('click', () => setLayout('dock'));
  const laySeg = el('span.rva-layseg', { role: 'group', 'aria-label': t('layout') }, laySide, layDock);
  // Vollbild: Folie, Leiste und „Folie durchgesehen“ füllen den Bildschirm; Knopf, Symbol auf der Folie, Taste F
  const fullBtn = el('button.btn.btn--small.rva-full', { type: 'button', 'aria-pressed': 'false', title: t('full_title') });
  const bar = el('div.rva-bar', prev, posEl, next, el('span.rva-sep'), tools, el('span.rva-grow'), mine, laySeg, fullBtn);

  const strip = el('nav.rva-strip', { 'aria-label': t('review_slides') });

  const img = el('img.rva-img', { alt: '', draggable: 'false' });
  const marks = newSvg();
  marks.classList.add('rk-layer', 'rva-marks');
  const pins = el('div.rva-pins');
  const corner = el('button.rva-corner', { type: 'button' });
  const frame = el('div.rk-frame.rva-frame', img, marks, pins, corner);
  const stage = el('div.rva-stage', frame);

  // statt der Urteile des Portals: „Folie durchgesehen“ an derselben Stelle direkt unter der Folie
  const slideLbl = el('span.rva-lbl');
  const doneBtn = el('button.btn.btn--small.rva-done', { type: 'button', 'aria-pressed': 'false', title: t('slide_done_title') }, t('slide_done'));
  const hint = el('span.rva-hint');
  const doneBar = el('div.rva-donebar', slideLbl, doneBtn, el('span.rva-grow'), hint);

  const notesHead = el('div.rva-notes__head');
  const tabs = el('div.rk-tabs', { role: 'tablist' });
  const collapsedLine = el('div.rk-collapsed');
  const list = el('div.rk-list');
  const notes = el('div.rva-notes', notesHead, tabs, collapsedLine, list);
  const fieldWrap = el('div.rva-fieldwrap');
  const panelRoot = el('div.rva-panel');
  main.classList.add('rva-main--review');
  main.replaceChildren(bar, el('div.rva-work', strip, panelRoot));

  // die Seite folgt der sichtbaren Höhe: bei offener Bildschirmtastatur (iPad) bleiben Feld und „Senden“ darüber
  const fitViewport = () => appRoot.style.setProperty('--vvh', `${Math.round(window.visualViewport?.height ?? window.innerHeight)}px`);
  window.visualViewport?.addEventListener('resize', fitViewport);
  window.addEventListener('resize', fitViewport);
  fitViewport();
  const panel = createPanel({ root: panelRoot, stage, verdict: doneBar, notes, field: fieldWrap,
    strings: { resize: t('resize') }, layout: { strip: 0, bar: 0 } });
  const draw = createDraw({
    frame, img,
    strings: { done: t('sk_done'), doneTitle: t('sk_done_title'), discard: t('sk_discard'), undo: t('sk_undo'), bar: t('sk_bar') },
    onShape: (shape) => onShape(shape),
    onCancel: () => {},
  });
  // nach dem Abschluss ist der Link nur noch lesend: auch der Pencil zeichnet dann nicht
  stage.addEventListener('pointerdown', (e) => { if (S.finished) e.stopPropagation(); }, true);
  // genau eine aktive Eingabe: Tippen ins Feld schliesst eine laufende Skizze ab
  fieldWrap.addEventListener('focusin', () => { if (draw.tool === 'pen') draw.finalize(); });
  fieldWrap.addEventListener('input', () => { if (S.rect?.tool === 'text') drawMarks(); });

  // ---------------------------------------------------------------- Vollbild
  const isFull = () => document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
  const showFull = (on) => {
    appRoot.classList.toggle('rva--full', on);
    document.body.classList.toggle('rva-noscroll', on);
    fullBtn.textContent = on ? t('full_off') : t('full_on');
    fullBtn.setAttribute('aria-pressed', String(on));
    corner.textContent = on ? '⤡' : '⤢';
    corner.title = on ? t('full_off').replace(/^\S+\s/, '') : t('full_on').replace(/^\S+\s/, '');
    corner.setAttribute('aria-label', corner.title);
    window.dispatchEvent(new Event('resize'));   // das Panel misst die Fläche neu
  };
  const toggleFull = async () => {
    const on = !appRoot.classList.contains('rva--full');
    showFull(on);
    try {
      if (on && !isFull()) await (appRoot.requestFullscreen?.() ?? appRoot.webkitRequestFullscreen?.());
      else if (!on && isFull()) await (document.exitFullscreen?.() ?? document.webkitExitFullscreen?.());
    } catch { /* nur Fenster füllen */ }
  };
  const leftFull = () => { if (!isFull() && appRoot.classList.contains('rva--full')) showFull(false); };
  document.addEventListener('fullscreenchange', leftFull);
  document.addEventListener('webkitfullscreenchange', leftFull);
  fullBtn.addEventListener('click', toggleFull);
  corner.addEventListener('click', (e) => { e.stopPropagation(); toggleFull(); });
  corner.addEventListener('pointerdown', (e) => e.stopPropagation());   // kein Zeichnen beim Tippen auf das Symbol
  img.addEventListener('dblclick', () => { if (!S.tool) toggleFull(); });
  showFull(false);

  // ---------------------------------------------------------------- Tasten (wie im Portal) und Finger
  prev.addEventListener('click', () => go(neighbour(-1)));
  next.addEventListener('click', () => go(neighbour(1)));
  const keyMap = {
    j: () => go(neighbour(1)), ArrowRight: () => go(neighbour(1)), k: () => go(neighbour(-1)), ArrowLeft: () => go(neighbour(-1)),
    f: () => toggleFull(),
    n: () => field?.focus(),
    l: () => setLayout(panel.mode === 'dock' ? 'side' : 'dock'),
  };
  for (const x of TOOL_DEFS) keyMap[x.key] = () => setTool(x.t);
  bindKeys(keyMap, { except: () => !!document.querySelector('dialog[open]') });
  // Esc verlässt nur das Vollbild im Fenster (das echte Vollbild beendet der Browser selbst); im Textfeld verlässt Esc das Feld
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.target?.closest?.('input, textarea, select')) return;
    if (appRoot.classList.contains('rva--full') && !isFull()) showFull(false);
  });
  // Finger: waagrecht wischen blättert (die Bühne lässt pan-y dem Browser)
  let x0 = null;
  stage.addEventListener('touchstart', (e) => {
    // with a drawing tool chosen the finger draws – no page turn then
    x0 = e.touches.length === 1 && !stage.querySelector('.rk-frame--draw') ? e.touches[0].clientX : null;
  }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0; x0 = null;
    if (Math.abs(dx) > 60) go(neighbour(dx < 0 ? 1 : -1));
  });

  function setTool(tool) {
    if (S.finished) tool = null;
    S.tool = tool;
    draw.setTool(tool);
    drawBar(); drawDone();
    if (tool) { S.tab = 'comments'; drawNotes(); toast(t(`tool_${tool}_hint`)); }
  }
  function setLayout(m) { panel.setMode(m); drawBar(); }

  // ---------------------------------------------------------------- Textfeld (review-kit)
  let field = null;
  let fieldKey = null;
  function makeField(force = false) {
    const s = slide();
    if (!s) return;
    if (S.finished) {
      field?.destroy(); field = null; fieldKey = null;
      fieldWrap.replaceChildren(el('p.small.rva-finished', t('field_finished')));
      return;
    }
    const key = `rv:${rid}:${me.id}:${s.position}`;
    if (field && fieldKey === key && !force) return;
    field?.destroy();
    fieldKey = key;
    field = createNoteField({
      strings: { newNote: t('new_comment'), editNote: t('new_comment'), error: t('w_error'), suggestion: t('w_suggestion'), save: t('send'),
        chars: t('chars'), draftSaving: t('draft_saving'), draftSaved: t('draft_saved'),
        chip: { rect: t('tool_rect'), ellipse: t('tool_ellipse'), arrow: t('tool_arrow'), pen: t('tool_sketch'), text: t('tool_text') } },
      draftKey: key,
      onSave: (v) => send(v),
      onCancel: () => {},
    });
    fieldWrap.replaceChildren(field.root);
    const ta = field.root.querySelector('textarea');
    ta.placeholder = S.rect ? t('comment_marked_placeholder') : t('comment_placeholder_kit');
    ta.setAttribute('aria-label', t('comment_label'));
    // einen gespeicherten Entwurf gleich zeigen (das Feld lädt ihn beim Fokus)
    try { if (localStorage.getItem(`fundus-review-draft:${key}`)) { ta.focus({ preventScroll: true }); ta.blur(); } } catch { /* privat */ }
    if (S.rect) field.attach(S.rect);
  }

  async function send({ text, weight, saveAndNext }) {
    const s = slide();
    if (!s || S.finished) return;
    const shape = S.rect ? toWire(S.rect) : null;
    try {
      await addDoc(collection(db, 'reviews', rid, 'items'), {
        slide: s.position, exhibit: s.exhibit, version: s.version, kind: shape ? 'shape' : 'comment', text,
        weight: weight === 'suggestion' ? 'suggestion' : 'error',
        author: me.id, authorName: me.name, created: serverTimestamp(), synced: false, ...(shape ? { shape } : {}),
      });
    } catch (e) { toast(t('not_sent', { err: e.code ?? e.message }), 5000); return false; }
    if (slide() === s) { S.rect = null; makeField(true); drawMarks(); }
    toast(t('comment_sent'));
    if (saveAndNext) go(neighbour(1));
    return true;
  }

  // ---------------------------------------------------------------- Zeichnen: eine Form je Beitrag (S.rect)
  let navigating = false;
  function onShape(shape) {
    if (S.finished || !isShape(shape)) return;
    S.rect = shape;
    makeField();
    field?.attach(shape);
    const ta = field?.root.querySelector('textarea');
    if (ta) ta.placeholder = t('comment_marked_placeholder');
    if (S.tab !== 'comments') { S.tab = 'comments'; drawNotes(); }
    drawMarks();
    if (!navigating) field?.focus();
  }

  onSnapshot(doc(db, 'access', hash), (d) => {
    const f = !!d.data()?.finished;
    if (f !== S.finished) { S.finished = f; S.rect = null; setTool(null); drawAll(); makeField(true); }
  }, () => {});
  onSnapshot(doc(db, 'reviews', rid), (d) => {
    S.review = d.data();
    $('title').textContent = S.review?.title ?? t('review');
    document.title = `${S.review?.title ?? t('review')} · Fundus Review`;
    $('meta').textContent = [S.review?.project, S.review?.round > 1 ? t('round', { n: S.review.round }) : null,
      access.expires ? t('valid_until', { date: dfmt.format(asDate(access.expires)) }) : null].filter(Boolean).join(' · ');
  }, () => fail(t('no_access'), t('not_shared')));
  // erste Folie einzeln holen: die Liste aller Folien trägt Quellen und Daten mit (bei 70 Folien rund 2 MB) und kommt später
  getDoc(doc(db, 'reviews', rid, 'slides', String(S.pos))).then((d) => { if (d.exists() && !S.slides.length) { S.first = d.data(); drawAll(); } }).catch(() => {});
  onSnapshot(query(collection(db, 'reviews', rid, 'slides'), orderBy('position')), (q) => {
    S.slides = q.docs.map((d) => d.data());
    if (!S.slides.some((s) => s.position === S.pos) && S.slides.length) S.pos = S.slides[0].position;
    drawAll();
  });
  onSnapshot(collection(db, 'reviews', rid, 'reviewers'), (q) => { q.docs.forEach((d) => S.people.set(d.id, d.data())); drawAll(); });
  onSnapshot(collection(db, 'reviews', rid, 'progress'), (q) => {
    S.progress = new Map(q.docs.map((d) => [d.id, new Set(d.data().slides ?? [])]));
    S.done = S.progress.get(me.id) ?? new Set();
    drawAll();
  });
  onSnapshot(query(collection(db, 'reviews', rid, 'items'), orderBy('created')), (q) => {
    S.items = q.docs.map((d) => { const x = d.data(); return { id: d.id, ...x, ...(x.shape ? { shape: fromWire(x.shape) } : {}) }; });
    drawAll();
  });

  const slide = () => S.slides.find((s) => s.position === S.pos) ?? (S.slides.length ? null : S.first?.position === S.pos ? S.first : null);
  const itemsOf = (s) => S.items.filter((i) => i.slide === s.position);
  const shapesOf = (s) => itemsOf(s).filter((x) => isShape(x.shape) && x.version === s.version);
  /** Position der Nachbarfolie (dir = +1 / −1) oder null. */
  function neighbour(dir) {
    const i = S.slides.findIndex((s) => s.position === S.pos);
    return i < 0 ? null : S.slides[i + dir]?.position ?? null;
  }
  /** Folie verlassen: laufende Skizze abschliessen; eine Markierung mit Text wird gesendet, ohne Text verworfen (wie im Portal). */
  async function leave() {
    navigating = true;
    try { draw.finalize(); } finally { navigating = false; }
    if (S.rect && !S.finished) {
      const text = field?.value.trim();
      if (text) await send({ text, weight: 'error', saveAndNext: false });
      else toast(t('mark_discarded'));
    }
    S.rect = null;
  }
  async function go(p) {
    if (p === null || p === undefined || p === S.pos || !S.slides.some((s) => s.position === p)) return;
    await leave();
    S.pos = p; S.showAll = null;
    S.tool = null; draw.setTool(null);
    drawAll();
  }

  doneBtn.addEventListener('click', async () => {
    if (S.finished) return;
    const p = S.pos;
    const nextSet = new Set(S.done);
    if (nextSet.has(p)) nextSet.delete(p); else nextSet.add(p);
    // the last slide finishes the review: from then on the link is read-only
    if (S.slides.every((x) => nextSet.has(x.position)) && !window.confirm(t('finish_confirm'))) return;
    doneBtn.disabled = true;
    try {
      await setDoc(doc(db, 'reviews', rid, 'progress', me.id), { slides: [...nextSet].sort((a, b) => a - b), updated: serverTimestamp() });
      toast(nextSet.has(p) ? t('marked_done') : t('unmarked'));
      if (nextSet.has(p)) { const i = S.slides.findIndex((s) => s.position === p); const nx = S.slides.slice(i + 1).find((s) => !nextSet.has(s.position)); if (nx) go(nx.position); }
    } catch (e) { toast(t('not_saved', { err: e.code ?? e.message }), 5000); }
    doneBtn.disabled = false;
  });

  function drawAll() {
    const s = slide();
    drawBar();
    if (!s) { list.replaceChildren(el('p.small.muted.rva-pad', t('loading_slides'))); return; }
    const all = S.slides.length ? S.slides : [s];
    const i = all.indexOf(s);
    showImage(s);
    // Nachbarfolien vorladen: Blättern zeigt sofort das scharfe Bild
    [all[i - 1], all[i + 1]].forEach((x) => { if (x?.image && !preloaded.has(x.image)) { preloaded.add(x.image); new Image().src = x.image; } });
    drawStrip();
    drawDone();
    drawMarks();
    drawNotes();
    makeField();
  }

  function drawBar() {
    const s = slide();
    const all = S.slides.length ? S.slides : s ? [s] : [];
    const i = s ? all.indexOf(s) : -1;
    const total = S.slides.length || S.review?.slideCount || 1;
    posEl.textContent = s ? t('slide_n_of', { n: i + 1, total }) : '';
    prev.disabled = i <= 0; next.disabled = i < 0 || i >= all.length - 1;
    tools.hidden = S.finished;
    toolBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tool === (S.tool ?? 'pointer'))));
    const nDone = S.slides.filter((x) => S.done.has(x.position)).length;
    const txt = S.slides.length && nDone === S.slides.length ? t('progress_all', { total }) : t('progress_mine', { n: nDone, total });
    mine.replaceChildren(el('i', { style: { '--p': `${Math.round(100 * nDone / Math.max(1, total))}%` }, 'aria-hidden': 'true' }), el('span.rva-prog__l', txt));
    mine.title = txt;
    laySide.setAttribute('aria-pressed', String(panel.mode === 'side'));
    layDock.setAttribute('aria-pressed', String(panel.mode === 'dock'));
  }

  function drawDone() {
    const s = slide();
    if (!s) return;
    const all = S.slides.length ? S.slides : [s];
    slideLbl.textContent = t('slide_n', { n: all.indexOf(s) + 1 });
    const isDone = S.done.has(s.position);
    doneBtn.setAttribute('aria-pressed', String(isDone));
    doneBtn.textContent = S.finished ? t('done_locked') : isDone ? t('slide_done_on') : t('slide_done');
    doneBtn.disabled = S.finished;
    hint.replaceChildren(S.tool === 'pen' || S.rect?.tool === 'pen' ? t('pencil_hint') : '',
      el('span.rva-hint__keys', el('kbd', 'J'), ` ${t('keys_hint')}`, el('kbd', 'K'), ` ${t('keys_prev')}`, el('kbd', 'N'), ` ${t('keys_note')}`));
  }

  /** Folienbild: zuerst die kleine Vorschau (meist schon geladen), dann das scharfe Bild, sobald es da ist. */
  const preloaded = new Set();
  function showImage(s) {
    if (img.dataset.src === s.image) return;
    img.dataset.src = s.image; img.alt = s.title ?? '';
    const full = new Image();
    full.src = s.image;
    if (full.complete) { img.src = s.image; frame.classList.remove('rva-frame--loading'); return; }
    if (s.preview && s.preview !== s.image) img.src = s.preview; else img.removeAttribute('src');
    frame.classList.add('rva-frame--loading');
    const done = () => { if (img.dataset.src !== s.image) return; img.src = s.image; frame.classList.remove('rva-frame--loading'); };
    full.onload = done; full.onerror = done;
  }

  /** Markierungen auf der Folie: eigene in Korrektur-Magenta, andere Personen grün, Gemini violett (beide gestrichelt). */
  function pin(x, y, label, who, title, text) {
    const out = [el('span.rk-pin', { class: `rk-pin rva-pin--${who}`, title: title ?? null, style: { left: `${x * 100}%`, top: `${y * 100}%` } }, label)];
    // rechts auf der Folie steht der Kurztext links der Nadel, damit er nicht über den Rand in den Notizbereich ragt
    if (text) out.push(el('span.rk-plabel', { class: `rk-plabel rva-pin--${who}${x > 0.6 ? ' rva-plabel--left' : ''}`, style: { left: `${x * 100}%`, top: `${y * 100}%` } }, text));
    return out;
  }
  // Name einer Person aus der Liste der Prüfenden (vom Fundus geschrieben), nicht aus dem Beitrag selbst; ältere Beiträge
  // ohne Eintrag in der Liste zeigen weiter ihren authorName.
  const nameOf = (x) => S.people.get(String(x.author))?.name ?? x.authorName ?? '';
  const whoOf = (x) => (x.author?.startsWith('ai:') ? 'ai' : x.author === me.id ? 'mine' : 'person');
  function drawMarks() {
    marks.replaceChildren();
    pins.replaceChildren();
    const s = slide();
    if (!s) return;
    shapesOf(s).forEach((x, k) => {
      const who = whoOf(x);
      marks.append(shapeNode(x.shape, `shape shape--${who}`));
      const a = anchor(x.shape);
      pins.append(...pin(a.x, a.y, String(k + 1), who, `${nameOf(x)}: ${x.text}`, x.shape.tool === 'text' ? shortText(x.text) : null));
    });
    if (S.rect) {
      marks.append(shapeNode(S.rect, 'shape shape--pending'));
      const a = anchor(S.rect);
      pins.append(...pin(a.x, a.y, '+', 'pending', null, S.rect.tool === 'text' ? shortText(field?.value) || t('text_pending') : null));
    }
  }

  /** Folienleiste nur neu bauen, wenn sich Folien, Beiträge oder „durchgesehen“ ändern; beim Blättern nur markieren. */
  let stripKey = '';
  function drawStrip() {
    const key = JSON.stringify([S.slides.map((x) => [x.position, x.preview ?? x.image, x.title]), S.items.map((y) => [y.slide, y.kind]), [...S.done]]);
    if (key !== stripKey) { stripKey = key; buildStrip(); }
    strip.querySelectorAll('.rva-thumb').forEach((b) => {
      const on = b.dataset.pos === String(S.pos);
      b.setAttribute('aria-current', on ? 'true' : 'false');
      if (on && b.offsetParent) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }
  function buildStrip() {
    strip.replaceChildren(...S.slides.map((x, k) => {
      const n = S.items.filter((y) => y.slide === x.position && y.kind !== 'check').length;
      const b = el('button.rva-thumb', { type: 'button', 'data-pos': String(x.position), title: x.title ?? '' },
        el('img', { src: x.preview ?? x.image, alt: '', loading: 'lazy', draggable: 'false' }), el('span.rva-thumb__n', String(k + 1)),
        n ? el('span.rva-thumb__c', String(n)) : null,
        S.done.has(x.position) ? el('span.rva-thumb__done', { title: t('reviewed') }, '✓') : null);
      b.addEventListener('click', () => go(x.position));
      return b;
    }));
  }

  // ---------------------------------------------------------------- Notizbereich: Reiter und Liste
  function drawNotes() {
    const s = slide();
    if (!s) return;
    const its = itemsOf(s);
    const shapes = shapesOf(s);
    const comments = its.filter((x) => x.kind !== 'check');
    const all = S.slides.length ? S.slides : [s];
    notesHead.replaceChildren(el('span.rva-lbl', s.eyebrow ?? t('slide_n', { n: all.indexOf(s) + 1 })), el('span.rva-notes__title', { title: s.title ?? '' }, s.title ?? ''));
    const counts = { comments: comments.length, sources: arr(s.sources).length, data: arr(s.data).length + arr(s.numbers).length, refs: null };
    const tab = (k, label) => {
      const x = el('span', { role: 'tab', tabindex: '0', 'aria-selected': String(S.tab === k), class: S.tab === k ? 'on' : null }, label,
        counts[k] !== null ? el('span.rva-tabc', String(counts[k])) : null);
      const pick = () => { S.tab = k; drawNotes(); };
      x.addEventListener('click', pick);
      x.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
      return x;
    };
    tabs.replaceChildren(tab('comments', t('tab_comments')), tab('sources', t('tab_sources')), tab('data', t('tab_data')), tab('refs', t('tab_refs')));
    const listBtn = el('button.btn.btn--small', { type: 'button' }, t('list_open'));
    listBtn.addEventListener('click', () => notes.classList.remove('rk-notes--collapsed'));
    collapsedLine.replaceChildren(el('span.rva-lbl', t('slide_n', { n: all.indexOf(s) + 1 })),
      el('span', comments.length === 1 ? t('one_comment') : t('n_comments', { n: comments.length })), el('span.rva-grow'), listBtn);
    let body;
    if (S.tab === 'comments') body = commentsTab(comments, shapes);
    else if (S.tab === 'sources') body = checksTab(s, 'sources');
    else if (S.tab === 'refs') body = refsTab();
    else body = checksTab(s, 'data');
    list.replaceChildren(body);
  }

  function itemCard(x, num) {
    const own = x.author === me.id;
    const who = whoOf(x);
    const stKey = x.status ?? (x.synced ? 'open' : '');
    const del = own && !x.synced && !S.finished ? el('button.btn.btn--ghost.btn--small', { type: 'button' }, t('delete')) : null;
    del?.addEventListener('click', async () => {
      try { await deleteDoc(doc(db, 'reviews', rid, 'items', x.id)); toast(t('deleted')); } catch (e) { toast(t('not_saved', { err: e.code ?? e.message }), 5000); }
    });
    return el('li.rva-item', { class: `rva-item rva-item--${who}` },
      el('span', { class: `rva-num rva-pin--${who}${num ? '' : ' rva-num--none'}` }, num ? String(num) : ''),
      el('div.rva-item__body',
        el('div.rva-item__text', x.weight === 'suggestion' ? el('span.rva-wt', { title: t('suggestion') }, '◇ ') : null, x.text ?? ''),
        el('div.rva-item__meta', el('span', own ? `${nameOf(x)} (${t('you')})` : nameOf(x)), ' · ',
          el('span', x.created ? tfmt.format(asDate(x.created)) : t('sending')),
          x.shape && isShape(x.shape) ? ` · ${t(x.shape.tool === 'pen' ? 'tool_sketch' : `tool_${x.shape.tool}`)}` : '',
          x.verdict ? [' ', badge(...verdict(x.verdict))] : null),
        x.note ? el('p.small.muted', x.note) : null,
        x.reply ? el('p.small.rva-reply', el('strong', `${x.resolvedVersion ? t('reply_version', { v: x.resolvedVersion }) : t('reply')}: `), x.reply) : null),
      el('div.rva-item__side',
        STATUS[stKey] ? badge(t(`s_${stKey}`), STATUS[stKey]) : x.synced === false ? badge(t('sent_badge'), 'outline') : null,
        del));
  }

  function commentsTab(comments, shapes) {
    const body = comments.length ? el('ul.rva-items', comments.map((x) => itemCard(x, shapes.indexOf(x) >= 0 ? shapes.indexOf(x) + 1 : null)))
      : el('p.small.muted.rva-pad', t('no_comments'));
    return el('div.rva-tab.rva-tab--comments', body, S.finished ? null : el('p.small.muted.rva-pad', t('mark_hint')));
  }

  /** Zahlen der Folie, wie Gemini sie geprüft hat (nur lesend) – unter „Daten“. */
  function numbersList(s) {
    const ns = arr(s.numbers);
    if (!ns.length) return null;
    return el('div.rva-nums', el('span.label', t('numbers_of_slide', { by: ns[0].by ?? 'Gemini' })), el('p.small.muted', t('numbers_hint')),
      el('ul.rva-checks', ns.map((x) => {
        const target = { kind: 'number', id: String(x.id) };
        const latest = new Map();
        S.items.filter((y) => y.kind === 'check' && y.target?.kind === 'number' && String(y.target?.id) === target.id).forEach((y) => latest.set(y.author, y));
        return el('li.rva-check',
          el('div.rva-check__head', el('span', el('strong', x.number), x.claim ? ` – ${x.claim}` : ''), badge(t(`n_${x.verdict}`), NUM[x.verdict] ?? 'outline')),
          x.note && x.verdict !== 'sourced' ? el('span.small.muted', x.note) : null,
          x.evidence ? el('blockquote.small.rva-quote', `“${x.evidence}”`) : null,
          x.deep_url ? el('a.small.rva-deep', { href: x.deep_url, target: '_blank', rel: 'noopener noreferrer' }, t('open_place')) : null,
          latest.size ? votes(latest) : null,
          x.id ? verdictButtons(s, target, latest.get(me.id), { choices: ['ok', 'wrong'], labels: { ok: t('num_ok'), wrong: t('num_wrong') } }) : null);
      })));
  }

  function checksTab(s, which) {
    const tab = checksTabInner(s, which);
    if (which === 'data') { const nl = numbersList(s); if (nl) tab.append(nl); }
    return tab;
  }

  function checksTabInner(s, which) {
    const rows = arr(s[which]);
    if (!rows.length) return el('div.rva-tab', el('p.small.muted', which === 'sources' ? t('no_sources') : t('no_data')),
      s.sources_text && which === 'sources' ? el('p.small', el('span.label', t('source_line')), s.sources_text) : null);
    const list = el('ul.rva-checks', rows.slice(0, S.showAll?.[which] ? rows.length : 8).map((r) => checkRow(s, which, r)));
    const more = rows.length > 8 && !S.showAll?.[which] ? el('button.btn.btn--small', { type: 'button' }, t('show_all', { n: rows.length })) : null;
    more?.addEventListener('click', () => { S.showAll = { ...(S.showAll ?? {}), [which]: true }; drawNotes(); });
    return el('div.rva-tab', el('p.small.rva-optional', t('optional_hint')), el('p.small.muted', which === 'sources' ? t('ask_source') : t('ask_data')),
      list, more);
  }

  /** Quellenverzeichnis über alle Folien: jede Quelle einmal, mit den Folien, die sie nutzen, Fundstelle und Urteil. */
  function refsTab() {
    const refs = new Map();
    for (const x of S.slides) {
      for (const r of arr(x.sources)) {
        const k = String(r.id);
        if (!refs.has(k)) refs.set(k, { r, slides: [] });
        refs.get(k).slides.push(x);
      }
    }
    const rows = [...refs.values()];
    const noRef = S.slides.filter((x) => !arr(x.sources).length);
    return el('div.rva-tab',
      el('p.small.rva-optional', t('optional_hint')),
      el('p.small.muted', t('refs_intro', { n: rows.length, total: S.slides.length })),
      rows.length ? el('ol.rva-checks.rva-refs', rows.map(({ r, slides }) => {
        const li = checkRow(slides[0], 'sources', r);
        li.prepend(el('div.small.rva-used', t('used_on'), slides.map((x, k) => {
          const a = el('button.rva-link', { type: 'button' }, String(S.slides.indexOf(x) + 1));
          a.addEventListener('click', () => { S.tab = 'sources'; if (x.position === S.pos) drawNotes(); else go(x.position); });
          return [k ? ', ' : '', a];
        })));
        return li;
      })) : el('p.small.muted', t('refs_none')),
      noRef.length ? el('div.small', el('span.label', t('only_source_line')),
        el('ul.rva-votes', noRef.map((x) => el('li', el('strong', `${t('slide_n', { n: S.slides.indexOf(x) + 1 })}: `), x.sources_text ?? t('no_source_given'))))) : null);
  }

  /** Urteile der Prüfenden (letztes je Person). */
  function votes(latest) {
    return el('ul.rva-votes', [...latest.values()].map((x) => el('li.small', badge(...verdict(x.verdict)), ` ${x.author === me.id ? t('you') : nameOf(x)}`, x.note ? ` – ${x.note}` : '')));
  }

  /** Urteilsknöpfe (freiwillig). aspect 'usage' = belegt diese Folie, 'source' = die Quelle selbst ist echt. */
  function verdictButtons(s, target, myLast, { aspect = 'usage', labels = {}, choices = ['ok', 'doubt', 'wrong'] } = {}) {
    if (S.finished) return null;
    const note = el('input.input', { type: 'text', placeholder: t('note_placeholder'), maxlength: 2000, 'aria-label': t('note') });
    const btns = choices.map((v) => {
      const l = labels[v] ?? verdict(v)[0];
      const b = el('button.btn.btn--small.rva-verdict', { type: 'button', 'data-v': v, 'aria-pressed': String(myLast?.verdict === v) }, l);
      b.addEventListener('click', async () => {
        if (v !== 'ok' && !note.value.trim()) { note.focus(); toast(t('explain_please')); return; }
        btns.forEach((x) => { x.disabled = true; });
        try {
          await addDoc(collection(db, 'reviews', rid, 'items'), {
            slide: s.position, exhibit: s.exhibit, version: s.version, kind: 'check', verdict: v, target, text: '', aspect,
            author: me.id, authorName: me.name, created: serverTimestamp(), synced: false, ...(note.value.trim() ? { note: note.value.trim() } : {}),
          });
          note.value = ''; toast(t('recorded_as', { v: l }));
        } catch (e) { toast(t('not_sent', { err: e.code ?? e.message }), 5000); }
        btns.forEach((x) => { x.disabled = false; });
      });
      return b;
    });
    return el('div.rva-verdicts', el('div.rva-check__act', btns), note);
  }

  function checkRow(s, which, r) {
    const target = which === 'sources' ? { kind: 'document', id: String(r.id) } : { kind: r.kind, id: String(r.id) };
    const mineOf = (asp) => {
      const latest = new Map();
      S.items.filter((x) => x.kind === 'check' && x.target?.kind === target.kind && String(x.target?.id) === target.id
        && (asp === 'source' ? x.aspect === 'source' : x.aspect !== 'source' && x.slide === s.position)).forEach((x) => latest.set(x.author, x));
      return latest;
    };
    const latest = mineOf('usage');
    const stage = r.stage && STAGE[r.stage] ? r.stage : 'unchecked';
    const genuine = which === 'sources' ? mineOf('source') : null;
    const gStage = r.source_stage && STAGE[r.source_stage] ? r.source_stage : 'unchecked';
    const title = which === 'sources'
      ? (r.url ? el('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, r.title || r.url) : el('span', r.title ?? `${t('source')} ${r.id}`))
      : el('span', `${r.label ?? ''}${r.value !== undefined && r.value !== null ? ` · ${r.value}${r.unit ? ` ${r.unit}` : ''}` : ''}${r.period ? ` (${r.period})` : ''}`);
    const link = r.deep_url || (which === 'sources' ? r.url : r.source_url);
    return el('li.rva-check',
      el('div.rva-check__head', title, badge(`${t(`g_${stage}`)}${r.confirmations > 1 ? ` (${r.confirmations})` : ''}`, STAGE[stage])),
      el('span.small.muted', which === 'sources' ? [r.publisher, r.published].filter(Boolean).join(' · ')
        : r.source_url ? el('a', { href: r.source_url, target: '_blank', rel: 'noopener noreferrer' }, r.source_title ?? t('source')) : r.source_title ?? ''),
      which === 'sources' && r.link_ok === false ? el('span.small.rva-bad', t('link_unreachable')) : null,
      r.quote || r.locator ? el('blockquote.small.rva-quote', r.locator ? el('strong', `${r.locator}: `) : null, r.quote ?? '') : null,
      link ? el('a.small.rva-deep', { href: link, target: '_blank', rel: 'noopener noreferrer' }, r.deep_url ? t('open_place') : t('open_source')) : null,
      el('span.label.rva-q', which === 'sources' ? t('q_supports') : t('q_value')),
      latest.size ? votes(latest) : null,
      verdictButtons(s, target, latest.get(me.id)),
      which === 'sources' ? el('details.rva-genuine', el('summary.small', t('q_genuine'), ' ', badge(t(`g_${gStage}`), STAGE[gStage])),
        el('p.small.muted', t('q_genuine_help')), genuine.size ? votes(genuine) : null,
        verdictButtons(s, target, genuine.get(me.id), { aspect: 'source', choices: ['ok', 'wrong'], labels: { ok: t('genuine_ok'), wrong: t('genuine_wrong') } })) : null);
  }
}
