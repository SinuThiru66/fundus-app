/**
 * Übersicht und Abschluss eines Selbst-Reviews (0.3.6, Mockup 06, Taste O; nach der letzten Folie automatisch).
 * Zähler als Filter (Folien, Überarbeiten ohne Notiz – vorgewählt, Überarbeiten, Passt, Gestrichen, nicht durchgesehen,
 * Notizen, zum ganzen Satz), eine dichte Tabelle je Folie (Nr, Miniatur, Urteil, Notizen, erste Notiz, Status bei der
 * Session; gestrichen mit „Wiederherstellen“), die Notizen zum ganzen Satz oben. „Selbst-Review abschliessen“ ist nur
 * eine Endmarke – die Notizen sind längst sichtbar. Dazu „Auftrag für Session kopieren“ und „Als Markdown exportieren“.
 * Daten: GET /api/reviews/<id>/overview, POST /api/reviews/<id> {action: self_undo | close}.
 */
import { el } from '../lib/dom.js';
import { copyText } from './review-ui.js';
import { when, closeSelfReview } from './selbstreview-start.js';

const arr = (v) => (Array.isArray(v) ? v : []);
const VERDICT = { ok: 'Passt', fix: 'Überarbeiten', cut: 'Gestrichen' };
const STATUS_TONE = { 'wartet auf dich': 'danger', 'in Arbeit': 'accent', offen: 'warning', gestrichen: 'outline', erledigt: 'outline' };

async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

/** Der Satz für eine Claude-Session (UX-CONCEPT §3.4). */
export function sessionOrder(r) {
  if (!r) return '';
  const what = r.scope_label ? ` (${r.scope_label})` : '';
  return `Schau dir das Feedback zum Selbst-Review ${r.id ?? r.review}${what} an und arbeite es ein: fundus_feedback(review=${r.id ?? r.review})`;
}

/** Markdown für die Ablage: Notizen zum Satz, dann je Folie Urteil, Notizen und Status. */
export function toMarkdown(ov) {
  const lines = [`# Selbst-Review ${ov.review}: ${ov.scope_label ?? ov.title}`, '',
    `Projekt ${ov.project} · gestartet ${when(ov.created_at)} · ${ov.counts.folien} Folien · ${ov.counts.ok} Passt · ${ov.counts.fix} Überarbeiten · ${ov.counts.cut} Gestrichen · ${ov.counts.not_reviewed} nicht durchgesehen`, ''];
  if (arr(ov.set_notes).length) {
    lines.push('## Zum ganzen Satz', '');
    ov.set_notes.forEach((d, i) => lines.push(`- S${i + 1} ${d.weight === 'suggestion' ? '◇' : '!'} ${d.text} _(${d.status})_`));
    lines.push('');
  }
  lines.push('## Folien', '', '| # | Folie | Urteil | Notizen | Erste Notiz | Status |', '|---|---|---|---|---|---|');
  for (const r of arr(ov.rows)) {
    const esc = (t) => String(t ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ');
    lines.push(`| ${r.position} | ${esc(r.title)} | ${VERDICT[r.verdict] ?? '–'} | ${r.notes || ''} | ${esc(r.first_note ?? (r.needs_owner_input ? 'Überarbeiten ohne Notiz' : ''))} | ${esc(r.status)} |`);
  }
  return `${lines.join('\n')}\n`;
}

export function renderOverview(box, { rid, review, toast, onOpen, onBack, onChange }) {
  let alive = true;
  let ov = null;
  let filter = null;     // null = Standard (Überarbeiten ohne Notiz oben, sonst alle)
  let q = '';
  box.replaceChildren(el('p.sr-muted.sr-pad', 'Lade Übersicht …'));

  async function load() {
    try { ov = await api(`/api/reviews/${rid}/overview`); } catch (e) { box.replaceChildren(el('div.alert.alert--error', el('strong', 'Übersicht nicht ladbar. '), e.message)); return; }
    if (!alive) return;
    if (filter === null) filter = ov.counts.fix_without_note ? 'attention' : 'all';
    draw();
  }

  const pass = (r) => {
    if (q && !`${r.first_note ?? ''} ${r.title ?? ''}`.toLowerCase().includes(q)) return false;
    switch (filter) {
      case 'fixnn': return r.verdict === 'fix' && r.needs_owner_input;
      case 'fix': return r.verdict === 'fix';
      case 'ok': return r.verdict === 'ok';
      case 'cut': return r.verdict === 'cut';
      case 'none': return !r.verdict;
      case 'notes': return r.notes > 0;
      default: return true;
    }
  };

  async function restore(r) {
    try {
      await api(`/api/reviews/${rid}`, { action: 'self_undo', position: r.position });
      toast(`Folie ${r.position} wiederhergestellt.`);
      await onChange?.();
      load();
    } catch (e) { toast(`Nicht wiederhergestellt: ${e.message}`, 6000); }
  }

  function draw() {
    const c = ov.counts;
    const chip = (id, n, label, dot = null) => {
      const on = filter === id || (id === 'fixnn' && filter === 'attention');
      const b = el('button.sr-chip', { type: 'button', 'aria-pressed': String(on), class: `sr-chip${on ? ' is-on' : ''}` },
        dot ? el('span', { class: `sr-dot sr-v--${dot}`, 'aria-hidden': 'true' }) : null, el('b', String(n)), ` ${label}`);
      b.addEventListener('click', () => { filter = on ? 'all' : id; draw(); });
      return b;
    };
    const search = el('input.input.sr-ov__q', { type: 'search', placeholder: 'Notizen filtern …', 'aria-label': 'Notizen filtern', value: q });
    search.addEventListener('input', () => { q = search.value.trim().toLowerCase(); drawTable(); });
    const chips = el('div.sr-ov__chips',
      chip('all', c.folien, 'Folien'),
      c.fix_without_note ? chip('fixnn', c.fix_without_note, 'Überarbeiten ohne Notiz', 'fix') : null,
      chip('fix', c.fix, 'Überarbeiten', 'fix'), chip('ok', c.ok, 'Passt', 'ok'), chip('cut', c.cut, 'Gestrichen', 'cut'),
      chip('none', c.not_reviewed, 'nicht durchgesehen'), chip('notes', c.notes, 'Notizen'),
      el('span.sr-chip.sr-chip--static', el('b', String(c.set_notes)), ' zum ganzen Satz'),
      el('span.sr-grow'), search);
    const tableBox = el('div.sr-ov__table');
    const finish = el('button.btn.btn--primary', { type: 'button', disabled: ov.status === 'closed' }, ov.status === 'closed' ? 'Abgeschlossen' : 'Selbst-Review abschliessen');
    finish.title = 'Endmarke: gibt nichts frei – die Notizen sind schon für Sessions sichtbar';
    finish.addEventListener('click', async () => {
      try { await closeSelfReview(rid); toast('Selbst-Review abgeschlossen. Die Notizen stehen im Eingang.'); await onChange?.(); load(); }
      catch (e) { toast(`Nicht abgeschlossen: ${e.message}`, 6000); }
    });
    const order = el('button.btn', { type: 'button' }, 'Auftrag für Session kopieren');
    order.addEventListener('click', () => copyText(sessionOrder({ ...review, id: Number(rid), scope_label: ov.scope_label }), toast));
    const md = el('button.btn', { type: 'button' }, 'Als Markdown exportieren');
    md.addEventListener('click', () => {
      const blob = new Blob([toMarkdown(ov)], { type: 'text/markdown;charset=utf-8' });
      const a = el('a', { href: URL.createObjectURL(blob), download: `selbst-review-${rid}.md` });
      document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
    });
    const back = el('button.btn', { type: 'button' }, `‹ Zurück zu Folie ${ov.pos || 1}`);
    back.addEventListener('click', () => onBack?.());
    const scope = review?.scope === 'deck' ? `Deck „${ov.scope_label}“` : review?.scope === 'set' ? `Foliensatz „${ov.scope_label}“` : ov.scope_label;
    box.replaceChildren(
      el('div.sr-ov__head', el('h1', 'Übersicht und Abschluss'),
        el('span.sr-muted', [scope, `gestartet ${when(ov.created_at)}`, ov.status === 'closed' ? 'abgeschlossen' : null, 'Notizen sind für Sessions schon sichtbar'].filter(Boolean).join(' · '))),
      chips, tableBox,
      el('div.sr-ov__foot', finish, order, md, el('span.sr-grow'), back));
    drawTable();

    function drawTable() {
      let rows = arr(ov.rows).filter(pass);
      if (filter === 'attention') rows = [...rows.filter((r) => r.needs_owner_input), ...rows.filter((r) => !r.needs_owner_input)];
      const setLine = arr(ov.set_notes).length ? el('tr.sr-ov__grp', el('td', { colspan: '6' }, 'Zum ganzen Satz · ',
        arr(ov.set_notes).map((d, i) => el('span.sr-ov__sn', `S${i + 1} ${d.text}`)))) : null;
      const tr = (r) => {
        const cut = r.verdict === 'cut';
        const note = cut ? el('span.sr-muted', `in den Papierkorb gelegt ${when(r.done_at)} · `, (() => {
          const a = el('button.sr-link', { type: 'button' }, 'Wiederherstellen');
          a.addEventListener('click', (e) => { e.stopPropagation(); restore(r); });
          return a;
        })()) : r.needs_owner_input ? 'Urteil „Überarbeiten“ ohne Notiz – bitte ergänzen' : !r.verdict && !r.notes ? el('span', 'nicht durchgesehen') : (r.first_note ?? '');
        const row = el('tr', { class: `${cut ? 'is-cut' : ''}${r.needs_owner_input ? ' is-attn' : ''}`.trim() || null, tabindex: '0', title: `Folie ${r.position} im Selbst-Review öffnen` },
          el('td.sr-ov__n', String(r.position)),
          el('td', el('img.sr-ov__img', { src: r.preview || '', alt: '', loading: 'lazy' })),
          el('td', r.verdict ? el('span.sr-ov__v', el('span', { class: `sr-dot sr-v--${r.verdict}`, 'aria-hidden': 'true' }), VERDICT[r.verdict]) : el('span.sr-muted', '–')),
          el('td.sr-ov__num', r.notes ? String(r.notes) : ''),
          el('td.sr-ov__note', note),
          el('td', r.status ? el('span.badge', { class: `badge badge--${r.status.startsWith('eingearbeitet') ? 'success' : STATUS_TONE[r.status] ?? 'outline'}` }, r.status) : ''));
        row.addEventListener('click', () => onOpen?.(r.position));
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter') onOpen?.(r.position); });
        return row;
      };
      tableBox.replaceChildren(el('table.sr-ov__t',
        el('colgroup', el('col', { style: 'width:44px' }), el('col', { style: 'width:72px' }), el('col', { style: 'width:150px' }), el('col', { style: 'width:72px' }), el('col'), el('col', { style: 'width:150px' })),
        el('thead', el('tr', ['#', 'Folie', 'Urteil', 'Notizen', 'Erste Notiz', 'Status'].map((h) => el('th', h)))),
        el('tbody', setLine, rows.map(tr), rows.length ? null : el('tr', el('td.sr-muted', { colspan: '6' }, 'Keine Folie passt zum Filter.')))));
    }
  }

  load();
  return () => { alive = false; };
}
