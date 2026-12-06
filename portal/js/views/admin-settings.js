/**
 * Verwaltung: Einstellungen (Reiter Lokales Modell, Gemini, Allgemein) und System – fundus/admin.py.
 * - GET /api/admin/settings: Felder je Gruppe mit Wert, Herkunft (Standard, Konfiguration, Umgebung = gesperrt) und
 *   bei API-Schlüsseln nur „hinterlegt ja/nein“ – der Schlüssel selbst kommt nie zurück.
 * - POST /api/admin/settings {changes}: nur geänderte Felder; leer = zurück zum Standard bzw. Schlüssel löschen.
 * - POST /api/admin/test/llm|gemini {draft}: testet die Werte im Formular (auch ungespeichert), ändert nichts.
 * - GET /api/admin/system: Version, Server, Datenbank, Speicher, Ordner, Zeitpläne, Bestände.
 * - GET /api/admin/logs?limit=30: die letzten Warnungen und Fehler des Servers (fundus/log.py) im Reiter System.
 */
import { el, card, badge, emptyNote, confirmDialog } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';

async function api(path, body) {
  const r = await fetch(`/api/admin/${path}`, body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

// Vorlagen für das Sprachmodell: füllen die Felder, gespeichert wird erst mit „Speichern“. Modellnamen beim Anbieter prüfen.
const PRESETS = [
  { id: 'vllm', label: 'vLLM auf diesem Rechner', values: { llm_enabled: true, llm_api: 'openai', llm_url: 'http://127.0.0.1:8001/v1', llm_embed_url: 'http://127.0.0.1:8002/v1', llm_no_think: true } },
  { id: 'ollama', label: 'Ollama auf diesem Rechner', values: { llm_enabled: true, llm_api: 'ollama', llm_url: 'http://localhost:11434', llm_embed_url: '', llm_no_think: false } },
  { id: 'lmstudio', label: 'LM Studio auf diesem Rechner', values: { llm_enabled: true, llm_api: 'openai', llm_url: 'http://localhost:1234/v1', llm_embed_url: '', llm_no_think: false } },
  { id: 'openai', label: 'OpenAI (extern, API-Schlüssel)', values: { llm_enabled: true, llm_api: 'openai', llm_url: 'https://api.openai.com/v1', llm_embed_url: '', llm_no_think: false, llm_priority: '',
    llm_model_text: 'gpt-4.1-mini', llm_model_vision: 'gpt-4.1-mini', llm_model_embed: 'text-embedding-3-large' } },
  { id: 'other', label: 'Anderer externer Anbieter (OpenAI-kompatibel)', values: { llm_enabled: true, llm_api: 'openai', llm_no_think: false, llm_priority: '' } },
  { id: 'off', label: 'Kein Sprachmodell (nur Volltextsuche)', values: { llm_enabled: false } },
];

/** true, wenn die Adresse nicht auf diesem Rechner, im lokalen Netz oder im Tailnet liegt. */
function isExternal(url) {
  try {
    const h = new URL(url).hostname.replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.ts.net') || !h.includes('.')) return false;
    const m = h.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
    if (!m) return true;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return !(a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127));
  } catch { return false; }
}

const ORIGIN = (f) => {
  if (f.locked) return badge(`Umgebung: ${f.origin.slice(4)}`, 'warn');
  if (f.kind === 'secret') return f.is_set ? badge('hinterlegt', 'ok') : badge('nicht hinterlegt');
  if (f.origin === 'default') return badge('Standard');
  return badge('eingestellt', 'accent');
};

function restartNote(keys, labels) {
  if (!keys?.length) return null;
  return el('div.alert.alert--warn.ad-restart', el('strong', 'Neustart nötig: '),
    `${keys.map((k) => labels[k] ?? k).join(', ')} – wirkt vollständig erst nach einem Neustart des Fundus-Servers (systemctl --user restart fundus-mcp).`);
}

/** Formular einer Gruppe (llm | gemini | general). Gibt die Aufräumfunktion zurück. */
export function renderSettings(root, ctx, groupId) {
  let alive = true;
  let data = null;
  let served = [];          // Modelle, die der Server beim letzten Test angeboten hat (Vorschläge)
  const box = el('div');
  root.append(box);

  async function load() {
    try {
      data = await api('settings');
      if (alive) draw();
    } catch (e) { box.replaceChildren(el('div.alert.alert--error', `Einstellungen nicht ladbar: ${e.message}`)); }
  }

  function draw() {
    const g = data.groups.find((x) => x.id === groupId);
    const labels = Object.fromEntries(data.groups.flatMap((x) => x.fields.map((f) => [f.key, f.label])));
    const controls = new Map();   // key → {get(), initial, f}
    const save = el('button.btn.btn--primary', { type: 'submit', disabled: true }, 'Speichern');
    const reset = el('button.btn', { type: 'button', disabled: true }, 'Verwerfen');
    const dirtyNote = el('span.small.muted.ad-dirty');
    const listId = `ad-models-${groupId}`;
    const datalist = el('datalist', { id: listId }, served.map((m) => el('option', { value: m })));

    function changes() {
      const out = {};
      controls.forEach((c, key) => { const v = c.get(); if (v !== c.initial) out[key] = v; });
      return out;
    }
    function refresh() {
      const n = Object.keys(changes()).length;
      save.disabled = n === 0; reset.disabled = n === 0;
      dirtyNote.textContent = n ? `${n} ${n === 1 ? 'Änderung' : 'Änderungen'} nicht gespeichert` : '';
      controls.forEach((c) => c.row.classList.toggle('is-dirty', c.get() !== c.initial));
    }

    const rows = g.fields.map((f) => {
      const id = `ad-${f.key}`;
      let input, get;
      const extra = [];
      if (f.kind === 'bool') {
        input = el('input', { type: 'checkbox', id, checked: !!f.value, role: 'switch', disabled: f.locked });
        get = () => input.checked;
      } else if (f.kind === 'select') {
        input = el('select.input', { id, disabled: f.locked }, f.options.map((o) => el('option', { value: o.value, selected: o.value === f.value }, o.label)));
        get = () => input.value;
      } else if (f.kind === 'secret') {
        input = el('input.input', { type: 'password', id, autocomplete: 'off', spellcheck: 'false', disabled: f.locked,
          placeholder: f.is_set ? '•••••••• hinterlegt – zum Ersetzen neu eingeben' : 'nicht hinterlegt' });
        let remove = false;
        get = () => (remove ? '' : (input.value.trim() ? input.value.trim() : null));
        if (f.is_set && !f.locked) {
          const del = el('button.btn.btn--small', { type: 'button' }, 'Entfernen');
          del.addEventListener('click', async () => {
            if (!await confirmDialog({ title: `${f.label} entfernen?`, text: 'Der gespeicherte Schlüssel wird gelöscht. Danach geht dieser Zugang erst wieder, wenn du einen neuen hinterlegst.', confirmLabel: 'Entfernen' })) return;
            remove = true; input.value = ''; input.disabled = true; input.placeholder = 'wird beim Speichern entfernt'; refresh();
          });
          extra.push(del);
        }
      } else {
        const attrs = { id, type: f.kind === 'int' ? 'number' : (f.kind === 'url' ? 'url' : 'text'), disabled: f.locked, spellcheck: 'false',
          value: f.value ?? '', placeholder: f.placeholder ?? (f.default != null && f.default !== '' ? String(f.default) : '') };
        if (f.kind === 'int') Object.assign(attrs, { min: f.min, max: f.max, step: 1 });
        if (f.models) attrs.list = listId;
        input = el(`input.input${f.kind === 'int' ? '.input--num' : ''}`, attrs);
        get = () => input.value.trim();
      }
      const initial = f.kind === 'secret' ? null : (f.kind === 'bool' ? !!f.value : (f.kind === 'select' ? f.value : String(f.value ?? '')));
      const warn = f.warn ? el('div.small.ad-warn', { hidden: true }, f.warn) : null;
      const path = f.path && f.value ? el('div.small', { class: f.exists ? 'small muted' : 'small ad-warn' }, f.exists ? 'Datei vorhanden' : 'Datei nicht gefunden') : null;
      input.addEventListener('input', () => { if (warn) warn.hidden = get() === initial; refresh(); });
      input.addEventListener('change', () => { if (warn) warn.hidden = get() === initial; refresh(); });
      const row = el('div.ad-row', { class: `ad-row${f.locked ? ' is-locked' : ''}` },
        el('label.ad-label', { for: id }, el('span', f.label), f.restart ? el('span.ad-chip', { title: 'Wirkt vollständig erst nach einem Neustart des Servers' }, 'Neustart') : null),
        el('div.ad-ctl', el('div.ad-ctl__line', f.kind === 'bool' ? el('label.cl-switch', { for: id }, input, el('span', f.value ? 'an' : 'aus')) : input, ...extra),
          f.help ? el('div.small.muted', f.help) : null, path, warn),
        el('div.ad-origin', ORIGIN(f)));
      if (f.kind === 'bool') input.addEventListener('change', () => { input.nextElementSibling.textContent = input.checked ? 'an' : 'aus'; });
      controls.set(f.key, { get, initial, f, row, input });
      return row;
    });

    // Sprachmodell: Vorlage wählen und Hinweis, wenn Inhalte an einen externen Dienst gehen
    let presetRow = null;
    const extWarn = el('div.alert.alert--warn.ad-ext', { hidden: true }, el('strong', 'Externer Dienst: '),
      'Fundus schickt diesem Anbieter Texte (Beschreibungen von Datensätzen, Fragen, Namen) und bei der Verschlagwortung Fotos und Videobilder. Für vertrauliches Material – etwa Interviews oder Kundendaten – nur ein Modell auf eigenen Rechnern verwenden.');
    if (groupId === 'llm') {
      const sel = el('select.input', { id: 'ad-preset' }, el('option', { value: '' }, 'Vorlage wählen …'), PRESETS.map((p) => el('option', { value: p.id }, p.label)));
      sel.addEventListener('change', () => {
        const p = PRESETS.find((x) => x.id === sel.value);
        if (!p) return;
        Object.entries(p.values).forEach(([k, v]) => {
          const c = controls.get(k);
          if (!c || c.f.locked) return;
          if (c.f.kind === 'bool') { c.input.checked = !!v; c.input.dispatchEvent(new Event('change')); }
          else { c.input.value = v; c.input.dispatchEvent(new Event('input')); }
        });
        if (p.id === 'openai' || p.id === 'other') controls.get(p.id === 'openai' ? 'llm_api_key' : 'llm_url')?.input.focus();
        ctx.toast('Vorlage eingesetzt – prüfen, testen, dann speichern.', 4000);
        sel.value = '';
      });
      presetRow = el('div.ad-row', el('label.ad-label', { for: 'ad-preset' }, el('span', 'Vorlage')),
        el('div.ad-ctl', el('div.ad-ctl__line', sel), el('div.small.muted', 'Füllt Schnittstelle, Server und – bei OpenAI – Modellnamen vor. Modellnamen beim Anbieter prüfen.')),
        el('div.ad-origin'));
      const upd = () => {
        const on = controls.get('llm_enabled')?.get();
        extWarn.hidden = !on || ![controls.get('llm_url')?.get(), controls.get('llm_embed_url')?.get()].some((u) => u && isExternal(u));
      };
      ['llm_url', 'llm_embed_url', 'llm_enabled'].forEach((k) => { const c = controls.get(k); c?.input.addEventListener('input', upd); c?.input.addEventListener('change', upd); });
      upd();
    }

    const form = el('form.ad-form', { autocomplete: 'off' }, presetRow, extWarn, ...rows, datalist,
      el('div.row.ad-actions', save, reset, dirtyNote));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ch = changes();
      if (!Object.keys(ch).length) return;
      save.disabled = true; save.textContent = 'Speichere …';
      try {
        const r = await api('settings', { changes: ch });
        data = r;
        ctx.toast(r.changed.length ? `Gespeichert: ${r.changed.map((k) => labels[k] ?? k).join(', ')}.` : 'Nichts geändert.', 4500);
        draw();
      } catch (err) { ctx.toast(`Nicht gespeichert: ${err.message}`, 7000); save.disabled = false; save.textContent = 'Speichern'; }
    });
    reset.addEventListener('click', () => draw());

    const tester = groupId === 'general' ? null : testPanel(groupId, () => changes(), (list) => {
      served = list;
      datalist.replaceChildren(...list.map((m) => el('option', { value: m })));
    });
    const files = el('p.small.muted.ad-files', `Gespeichert in ${data.config_file}${g.fields.some((f) => f.kind === 'secret') ? `; Schlüssel in ${data.secrets_file} (nur für dich lesbar)` : ''}. Werte aus Umgebungsvariablen haben Vorrang und sind hier gesperrt.`);
    box.replaceChildren(
      restartNote(data.restart_needed, labels) ?? '',
      el('div.ad-grid', card({ title: g.title, accent: g.title, sub: g.lede }, form, files), tester ?? ''));
  }

  load();
  return () => { alive = false; };
}

/** Test-Karte: prüft die Formularwerte (auch ungespeichert). */
function testPanel(groupId, draft, onServed) {
  const out = el('div.ad-test__out', emptyNote(groupId === 'llm'
    ? 'Prüft Server, Modellliste, eine JSON-Antwort des Textmodells und die Embedding-Dimension – mit den Werten im Formular, auch ungespeichert.'
    : 'Prüft Anmeldung, verfügbare Modelle und eine kurze Antwort des Standardmodells (Bruchteil eines Rappens) – mit den Werten im Formular, auch ungespeichert.'));
  const go = el('button.btn.btn--primary', { type: 'button' }, 'Verbindung testen');
  const vis = el('input', { type: 'checkbox', id: 'ad-test-vision' });
  const opts = groupId === 'llm' ? el('label.cl-switch', { for: 'ad-test-vision' }, vis, el('span', 'mit Bildmodell')) : null;
  go.addEventListener('click', async () => {
    go.disabled = true; go.textContent = 'Teste …';
    out.replaceChildren(el('p.small.muted', 'Läuft – ein erster Aufruf kann dauern, wenn das Modell erst geladen wird.'));
    try {
      const r = await api(`test/${groupId}`, { draft: draft(), vision: vis.checked });
      if (r.served?.length) onServed(r.served);
      out.replaceChildren(
        el('div.ad-test__verdict', r.ok ? badge('alles in Ordnung', 'ok') : badge('Problem gefunden', 'danger'),
          r.auth ? el('span.small.muted', ` Anmeldung: ${r.auth}`) : null),
        el('ul.ad-steps', (r.steps ?? []).map((s) => el('li.ad-step', { class: `ad-step ${s.ok ? 'is-ok' : 'is-bad'}` },
          el('span.ad-step__mark', { 'aria-label': s.ok ? 'ok' : 'Fehler' }, s.ok ? '✓' : '✕'),
          el('div.ad-step__main', el('strong', s.label), el('div.small', s.detail)),
          el('span.small.muted.ad-step__ms', s.ms >= 1000 ? `${(s.ms / 1000).toFixed(1)} s` : `${s.ms} ms`)))),
        (r.served?.length && groupId === 'llm') ? el('p.small.muted', `Angebotene Modelle: ${r.served.join(', ')} – erscheinen als Vorschläge in den Modellfeldern.`) : null);
    } catch (e) { out.replaceChildren(el('div.alert.alert--error', `Test nicht möglich: ${e.message}`)); }
    go.disabled = false; go.textContent = 'Verbindung testen';
  });
  return card({ title: 'Test', accent: 'Test', tools: [] }, el('div.row.ad-actions', go, opts), out);
}

// ---------------------------------------------------------------- System
export function renderSystem(root, ctx) {
  let alive = true;
  const box = el('div', el('p.small.muted', 'Lade …'));
  root.append(box);
  (async () => {
    try {
      const s = await api('system');
      let logsD = null;
      try { logsD = await api('logs?limit=30'); } catch { logsD = null; }   // the card shows its own note when it fails
      if (!alive) return;
      const v = s.version ?? {};
      const db = s.database ?? {};
      const disk = s.disk ?? {};
      const dl = (pairs) => el('dl.cl-dl', pairs.filter(Boolean).flatMap(([k, val]) => [el('dt', k), el('dd', val ?? '–')]));
      const freePct = disk.total ? Math.round((disk.free / disk.total) * 100) : null;
      const timers = s.timers ?? [];
      const counts = s.counts ?? {};
      box.replaceChildren(
        restartNote(s.restart_needed, {}) ?? '',
        el('div.cl-grid',
          card({ title: 'Server', accent: 'Server', tools: [el('a.btn.btn--small', { href: '#statistik' }, 'Fundus-Statistik ›')] }, dl([
            ['Version', v.commit ? el('span', el('code', v.commit), ` vom ${v.date} `, v.modified ? badge('lokal geändert', 'warn') : null, el('div.small.muted', v.subject)) : '–'],
            ['Läuft seit', `${s.started} (Prozess ${s.pid}, Python ${s.python})`],
            ['Rechner', s.host], ['Lauscht auf', s.listen],
            ['Öffentliche Adresse', el('a', { href: s.public_url }, s.public_url)],
          ])),
          card({ title: 'Datenbank und Speicher', accent: 'Speicher' }, dl([
            ['Datenbank', el('span', el('code', db.path), ` · ${fmt.bytes(db.bytes)}${db.wal_bytes ? ` (+ ${fmt.bytes(db.wal_bytes)} WAL)` : ''}`)],
            ['Sicherungen', db.backups ? `${fmt.int(db.backups)} Dateien, ${fmt.bytes(db.backup_bytes)} · neueste ${db.last_backup}` : 'keine im Datenordner'],
            ['Freier Speicher', freePct != null ? `${fmt.bytes(disk.free)} von ${fmt.bytes(disk.total)} (${freePct} %)` : '–'],
            ['Bestände', [['slides', 'Folien'], ['items', 'Datenpunkte'], ['documents', 'Quellen'], ['datasets', 'Datensätze'], ['photos', 'Medien']]
              .filter(([k]) => counts[k] != null).map(([k, lbl]) => `${fmt.int(counts[k])} ${lbl}`).join(' · ')],
          ]))),
        el('div.cl-grid',
          card({ title: 'Ordner und Dateien', accent: 'Ordner' }, dl(Object.entries({
            data: 'Datenordner', projects_root: 'Projekte', mck_skill: 'Folien-Skill', config_file: 'Konfiguration', secrets_file: 'Schlüssel',
          }).map(([k, lbl]) => [lbl, el('code', s.folders?.[k] ?? '–')]))),
          card({ title: 'Zeitpläne', accent: 'Zeitpläne', sub: 'Hintergrundjobs (systemd-Timer fundus-*).' },
            timers.length ? el('table.ad-table', el('thead', el('tr', el('th', 'Job'), el('th', 'zuletzt'), el('th', 'nächster'))),
              el('tbody', timers.map((t) => el('tr', el('td', el('code', (t.service || t.unit || '').replace(/\.service$/, ''))), el('td', t.last ?? '–'), el('td', t.next ?? '–')))))
              : emptyNote('Keine Timer gefunden (anderes Betriebssystem oder Zeitplaner im Server).')),
          card({ title: 'Letzte Warnungen und Fehler', accent: 'Protokoll', sub: 'Neueste Meldungen ab Warnung aus diesem Prozess (vollständige Datei: logs/fundus.log im Datenordner).' },
            logsD?.items?.length
              ? el('table.ad-table',
                  el('thead', el('tr', el('th', 'Zeit'), el('th', 'Stufe'), el('th', 'Bereich'), el('th', 'Meldung'))),
                  el('tbody', logsD.items.slice(0, 30).map((r) => el('tr',
                    el('td', el('code', r.ts)),
                    el('td', badge(r.level, r.level === 'ERROR' || r.level === 'CRITICAL' ? 'danger' : 'warn')),
                    el('td', el('code', r.logger)),
                    el('td', r.message, r.exc ? el('div.small.muted', el('code', r.exc)) : null)))))
              : emptyNote(logsD ? 'Keine Warnungen seit dem Start' : 'Protokoll nicht ladbar.'))));
    } catch (e) { box.replaceChildren(el('div.alert.alert--error', `Systemzustand nicht ladbar: ${e.message}`)); }
  })();
  return () => { alive = false; };
}
