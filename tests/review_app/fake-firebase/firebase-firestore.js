// Local stand-in for firebase-firestore.js: an in-memory database with a demo review of 3 slides, live listeners and a
// write log (window.__writes) so a browser test can check exactly what the app would send to Firestore. No network.
const now = Date.now();
const ts = (min) => { const d = new Date(now - min * 60000); return { toDate: () => d, _ms: +d }; };
const SLIDE = (n, title, extra = {}) => ({
  position: n, exhibit: 100 + n, version: 1, title, eyebrow: `Exhibit ${n}`, image: `/demo/s${n}.png`, preview: `/demo/s${n}.png`,
  sources: [], data: [], numbers: [], ...extra,
});
const seed = {
  'access/*': { review: 'R1', reviewer: '7', name: 'Anna Keller', active: true, expires: new Date(now + 7 * 864e5), finished: false },
  'reviews/R1': { title: 'Market analysis – dealer survey', project: 'Demo project', round: 1, slideCount: 3 },
  'reviews/R1/slides/1': SLIDE(1, 'Growth since 2025 is driven by one segment only', {
    sources: [{ id: 11, title: 'Cox Automotive AI tracker 2026', url: 'https://example.org/cox', publisher: 'Cox Automotive', published: '2026-06', stage: 'verified', quote: '82 % of dealers use AI tools', locator: 'p. 4' }],
    data: [{ kind: 'observation', id: 4871, label: 'US dealers using AI', value: 82, unit: '%', period: '2026-Q2', source_title: 'Cox Automotive', source_url: 'https://example.org/cox' }],
    numbers: [{ id: 1, number: '82 %', claim: 'dealers using AI', verdict: 'sourced', by: 'Gemini' }],
  }),
  'reviews/R1/slides/2': SLIDE(2, 'Three levers explain most of the margin gap'),
  'reviews/R1/slides/3': SLIDE(3, 'Next steps: pilot in two regions'),
  'reviews/R1/reviewers/7': { name: 'Anna Keller' },
  'reviews/R1/reviewers/8': { name: 'Ben Roth' },
  'reviews/R1/progress/7': { slides: [2], updated: ts(30) },
  'reviews/R1/items/g1': { slide: 1, exhibit: 101, version: 1, kind: 'shape', text: 'The source names no edition (year, table).', author: 'ai:gemini',
    authorName: 'Gemini', created: ts(300), synced: true, status: 'open', weight: 'error', shape: { tool: 'rect', x: 0.52, y: 0.18, w: 0.12, h: 0.55 } },
  'reviews/R1/items/b1': { slide: 1, exhibit: 101, version: 1, kind: 'shape', text: 'Legend duplicates the axis – label the bars directly.', author: '8',
    authorName: 'Ben Roth', created: ts(120), synced: true, status: 'incorporated', reply: 'Labels added.', resolvedVersion: 2,
    shape: { tool: 'arrow', x1: 0.9, y1: 0.3, x2: 0.76, y2: 0.3 } },
  'reviews/R1/items/a1': { slide: 1, exhibit: 101, version: 1, kind: 'shape', text: 'Underline: this is the claim of the title.', author: '7',
    authorName: 'Anna Keller', created: ts(20), synced: false, weight: 'suggestion',
    shape: { tool: 'pen', strokes: ['0.08,0.86,0.2,0.87,0.32,0.86,0.44,0.87', '0.08,0.9,0.44,0.9'] } },
  'reviews/R1/items/a2': { slide: 1, exhibit: 101, version: 1, kind: 'comment', text: 'Title is fine, but say “since 2025” explicitly.', author: '7',
    authorName: 'Anna Keller', created: ts(10), synced: true, status: 'open' },
};
const DB = new Map(Object.entries(seed));
if (typeof window !== 'undefined') { window.__fakeDB = DB; window.__writes = []; }
const listeners = new Set();
let auto = 0;

const SERVER_TS = { __serverTimestamp: true };
export function serverTimestamp() { return SERVER_TS; }
export function getFirestore() { return { fake: true }; }
export function initializeFirestore() { return { fake: true }; }
export function persistentLocalCache() { return {}; }
export function persistentMultipleTabManager() { return {}; }
export function doc(_db, ...segs) { return { type: 'doc', path: segs.join('/'), id: segs[segs.length - 1] }; }
export function collection(_db, ...segs) { return { type: 'coll', path: segs.join('/') }; }
export function orderBy(field) { return { orderBy: field }; }
export function query(ref, ...cons) { return { ...ref, order: cons.find((c) => c.orderBy)?.orderBy }; }

function lookup(path) {
  if (DB.has(path)) return DB.get(path);
  if (path.startsWith('access/')) return DB.get('access/*');
  return undefined;
}
const val = (v) => (v && v.toDate ? v._ms ?? +v.toDate() : typeof v === 'number' ? v : 0);
function docSnap(path) {
  const d = lookup(path);
  return { id: path.split('/').pop(), exists: () => d !== undefined, data: () => (d === undefined ? undefined : revive(d)) };
}
function revive(d) { return { ...d }; }
function collSnap(ref) {
  const pre = `${ref.path}/`;
  let docs = [...DB.entries()].filter(([p]) => p.startsWith(pre) && !p.slice(pre.length).includes('/'))
    .map(([p, d]) => ({ id: p.slice(pre.length), data: () => revive(d), _d: d }));
  if (ref.order) docs.sort((a, b) => val(a._d[ref.order]) - val(b._d[ref.order]));
  return { docs, size: docs.length, empty: !docs.length };
}
function notify() { listeners.forEach((l) => setTimeout(() => l.fire())); }
function resolveTs(data) {
  const out = {};
  for (const [k, v] of Object.entries(data)) out[k] = v === SERVER_TS ? ts(0) : v;
  return out;
}

export async function getDoc(ref) { return docSnap(ref.path); }
export async function setDoc(ref, data) {
  window.__writes.push({ op: 'set', path: ref.path, data: JSON.parse(JSON.stringify(data)) });
  DB.set(ref.path, resolveTs(data)); notify();
}
export async function addDoc(ref, data) {
  const id = `n${++auto}`;
  window.__writes.push({ op: 'add', path: `${ref.path}/${id}`, data: JSON.parse(JSON.stringify(data)) });
  DB.set(`${ref.path}/${id}`, resolveTs(data)); notify();
  return { id, path: `${ref.path}/${id}` };
}
export async function deleteDoc(ref) {
  window.__writes.push({ op: 'delete', path: ref.path });
  DB.delete(ref.path); notify();
}
export function onSnapshot(ref, cb, _err) {
  const l = { fire: () => cb(ref.type === 'doc' ? docSnap(ref.path) : collSnap(ref)) };
  listeners.add(l);
  setTimeout(l.fire);
  return () => listeners.delete(l);
}
