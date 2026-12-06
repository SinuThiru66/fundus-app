// Firestore rules of Fundus Review (review-app/firestore.rules) against the local emulator, with the document shapes the
// review app (review-app/public/app.js) and review_sync.py actually write. Run (see README.md):
//   cd tests/review_app/rules && npm install
//   JAVA_HOME=<jdk ≥ 21> PATH=<jdk>/bin:$PATH npm test
// npm test = firebase emulators:exec --only firestore --project demo-fundus-review (demo- project: no login, no network).
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, collection, serverTimestamp, deleteField, Timestamp,
} from 'firebase/firestore';
import { clampShape, makeShape, MAX_STROKES, MAX_COORDS } from '../../../portal/js/review-kit/shapes.js';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');

// review-app/public/app.js toWire (not exported there): clampShape, then each pen stroke as one string "x,y,…"
const r3 = (v) => Math.round(v * 1000) / 1000;
function toWire(s) {
  const c = clampShape(s);
  if (c?.tool === 'pen') return { tool: 'pen', strokes: c.strokes.map((st) => st.map((v) => String(r3(v))).join(',')) };
  return c;
}

// One sample straight from fundus/review_sync.py shape_to_wire (falls back to its known output without the venv)
function pyWire() {
  const py = resolve(repo, '.venv/bin/python');
  const shape = { tool: 'pen', strokes: [[0.1, 0.2, 0.123456, 0.5, 1, 0], [0.0, 1.0, 0.5, 0.25]] };
  if (existsSync(py)) {
    const out = execFileSync(py, ['-c', 'import json,sys; from fundus.review_sync import shape_to_wire; '
      + 'print(json.dumps(shape_to_wire(json.loads(sys.argv[1]))))', JSON.stringify(shape)], { cwd: repo });
    return JSON.parse(out.toString());
  }
  return { tool: 'pen', strokes: ['0.1,0.2,0.123,0.5,1,0', '0,1,0.5,0.25'] };
}

const R = '7';                       // review id (string, as review_sync writes access.review)
const OTHER_R = '8';
const HASH = { alice: 'a'.repeat(64), bob: 'b'.repeat(64), done: 'd'.repeat(64), old: 'e'.repeat(64), off: 'f'.repeat(64),
  other: 'c'.repeat(64) };
const future = () => Timestamp.fromMillis(Date.now() + 86400e3);
const past = () => Timestamp.fromMillis(Date.now() - 86400e3);

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-fundus-review',
    firestore: { rules: readFileSync(resolve(repo, 'review-app/firestore.rules'), 'utf8') },
  });
});
after(async () => { await env?.cleanup(); });

// access/<hash> as review_sync._access_docs writes it; claims/<uid> as app.js writes it
const ACCESS = {
  alice: { review: R, reviewer: '3', name: 'Alice A', active: true, finished: false },
  bob: { review: R, reviewer: '4', name: 'Bob B', active: true, finished: false },
  done: { review: R, reviewer: '5', name: 'Done D', active: true, finished: true },
  old: { review: R, reviewer: '6', name: 'Old O', active: true, finished: false, expired: true },
  off: { review: R, reviewer: '9', name: 'Off O', active: false, finished: false },
  other: { review: OTHER_R, reviewer: '10', name: 'Other O', active: true, finished: false },
};

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [uid, a] of Object.entries(ACCESS)) {
      const { expired, ...d } = a;
      await setDoc(doc(db, 'access', HASH[uid]), { ...d, expires: expired ? past() : future() });
      await setDoc(doc(db, 'claims', uid), { hash: HASH[uid], review: a.review, reviewer: a.reviewer });
    }
    for (const r of [R, OTHER_R]) {
      await setDoc(doc(db, 'reviews', r), { title: 'T', status: 'open', slideCount: 1 });
      await setDoc(doc(db, 'reviews', r, 'slides', '1'), { position: 1, exhibit: 11, version: 2, title: 'S' });
      await setDoc(doc(db, 'reviews', r, 'reviewers', '3'), { name: 'Alice A', kind: 'person' });
    }
    const base = { slide: 1, exhibit: 11, version: 2, kind: 'comment', text: 'x', weight: 'error', authorName: 'A',
      created: Timestamp.now() };
    await setDoc(doc(db, 'reviews', R, 'items', 'mine'), { ...base, author: '3', synced: false });
    await setDoc(doc(db, 'reviews', R, 'items', 'mineShape'), { ...base, kind: 'shape', author: '3', synced: false,
      shape: { tool: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2 } });
    await setDoc(doc(db, 'reviews', R, 'items', 'synced'), { ...base, author: '3', synced: true });
    await setDoc(doc(db, 'reviews', R, 'items', 'bobs'), { ...base, author: '4', synced: false });
    await setDoc(doc(db, 'reviews', R, 'items', 'done'), { ...base, author: '5', synced: false });
    await setDoc(doc(db, 'reviews', R, 'progress', '4'), { slides: [1], updated: Timestamp.now() });
  });
});

const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const items = (db, r = R) => collection(db, 'reviews', r, 'items');

// app.js send(): a comment, a mark (kind shape) or – verdictButtons() – a check
const comment = (extra = {}) => ({ slide: 1, exhibit: 11, version: 2, kind: 'comment', text: 'Zahl stimmt nicht',
  weight: 'error', author: '3', authorName: 'Alice A', created: serverTimestamp(), synced: false, ...extra });
const mark = (shape, extra = {}) => comment({ kind: 'shape', shape, ...extra });
const check = (extra = {}) => ({ slide: 1, exhibit: 11, version: 2, kind: 'check', verdict: 'doubt',
  target: { kind: 'document', id: '45' }, text: '', aspect: 'usage', author: '3', authorName: 'Alice A',
  created: serverTimestamp(), synced: false, note: 'Quelle ist älter', ...extra });

// a pen with n strokes of k points each, drawn as the review-kit stores them (numbers), then sent with toWire
const pen = (n, k = 5) => ({ tool: 'pen', strokes: Array.from({ length: n }, (_, i) =>
  Array.from({ length: k }, (_, j) => [((i * 37 + j * 13) % 1000) / 1000, ((i * 11 + j * 29) % 997) / 997]).flat()) });
const wirePen = (strokes) => ({ tool: 'pen', strokes });

// -------------------------------------------------------------------------------------------- access and claims
describe('access and claims', () => {
  test('signed-out visitor cannot read an access document', () => assertFails(getDoc(doc(anon(), 'access', HASH.alice))));
  test('signed-in visitor can get an access document by its hash', () =>
    assertSucceeds(getDoc(doc(as('new'), 'access', HASH.alice))));
  test('nobody can list the access collection', () => assertFails(getDocs(collection(as('alice'), 'access'))));
  test('valid claim (app.js form) is accepted', () =>
    assertSucceeds(setDoc(doc(as('new'), 'claims', 'new'), { hash: HASH.alice, review: R, reviewer: '3' })));
  test('claim naming another reviewer is refused', () =>
    assertFails(setDoc(doc(as('new'), 'claims', 'new'), { hash: HASH.alice, review: R, reviewer: '4' })));
  test('claim naming another review is refused', () =>
    assertFails(setDoc(doc(as('new'), 'claims', 'new'), { hash: HASH.alice, review: OTHER_R, reviewer: '3' })));
  test('claim for an inactive link is refused', () =>
    assertFails(setDoc(doc(as('new'), 'claims', 'new'), { hash: HASH.off, review: R, reviewer: '9' })));
  test('claim for an expired link is refused', () =>
    assertFails(setDoc(doc(as('new'), 'claims', 'new'), { hash: HASH.old, review: R, reviewer: '6' })));
  test('claim for an unknown hash is refused', () =>
    assertFails(setDoc(doc(as('new'), 'claims', 'new'), { hash: '0'.repeat(64), review: R, reviewer: '3' })));
  test('claim with an extra field is refused', () =>
    assertFails(setDoc(doc(as('new'), 'claims', 'new'), { hash: HASH.alice, review: R, reviewer: '3', admin: true })));
  test('claim under another uid is refused', () =>
    assertFails(setDoc(doc(as('new'), 'claims', 'someone'), { hash: HASH.alice, review: R, reviewer: '3' })));
  test('signed-out visitor cannot claim', () =>
    assertFails(setDoc(doc(anon(), 'claims', 'x'), { hash: HASH.alice, review: R, reviewer: '3' })));
  test('an existing claim cannot be changed', () =>
    assertFails(setDoc(doc(as('alice'), 'claims', 'alice'), { hash: HASH.bob, review: R, reviewer: '4' })));
  test('own claim is readable, a foreign one is not', async () => {
    await assertSucceeds(getDoc(doc(as('alice'), 'claims', 'alice')));
    await assertFails(getDoc(doc(as('alice'), 'claims', 'bob')));
  });
});

// -------------------------------------------------------------------------------------------- reading a review
describe('reading', () => {
  test('member reads review, slides, reviewers, items and progress', async () => {
    const db = as('alice');
    await assertSucceeds(getDoc(doc(db, 'reviews', R)));
    await assertSucceeds(getDocs(collection(db, 'reviews', R, 'slides')));
    await assertSucceeds(getDocs(collection(db, 'reviews', R, 'reviewers')));
    await assertSucceeds(getDocs(items(db)));
    await assertSucceeds(getDocs(collection(db, 'reviews', R, 'progress')));
  });
  test('finished reviewer can still read', () => assertSucceeds(getDocs(items(as('done')))));
  test('signed-out visitor reads nothing', async () => {
    await assertFails(getDoc(doc(anon(), 'reviews', R)));
    await assertFails(getDocs(items(anon())));
  });
  test('signed-in user without claim reads nothing', () => assertFails(getDocs(items(as('stranger')))));
  test('member of another review cannot read this one', async () => {
    await assertFails(getDoc(doc(as('other'), 'reviews', R)));
    await assertFails(getDocs(items(as('other'))));
    await assertFails(getDocs(collection(as('alice'), 'reviews', OTHER_R, 'slides')));
  });
  test('expired or inactive link reads nothing', async () => {
    await assertFails(getDocs(items(as('old'))));
    await assertFails(getDocs(items(as('off'))));
  });
  test('reviewers cannot write the review, slides or reviewer list', async () => {
    const db = as('alice');
    await assertFails(setDoc(doc(db, 'reviews', R), { title: 'X' }));
    await assertFails(setDoc(doc(db, 'reviews', R, 'slides', '1'), { title: 'X' }));
    await assertFails(setDoc(doc(db, 'reviews', R, 'reviewers', '3'), { name: 'X' }));
  });
  test('any other collection is closed', async () => {
    await assertFails(getDoc(doc(as('alice'), 'feedback', '1')));
    await assertFails(setDoc(doc(as('alice'), 'feedback', '1'), { a: 1 }));
  });
});

// -------------------------------------------------------------------------------------------- creating items
describe('creating items: valid app data', () => {
  test('comment without shape (weight error)', () => assertSucceeds(addDoc(items(as('alice')), comment())));
  test('comment with weight suggestion', () => assertSucceeds(addDoc(items(as('alice')), comment({ weight: 'suggestion' }))));
  test('comment without weight (older app)', async () => {
    const { weight, ...c } = comment();
    await assertSucceeds(addDoc(items(as('alice')), c));
  });
  test('check with verdict, target, aspect and note', () => assertSucceeds(addDoc(items(as('alice')), check())));
  test('check with aspect source and without note', async () => {
    const { note, ...c } = check({ verdict: 'ok', aspect: 'source' });
    await assertSucceeds(addDoc(items(as('alice')), c));
  });
  for (const tool of ['rect', 'ellipse']) {
    test(`${tool} (makeShape + toWire)`, () =>
      assertSucceeds(addDoc(items(as('alice')), mark(toWire(makeShape(tool, { x: 0.61234, y: 0.2 }, { x: 0.1, y: 0.9 }))))));
  }
  test('rect touching the edges (0 and 1, integers)', () =>
    assertSucceeds(addDoc(items(as('alice')), mark({ tool: 'rect', x: 0, y: 0, w: 1, h: 1 }))));
  test('arrow (makeShape + toWire)', () =>
    assertSucceeds(addDoc(items(as('alice')), mark(toWire(makeShape('arrow', { x: 0.9, y: 0.1 }, { x: 0.2, y: 0.75 }))))));
  test('text pin (makeShape + toWire)', () =>
    assertSucceeds(addDoc(items(as('alice')), mark(toWire(makeShape('text', { x: 0.5, y: 0.5 }))))));
  test('pen with 1 stroke (toWire)', async () => {
    const s = toWire(pen(1));
    assert.equal(s.strokes.length, 1);
    await assertSucceeds(addDoc(items(as('alice')), mark(s)));
  });
  test('pen with 20 strokes (toWire)', async () => {
    const s = toWire(pen(20));
    assert.equal(s.strokes.length, MAX_STROKES);
    await assertSucceeds(addDoc(items(as('alice')), mark(s)));
  });
  test('pen at the size limit: 4000 coordinates of 5 characters in 20 strokes (23,999 characters)', async () => {
    const s = toWire({ tool: 'pen', strokes: Array.from({ length: 20 }, () => Array(MAX_COORDS / 20).fill(0.123)) });
    assert.equal(s.strokes.join(';').length, 23999);
    await assertSucceeds(addDoc(items(as('alice')), mark(s)));
  });
  test('pen from review_sync.shape_to_wire', async () => {
    const s = pyWire();
    assert.deepEqual(s.strokes, ['0.1,0.2,0.123,0.5,1,0', '0,1,0.5,0.25']);
    await assertSucceeds(addDoc(items(as('alice')), mark(s)));
  });
  test('freehand pen drawn with makeShape (4 decimals) then toWire', async () => {
    const path = Array.from({ length: 300 }, (_, i) => ({ x: 0.1 + 0.8 * i / 299, y: 0.5 + 0.3 * Math.sin(i / 17) + 0.00004 }));
    await assertSucceeds(addDoc(items(as('alice')), mark(toWire(makeShape('pen', path[0], path[299], path)))));
  });
  test('pen of the preview fixture (tests/review_app/fake-firebase)', () =>
    assertSucceeds(addDoc(items(as('alice')), mark(wirePen(['0.08,0.86,0.2,0.87,0.32,0.86,0.44,0.87', '0.08,0.9,0.44,0.9'])))));
  test('kind comment may carry a shape too', () =>
    assertSucceeds(addDoc(items(as('alice')), comment({ shape: { tool: 'text', x: 0.2, y: 0.3 } }))));
});

describe('creating items: invalid data is refused', () => {
  const refuse = (name, data, uid = 'alice') => test(name, () => assertFails(addDoc(items(as(uid)), data)));
  const okStroke = '0.1,0.2,0.3,0.4';
  refuse('21 strokes', mark(wirePen(Array(21).fill(okStroke))));
  const full = Array(200).fill('0.123').join(',');                     // 20 × this = 23,999 characters with separators
  refuse('24,001 characters (one coordinate pair over the limit)', mark(wirePen([...Array(19).fill(full), `${full},0`])));
  refuse('far more than 24,000 characters', mark(wirePen(Array(20).fill(Array(801).fill('0.123').join(',')))));
  refuse('stroke with letters', mark(wirePen(['0.1,0.2,abc,0.4'])));
  refuse('stroke "NaN"', mark(wirePen(['NaN,0.2'])));
  refuse('stroke with Infinity', mark(wirePen(['Infinity,0.2'])));
  refuse('stroke value above 1', mark(wirePen(['0.1,1.5'])));
  refuse('stroke value 1.001', mark(wirePen(['0.1,1.001'])));
  refuse('negative stroke value', mark(wirePen(['0.1,-0.2'])));
  refuse('stroke value "-0"', mark(wirePen(['0,-0,1,1'])));
  refuse('more than 3 decimals', mark(wirePen(['0.1234,0.2'])));
  refuse('exponent notation', mark(wirePen(['1e-3,0.2'])));
  refuse('trailing comma', mark(wirePen(['0.1,0.2,'])));
  refuse('spaces in a stroke', mark(wirePen(['0.1, 0.2'])));
  refuse('empty stroke', mark(wirePen(['0.1,0.2', ''])));
  refuse('no strokes', mark(wirePen([])));
  refuse('strokes as numbers (old flat form)', mark(wirePen([0.1, 0.2, 0.3, 0.4])));
  refuse('stroke with an odd number of values', mark(wirePen(['0.1,0.2,0.3'])));
  refuse('stroke with a single value', mark(wirePen(['0.5'])));
  refuse('strokes mixing text and a number', mark(wirePen([okStroke, 0.5])));
  refuse('stroke as a map inside the list', mark(wirePen([okStroke, { x: 0.1 }])));
  refuse('stroke as a boolean', mark(wirePen([true])));
  refuse('strokes as a map', mark({ tool: 'pen', strokes: { a: okStroke } }));
  refuse('strokes as one string', mark({ tool: 'pen', strokes: okStroke }));
  refuse('old pen with pts', mark({ tool: 'pen', pts: [0.1, 0.2, 0.3, 0.4] }));
  refuse('pen with an extra key', mark({ tool: 'pen', strokes: [okStroke], color: 'red' }));
  refuse('a ";" hiding a 21st stroke inside one string', mark(wirePen([...Array(19).fill(okStroke), `${okStroke};${okStroke}`])));
  test('nested arrays never reach the server (SDK refuses them)', async () => {
    await assert.rejects(async () => addDoc(items(as('alice')), mark(wirePen([[0.1, 0.2]]))));
  });
  refuse('rect with NaN', mark({ tool: 'rect', x: NaN, y: 0.1, w: 0.2, h: 0.2 }));
  refuse('rect coordinate above 1', mark({ tool: 'rect', x: 0.1, y: 0.1, w: 1.2, h: 0.2 }));
  refuse('rect with a negative coordinate', mark({ tool: 'rect', x: -0.1, y: 0.1, w: 0.2, h: 0.2 }));
  refuse('rect coordinate as string', mark({ tool: 'rect', x: '0.1', y: 0.1, w: 0.2, h: 0.2 }));
  refuse('rect missing h', mark({ tool: 'rect', x: 0.1, y: 0.1, w: 0.2 }));
  refuse('rect with an extra key', mark({ tool: 'rect', x: 0.1, y: 0.1, w: 0.2, h: 0.2, label: 'x' }));
  refuse('ellipse with arrow keys', mark({ tool: 'ellipse', x1: 0.1, y1: 0.1, x2: 0.2, y2: 0.2 }));
  refuse('arrow missing y2', mark({ tool: 'arrow', x1: 0.1, y1: 0.1, x2: 0.2 }));
  refuse('text pin with w', mark({ tool: 'text', x: 0.1, y: 0.1, w: 0.2 }));
  refuse('unknown tool', mark({ tool: 'polygon', x: 0.1, y: 0.1 }));
  refuse('shape without tool', mark({ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }));
  refuse('shape as string', mark('rect'));
  refuse('kind shape without shape', comment({ kind: 'shape' }));
  refuse('wrong weight', comment({ weight: 'critical' }));
  refuse('weight not a string', comment({ weight: 1 }));
  refuse('extra unknown field', comment({ status: 'incorporated' }));
  refuse('item in someone else\'s name', comment({ author: '4' }));
  refuse('item already marked synced', comment({ synced: true }));
  refuse('client-chosen created time', comment({ created: Timestamp.fromMillis(Date.now() - 3600e3) }));
  refuse('missing authorName', (() => { const { authorName, ...c } = comment(); return c; })());
  refuse('text over 4000 characters', comment({ text: 'x'.repeat(4001) }));
  refuse('unknown kind', comment({ kind: 'reply' }));
  refuse('slide as string', comment({ slide: '1' }));
  refuse('check without target', (() => { const { target, ...c } = check(); return c; })());
  refuse('check with an invalid verdict', check({ verdict: 'maybe' }));
  refuse('check with an invalid aspect', check({ aspect: 'layout' }));
  refuse('note over 2000 characters', check({ note: 'n'.repeat(2001) }));
  // security review Dec 2026: the shown name is the link's name; the target is a small map review_sync can read
  refuse('authorName of someone else (spoofing)', comment({ authorName: 'Bob B' }));
  refuse('check with target as a string', check({ target: 'x' }));
  refuse('check with target as a list', check({ target: ['document', '45'] }));
  refuse('check with target id as a number', check({ target: { kind: 'document', id: 45 } }));
  refuse('check with target kind as a map', check({ target: { kind: { a: 1 }, id: '45' } }));
  refuse('check with target without id', check({ target: { kind: 'document' } }));
  refuse('check with an extra key in target', check({ target: { kind: 'document', id: '45', x: 1 } }));
  refuse('check with target kind over 20 characters', check({ target: { kind: 'k'.repeat(21), id: '45' } }));
  refuse('check with target id over 40 characters', check({ target: { kind: 'document', id: '1'.repeat(41) } }));
  refuse('comment carrying a malformed target', comment({ target: 'x' }));
  test('signed-out visitor cannot create', () => assertFails(addDoc(items(anon()), comment())));
  test('signed-in user without claim cannot create', () => assertFails(addDoc(items(as('stranger')), comment())));
  test('finished reviewer cannot create', () => assertFails(addDoc(items(as('done')), comment({ author: '5', authorName: 'Done D' }))));
  test('expired link cannot create', () => assertFails(addDoc(items(as('old')), comment({ author: '6', authorName: 'Old O' }))));
  test('inactive link cannot create', () => assertFails(addDoc(items(as('off')), comment({ author: '9', authorName: 'Off O' }))));
  test('member of another review cannot create here', () =>
    assertFails(addDoc(items(as('other')), comment({ author: '10', authorName: 'Other O' }))));
  test('nor in another review with own author id', () =>
    assertFails(addDoc(items(as('alice'), OTHER_R), comment())));
});

describe('creating items: targets and names the app writes (verdictButtons, send)', () => {
  for (const target of [{ kind: 'document', id: '45' }, { kind: 'number', id: '3' }, { kind: 'observation', id: '4871' },
    { kind: 'forecast', id: '12' }, { kind: 'document', id: '1'.repeat(40) }]) {
    test(`check on ${target.kind} ${target.id.slice(0, 8)}`, () => assertSucceeds(addDoc(items(as('alice')), check({ target }))));
  }
  test('bob writes in his own (link) name', () =>
    assertSucceeds(addDoc(items(as('bob')), comment({ author: '4', authorName: 'Bob B' }))));
});

// -------------------------------------------------------------------------------------------- updating and deleting items
describe('updating items', () => {
  const mine = (db) => doc(db, 'reviews', R, 'items', 'mine');
  const mineShape = (db) => doc(db, 'reviews', R, 'items', 'mineShape');
  test('author changes the text of an unsynced item', () => assertSucceeds(updateDoc(mine(as('alice')), { text: 'neu' })));
  test('author adds a note', () => assertSucceeds(updateDoc(mine(as('alice')), { note: 'mehr dazu' })));
  test('author changes the shape to a valid pen', () =>
    assertSucceeds(updateDoc(mineShape(as('alice')), { shape: toWire(pen(3)) })));
  test('author removes the shape', () => assertSucceeds(updateDoc(mineShape(as('alice')), { shape: deleteField() })));
  test('shape changed to an invalid pen is refused', () =>
    assertFails(updateDoc(mineShape(as('alice')), { shape: wirePen(['0.1,abc']) })));
  test('shape changed to 21 strokes is refused', () =>
    assertFails(updateDoc(mineShape(as('alice')), { shape: wirePen(Array(21).fill('0.1,0.2')) })));
  test('text over 4000 characters is refused', () =>
    assertFails(updateDoc(mine(as('alice')), { text: 'x'.repeat(4001) })));
  test('text removed is refused', () => assertFails(updateDoc(mine(as('alice')), { text: deleteField() })));
  test('invalid verdict is refused', () => assertFails(updateDoc(mine(as('alice')), { verdict: 'maybe' })));
  for (const [k, v] of [['weight', 'suggestion'], ['author', '4'], ['kind', 'check'], ['slide', 2], ['synced', true],
    ['status', 'incorporated'], ['created', Timestamp.now()]]) {
    test(`changing ${k} is refused`, () => assertFails(updateDoc(mine(as('alice')), { [k]: v })));
  }
  test('another reviewer cannot change my item', () => assertFails(updateDoc(mine(as('bob')), { text: 'fremd' })));
  test('a synced item cannot be changed', () =>
    assertFails(updateDoc(doc(as('alice'), 'reviews', R, 'items', 'synced'), { text: 'neu' })));
  test('a finished reviewer cannot change their item', () =>
    assertFails(updateDoc(doc(as('done'), 'reviews', R, 'items', 'done'), { text: 'neu' })));
  test('signed-out visitor cannot change an item', () => assertFails(updateDoc(mine(anon()), { text: 'neu' })));
});

describe('deleting items', () => {
  test('author deletes an unsynced item', () => assertSucceeds(deleteDoc(doc(as('alice'), 'reviews', R, 'items', 'mine'))));
  test('another reviewer cannot delete it', () => assertFails(deleteDoc(doc(as('bob'), 'reviews', R, 'items', 'mine'))));
  test('a synced item cannot be deleted', () =>
    assertFails(deleteDoc(doc(as('alice'), 'reviews', R, 'items', 'synced'))));
  test('a finished reviewer cannot delete', () =>
    assertFails(deleteDoc(doc(as('done'), 'reviews', R, 'items', 'done'))));
});

// -------------------------------------------------------------------------------------------- progress ("Folie durchgesehen")
describe('progress', () => {
  const prog = (db, p) => doc(db, 'reviews', R, 'progress', p);
  test('own progress (app.js form) is written', () =>
    assertSucceeds(setDoc(prog(as('alice'), '3'), { slides: [1, 2, 5], updated: serverTimestamp() })));
  test('own progress is updated', () =>
    assertSucceeds(setDoc(prog(as('bob'), '4'), { slides: [1, 2], updated: serverTimestamp() })));
  test('someone else\'s progress is refused', () =>
    assertFails(setDoc(prog(as('alice'), '4'), { slides: [1], updated: serverTimestamp() })));
  test('extra field is refused', () =>
    assertFails(setDoc(prog(as('alice'), '3'), { slides: [1], updated: serverTimestamp(), all: true })));
  test('more than 500 slides is refused', () =>
    assertFails(setDoc(prog(as('alice'), '3'), { slides: Array.from({ length: 501 }, (_, i) => i), updated: serverTimestamp() })));
  test('client time is refused', () =>
    assertFails(setDoc(prog(as('alice'), '3'), { slides: [1], updated: Timestamp.now() })));
  test('finished reviewer cannot write progress', () =>
    assertFails(setDoc(prog(as('done'), '5'), { slides: [1], updated: serverTimestamp() })));
  test('progress cannot be deleted', () => assertFails(deleteDoc(prog(as('bob'), '4'))));
  test('empty progress (all marks taken back) is written', () =>
    assertSucceeds(setDoc(prog(as('alice'), '3'), { slides: [], updated: serverTimestamp() })));
  test('500 slides is written', () =>
    assertSucceeds(setDoc(prog(as('alice'), '3'), { slides: Array.from({ length: 500 }, (_, i) => i + 1), updated: serverTimestamp() })));
  test('a long text entry is refused', () =>
    assertFails(setDoc(prog(as('alice'), '3'), { slides: [1, 'x'.repeat(5000)], updated: serverTimestamp() })));
  test('a map entry is refused', () =>
    assertFails(setDoc(prog(as('alice'), '3'), { slides: [1, { a: 'b' }], updated: serverTimestamp() })));
  test('a number with 5 digits is refused', () =>
    assertFails(setDoc(prog(as('alice'), '3'), { slides: [1, 12345], updated: serverTimestamp() })));
  test('a "," hiding more entries in one string is refused', () =>
    assertFails(setDoc(prog(as('alice'), '3'), { slides: ['1,2,3'], updated: serverTimestamp() })));
  test('negative or fractional positions are refused', async () => {
    await assertFails(setDoc(prog(as('alice'), '3'), { slides: [-1], updated: serverTimestamp() }));
    await assertFails(setDoc(prog(as('alice'), '3'), { slides: [1.5], updated: serverTimestamp() }));
  });
});

// -------------------------------------------------------------------------------------------- shared projects (fundus/team.py)
// Only the rules changed in the security review of Dec 2026; the full flow runs in tests/test_team_emulator.py.
describe('shared projects: invitations, locks, events', () => {
  const T = 'team1';
  const pwUser = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.invalid`,
    firebase: { sign_in_provider: 'password' } }).firestore();
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'cloud_teams', T), { owner_uid: 'owner', members: ['owner', 'm1'], epoch: 2, keys: {},
        meta_enc: 'x', members_sig: 'y', created: Timestamp.now() });
      const inv = (to, state) => setDoc(doc(db, 'cloud_team_invites', `${T}_${to}`), { team: T, from_uid: 'owner',
        from_email: 'owner@example.invalid', to_uid: to, to_email: `${to}@example.invalid`, epoch: 2, sealed: {}, sig: 's',
        created: Timestamp.now(), state });
      await inv('invited', 'open');
      await inv('gone', 'accepted');          // accepted once, removed later
      await inv('nope', 'declined');
      await setDoc(doc(db, 'cloud_teams', T, 'items', 'g1'), { kind: 'slide', lock: null, deleted: false, meta_enc: 'x',
        created_by: 'owner', head: { version: 1, path: 'p', size: 1, epoch: 2, author_uid: 'owner', at: Timestamp.now(), sig: 's' } });
    });
  });
  test('member reads the team', () => assertSucceeds(getDoc(doc(pwUser('m1'), 'cloud_teams', T))));
  test('invitee with an open invitation reads the team', () => assertSucceeds(getDoc(doc(pwUser('invited'), 'cloud_teams', T))));
  test('removed member with an accepted invitation cannot read the team', () =>
    assertFails(getDoc(doc(pwUser('gone'), 'cloud_teams', T))));
  test('declined invitee cannot read the team', () => assertFails(getDoc(doc(pwUser('nope'), 'cloud_teams', T))));
  const lock = (uid, email) => ({ uid, email, since: Timestamp.now(), expires: Timestamp.fromMillis(Date.now() + 30 * 60e3) });
  const item = (db) => doc(db, 'cloud_teams', T, 'items', 'g1');
  test('lock in the own uid and sign-in email (team.py checkout)', () =>
    assertSucceeds(updateDoc(item(pwUser('m1')), { lock: lock('m1', 'm1@example.invalid') })));
  test('lock with someone else\'s email is refused', () =>
    assertFails(updateDoc(item(pwUser('m1')), { lock: lock('m1', 'owner@example.invalid') })));
  test('lock without email is refused', async () => {
    const { email, ...l } = lock('m1', 'm1@example.invalid');
    await assertFails(updateDoc(item(pwUser('m1')), { lock: l }));
  });
  const ev = (extra = {}) => ({ kind: 'lock', gid: 'g1', uid: 'm1', at: Timestamp.now(), ...extra });
  const evDoc = (db) => doc(db, 'cloud_teams', T, 'events', `e${Math.random().toString(36).slice(2)}`);
  test('event with a gid (team.py _event)', () => assertSucceeds(setDoc(evDoc(pwUser('m1')), ev())));
  test('event with gid null (member events)', () => assertSucceeds(setDoc(evDoc(pwUser('m1')), ev({ kind: 'member', gid: null }))));
  test('event with a uuid-long gid', () => assertSucceeds(setDoc(evDoc(pwUser('m1')), ev({ gid: '0'.repeat(36) }))));
  test('event with a gid over 100 characters is refused', () =>
    assertFails(setDoc(evDoc(pwUser('m1')), ev({ gid: 'g'.repeat(101) }))));
  test('event with a gid as a map is refused', () => assertFails(setDoc(evDoc(pwUser('m1')), ev({ gid: { a: 1 } }))));
});

// -------------------------------------------------------------------------------------------- Fundus Cloud account record
// Finding M3 (0.3.7.2): the PQ seeds are stored only as wrapped_pq_pw (format 2); the format-1 field wrapped_pq can no
// longer be written, and a record that still has it accepts only the write that removes it (rotation in cloud.connect).
describe('cloud_users: post-quantum key wrapping', () => {
  const U = 'alice';
  const pwUser = (uid) => env.authenticatedContext(uid, { email: `${uid}@example.invalid`,
    firebase: { sign_in_provider: 'password' } }).firestore();
  const base = () => ({ email: `${U}@example.invalid`, box_pk: 'b'.repeat(44), sign_pk: 's'.repeat(44),
    fingerprint: 'ein zwei drei vier fünf sechs', wrapped_pw: 'w'.repeat(160), wrapped_recovery: 'r'.repeat(160),
    kdf: { alg: 'argon2id', v: 1, t: 3, m: 131072, p: 1 }, created: Timestamp.now(), app: 'fundus',
    kem_pk: 'k'.repeat(1580), dsa_pk: 'd'.repeat(2604), pq_binding: 'p'.repeat(4000),
    fingerprint_pq: 'eins zwei drei vier fünf sechs' });
  const rec = (db) => doc(db, 'cloud_users', U);
  const legacy = async () => env.withSecurityRulesDisabled(async (ctx) =>
    setDoc(doc(ctx.firestore(), 'cloud_users', U), { ...base(), wrapped_pq: 'l'.repeat(300) }));
  test('new account with wrapped_pq_pw', () =>
    assertSucceeds(setDoc(rec(pwUser(U)), { ...base(), wrapped_pq_pw: 'v2:' + 'x'.repeat(700) })));
  test('new account with the legacy wrapped_pq is refused', () =>
    assertFails(setDoc(rec(pwUser(U)), { ...base(), wrapped_pq: 'l'.repeat(300) })));
  test('wrapped_pq_pw over 1500 characters is refused', () =>
    assertFails(setDoc(rec(pwUser(U)), { ...base(), wrapped_pq_pw: 'v2:' + 'x'.repeat(1500) })));
  test('wrapped_pq_pw must be a string', () =>
    assertFails(setDoc(rec(pwUser(U)), { ...base(), wrapped_pq_pw: { v: 2 } })));
  test('rotation: new keys + wrapped_pq_pw, legacy field deleted', async () => {
    await legacy();
    await assertSucceeds(updateDoc(rec(pwUser(U)), { kem_pk: 'K'.repeat(1580), dsa_pk: 'D'.repeat(2604),
      pq_binding: 'P'.repeat(4000), fingerprint_pq: 'neu zwei drei vier fünf sechs', wrapped_pq_pw: 'v2:' + 'y'.repeat(700),
      wrapped_pq: deleteField() }));
    let d;
    await env.withSecurityRulesDisabled(async (ctx) => { d = (await getDoc(doc(ctx.firestore(), 'cloud_users', U))).data(); });
    assert.equal('wrapped_pq' in d, false);
    assert.equal(d.wrapped_pq_pw.startsWith('v2:'), true);
  });
  test('a legacy record refuses writes that keep wrapped_pq', async () => {
    await legacy();
    await assertFails(updateDoc(rec(pwUser(U)), { wrapped_pq_pw: 'v2:' + 'y'.repeat(700) }));
    await assertFails(updateDoc(rec(pwUser(U)), { wrapped_pq: 'm'.repeat(300) }));
  });
  test('someone else cannot write the record', () =>
    assertFails(setDoc(doc(pwUser('mallory'), 'cloud_users', U), { ...base(), wrapped_pq_pw: 'v2:x' })));
});
