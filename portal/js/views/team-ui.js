/**
 * Gemeinsame Projekte (0.3.5, fundus/team.py + REST /api/team/*): Dialog „Gemeinsam bearbeiten“ / „Mitglieder“.
 * Create: nur bestätigte Kontakte (confirmed && !key_changed && post_quantum) → POST /api/team/create;
 * interne Folien: Liste + zweites POST mit confirm_internal: true. Members: Rolle + Fingerabdruck,
 * Einladen (Eigentümerin), Entfernen, „Jetzt abgleichen“.
 * Hilfen für Folien, Heute und die Grossansicht: vorname / lockInfo / lockLine / lockBadgeText / fpMono.
 */
import { el, headline, confirmDialog } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { fpWords } from './cloud-ui.js';

const arr = (v) => (Array.isArray(v) ? v : []);

/** POST/GET /api/team/<path>; Fehler als Error(message) aus d.error. */
export async function teamApi(path, body) {
  const r = await fetch(`/api/team/${path}`, body === undefined
    ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let d = null; try { d = await r.json(); } catch { /* kein JSON */ }
  if (!r.ok || d?.error) throw new Error(d?.error ?? `HTTP ${r.status}`);
  return d;
}

/** „Sinu“ aus „sinu@example.com“ – Vorname aus der E-Mail. */
export const vorname = (email) => {
  const n = String(email ?? '').split('@')[0].trim();
  return n ? n.charAt(0).toUpperCase() + n.slice(1) : '?';
};

const isoParse = (s) => {
  if (!s) return null;
  const t = String(s);
  return new Date(/[zZ+]/.test(t) ? t : `${t.replace(' ', 'T')}Z`);
};

/** Lock-Zustand einer Folie (x.team.lock): mine/expired/email/since. */
export function lockInfo(x) {
  const t = x?.team;
  if (!t?.lock) return null;
  const l = t.lock;
  const mine = !!l.mine;
  const expired = !!l.expired;
  const d = isoParse(l.since);
  return { mine, expired, email: l.email ?? null, since: d ? fmt.time(d) : '' };
}

/** Text der Sperre (gleiche Zeile für Kachel, Tabelle, Inspektor, Grossansicht und viewer.js). */
export function lockLine(x) {
  const i = lockInfo(x);
  if (!i) return null;
  if (i.expired) return '🔒 abgelaufen – lösen';
  return i.mine ? '🔒 du' : `🔒 ${vorname(i.email)} · seit ${i.since}`;
}
export const lockBadgeText = lockLine;

/** Fingerabdruck als 6 Wörter, monospace (zum Vorlesen am Telefon). */
export function fpMono(fp) {
  return el('span.tm-fp', { title: 'Fingerabdruck – am Telefon vergleichen' },
    arr(String(fp ?? '').split(' ')).filter(Boolean).join(' '));
}

/** Kontakte (GET /api/cloud/contacts): bestätigt + ohne Schlüsselwechsel + post_quantum sind frei wählbar. */
async function loadContacts(err) {
  const r = await fetch('/api/cloud/contacts', { cache: 'no-store' });
  let d = null; try { d = await r.json(); } catch { /* kein JSON */ }
  if (!r.ok || d?.error) throw new Error(d?.error ?? `HTTP ${r.status}`);
  return arr(d.contacts);
}
const contactState = (c) => {
  if (!c.confirmed) return { ok: false, why: 'erst Fingerabdruck vergleichen' };
  if (c.key_changed) return { ok: false, why: 'Schlüssel geändert – erst telefonisch prüfen' };
  if (!c.post_quantum) return { ok: false, why: 'muss Fundus Cloud einmal neu verbinden' };
  return { ok: true, why: '' };
};

/** Kontaktliste (Checkbox + E-Mail + Fingerabdruck/Begründung). Respektiert die 3 Regeln aus der Vorgabe. */
function contactPicker(err) {
  const selected = new Set();
  const list = el('ul.rv-people.cl-recips.tm-contacts');
  const hint = el('p.small.muted', 'Nur Personen mit Fundus-Cloud-Konto und bestätigtem Schlüssel. „erst Fingerabdruck vergleichen“: Wörter am Telefon prüfen.');
  const render = (contacts) => {
    list.replaceChildren(...contacts.map((c) => {
      const st = contactState(c);
      const id = `tm-c-${c.email}`;
      const cb = el('input', { type: 'checkbox', id, checked: st.ok && selected.has(c.email), disabled: !st.ok, 'aria-label': c.email });
      cb.addEventListener('change', () => { if (cb.checked) selected.add(c.email); else selected.delete(c.email); });
      const name = el('label.rv-check', { for: id }, cb, el('span.small', c.email));
      const right = st.ok ? fpWords(c.fingerprint) : el('span.small.muted', st.why);
      return el('li.cl-recip.tm-contact', name, right);
    }));
    if (!contacts.length) list.replaceChildren(el('li.small.muted', 'Noch keine Kontakte – Kontakt zuerst unter „Verwaltung“ verbinden.'));
    hint.hidden = !contacts.length;
  };
  loadContacts(err).then(render).catch((e) => { err.textContent = `Kontakte nicht ladbar: ${e.message}`; });
  const section = el('fieldset.rv-sec', el('legend', el('span.rv-check', 'Kontakte')), list, hint);
  return { node: section, selected: () => [...selected] };
}

/** Dialog „Gemeinsam bearbeiten“ (create) oder „Mitglieder“ (members).
 *  opts: { project, title, team: null | {id?, role?}, ctx: {toast} }. Ergebnis: das Ergebnis des Calls oder null. */
export function openTeamDialog(opts) {
  return new Promise((resolve) => {
    const ctx = opts?.ctx ?? null;
    const project = opts?.project ?? '';
    const title = opts?.title ?? project;
    const teamArg = opts?.team ?? null;
    const mode = teamArg ? 'members' : 'create';
    const dlg = el('dialog.dialog.rv-dialog.tm-dialog', { 'aria-label': mode === 'members' ? 'Team' : 'Gemeinsam bearbeiten' });
    const body = el('div.dialog__body');
    const err = el('p.small.rv-err', { role: 'alert' });
    let result = null;
    const finish = () => { dlg.close(); dlg.remove(); resolve(result); };
    dlg.append(body);
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(); });
    dlg.addEventListener('click', (e) => { if (e.target === dlg) finish(); });
    document.body.append(dlg);
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');

    if (mode === 'create') return drawCreate();
    return drawMembers();

    function drawCreate() {
      const head = el('div', headline('h3', 'Gemeinsam bearbeiten', 'Gemeinsam'),
        el('p.small.muted', 'Jedes Mitglied behält seinen eigenen Fundus und alles wird Ende-zu-Ende verschlüsselt. Folien sind gesperrt, '
          + 'solange jemand sie bearbeitet – wer am selben Projekt arbeitet, sieht sofort, wer gerade dabei ist.'));
      const picker = contactPicker(err);
      const internal = el('div.tm-internal', { hidden: true });
      const cancel = el('button.btn', { type: 'button' }, 'Abbrechen');
      const go = el('button.btn.btn--primary', { type: 'button' }, 'Gemeinsam bearbeiten');
      const confirmGo = el('button.btn.btn--primary', { type: 'button', hidden: true }, 'Trotzdem gemeinsam bearbeiten');
      cancel.addEventListener('click', finish);

      const drawInternal = (rep) => {
        const items = arr(rep.internal);
        internal.replaceChildren(
          el('p.tm-internal__head', el('strong', `${fmt.int(rep.internal_count ?? items.length)} ${rep.internal_count === 1 ? 'Folie ist' : 'Folien sind'} intern`),
            ' – Kunden- oder eigene, nicht öffentliche Daten. Sie gehen nur nach ausdrücklicher Bestätigung mit:'),
          el('ul.tm-internal__list', items.slice(0, 40).map((x) => el('li', el('span', x.title || x.ref), el('span.small.muted', ` (${x.ref})`),
            arr(x.reasons).length ? el('span.small', ` – ${x.reasons.join('; ')}`) : null))),
          items.length > 40 ? el('p.small.muted', `… und ${fmt.int(items.length - 40)} weitere`) : null,
          el('p.small.muted', 'Bestätigst du den folgenden Knopf, gehen die internen Folien mit.'));
        internal.hidden = false;
      };

      const success = (r) => {
        result = r;
        ctx?.toast?.(`Projekt wird jetzt gemeinsam bearbeitet (${fmt.int(r.uploaded?.slides ?? 0)} Folien hochgeladen).`);
        finish();
      };

      go.addEventListener('click', async () => {
        err.textContent = '';
        const emails = picker.selected();
        go.disabled = true;
        try {
          const r = await teamApi('create', { project, emails, confirm_internal: false });
          if (r.needs_confirmation) {
            drawInternal(r);
            confirmGo.hidden = false;
            go.disabled = false;
            go.textContent = 'Gemeinsam bearbeiten';
            return;
          }
          success(r);
        } catch (e) {
          err.textContent = e.message;
          go.disabled = false;
        }
      });

      confirmGo.addEventListener('click', async () => {
        err.textContent = '';
        confirmGo.disabled = true;
        try {
          const r = await teamApi('create', { project, emails: picker.selected(), confirm_internal: true });
          success(r);
        } catch (e) {
          err.textContent = e.message;
          confirmGo.disabled = false;
          go.disabled = false;
        }
      });

      body.append(head, picker.node, internal, err, el('div.row.dialog__actions', cancel, go, confirmGo));
      go.focus();
      return null;
    }

    function drawMembers() {
      const head = el('div', headline('h3', 'Mitglieder', 'Mitglieder'),
        el('p.small.muted', `Projekt „${title}“ · Ende-zu-Ende verschlüsselt.`));
      const membersBox = el('div.tm-members');
      const admin = el('div.tm-admin', { hidden: true });
      const note = el('p.small.muted');
      const cancel = el('button.btn', { type: 'button' }, 'Schliessen');
      const syncBtn = el('button.btn', { type: 'button' }, 'Jetzt abgleichen');
      const inviteBtn = el('button.btn.btn--primary', { type: 'button' }, 'Einladen …');
      const actions = el('div.row.dialog__actions');
      cancel.addEventListener('click', finish);
      syncBtn.disabled = true;
      inviteBtn.hidden = true;
      body.append(head, membersBox, note, admin, err, actions);
      actions.append(cancel, syncBtn, inviteBtn);

      let team = null;
      loadMembers().catch(() => {});

      async function loadMembers() {
        try {
          const st = await teamApi(`status?project=${encodeURIComponent(project)}`);
          team = arr(st.teams).find((t) => t.project === project) ?? arr(st.teams)[0] ?? null;
        } catch (e) {
          note.textContent = `Team nicht ladbar: ${e.message}`;
          return;
        }
        if (!team) {
          note.textContent = 'Kein gemeinsames Projekt in dieser Installation – erst „Gemeinsam bearbeiten …“ starten.';
          return;
        }
        await refresh(team);
      }

      async function refresh(t) {
        membersBox.replaceChildren(el('p.small.muted', 'Mitglieder werden geladen …'));
        try {
          const d = await teamApi(`members?team=${encodeURIComponent(t.id)}`);
          const members = arr(d.members);
          const invited = arr(d.invited).filter((m) => !members.some((x) => x.uid === m.uid));
          const me = members.find((m) => m.you) ?? { email: null };
          const isOwner = !!me.email && d.owner === me.email;
          const rows = [
            el('div.tm-members__head', el('span.small.muted', `Epoch ${fmt.int(d.epoch ?? 1)} · Eigentümerin: ${d.owner ?? '?'}`)),
            el('ul.rv-people.cl-recips.tm-members__list',
              members.map((m) => memberRow(m, isOwner)), invited.map(invitedRow)),
            invited.length ? el('p.small.muted', `${fmt.int(invited.length)} ${invited.length === 1 ? 'Einladung' : 'Einladungen'} offen – beim Akzeptieren wird das Mitglied aktiv.`) : null,
          ].filter(Boolean);
          membersBox.replaceChildren(...rows);
          inviteBtn.hidden = !isOwner;
          syncBtn.disabled = false;
        } catch (e) {
          membersBox.replaceChildren(el('p.small.rv-err', `Mitglieder nicht ladbar: ${e.message}`));
        }

        function invitedRow(m) {
          return el('li.cl-recip.tm-member',
            el('div.cl-recip__main', el('strong', m.email), m.fingerprint ? fpWords(m.fingerprint) : null),
            el('span.small.muted', el('span.badge', 'eingeladen')));
        }

        function memberRow(m, isOwner) {
          const you = m.you ? ' · du' : '';
          const isInvited = (m.state ?? 'active') === 'invited';
          const role = m.role === 'owner' ? 'Eigentümerin' : 'Mitglied';
          const rm = isOwner && !m.you && !isInvited
            ? el('button.btn.btn--ghost.btn--small', { type: 'button', 'aria-label': `${m.email} entfernen` }, 'Entfernen …')
            : null;
          rm?.addEventListener('click', async () => {
            const ok = await confirmDialog({
              title: 'Mitglied entfernen',
              text: `${m.email} verliert den Zugriff auf neue Versionen; was bereits geladen ist, bleibt bei ihr/ihm.`,
              confirmLabel: 'Entfernen', cancelLabel: 'Abbrechen',
            });
            if (!ok) return;
            rm.disabled = true;
            try {
              await teamApi('remove_member', { team: t.id, email: m.email, confirm: true });
              ctx?.toast?.(`${m.email} entfernt.`);
              await refresh(t);
            } catch (e) { err.textContent = e.message; rm.disabled = false; }
          });
          return el('li.cl-recip.tm-member',
            el('div.cl-recip__main', el('strong', m.email, you), m.fingerprint ? fpWords(m.fingerprint) : el('span.small.muted', 'ohne Fingerabdruck')),
            el('span.small.muted', el('span.badge', isInvited ? 'eingeladen' : role)),
            rm);
        }
      }

      inviteBtn.addEventListener('click', async () => {
        admin.hidden = false;
        const picker = contactPicker(err);
        const add = el('button.btn.btn--primary', { type: 'button' }, 'Einladen');
        add.addEventListener('click', async () => {
          const emails = picker.selected();
          if (!emails.length) { err.textContent = 'Kein Kontakt angehakt.'; return; }
          add.disabled = true; err.textContent = '';
          try {
            const r = await teamApi('invite', { team: team?.id ?? '', emails });
            const n = arr(r.invited).length;
            ctx?.toast?.(`${n === 1 ? '1 Person eingeladen.' : `${fmt.int(n)} Personen eingeladen.`}`);
            admin.hidden = true;
            admin.replaceChildren();
            if (team) await refresh(team);
          } catch (e) { err.textContent = e.message; add.disabled = false; }
        });
        admin.replaceChildren(el('div.tm-invite', picker.node, add));
      });

      syncBtn.addEventListener('click', async () => {
        if (!team) return;
        syncBtn.disabled = true; err.textContent = '';
        try {
          const r = await teamApi('sync', { team: team.id });
          const n = arr(r.teams).reduce((s, t2) => s + arr(t2.applied).length + arr(t2.deleted).length, 0);
          ctx?.toast?.(`Abgleich abgeschlossen (${fmt.int(n)} ${n === 1 ? 'Version' : 'Versionen'}).`);
          await refresh(team);
        } catch (e) { err.textContent = e.message; syncBtn.disabled = false; }
      });

      return null;
    }
  });
}
