/**
 * Tests für das review-kit (WP-1, kein DOM nötig – reine Funktionen).
 * Läuft mit: node tests/js/review_kit_test.mjs
 */
import { anchor, isShape, bigEnough, clampShape, penStrokes, penCoords, makeShape, TOOLS, MAX_STROKES, MAX_COORDS } from '../../portal/js/review-kit/shapes.js';
import { autoMode, slideDock, slideSide, clampDock, clampSide } from '../../portal/js/review-kit/panel.js';
import { shortText, shouldDraw } from '../../portal/js/review-kit/draw.js';
import { keyAction } from '../../portal/js/review-kit/keys.js';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`  ok ${name}`); }
  else { failed++; console.error(`  FAIL ${name}${extra !== undefined ? ` – ${extra}` : ''}`); }
}
function eq(a, b, name) { check(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} !== ${JSON.stringify(b)}`); }
const num = (v) => typeof v === 'number' && Number.isFinite(v);

console.log('shapes.js');
check('TOOLS erkennt text und pen', TOOLS.includes('text') && TOOLS.includes('pen'));

console.log('isShape');
check('text', isShape({ tool: 'text', x: 0.5, y: 0.5 }));
check('pen mit strokes', isShape({ tool: 'pen', strokes: [[0.1, 0.1, 0.2, 0.2]] }));
check('pen mit pts (alt)', isShape({ tool: 'pen', pts: [0.1, 0.1, 0.2, 0.2] }));
check('rect', isShape({ tool: 'rect', x: 0, y: 0, w: 0.1, h: 0.1 }));
check('arrow', isShape({ tool: 'arrow', x1: 0.1, y1: 0.1, x2: 0.2, y2: 0.3 }));
check('unbekannt', !isShape({ tool: 'bogus' }));
check('null', !isShape(null));
check('text ohne Koordinaten', !isShape({ tool: 'text' }));
check('pen ohne Punkte', !isShape({ tool: 'pen', strokes: [] }));
check('pen zu kurz', !isShape({ tool: 'pen', strokes: [[0.1, 0.2]] }));

console.log('anchor');
eq(anchor({ tool: 'rect', x: 0.1, y: 0.2, w: 0.3, h: 0.4 }), { x: 0.1, y: 0.2 }, 'anchor: rect');
eq(anchor({ tool: 'ellipse', x: 0.1, y: 0.2, w: 0.3, h: 0.4 }), { x: 0.1, y: 0.2 }, 'anchor: ellipse');
eq(anchor({ tool: 'arrow', x1: 0.1, y1: 0.2, x2: 0.3, y2: 0.4 }), { x: 0.1, y: 0.2 }, 'anchor: arrow');
eq(anchor({ tool: 'pen', strokes: [[0.3, 0.4, 0.5, 0.6], [0.7, 0.8, 0.9, 0.1]] }), { x: 0.3, y: 0.4 }, 'anchor: pen strokes');
eq(anchor({ tool: 'pen', pts: [0.1, 0.2, 0.3, 0.4] }), { x: 0.1, y: 0.2 }, 'anchor: pen pts (alt)');
eq(anchor({ tool: 'text', x: 0.55, y: 0.65 }), { x: 0.55, y: 0.65 }, 'anchor: text');
eq(anchor({ tool: 'pen', strokes: [] }), { x: 0, y: 0 }, 'anchor: leere Striche → 0,0');

console.log('bigEnough');
check('pin zählt', bigEnough({ tool: 'text', x: 0.5, y: 0.5 }));
check('Stift mit ≥ 2 Punkten', bigEnough({ tool: 'pen', strokes: [[0.1, 0.1, 0.2, 0.2]] }));
check('Stift mit 1 Punkt nicht', !bigEnough({ tool: 'pen', strokes: [[0.1, 0.1]] }));
check('Pfeil', bigEnough({ tool: 'arrow', x1: 0, y1: 0, x2: 0.05, y2: 0 }));
check('Rahmen', bigEnough({ tool: 'rect', x: 0, y: 0, w: 0.02, h: 0.02 }));
check('Rahmen zu klein', !bigEnough({ tool: 'rect', x: 0, y: 0, w: 0.001, h: 0.001 }));

console.log('clampShape');
const manyStrokes = { tool: 'pen', strokes: Array.from({ length: 25 }, () => [0.1, 0.2, 0.3, 0.4]) };
check('höchstens 20 Striche', clampShape(manyStrokes).strokes.length <= MAX_STROKES, `len=${clampShape(manyStrokes).strokes.length}`);
const manyCoords = { tool: 'pen', strokes: [new Array(MAX_COORDS + 200).fill(0.5)] };
check('höchstens 4000 Koordinaten', clampShape(manyCoords).strokes.reduce((n, st) => n + st.length, 0) <= MAX_COORDS);
const rounded = clampShape({ tool: 'pen', strokes: [[0.1234567, 0.9876543, 0.5, 0.5]] });
check('3 Nachkommastellen', rounded.strokes[0].every((v) => Number.isInteger(v * 1000)) && num(rounded.strokes[0][0]), rounded.strokes[0].join(','));
const legacy = clampShape({ tool: 'pen', pts: [0.1, 0.2, 0.3, 0.4] });
check('alt pts → strokes', Array.isArray(legacy.strokes) && legacy.strokes.length === 1 && legacy.strokes[0][0] === 0.1);
const manyLegacy = clampShape({ tool: 'pen', pts: new Array(2 * MAX_COORDS + 10).fill(0.25) });
check('alt pts → Koordinatenlimit', manyLegacy.strokes.reduce((n, st) => n + st.length, 0) <= MAX_COORDS);
const textR = clampShape({ tool: 'text', x: 0.123456, y: 0.1 });
check('Text auf 3 Stellen', textR.x === 0.123 && textR.y === 0.1, JSON.stringify(textR));
const arrowR = clampShape({ tool: 'arrow', x1: 0.1234567, y1: 0.1, x2: 0.2, y2: 0.3 });
check('Pfeil auf 3 Stellen', arrowR.x1 === 0.123, JSON.stringify(arrowR));
check('Text unbekannt bleibt', clampShape({ tool: 'bogus', x: 9 }).tool === 'bogus');

console.log('penStrokes / penCoords');
check('neue strokes', penStrokes({ strokes: [[0.1, 0.2], [0.3, 0.4]] }).length === 2);
check('alten pts', penStrokes({ pts: [0.1, 0.2, 0.3, 0.4] }).length === 1 && penStrokes({ pts: [0.1, 0.2, 0.3, 0.4] })[0][0] === 0.1);
check('Koordinatensumme', penCoords({ strokes: [[0.1, 0.2, 0.3, 0.4], [0.5, 0.6]] }) === 6);
check('Koordinatenalt pts', penCoords({ pts: [0.1, 0.2, 0.3, 0.4] }) === 4);

console.log('makeShape');
check('pen → strokes', makeShape('pen', { x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }, [{ x: 0.1, y: 0.1 }, { x: 0.15, y: 0.15 }, { x: 0.2, y: 0.2 }]).strokes.length >= 1);
check('text', JSON.stringify(makeShape('text', { x: 0.12, y: 0.34 }, { x: 0.5, y: 0.5 }, [])) === JSON.stringify({ tool: 'text', x: 0.12, y: 0.34 }));
check('rect', JSON.stringify(makeShape('rect', { x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }, [])) === JSON.stringify({ tool: 'rect', x: 0.1, y: 0.2, w: 0.2, h: 0.2 }));

console.log('layout (Automatik)');
check('1440×900 → dock', autoMode(1440, 900) === 'dock', autoMode(1440, 900));
check('1920×1080 → side', autoMode(1920, 1080) === 'side', autoMode(1920, 1080));
check('1000×1300 → dock', autoMode(1000, 1300) === 'dock', autoMode(1000, 1300));
check('slideDock fällt nicht unter 0', slideDock(1000, 50) >= 0);
check('slideSide fällt nicht unter 0', slideSide(1000, 50) >= 0);
check('Gleichstand → unten', autoMode(1440, 900, { strip: 0, bar: 0, verdictH: 0, dockH: 315, sideW: 400, fieldMin: 315 }) === 'dock');
check('Seite bei grosser Höhe', autoMode(1920, 1080, { strip: 0, bar: 44, verdictH: 40, dockH: 300, sideW: 460, fieldMin: 130 }) === 'side');
check('dock-Grenze 220..60 %', clampDock(100, 900) === 220 && clampDock(9999, 900) === Math.round(900 * 0.6));
check('side-Grenze 400..50 %', clampSide(100, 1440) === 400 && clampSide(9999, 1440) === Math.round(1440 * 0.5));

console.log('draw (Pencil-Regel)');
check('pen zeichnet immer', shouldDraw('pen', null) && shouldDraw('pen', 'rect') && shouldDraw('pen', 'pointer'));
check('touch nur mit Werkzeug', !shouldDraw('touch', null) && !shouldDraw('touch', 'pointer') && shouldDraw('touch', 'rect') && shouldDraw('touch', 'pen'));
check('Maus nur mit Werkzeug', shouldDraw('mouse', 'rect') && !shouldDraw('mouse', null) && !shouldDraw('mouse', 'pointer'));
check('shortText: ≤ 60 Zeichen', shortText('x'.repeat(200)).length <= 60 && shortText('x'.repeat(200)).endsWith('…'));
check('shortText: kurz unverändert', shortText('  Hallo  Welt  ') === 'Hallo Welt');

console.log('draw (Pencil-/Touch-Entscheidung, 112c7d1)');
for (const t of [null, undefined, '', 'pointer', 'rect', 'ellipse', 'arrow', 'pen', 'text']) {
  check(`pen zeichnet mit Werkzeug ${String(t)}`, shouldDraw('pen', t) === true);
}
for (const t of ['rect', 'ellipse', 'arrow', 'pen', 'text']) {
  check(`touch mit Werkzeug ${t} zeichnet`, shouldDraw('touch', t) === true);
  check(`Maus mit Werkzeug ${t} zeichnet`, shouldDraw('mouse', t) === true);
}
for (const t of [null, undefined, '', 'pointer']) {
  check(`touch ohne Werkzeug (${String(t)}) zeichnet nicht – Finger blättert`, shouldDraw('touch', t) === false);
  check(`Maus ohne Werkzeug (${String(t)}) zeichnet nicht`, shouldDraw('mouse', t) === false);
}
check('unbekannter pointerType folgt dem Werkzeug', shouldDraw('', 'rect') === true && shouldDraw(undefined, null) === false);
check('Rückgabe ist immer boolesch', typeof shouldDraw('touch', 'rect') === 'boolean' && typeof shouldDraw('mouse', null) === 'boolean');

console.log('keyAction (Tastenmodell)');
const fn = () => {};
const MAP = { j: fn, k: fn, ArrowRight: fn, ArrowLeft: fn, n: fn, 1: fn, 2: fn, 3: fn, 'meta+z': fn, o: fn, 'shift+j': fn };
const ev = (key, o = {}) => ({ key, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, target: null, ...o });
const field = (tag) => ({ closest: (sel) => (sel.split(',').map((x) => x.trim()).includes(tag) ? { tag } : null) });
const plain = { closest: () => null };
eq(keyAction(ev('j'), { map: MAP }), 'j', 'J → j');
eq(keyAction(ev('J', { shiftKey: true }), { map: MAP }), 'shift+j', '⇧J → shift+j (nicht j)');
eq(keyAction(ev('J', { shiftKey: true }), { map: { j: fn } }), null, '⇧J ohne Eintrag → nichts');
eq(keyAction(ev('ArrowRight'), { map: MAP }), 'ArrowRight', '→');
eq(keyAction(ev('ArrowLeft', { target: plain }), { map: MAP }), 'ArrowLeft', '← auf normalem Element');
eq(keyAction(ev('1'), { map: MAP }), '1', '1 → Passt');
eq(keyAction(ev('3'), { map: MAP }), '3', '3 → Streichen');
eq(keyAction(ev('z', { metaKey: true }), { map: MAP }), 'meta+z', '⌘Z → meta+z');
eq(keyAction(ev('Z', { metaKey: true }), { map: MAP }), 'meta+z', '⌘Z mit Grossbuchstabe');
eq(keyAction(ev('z'), { map: MAP }), null, 'Z ohne ⌘ → nichts');
eq(keyAction(ev('z', { ctrlKey: true }), { map: MAP }), null, 'Strg+Z läuft nicht über die Tabelle (eigener Handler)');
eq(keyAction(ev('j', { altKey: true }), { map: MAP }), null, '⌥J ignoriert');
eq(keyAction(ev('Escape'), { map: MAP }), null, 'Esc hat keinen Eintrag – verlässt den Modus nie');
eq(keyAction(ev('e', { metaKey: true }), { map: MAP }), null, 'kein ⌘E');
eq(keyAction(ev('['), { map: MAP }), null, 'kein [');
for (const tag of ['input', 'textarea', 'select', '[contenteditable]']) {
  eq(keyAction(ev('j', { target: field(tag) }), { map: MAP }), null, `im ${tag} keine Taste`);
  eq(keyAction(ev('z', { metaKey: true, target: field(tag) }), { map: MAP }), null, `⌘Z im ${tag} bleibt beim Feld`);
}
eq(keyAction(ev('j'), { map: MAP, except: () => true }), null, 'except blockiert');
eq(keyAction(ev('j'), { map: MAP, except: (e) => e.key === 'k' }), 'j', 'except lässt anderes durch');
const ovExcept = (e) => !(e.key.toLowerCase() === 'o' || (e.metaKey && e.key.toLowerCase() === 'z'));
eq([keyAction(ev('j'), { map: MAP, except: ovExcept }), keyAction(ev('o'), { map: MAP, except: ovExcept }),
  keyAction(ev('z', { metaKey: true }), { map: MAP, except: ovExcept })], [null, 'o', 'meta+z'], 'Übersicht: nur O und ⌘Z');
eq(keyAction(ev('constructor'), { map: MAP }), null, 'geerbte Objektschlüssel zählen nicht');
eq(keyAction(ev('x'), { map: { x: 'kein fn' } }), null, 'Eintrag ohne Funktion zählt nicht');
eq(keyAction(ev('j')), null, 'ohne Tabelle → nichts');

console.log(`\n${passed} ok, ${failed} fehlgeschlagen`);
process.exitCode = failed ? 1 : 0;
