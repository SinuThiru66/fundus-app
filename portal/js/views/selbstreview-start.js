/**
 * Einstiege ins Selbst-Review (0.3.6, UX-CONCEPT §3.1): offene Selbst-Reviews finden, eines starten oder fortsetzen.
 * Genutzt von Folien („Prüfen ▾“, Inspector, Taste D), Grossansicht, ⌘K, Heute und Prüfungen.
 * Daten: GET /api/reviews[?project] (Selbst-Reviews tragen mode 'self', self {pos, done, notes, last_at}, scope_label),
 * POST /api/reviews {mode:'self', project, slides | set | deck} – liefert das offene des gleichen Umfangs oder legt eines an.
 */
const arr = (v) => (Array.isArray(v) ? v : []);

async function api(path, body) {
  const r = await fetch(path, body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

/** Offene Selbst-Reviews (neueste zuerst), optional eines Projekts. */
export async function openSelfReviews(project = null) {
  const d = await api(`/api/reviews${project ? `?project=${encodeURIComponent(project)}` : ''}`);
  return arr(d.reviews).filter((r) => r.mode === 'self' && r.status === 'open');
}

/** Das offene Selbst-Review zu einem Umfang (Deck oder Foliensatz); markierte Folien prüft erst der Server. */
export function matchScope(reviews, { deck = null, set = null } = {}) {
  if (deck) return arr(reviews).find((r) => r.scope === 'deck' && String(r.sequence_id) === String(deck)) ?? null;
  if (set) return arr(reviews).find((r) => r.scope === 'set' && String(r.set_id) === String(set)) ?? null;
  return null;
}

export const href = (rid, n) => `#selbstreview?r=${rid}${n ? `&n=${n}` : ''}`;
export const continueHref = (r) => href(r.id, r.self?.pos || 1);

/** „gestern 17:40“, „heute 09:12“, sonst „5. Dez. 17:40“ aus einer UTC-Zeit „YYYY-MM-DD HH:MM:SS“. */
export function when(ts) {
  if (!ts) return '';
  const d = new Date(`${String(ts).replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return '';
  const hm = d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(d)) / 86400000);
  if (diff === 0) return `heute ${hm}`;
  if (diff === 1) return `gestern ${hm}`;
  return `${d.toLocaleDateString('de-CH', { day: 'numeric', month: 'short' })} ${hm}`;
}

/** Umfang im Klartext: „Deck ‚03 Marktanalyse‘“, „Foliensatz ‚…‘“ oder „3 markierte Folien“. */
export function scopeText(r) {
  const l = r.scope_label ?? '';
  if (r.scope === 'deck') return `Deck „${l}“`;
  if (r.scope === 'set') return `Foliensatz „${l}“`;
  return l || `${r.slides} Folien`;
}

/** „Folie 7 von 24“ und „Deck „…“ · 6 durchgesehen · 3 Notizen · gestern 17:40“. */
export function describe(r) {
  const s = r.self ?? {};
  return {
    at: `Folie ${s.pos || 1} von ${r.slides}`,
    sub: [scopeText(r), `${s.done ?? 0} durchgesehen`, s.notes ? `${s.notes} ${s.notes === 1 ? 'Notiz' : 'Notizen'}` : null,
      when(s.last_at || r.created_at)].filter(Boolean).join(' · '),
  };
}

/** Startet (oder setzt fort) und springt in die Ansicht; at = Exhibit-Id, an der begonnen wird (sonst letzte Position). */
export async function startSelfReview({ project, set = null, deck = null, slides = null, at = null }) {
  const body = { mode: 'self', project };
  if (arr(slides).length) body.slides = slides;
  else if (deck) body.deck = deck;
  else if (set) body.set = set;
  const r = await api('/api/reviews', body);
  const list = arr(r.slides_list);
  const k = at != null ? list.findIndex((s) => String(s.id) === String(at)) : -1;
  location.hash = href(r.id, k >= 0 ? list[k].position : (r.self?.pos || 1));
  return r;
}

/** Schliesst ein Selbst-Review ab (Endmarke, gibt nichts frei). */
export function closeSelfReview(rid) { return api(`/api/reviews/${rid}`, { action: 'close' }); }
