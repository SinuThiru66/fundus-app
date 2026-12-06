/**
 * Tests für die „Was ist neu“-Tour (WP-6, kein DOM nötig – reine Funktionen aus portal/js/lib/tour.js).
 * Läuft mit: node tests/js/tour_test.mjs
 */
import { readFileSync } from 'node:fs';
import { shouldShow, pick, lang, placement, overlaps, STR } from '../../portal/js/lib/tour.js';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`  ok ${name}`); }
  else { failed++; console.error(`  FAIL ${name}${extra !== undefined ? ` – ${extra}` : ''}`); }
}
function eq(a, b, name) { check(name, JSON.stringify(a) === JSON.stringify(b), `${JSON.stringify(a)} !== ${JSON.stringify(b)}`); }

console.log('shouldShow');
check('neue Version mit Inhalt → zeigen', shouldShow('0.3.6', '0.3.5', true));
check('nie gesehen (null) → zeigen', shouldShow('0.3.6', null, true));
check('schon gesehen → nicht', !shouldShow('0.3.6', '0.3.6', true));
check('ohne Inhalt → nicht', !shouldShow('0.3.6', '0.3.5', false));
check('Version unbekannt → nicht', !shouldShow(null, '0.3.5', true) && !shouldShow('', null, true) && !shouldShow(undefined, null, true));

console.log('pick / lang');
eq(pick({ de: 'Weiter', en: 'Next' }, 'en'), 'Next', 'pick en');
eq(pick({ de: 'Weiter', en: 'Next' }, 'de'), 'Weiter', 'pick de');
eq(pick({ de: 'Weiter' }, 'en'), 'Weiter', 'fehlt en → de');
eq(pick({ en: 'Next' }, 'de'), 'Next', 'fehlt de → en');
eq(pick('nur Text', 'en'), 'nur Text', 'String bleibt');
eq(pick(null, 'de'), '', 'null → leer');
eq(lang({ language: 'en-GB' }), 'en', 'en-GB → en');
eq(lang({ language: 'de-CH' }), 'de', 'de-CH → de');
eq(lang({ language: 'fr-CH' }), 'de', 'fr → de (Standard)');
eq(lang({}), 'de', 'ohne Sprache → de');
eq(STR.en.count(2, 6), '2 of 6', 'Zähler en');
eq(STR.de.count(2, 6), '2 von 6', 'Zähler de');

console.log('placement');
const view = { w: 1440, h: 900 };
const pop = { w: 340, h: 180 };
const rectOf = (p) => ({ left: p.x, top: p.y, right: p.x + pop.w, bottom: p.y + pop.h });
const inView = (p, v = view) => p.x >= 12 && p.y >= 12 && p.x + pop.w <= v.w - 12 && p.y + pop.h <= v.h - 12;
{
  const r = { left: 100, top: 100, right: 300, bottom: 140 };
  const p = placement(r, pop, view, 'right');
  check('rechts mit Platz bleibt rechts', p.side === 'right' && p.x === 316, JSON.stringify(p));
  check('rechts: deckt Ziel nicht', !overlaps(rectOf(p), r));
}
{
  const r = { left: 1200, top: 300, right: 1400, bottom: 340 };   // kein Platz rechts
  const p = placement(r, pop, view, 'right');
  check('rechts ohne Platz → links', p.side === 'left' && p.x + pop.w <= r.left, JSON.stringify(p));
  check('links: deckt Ziel nicht, im Fenster', !overlaps(rectOf(p), r) && inView(p));
}
{
  const r = { left: 10, top: 300, right: 200, bottom: 340 };    // kein Platz links
  const p = placement(r, pop, view, 'left');
  check('links ohne Platz → rechts', p.side === 'right' && !overlaps(rectOf(p), r), JSON.stringify(p));
}
{
  const r = { left: 400, top: 760, right: 700, bottom: 820 };   // unten kein Platz
  const p = placement(r, pop, view, 'bottom');
  check('unten ohne Platz → oben', p.side === 'top' && p.y + pop.h <= r.top, JSON.stringify(p));
  check('oben: deckt Ziel nicht', !overlaps(rectOf(p), r) && inView(p));
}
{
  const r = { left: 0, top: 0, right: 1440, bottom: 860 };      // Ziel füllt fast alles: unten/oben/rechts/links knapp
  const p = placement(r, pop, view, 'bottom');
  check('kein Platz irgendwo → trotzdem im Fenster', inView(p), JSON.stringify(p));
}
{
  const r = { left: 1300, top: 40, right: 1420, bottom: 70 };   // rechts oben am Rand, unten bevorzugt
  const p = placement(r, pop, view, 'bottom');
  check('unten am rechten Rand: quer ins Fenster geschoben', p.side === 'bottom' && inView(p) && !overlaps(rectOf(p), r), JSON.stringify(p));
  const mid = (r.left + r.right) / 2;
  check('Pfeil zeigt auf die Zielmitte', Math.abs(p.x + p.arrow - mid) <= 1, `${p.x + p.arrow} vs ${mid}`);
  check('Pfeil bleibt im Popover', p.arrow >= 16 && p.arrow <= pop.w - 16);
}
{
  const ipad = { w: 1000, h: 760 };
  const r = { left: 20, top: 200, right: 210, bottom: 232 };   // Seitenleisten-Link, rechts bevorzugt
  const p = placement(r, pop, ipad, 'right');
  check('1000 px: Seitenleiste → rechts', p.side === 'right' && inView(p, ipad) && !overlaps(rectOf(p), r), JSON.stringify(p));
}
{
  const r = { left: 100, top: 100, right: 300, bottom: 140 };
  eq(placement(r, pop, view, 'nonsense').side, 'bottom', 'unbekannte Seite → unten');
}

for (const ver of ['0.3.6', '0.3.7']) {
  console.log(`whatsnew/${ver}.json`);
  const c = JSON.parse(readFileSync(new URL(`../../portal/whatsnew/${ver}.json`, import.meta.url), 'utf8'));
  check(`Version ${ver}`, c.version === ver);
  check('6 Features, de+en', c.features.length === 6 && c.features.every((f) => f.de && f.en));
  check('6 Schritte', c.steps.length === 6);
  const sentences = (t) => t.replace(/<[^>]+>/g, '').split(/(?<=[.!?])\s+/).filter((s) => s.trim()).length;
  for (const [i, s] of c.steps.entries()) {
    const texts = [s, s.fallback].filter(Boolean).flatMap((x) => [x.text, x.title].filter(Boolean));
    check(`Schritt ${i + 1}: Ziel, Titel und Text de+en`, s.target && s.title.de && s.title.en && texts.every((t) => t.de && t.en));
    check(`Schritt ${i + 1}: höchstens 2 Sätze`, [s.text, s.fallback?.text].filter(Boolean).every((t) => sentences(t.de) <= 2 && sentences(t.en) <= 2));
    check(`Schritt ${i + 1}: nur erlaubte Tags`, texts.every((t) => !/<(?!\/?(kbd|b|strong|em)>)[^>]*>/i.test(t.de + t.en)));
  }
}

console.log(`\n${passed} ok, ${failed} fehlgeschlagen`);
process.exit(failed ? 1 : 0);
