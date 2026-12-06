/**
 * Startseite „Heute“ (#heute, 0.3): drei Fragen an einem Ort.
 * 1. Was wartet auf mich? Entscheidungen, die Sessions an Falk übergeben haben (Feedback mit Status 'decision').
 *    Übernehmen = Vorschlag der Session umsetzen lassen, Vorgabe = eigene Anweisung; beides öffnet den Punkt wieder für
 *    die nächste Session (POST /api/feedback {id, action: 'reopen', instruction}). Tasten J/K wählen, A übernimmt.
 * 2. Was haben die Agenten gemacht? Änderungsprotokoll der letzten 24 h je Akteur (GET /api/today).
 * 3. Was braucht Aufmerksamkeit? Folien in Decks seit Prüfung geändert, alte offene Prüfpunkte, fällige Ausgaben.
 * 0.3.6: Karte „Offenes Selbst-Review“ (GET /api/reviews: mode 'self', status 'open') mit „Fortsetzen“.
 * Neue Installationen sehen zuerst „Erste Schritte“ (setup.js), solange etwas fehlt.
 */
import { el, emptyNote, badge } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { setupCard } from './setup.js';
import { vorname, fpMono } from './team-ui.js';
import { openSelfReviews, continueHref, describe } from './selbstreview-start.js';

const arr = (v) => (Array.isArray(v) ? v : []);
async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}
/** „vor 3 Std.“ aus einer UTC-Zeit „YYYY-MM-DD HH:MM:SS“. */
export function ago(ts) {
  if (!ts) return '';
  const t = new Date(`${String(ts).replace(' ', 'T')}Z`).getTime();
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 60) return `vor ${m} Min.`;
  const h = Math.round(m / 60);
  if (h < 36) return `vor ${h} Std.`;
  return `vor ${Math.round(h / 24)} Tagen`;
}
const hhmm = (ts) => (ts ? new Date(`${String(ts).replace(' ', 'T')}Z`).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' }) : '');
/** „vor 3 Std.“ – Zeit mit oder ohne Zeitzonen-Angabe (Team-Ereignisse haben +00:00). */
function agoTime(ts) {
  if (!ts) return '';
  const t = new Date(String(ts).replace(' ', 'T') + (/[zZ+]/.test(String(ts)) ? '' : 'Z')).getTime();
  if (!Number.isFinite(t)) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return 'gerade eben';
  if (m < 60) return `vor ${m} Min.`;
  const h = Math.round(m / 60);
  if (h < 36) return `vor ${h} Std.`;
  return `vor ${Math.round(h / 24)} Tagen`;
}
const projectHref = (p) => `#folien?p=${encodeURIComponent(p)}`;

export function render(root, ctx) {
  let alive = true;
  let data = null;
  let sel = 0;
  let invitations = [];         // GET /api/team/invitations: {team, from, title, fingerprint, members, error?}
  const eventsByTeam = new Map();   // team id → events (letzte 24 Std.)
  const gidTitle = new Map();       // gid → Folientitel (aus der Galerie des Team-Projekts)
  const head = el('div.hd-head');
  const setup = el('div');
  const invBox = el('div.hd-invites');
  const selfBox = el('div.hd-self');
  const grid = el('div.hd-grid');
  const att = el('div');
  let selfOpen = [];
  root.append(head, setup, invBox, selfBox, grid, att);
  setupCard(setup, ctx);

  async function load() {
    try {
      data = await api('/api/today?hours=24');
    } catch (e) {
      data = null;
      grid.replaceChildren(el('div.alert.alert--error', `„Heute“ nicht ladbar: ${e.message}`));
    }
    try { await loadTeam(); } catch { /* Team-Bereich bleibt leer */ }
    try { selfOpen = await openSelfReviews(); } catch { selfOpen = []; }
    if (!alive) return;
    if (!data) {
      invBox.replaceChildren(invitations.length ? [invitationsPanel()] : []);
      return;
    }
    draw();
  }

  /** Team-Einladungen und Team-Ereignisse der letzten 24 Std. – ungefähr einmal pro Anfrage. */
  async function loadTeam() {
    invitations = [];
    eventsByTeam.clear(); gidTitle.clear();
    try {
      const inv = await api('/api/team/invitations');
      invitations = arr(inv.invitations);
    } catch { invitations = []; }
    let teams = [];
    try { const st = await api('/api/team/status'); teams = arr(st.teams); } catch { teams = []; }
    for (const t of teams) {
      try {
        const ev = await api(`/api/team/events?team=${encodeURIComponent(t.id)}&limit=20`);
        eventsByTeam.set(String(t.id), arr(ev.events));
      } catch { eventsByTeam.set(String(t.id), []); }
      try {   // Titel der Folien über die Galerie des Team-Projekts – sonst bleibt „eine Folie“
        const g = await api(`/api/exhibits?project=${encodeURIComponent(t.project ?? '')}`);
        for (const x of arr(g.exhibits)) if (x.team?.gid && x.title) gidTitle.set(x.team.gid, x.title);
      } catch { /* Galerie nicht verfügbar – Zeilen zeigen „eine Folie“ */ }
    }
  }

  function draw() {
    const h = data.headline;
    ctx.setStatus('ok', `verbunden · ${fmt.int(h.versions)} neue Folienversionen seit gestern`);
    head.replaceChildren(el('h1', 'Heute'), el('div.hd-sum',
      'Seit gestern: ', el('strong', `${fmt.int(h.versions)} Folienversionen`), ` in ${fmt.int(h.projects)} ${h.projects === 1 ? 'Projekt' : 'Projekten'}`,
      ' · ', el('strong', { class: h.decisions ? 'hd-red' : '' }, `${fmt.int(h.decisions)} ${h.decisions === 1 ? 'Entscheidung' : 'Entscheidungen'}`),
      h.reviews_running ? ` · ${fmt.int(h.reviews_running)} Gemini-Prüfung läuft` : '',
      h.loops_waiting ? ` · ${fmt.int(h.loops_waiting)} Prüfschleife wartet` : ''));
    invBox.replaceChildren(invitations.length ? [invitationsPanel()] : []);
    selfBox.replaceChildren(...(selfOpen.length ? [selfPanel()] : []));
    grid.replaceChildren(decisionsPanel(), activityPanel());
    att.replaceChildren(attentionBar());
  }
  /** Offene Selbst-Reviews: wo Falk stehen geblieben ist, mit „Fortsetzen“. */
  function selfPanel() {
    return el('section.hd-panel.hd-selfrev', { 'data-tour': 'heute-selfrev' },
      el('div.hd-panel__head', el('h2', selfOpen.length === 1 ? 'Offenes Selbst-Review' : `${selfOpen.length} offene Selbst-Reviews`),
        el('span.hd-meta', 'Notizen sind für Sessions schon sichtbar')),
      el('div.hd-selfrev__list', selfOpen.slice(0, 4).map((r) => {
        const d = describe(r);
        return el('div.hd-selfrev__row',
          el('div.hd-selfrev__main', el('strong', r.scope_label ?? r.title), el('div.hd-meta', `${r.project} · ${d.at} · ${d.sub}`)),
          el('a.btn.btn--small.btn--primary', { href: continueHref(r) }, 'Fortsetzen'));
      })));
  }
  function invitationsPanel() {
    return el('section.hd-panel.hd-panel--invites', { 'aria-label': 'Team-Einladungen' },
      el('div.hd-panel__head', el('h2', 'Einladungen'), el('span.hd-meta', `${fmt.int(invitations.length)} ${invitations.length === 1 ? 'Einladung' : 'Einladungen'}`)),
      el('div.hd-inv-list', invitations.map(invitationRow)));
  }

  function invitationRow(r) {
    if (r.error) {
      return el('div.hd-inv.hd-inv--error',
        el('div.hd-inv__main', el('strong', r.title || r.team), el('span.hd-meta', r.from ? `von ${r.from}` : '')),
        el('p.small.rv-err', r.error));
    }
    const accept = el('button.btn.btn--primary.btn--small', { type: 'button' }, 'Annehmen');
    const decline = el('button.btn.btn--small', { type: 'button' }, 'Ablehnen');
    accept.addEventListener('click', async () => {
      const name = window.prompt('Projektname in diesem Fundus:', r.title || '');
      if (name === null) return;
      accept.disabled = true;
      try {
        await api('/api/team/accept', { team: r.team, project: name.trim() || (r.title || '') });
        ctx.toast(`„${r.title || r.team}“ angenommen.`);
        load();
      } catch (e) { ctx.toast(`Nicht angenommen: ${e.message}`, 6000); accept.disabled = false; }
    });
    decline.addEventListener('click', async () => {
      decline.disabled = true;
      try {
        await api('/api/team/decline', { team: r.team });
        ctx.toast('Einladung abgelehnt.');
        load();
      } catch (e) { ctx.toast(`Nicht abgelehnt: ${e.message}`, 6000); decline.disabled = false; }
    });
    return el('div.hd-inv',
      el('div.hd-inv__main',
        el('div.hd-inv__title', el('strong', r.title || r.team), el('span.hd-meta', r.from ? `von ${r.from}` : '')),
        el('div.hd-meta', arr(r.members).length ? `Mitglieder: ${r.members.join(', ')}` : 'Keine Mitglieder'),
        el('div.hd-inv__fp', fpMono(r.fingerprint), el('span.small.muted', `Mit dem Fingerabdruck vergleichen, den ${vorname(r.from ?? '')} dir genannt hat`))),
      el('div.hd-inv__btns', decline, accept));
  }

  /* ---------- Team-Ereignisse: eine Zeile je Ereignis ---------- */
  function teamEventLines() {
    const now = Date.now();
    const lines = [];
    for (const [, events] of eventsByTeam) {
      for (const ev of events) {
        if (ev.kind === 'sync') continue;
        const t = new Date(String(ev.at).replace(' ', 'T') + (/[zZ+]/.test(String(ev.at)) ? '' : 'Z')).getTime();
        if (!Number.isFinite(t) || now - t > 24 * 3600 * 1000) continue;
        const line = teamEventLine(ev);
        if (line) lines.push({ at: ev.at, strong: line.strong, text: line.text });
      }
    }
    return lines.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 10);
  }

  function teamEventLine(ev) {
    const d = ev.detail ?? {};
    const title = (gid) => (gid && gidTitle.get(gid) ? gidTitle.get(gid) : 'eine Folie');
    const actor = vorname(ev.email ?? '');
    switch (ev.kind) {
      case 'checkin': return { strong: actor, text: `hat „${title(ev.gid)}“ eingecheckt (v${d.version ?? '?'})` };
      case 'lock': return { strong: actor, text: `hat die Sperre auf „${title(ev.gid)}“ gelegt` };
      case 'release': return { strong: actor, text: d.expired_lock_of
        ? `hat die abgelaufene Sperre von ${vorname(d.expired_lock_of)} gelöst`
        : `hat die Sperre auf „${title(ev.gid)}“ gelöst` };
      case 'conflict': return { strong: actor, text: `hat „${title(ev.gid)}“ als Kopie eingecheckt (Konflikt)` };
      case 'delete': return { strong: actor, text: `hat „${title(ev.gid)}“ gelöscht` };
      case 'member':
        if (d.joined) return { strong: actor, text: 'ist beigetreten' };
        if (d.invited) return { strong: actor, text: `hat ${d.invited.map((e) => vorname(e)).join(', ')} eingeladen` };
        if (d.removed) return { strong: actor, text: `hat ${vorname(d.removed)} entfernt` };
        return { strong: actor, text: 'hat das Projekt gemeinsam bearbeitet' };
      case 'invite': return { strong: 'Team', text: `Einladung an ${vorname(ev.email ?? '')}` };
      default: return null;
    }
  }

  function decisionsPanel() {
    const ds = arr(data.decisions);
    const list = el('div.hd-list', { role: 'listbox', 'aria-label': 'Entscheidungen', tabindex: '0' });
    ds.forEach((d, i) => list.append(decisionRow(d, i)));
    if (!ds.length) list.append(emptyNote('Nichts zu entscheiden.'));
    return el('section.hd-panel',
      el('div.hd-panel__head', el('h2', 'Wartet auf dich'), el('span.hd-meta', ds.length ? `${ds.length} · J/K wählen, A übernehmen, E eigene Vorgabe` : ''),
        el('a.hd-more', { href: '#pruefungen' }, 'Alle Prüfungen ›')), list);
  }

  function decisionRow(d, i) {
    const proposal = d.resolution || '';
    const take = el('button.btn.btn--primary.btn--small', { type: 'button', disabled: !proposal, title: proposal ? `Vorschlag: ${proposal}` : 'Die Session hat keinen Vorschlag gemacht – bitte eigene Vorgabe' }, 'Übernehmen');
    const own = el('button.btn.btn--small', { type: 'button' }, 'Vorgabe …');
    take.addEventListener('click', () => answer(d, `Wie vorgeschlagen umsetzen: ${proposal}`));
    own.addEventListener('click', () => ownInstruction(d));
    const row = el('div.hd-dec', { role: 'option', 'aria-selected': String(i === sel), data: { i: String(i) } },
      d.preview ? el('img.hd-thumb', { src: d.preview, alt: '', loading: 'lazy' }) : el('div.hd-thumb'),
      el('div.hd-dec__main',
        el('div.hd-dec__title', d.title || d.ref),
        el('div.hd-meta', el('a', { href: projectHref(d.project) }, d.ref.split('/').slice(0, 2).join(' › ')), ` · v${d.version} · ${d.author ?? ''} · ${ago(d.created_at)}`),
        el('div.hd-dec__ask', { title: d.text }, d.text),
        proposal ? el('div.hd-dec__prop', { title: proposal }, el('span.hd-tag', 'Vorschlag'), proposal) : null),
      el('div.hd-dec__btns', take, own));
    row.addEventListener('click', (e) => { if (!e.target.closest('button, a')) { sel = i; markSel(); } });
    return row;
  }
  function markSel() {
    grid.querySelectorAll('.hd-dec').forEach((r) => r.setAttribute('aria-selected', String(Number(r.dataset.i) === sel)));
    grid.querySelector(`.hd-dec[data-i="${sel}"]`)?.scrollIntoView({ block: 'nearest' });
  }
  async function answer(d, instruction) {
    try {
      await api('/api/feedback', { id: d.id, action: 'reopen', instruction });
      ctx.toast('Weitergegeben – die nächste Session setzt es um.');
      ctx.refreshNav?.(); load();
    } catch (e) { ctx.toast(`Nicht gespeichert: ${e.message}`, 6000); }
  }
  function ownInstruction(d) {
    const t = window.prompt(`Deine Vorgabe zu „${d.title || d.ref}“:`, '');
    if (t && t.trim()) answer(d, t.trim());
  }

  function activityPanel() {
    const acts = arr(data.activity).filter((g) => g.group !== 'background');
    const bg = arr(data.activity).filter((g) => g.group === 'background');
    const rows = acts.map((g) => el('div.hd-act',
      el('div.hd-act__head', el('strong', g.actor), el('span.hd-meta', g.first === g.last ? hhmm(g.first) : `${hhmm(g.first)}–${hhmm(g.last)}`)),
      el('div.hd-meta', g.summary.slice(0, 4).map((x) => `${fmt.int(x.n)} ${x.label}`).join(' · '),
        g.projects.length ? el('span', ' · ', ...g.projects.map((p, i) => [i ? ', ' : '', el('a', { href: projectHref(p) }, p)])) : ''),
      g.thumbs.length ? el('div.hd-act__thumbs', g.thumbs.filter((t) => t.preview).map((t) => el('img', { src: t.preview, alt: t.title || '', title: t.title || '', loading: 'lazy' }))) : null));
    for (const l of teamEventLines()) rows.push(el('div.hd-act.hd-act--team',
      el('div.hd-act__head', el('strong', l.strong), el('span.hd-meta', agoTime(l.at))),
      el('div.hd-meta', l.text)));
    if (bg.length) rows.push(el('div.hd-act.hd-act--bg', el('span.hd-meta', `Hintergrund: ${bg.map((g) => `${fmt.int(g.changes)} Änderungen`).join(' · ')} (Entitäten, Aufräumen)`)));
    return el('section.hd-panel',
      el('div.hd-panel__head', el('h2', 'Was die Agenten gemacht haben'), el('span.hd-meta', 'letzte 24 Std.')),
      rows.length ? el('div.hd-acts', rows) : emptyNote('Seit gestern keine Änderungen.'));
  }

  function attentionBar() {
    const a = data.attention ?? {};
    const item = (n, label, href, tone) => (n ? el('a.hd-att__item', { href }, el('strong', { class: tone ? `hd-${tone}` : '' }, fmt.int(n)), ` ${label}`) : null);
    const items = [
      item(a.changed_in_decks, 'Folien in Decks seit Prüfung geändert', '#suche', 'orange'),
      item(a.stale_feedback, `offene Prüfpunkte älter als ${a.stale_days} Tage`, '#pruefungen?t=offen', 'orange'),
      item(a.series_due, 'Reihen mit fälliger Ausgabe', '#belege?due=1'),
      item(a.datasets_due, 'Datensätze mit fälligem Update', '#daten?due=1'),
    ].filter(Boolean);
    return el('section.hd-att', el('h2', 'Braucht Aufmerksamkeit'), items.length ? items : el('span.hd-meta', 'Alles im grünen Bereich.'));
  }

  const onKey = (e) => {
    if (!data || e.target.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return;
    const ds = arr(data.decisions);
    if (!ds.length) return;
    if (e.key === 'j' || e.key === 'ArrowDown') { sel = Math.min(ds.length - 1, sel + 1); markSel(); e.preventDefault(); }
    else if (e.key === 'k' || e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); markSel(); e.preventDefault(); }
    else if (e.key === 'a' && ds[sel]?.resolution) { answer(ds[sel], `Wie vorgeschlagen umsetzen: ${ds[sel].resolution}`); }
    else if (e.key === 'e') { e.preventDefault(); ownInstruction(ds[sel]); }
  };
  document.addEventListener('keydown', onKey);
  load();
  const timer = setInterval(() => { if (!document.hidden) load(); }, 120000);
  return () => { alive = false; clearInterval(timer); document.removeEventListener('keydown', onKey); };
}
