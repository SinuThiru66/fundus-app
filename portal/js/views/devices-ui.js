/**
 * Verwaltung → Reiter „Geräte“ (#verwaltung?t=geraete, 0.3.7): Geräte der iPhone-App anlegen, auflisten, widerrufen.
 *
 * Daten (fundus/devices.py über /api/admin/devices, gleiche Herkunft wie alle Portal-Schreibzugriffe):
 * - GET  /api/admin/devices → {items: [{id, name, scope, created_at, last_seen_at, revoked_at, status}]} (ohne Schlüssel)
 * - POST /api/admin/devices {action: 'create', name} → {id, name, scope, token, pair_path}
 * - POST /api/admin/devices {action: 'revoke', id}   → das Gerät mit status 'revoked'
 *
 * Regel „Schlüssel nur einmal, nie gespeichert“: Das Token steht nur in der Antwort auf „create“. Der Ergebnis-Dialog
 * zeigt es einmal an und wird beim Schliessen (Fertig, Esc, Klick daneben) aus dem DOM entfernt; die Variable wird
 * geleert. Nie in localStorage/sessionStorage, URL/Hash, console.* oder ein title-Attribut. Den Kopplungslink baut der
 * Server (pair_path, mit der Adresse, unter der das Portal geöffnet ist) – hier wird er nicht zusammengesetzt.
 */
import { el, card, emptyNote, badge, confirmDialog, dataTable } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';

const NAME_MAX = 80;

/** Zeiten vom Server: „YYYY-MM-DD HH:MM:SS“ in UTC oder ISO mit Zone. */
const when = (s) => { if (!s) return '–'; const t = String(s); return fmt.dateTime(t.includes(' ') ? `${t.replace(' ', 'T')}Z` : t); };

async function devicesApi(body) {
  const opt = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' };
  const r = await fetch('/api/admin/devices', opt);
  let data = null; try { data = await r.json(); } catch { /* kein JSON */ }
  if (!r.ok) throw new Error(data?.message ?? data?.error ?? `HTTP ${r.status}`);
  return data;
}

function showModal(dlg) {
  document.body.append(dlg);
  if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
}

export function renderDevices(root, ctx) {
  let alive = true;
  const box = el('div');
  root.append(box);

  async function load() {
    let items;
    try { items = (await devicesApi()).items ?? []; } catch (e) {
      if (alive) box.replaceChildren(emptyNote(`Geräte nicht ladbar: ${e.message}`));
      return;
    }
    if (!alive) return;
    const add = el('button.btn.btn--primary.btn--small', { type: 'button', 'data-tour': 'geraete-add' }, 'Gerät hinzufügen …');
    add.addEventListener('click', () => askName());
    const cols = [
      { label: 'Name', render: (d) => el('strong', d.name) },
      { label: 'angelegt', render: (d) => when(d.created_at) },
      { label: 'zuletzt gesehen', render: (d) => (d.last_seen_at ? when(d.last_seen_at) : 'noch nie') },
      { label: 'Status', render: (d) => (d.status === 'revoked'
        ? el('span', badge('widerrufen', 'danger'), el('span.small.muted', ` ${when(d.revoked_at)}`)) : badge('aktiv', 'ok')) },
      { label: '', render: (d) => (d.status === 'revoked' ? '' : revokeButton(d)) },
    ];
    const active = items.filter((d) => d.status !== 'revoked').length;
    box.replaceChildren(card({ title: 'iPhone-App: Geräte', accent: 'Geräte', tools: [add], cls: 'dv-card' },
      el('p.small', 'Jedes Gerät bekommt einen eigenen Schlüssel. Widerrufen sperrt es sofort.'),
      el('p.small.muted', `${fmt.int(active)} aktiv · ${fmt.int(items.length - active)} widerrufen`),
      dataTable(cols, items, { compact: true, empty: 'Noch kein Gerät angelegt.' })));
  }

  function revokeButton(d) {
    const b = el('button.btn.btn--small', { type: 'button', 'data-tour': 'geraete-revoke' }, 'Widerrufen');
    b.addEventListener('click', async () => {
      if (!await confirmDialog({ title: 'Gerät widerrufen?', text: `„${d.name}“ kann danach nicht mehr auf Fundus zugreifen.`, confirmLabel: 'Widerrufen' })) return;
      b.disabled = true;
      try { await devicesApi({ action: 'revoke', id: d.id }); ctx.toast(`„${d.name}“ widerrufen.`); } catch (e) { ctx.toast(`Nicht widerrufen: ${e.message}`, 6000); }
      load();
    });
    return b;
  }

  function askName() {
    const dlg = el('dialog.dialog.dv-dialog', { 'aria-label': 'Gerät hinzufügen' });
    const name = el('input.input', { type: 'text', id: 'dv-name', maxlength: String(NAME_MAX), placeholder: 'Falks iPhone', autocomplete: 'off' });
    const err = el('p.small.rv-err', { role: 'alert' });
    const go = el('button.btn.btn--primary', { type: 'submit' }, 'Anlegen');
    const cancel = el('button.btn', { type: 'button' }, 'Abbrechen');
    const form = el('form.dialog__body',
      el('h3', 'Gerät hinzufügen'),
      el('label.cl-field', { for: 'dv-name' }, el('span.label', 'Name'), name),
      el('p.small.muted', 'Unter diesem Namen erscheint das Gerät in der Liste, z. B. „Falks iPhone“.'),
      err, el('div.row.dialog__actions', cancel, go));
    const close = () => { dlg.close(); dlg.remove(); };
    cancel.addEventListener('click', close);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const n = name.value.trim();
      err.textContent = '';
      if (!n) { err.textContent = 'Bitte einen Namen eingeben.'; return; }
      go.disabled = true; go.textContent = 'Lege an …';
      try {
        const res = await devicesApi({ action: 'create', name: n });
        close();
        showToken(res);
        load();
      } catch (e2) { err.textContent = e2.message; go.disabled = false; go.textContent = 'Anlegen'; }
    });
    dlg.append(form);
    showModal(dlg);
    name.focus();
  }

  /** Einmalige Anzeige des Schlüssels. `res` wird nach dem Schliessen geleert, der Dialog entfernt. */
  function showToken(created) {
    let res = created;
    const dlg = el('dialog.dialog.dv-dialog', { 'aria-label': 'Schlüssel des neuen Geräts' });
    const copy = el('button.btn', { type: 'button' }, 'Kopieren');
    const copied = el('span.small.muted', { 'aria-live': 'polite' });
    const done = el('button.btn.btn--primary', { type: 'button' }, 'Fertig');
    const link = el('a.btn', { href: res.pair_path }, 'In der App öffnen');
    copy.addEventListener('click', async () => {
      if (!res) return;
      try { await navigator.clipboard.writeText(res.token); copied.textContent = 'Kopiert'; } catch { copied.textContent = 'Kopieren nicht möglich – bitte abschreiben.'; }
    });
    const close = () => { res = null; if (dlg.open) dlg.close(); dlg.remove(); };
    done.addEventListener('click', close);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
    dlg.append(el('div.dialog__body',
      el('h3', `Gerät „${res.name}“ angelegt`),
      el('p.small', 'Schlüssel für die App:'),
      el('code.cl-code.dv-token', res.token),
      el('div.row', copy, link, copied),
      el('p.small', el('strong', 'Nur jetzt sichtbar. '), 'Am besten diese Seite auf dem iPhone öffnen und den Link antippen.'),
      el('div.row.dialog__actions', done)));
    showModal(dlg);
  }

  load();
  return () => { alive = false; };
}
