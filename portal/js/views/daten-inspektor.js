/**
 * Datensätze › Inspector (rechts neben der Katalog-Tabelle, 0.3): lädt einen Datensatz bei Bedarf (GET /api/datasets/<id>)
 * und zeigt Kopf, Kurzbeschreibung, Kennzahlen, Spalten mit Bedeutung (Codebuch), ein SQL-Beispiel und drei Knöpfe:
 * „Agent beauftragen“ (kopiert einen fertigen Auftrag mit dataset:N, Parquet-Pfad und Spalten für die nächste Claude-Session),
 * „Zitierzeile kopieren“ und „Vorschau“ (Steckbrief, Reiter Vorschau). Der volle Steckbrief bleibt unter #daten?d=<slug>.
 */
import { el } from '../lib/dom.js';
import * as fmt from '../lib/fmt.js';
import { arr, kids, api, badges, periodText, compact, copyText, isText, LABELS, put } from './daten-lib.js';

const MAX_COLS = 40;
const NUM = /^(BIGINT|INTEGER|INT|SMALLINT|TINYINT|HUGEINT|DOUBLE|FLOAT|REAL|DECIMAL|UBIGINT|UINTEGER)/i;
const TIME = /^(year|jahr|time_period|period|periode|date|datum|month|monat|zeit|time)$/i;
const qid = (n) => (/^[a-z_][a-z0-9_]*$/.test(n) ? n : `"${String(n).replace(/"/g, '""')}"`);

/** Haupttabelle: die grösste Tabelle mit Spalten. */
export function mainTable(d) {
  const ts = arr(d.tables_detail).filter((t) => arr(t.columns).length);
  return ts.sort((a, b) => (b.rows ?? 0) - (a.rows ?? 0))[0] ?? null;
}

/** Ein SQL-Beispiel aus den Spalten: Gruppe × Summe im jüngsten Zeitraum, sonst die ersten Zeilen. */
export function sqlExample(d) {
  const t = mainTable(d);
  if (!t) return null;
  const name = arr(d.tables_detail).length > 1 ? qid(t.table) : 't';
  const cols = arr(t.columns);
  const time = cols.find((c) => TIME.test(c.name));
  const num = cols.find((c) => NUM.test(c.type ?? '') && c !== time && !/(_id|code)$/i.test(c.name));
  const cat = cols.find((c) => !NUM.test(c.type ?? '') && c !== time && (c.distinct ?? 99) > 1 && (c.distinct ?? 0) <= 500);
  if (num && cat) {
    const where = time && time.max != null ? `\nWHERE ${qid(time.name)} = ${NUM.test(time.type ?? '') ? time.max : `'${String(time.max).replace(/'/g, "''")}'`}` : '';
    return `SELECT ${qid(cat.name)}, sum(${qid(num.name)}) AS ${qid(num.name)}\nFROM ${name}${where}\nGROUP BY 1 ORDER BY 2 DESC LIMIT 20`;
  }
  return `SELECT * FROM ${name} LIMIT 20`;
}

/** Fertiger Auftrag für eine Claude-Session: Datensatz, Pfade, Spalten, Regeln. */
export function agentPrompt(d) {
  const tables = arr(d.tables_detail);
  const lines = [`Werte ${d.ref} aus Fundus aus: „${d.title}“ (Fassung ${d.version ?? 1}${d.publisher ? `, ${d.publisher}` : ''}${d.period ? `, ${d.period}` : ''}).`, ''];
  lines.push('Daten:');
  for (const t of tables.slice(0, 12)) {
    const where = t.path ? t.path : t.evicted ? `ausgelagert – Stichprobe ${t.sample_path ?? ''} (${fmt.int(t.sample_rows ?? 0)} Zeilen)` : t.original_path ?? '–';
    lines.push(`- Tabelle ${t.table} (${t.rows != null ? `${fmt.int(t.rows)} Zeilen` : 'Zeilen unbekannt'}): ${where}`);
  }
  if (tables.length > 12) lines.push(`- … und ${tables.length - 12} weitere Tabellen (fundus_dataset('${d.ref}'))`);
  lines.push(`Laden mit DuckDB/pandas (read_parquet) oder fundus_dataset('${d.ref}', action='query', sql=…).`);
  if (d.holding === 'evicted') lines.push(`Ausgelagert: zuerst fundus_dataset('${d.ref}', action='rehydrate') anfordern.`);
  const t = mainTable(d);
  if (t) {
    lines.push('', `Spalten von ${t.table}:`);
    for (const c of arr(t.columns).slice(0, MAX_COLS)) lines.push(`- ${c.name} (${c.type ?? '?'})${c.meaning ? `: ${c.meaning}` : ''}`);
    if (arr(t.columns).length > MAX_COLS) lines.push(`- … ${arr(t.columns).length - MAX_COLS} weitere Spalten`);
  }
  const docs = arr(d.documents);
  if (docs.length) lines.push('', `Codebuch und Dokumente: ${docs.map((x) => x.file).join(', ')}`);
  if (d.unit_of_observation) lines.push(`Beobachtungseinheit: ${d.unit_of_observation}`);
  lines.push('', 'Regeln: Auswertung als Skript auf der Spark (keine Rohdaten in den Kontext, nur Ergebnisse ansehen); Skripte und',
    `Ergebnisse im Projekt ablegen; selbst berechnete Ergebnisse als Datensatz in Fundus (fundus_dataset_add, Ausgangsdaten ${d.ref});`,
    `Hypothesen vorher präregistrieren (fundus_hypothesis).${d.visibility === 'internal' ? ' Der Datensatz ist intern: Ergebnisse ebenfalls intern.' : ''}`);
  if (d.citation) lines.push(`Zitierzeile: ${d.citation}`);
  return lines.join('\n');
}

/** Inhalt des Inspectors für einen geladenen Datensatz. */
export function inspector(d, ctx, { onClose, cat } = {}) {
  const close = el('button.btn.btn--ghost.btn--small.dk-insp__close', { type: 'button', 'aria-label': 'Details schliessen', title: 'Schliessen (Esc)' }, '✕');
  close.addEventListener('click', () => onClose?.());
  const copy = async (text, ok) => ctx.toast(await copyText(text) ? ok : 'Kopieren nicht möglich.');
  const agent = el('button.btn.btn--primary.btn--small', { type: 'button', title: 'Kopiert einen fertigen Auftrag (dataset, Pfade, Spalten, Regeln) für die nächste Claude-Session' }, 'Agent beauftragen');
  agent.addEventListener('click', () => copy(agentPrompt(d), `Auftrag für ${d.ref} kopiert – in eine Claude-Session einfügen.`));
  const cite = el('button.btn.btn--small', { type: 'button', disabled: !d.citation, title: d.citation ?? '' }, 'Zitierzeile kopieren');
  cite.addEventListener('click', () => copy(d.citation, 'Zitierzeile kopiert.'));
  const prev = el('a.btn.btn--small', { href: `#daten?d=${encodeURIComponent(d.slug)}&t=vorschau` }, 'Vorschau');
  const full = el('a.dk-insp__full', { href: `#daten?d=${encodeURIComponent(d.slug)}` }, 'Steckbrief ›');
  const t = mainTable(d);
  const sql = sqlExample(d);
  const sqlBox = sql ? el('pre.dk-insp__sql', { title: 'Klicken zum Kopieren' }, sql) : null;
  sqlBox?.addEventListener('click', () => copy(sql, 'SQL kopiert.'));
  const row = (k, v) => (v === null || v === undefined || v === '' ? null : [el('dt', k), el('dd', v)]);
  const projects = kids(d.project, ...arr(d.projects).map((p) => p.project)).filter((v, i, a) => a.indexOf(v) === i);
  const research = arr(d.research);
  const slides = arr(d.used_on_slides);
  const usedBy = arr(d.used_by);
  return el('div.dk-insp__in',
    el('div.dk-insp__top', el('span.dk-insp__meta', kids(d.ref, LABELS.visibility[d.visibility] ?? d.visibility, d.version ? `Fassung ${d.version}` : null).join(' · ')),
      el('span.bl-grow'), full, close),
    el('h2.dk-insp__title', d.title),
    d.summary || d.description ? el('p.dk-insp__sum', d.summary || d.description) : null,
    badges(d, cat).length ? el('div.dk-badges', badges(d, cat)) : null,
    el('div.dk-insp__btns', agent, cite, prev),
    el('dl.bl-dl',
      row('Herausgeber', d.publisher_group && d.publisher_group !== d.publisher ? `${d.publisher} (${d.publisher_group})` : d.publisher),
      row('Zeitraum', periodText(d)), row('Region', d.geo),
      row('Umfang', isText(d) ? `${fmt.int(d.version)} ${d.version === 1 ? 'Fassung' : 'Fassungen'}`
        : kids(d.rows != null ? `${compact(d.rows)} Zeilen` : null, d.tables ? `${fmt.int(d.tables)} ${d.tables === 1 ? 'Tabelle' : 'Tabellen'}` : null, d.bytes != null ? fmt.bytes(d.bytes) : null).join(' · ')),
      row('Projekt', projects.length ? projects.join(', ') : null),
      row('Neue Ausgaben', d.frequency ? `${LABELS.frequency[d.frequency] ?? d.frequency}${d.next_expected ? `, erwartet ${d.next_expected}` : ''}` : null),
      row('Lizenz', d.license),
      row('Einheit', d.unit_of_observation)),
    t ? el('section.bl-isec', el('h3', `Spalten${arr(d.tables_detail).length > 1 ? ` · ${t.table}` : ''} (${fmt.int(arr(t.columns).length)})`),
      el('dl.dk-cols', arr(t.columns).slice(0, MAX_COLS).flatMap((c) => [el('dt', { title: c.type ?? '' }, c.name), el('dd', c.meaning ?? el('span.muted', c.type ?? ''))])),
      arr(t.columns).length > MAX_COLS ? el('p.small.muted', `… ${arr(t.columns).length - MAX_COLS} weitere im Steckbrief`) : null) : null,
    sqlBox ? el('section.bl-isec', el('h3', 'SQL-Beispiel'), sqlBox) : null,
    slides.length || research.length || usedBy.length ? el('section.bl-isec', el('h3', 'Verwendet in'),
      el('ul.dk-insp__used',
        research.map((r) => el('li', el('a', { href: `#forschung?${r.type === 'finding' ? 'f' : 'h'}=${r.id}` }, r.code ?? r.ref), ` ${r.title ?? ''}`, r.verdict_label ? el('span.bl-sub', ` · ${r.verdict_label}`) : null)),
        slides.slice(0, 8).map((s) => el('li', el('span.bl-sub', 'Folie '), el('a', { href: `#folien?p=${encodeURIComponent(String(s.ref).split('/')[0])}` }, s.title ?? s.ref))),
        slides.length > 8 ? el('li.bl-sub', `… ${slides.length - 8} weitere Folien`) : null,
        usedBy.map((u) => el('li', el('span.bl-sub', 'Datensatz '), el('a', { href: `#daten?d=${String(u.ref).split(':')[1]}` }, u.title ?? u.ref))))) : null,
    d.notice ? el('p.small.muted', d.notice) : null,
    d.citation ? el('p.bl-cite', el('span.bl-sub', 'Zitierzeile: '), d.citation) : null);
}

/** Inspector in `box` laden; gibt eine Funktion zurück, die einen späteren Ladevorgang verwirft. */
export async function load(box, id, ctx, opts) {
  put(box, el('p.muted.bl-pad', 'Lade …'));
  try {
    const d = await api(`/${encodeURIComponent(id)}`);
    if (opts?.stale?.()) return null;
    put(box, inspector(d, ctx, opts));
    return d;
  } catch (e) {
    if (!opts?.stale?.()) put(box, el('div.bl-pad', el('div.alert.alert--error', `Nicht ladbar: ${e.message}`)));
    return null;
  }
}
