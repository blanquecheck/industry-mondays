// Run: node --test tests/
// Checks the "which Monday" rule, and that the website (event-date.js) and the RSVP emails
// (apps-script/Code.gs) give the same answer for the same moment and the same Settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const SITE_SRC = read('event-date.js');
const GS_SRC = read('apps-script/Code.gs');

// The site file, as the browser runs it.
const siteCtx = vm.createContext({ Intl, Date, window: {} });
vm.runInContext(SITE_SRC, siteCtx);
const site = siteCtx.window.IMEvent;

// The Apps Script file, with the one Google service the date rule touches (Utilities.formatDate) stood in by
// the same IANA time zone data. Everything else in the file is only defined, not run.
function formatDate(date, tz, pattern) {
  const o = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(date).forEach((p) => { o[p.type] = p.value; });
  return pattern.replace('yyyy', o.year).replace('MM', o.month).replace('dd', o.day)
    .replace('HH', String(+o.hour % 24).padStart(2, '0')).replace('mm', o.minute).replace('ss', o.second);
}
const gsCtx = vm.createContext({ Intl, Date, Utilities: { formatDate } });
vm.runInContext(GS_SRC, gsCtx);
const script = (date, settings) => gsCtx.imResolveEvent_(gsCtx.imNyPartsGs_(date), settings || {});
const web = (date, settings) => site.resolve(date, settings || {});

// Both sides, asserting they agree, then returning one result.
function both(iso, settings) {
  const at = new Date(iso), a = web(at, settings), b = script(at, settings);
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), `site and script differ at ${iso}`);
  return a;
}

test('the date rule is the same code in the site and the Apps Script', () => {
  const block = (src) => {
    const lines = src.split('\n');
    const i = lines.findIndex((l) => l.includes('==== BEGIN SHARED EVENT DATE RULE'));
    const j = lines.findIndex((l) => l.includes('==== END SHARED EVENT DATE RULE'));
    assert.ok(i >= 0 && j > i, 'markers present');
    const indent = lines[i].match(/^\s*/)[0].length;
    return lines.slice(i, j + 1).map((l) => l.slice(Math.min(indent, l.match(/^\s*/)[0].length))).join('\n');
  };
  assert.equal(block(SITE_SRC), block(GS_SRC));
});

// November 2026 is EST (UTC-5); DST ended Sunday Nov 1, 2026. Times below are Miami wall clock → UTC.
test('Sunday afternoon → the next day, Monday', () => {
  const ev = both('2026-11-22T20:00:00Z');                       // Sun Nov 22, 3:00 PM
  assert.equal(ev.date, '2026-11-23');
  assert.equal(ev.label, 'Monday, Nov 23');
});

test('Monday 8:00 PM → tonight', () => {
  assert.equal(both('2026-11-24T01:00:00Z').date, '2026-11-23');   // Mon Nov 23, 8:00 PM
});

test('Monday 11:59 PM → tonight', () => {
  assert.equal(both('2026-11-24T04:59:00Z').date, '2026-11-23');   // Mon Nov 23, 11:59 PM
});

test('Tuesday 2:59 AM → still Monday night', () => {
  assert.equal(both('2026-11-24T07:59:00Z').date, '2026-11-23');   // Tue Nov 24, 2:59 AM
});

test('Tuesday 3:00 AM → next Monday', () => {
  const ev = both('2026-11-24T08:00:00Z');                        // Tue Nov 24, 3:00 AM
  assert.equal(ev.date, '2026-11-30');
  assert.equal(ev.label, 'Monday, Nov 30');
});

test('Monday 12:00 AM (start of the day) → that Monday', () => {
  assert.equal(both('2026-11-23T05:00:00Z').date, '2026-11-23');
});

test('DST ends (Sun Nov 1, 2026): rollover still at 3:00 AM local', () => {
  assert.equal(both('2026-11-01T05:30:00Z').date, '2026-11-02');   // Sun Nov 1, 1:30 AM EDT (before the change)
  assert.equal(both('2026-11-01T06:30:00Z').date, '2026-11-02');   // Sun Nov 1, 1:30 AM EST (after)
  assert.equal(both('2026-11-03T07:59:00Z').date, '2026-11-02');   // Tue Nov 3, 2:59 AM EST
  assert.equal(both('2026-11-03T08:00:00Z').date, '2026-11-09');   // Tue Nov 3, 3:00 AM EST
});

test('DST starts (Sun Mar 14, 2027): rollover at 3:00 AM EDT, not a fixed UTC-5', () => {
  assert.equal(both('2027-03-16T06:59:00Z').date, '2027-03-15');   // Tue Mar 16, 2:59 AM EDT
  assert.equal(both('2027-03-16T07:00:00Z').date, '2027-03-22');   // Tue Mar 16, 3:00 AM EDT (a fixed -05:00 would say 2 AM)
});

test('Year end: Tuesday Dec 29, 2026 3:00 AM → Monday Jan 4, 2027', () => {
  assert.equal(both('2026-12-29T08:00:00Z').date, '2027-01-04');
  assert.equal(both('2026-12-29T08:00:00Z').label, 'Monday, Jan 4');
});

test('Override date: used until its night ends, then back to automatic', () => {
  const s = { overrideDate: '2026-11-27' };                       // a Friday special
  let ev = both('2026-11-24T15:00:00Z', s);                        // Tue Nov 24, 10 AM
  assert.equal(ev.date, '2026-11-27'); assert.equal(ev.source, 'override'); assert.equal(ev.label, 'Friday, Nov 27');
  assert.equal(both('2026-11-28T07:59:00Z', s).date, '2026-11-27'); // Sat 2:59 AM: still that night
  ev = both('2026-11-28T08:00:00Z', s);                            // Sat 3:00 AM: over
  assert.equal(ev.date, '2026-11-30'); assert.equal(ev.source, 'auto');
});

test('Override date: other formats, past dates and nonsense', () => {
  assert.equal(both('2026-11-24T15:00:00Z', { overrideDate: '11/27/2026' }).date, '2026-11-27');
  assert.equal(both('2026-11-24T15:00:00Z', { overrideDate: '11/27/26' }).date, '2026-11-27');
  assert.equal(both('2026-11-24T15:00:00Z', { overrideDate: '2026-11-16' }).date, '2026-11-30');  // already past
  assert.equal(both('2026-11-24T15:00:00Z', { overrideDate: '2026-02-30' }).date, '2026-11-30');  // not a date
  assert.equal(both('2026-11-24T15:00:00Z', { overrideDate: 'soon' }).date, '2026-11-30');
  assert.equal(both('2026-11-24T15:00:00Z', { overrideDate: '2026-12-07' }).date, '2026-12-07');  // a later Monday
});

test('Skip this week: shows the skip, RSVPs go to the Monday after', () => {
  const ev = both('2026-11-23T23:00:00Z', { skip: 'Yes' });       // Mon Nov 23, 6 PM
  assert.equal(ev.skipped, true);
  assert.equal(ev.date, '2026-11-23');
  assert.equal(ev.nextDate, '2026-11-30');
  assert.equal(ev.rsvpDate, '2026-11-30');
  assert.equal(ev.rsvpLabel, 'Monday, Nov 30');
  for (const v of ['No', '', 'no', false, null]) assert.equal(both('2026-11-23T23:00:00Z', { skip: v }).skipped, false);
  for (const v of ['yes', 'Y', 'TRUE', true, 'x']) assert.equal(both('2026-11-23T23:00:00Z', { skip: v }).skipped, true);
});

test('Skip with an override: the override night is skipped, back the Monday after it', () => {
  const ev = both('2026-11-24T15:00:00Z', { overrideDate: '2026-11-27', skip: 'Yes' });
  assert.equal(ev.date, '2026-11-27'); assert.equal(ev.skipped, true); assert.equal(ev.rsvpDate, '2026-11-30');
});

test('Settings: blanks fall back to the defaults, time shows as 9 PM–3 AM', () => {
  const ev = both('2026-11-22T20:00:00Z', { venue: '  ', address: '', time: '' });
  assert.deepEqual({ ...ev.settings }, { venue: 'Astra', address: '2121 NW Second Ave, Miami, FL 33127', time: '9 PM–3 AM', overrideDate: '', skip: false, note: '' });
});

test('Site and script agree every 15 minutes from Oct 2026 to Apr 2027 (both DST changes)', () => {
  const variants = [{}, { skip: 'Yes' }, { overrideDate: '2026-12-31' }, { overrideDate: '2027-03-14', skip: 'yes' }];
  let n = 0;
  for (let t = Date.UTC(2026, 9, 1); t < Date.UTC(2027, 4, 1); t += 15 * 60 * 1000) {
    for (const s of variants) { both(new Date(t).toISOString(), s); n++; }
  }
  assert.ok(n > 80000);
});

// ---------- Weekly lineup reveal (LOCKED → REVEAL at Wednesday 12:00 PM ET) ----------
const phaseSite = (iso, settings, over) => { const at = new Date(iso); const ev = web(at, settings); return site.phase(at, ev, over); };
const phaseGs = (iso, settings, over) => { const at = new Date(iso); const ny = gsCtx.imNyPartsGs_(at); return gsCtx.imPhase_(ny, gsCtx.imResolveEvent_(ny, settings || {}), over); };
function phase(iso, settings, over) {
  const a = phaseSite(iso, settings, over), b = phaseGs(iso, settings, over);
  assert.deepEqual({ ...a }, { ...b }, `site and script phase differ at ${iso}`);
  return a;
}

test('Reveal: Tue 3:00 AM → LOCKED for the next Monday', () => {
  assert.deepEqual({ ...phase('2026-11-24T08:00:00Z') }, { phase: 'locked', revealKey: '2026-11-25 12:00' });
});
test('Reveal: Wed 11:59 AM → still LOCKED', () => {
  assert.equal(phase('2026-11-25T16:59:59Z').phase, 'locked');
});
test('Reveal: Wed 12:00 PM → REVEAL, through Monday night to Tue 2:59 AM', () => {
  assert.equal(phase('2026-11-25T17:00:00Z').phase, 'reveal');
  assert.equal(phase('2026-12-01T07:59:00Z').phase, 'reveal');            // Tue Dec 1, 2:59 AM: still Nov 30's night
  assert.deepEqual({ ...phase('2026-12-01T08:00:00Z') }, { phase: 'locked', revealKey: '2026-12-02 12:00' });
});
test('Reveal: noon is noon in Miami across DST (EDT in March, EST in November)', () => {
  assert.equal(phase('2027-03-17T15:59:00Z').phase, 'locked');             // Wed Mar 17, 11:59 AM EDT
  assert.equal(phase('2027-03-17T16:00:00Z').phase, 'reveal');             // 12:00 PM EDT = 16:00 UTC
  assert.equal(phase('2026-11-04T16:59:00Z').phase, 'locked');             // Wed Nov 4, 11:59 AM EST
  assert.equal(phase('2026-11-04T17:00:00Z').phase, 'reveal');
  assert.equal(site.instant('2027-03-17 12:00').toISOString(), '2027-03-17T16:00:00.000Z');
  assert.equal(site.instant('2026-11-25 12:00').toISOString(), '2026-11-25T17:00:00.000Z');
});
test('Reveal: a per-week reveal override moves it (several formats)', () => {
  assert.equal(phase('2026-11-25T17:00:00Z', {}, '2026-11-25 18:00').phase, 'locked');
  assert.equal(phase('2026-11-25T23:00:00Z', {}, '11/25/2026 6:00 PM').phase, 'reveal');
  assert.equal(phase('2026-11-24T20:00:00Z', {}, '2026-11-24T15:00').phase, 'reveal');   // earlier: Tue 3 PM
  assert.equal(phase('2026-11-24T20:00:00Z', {}, 'not a time').phase, 'locked');        // nonsense → default Wed noon
});
test('Reveal: skip week → no countdown, no reveal (existing skip behaviour)', () => {
  assert.deepEqual({ ...phase('2026-11-24T08:00:00Z', { skip: 'Yes' }) }, { phase: 'skip', revealKey: '' });
});
test('Reveal label follows the key: default Wednesday, an override Saturday, half-hours, empty → Wednesday', () => {
  assert.equal(site.revealLabel('2026-12-02 12:00'), 'Wed 12PM ET');
  assert.equal(site.revealLabel('2026-12-02 12:00', true), 'Wednesday 12PM ET');
  assert.equal(site.revealLabel('2026-12-05 12:00'), 'Sat 12PM ET');
  assert.equal(site.revealLabel('2026-12-05 12:00', true), 'Saturday 12PM ET');
  assert.equal(site.revealLabel('2026-12-05 18:30'), 'Sat 6:30PM ET');
  assert.equal(site.revealLabel('2026-12-09 12:00'), 'Wed 12PM ET');   // default reveal for Mon Dec 14
  assert.equal(site.revealLabel(''), 'Wed 12PM ET');
  assert.equal(gsCtx.imRevealLabel_('2026-12-05 12:00', true), 'Saturday 12PM ET');
  assert.equal(gsCtx.imRevealLabel_('2026-12-02 12:00', true), 'Wednesday 12PM ET');
  assert.equal(site.revealLabel('2026-12-05 12:00', true), gsCtx.imRevealLabel_('2026-12-05 12:00', true));
});
test('Reveal: an override date (Friday) reveals the Wednesday before it', () => {
  assert.equal(phase('2026-11-25T16:00:00Z', { overrideDate: '2026-11-27' }).revealKey, '2026-11-25 12:00');
});

test('Themes: every preset is readable (text, accent, second colour, and the button)', () => {
  for (const [name] of Object.entries(site.themes)) {
    const t = site.theme(name);
    for (const k of ['text', 'accent', 'second']) assert.ok(site.contrast(t[k], t.bg) >= 4.5, `${name} ${k} ${site.contrast(t[k], t.bg).toFixed(2)}`);
    assert.ok(site.contrast(t.bg, t.accent) >= 4.5, `${name} button`);
  }
});
test('First paint: this night\'s saved theme, otherwise a hold, and the countdown is never held', () => {
  const art = { name: 'all-white', bg: '#F6F4EF', accent: '#CA3E2E', text: '#141414', second: '#1D6B4C' };
  const hit = site.firstPaint({ date: '2026-12-07', theme: art }, '2026-12-07', 'reveal');
  assert.equal(hit.mode, 'cached');
  assert.equal(hit.theme.accent, '#CA3E2E');
  assert.equal(site.firstPaint({ date: '2026-12-07', theme: art }, '2026-12-07', 'locked').mode, 'cached');
  assert.equal(site.firstPaint({ date: '2026-11-30', theme: art }, '2026-12-07', 'reveal').mode, 'pending');
  assert.equal(site.firstPaint(null, '2026-12-07', 'reveal').mode, 'pending');
  assert.equal(site.firstPaint(null, '2026-12-07', 'locked').mode, 'lock');
  const classic = site.firstPaint({ date: '2026-12-07', theme: null }, '2026-12-07', 'reveal');
  assert.equal(classic.mode, 'cached');
  assert.equal(classic.theme, null);
  assert.equal(site.firstPaint({ date: '2026-12-07', theme: { name: 'nope' } }, '2026-12-07', 'reveal').mode, 'pending');
});
test('paintTheme: Art Basel tokens before paint, classic clears back to the stylesheet', () => {
  const el = {
    style: { props: {}, setProperty(k, v) { this.props[k] = v; }, removeProperty(k) { delete this.props[k]; } },
    attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k] || null; }, removeAttribute(k) { delete this.attrs[k]; },
  };
  const art = site.theme('all-white', { background: '#F6F4EF', accent: '#CA3E2E', text: '#141414' });
  site.paintTheme(el, art);
  assert.equal(el.style.props['--plum-900'], '#F6F4EF');
  assert.equal(el.style.props['--pink'], '#CA3E2E');
  assert.equal(el.style.props['--emerald'], '#CA3E2E');
  assert.equal(el.style.props['--tint-a'], '#CA3E2E');
  assert.equal(el.attrs['data-theme'], 'all-white');
  assert.equal(el.attrs['data-sculpture'], 'lut');
  site.paintTheme(el, site.theme('red-gold'));
  assert.equal(el.style.props['--plum-900'], '#1C0708');
  assert.equal(el.style.props['--tint-a'], '#E9B949');
  assert.equal(el.attrs['data-sculpture'], 'lut');
  site.paintTheme(el, null);
  assert.equal(el.style.props['--plum-900'], '#12061A');
  assert.equal(el.style.props['--tint-a'], '#FF6BD0');
  assert.equal(el.attrs['data-theme'], 'classic');
});
test('Sculpture palette is the resolved theme for every preset and a custom accent', () => {
  for (const name of Object.keys(site.themes)) {
    const t = site.theme(name);
    const p = site.sculpturePalette(t);
    assert.ok(p.highlight === t.accent || p.highlight === t.second, name + ' ' + p.highlight);
    assert.deepEqual({ ...p }, { ...gsCtx.imSculpturePalette_(gsCtx.imResolveTheme_(name)) });
  }
  const art = site.theme('all-white', { background: '#F6F4EF', accent: '#CA3E2E', text: '#141414' });
  const pal = site.sculpturePalette(art);
  assert.equal(pal.highlight, '#CA3E2E');
  assert.ok(parseInt(pal.hot.slice(1, 3), 16) > parseInt(pal.hot.slice(3, 5), 16), pal.hot);
  assert.equal(site.sculpturePalette(site.theme('all-white')).highlight, '#1D6B4C');
  assert.equal(site.sculpturePalette(site.theme('black-chrome')).highlight, '#D7DBE0');
  const custom = site.theme('neon-green', { accent: '#E8FF47' });
  assert.equal(site.sculpturePalette(custom).highlight, '#E8FF47');
});
test('Sculpture map: only a light theme with a chromatic accent (Art Basel), never a preset', () => {
  assert.equal(site.sculptureLut(site.theme('all-white', { background: '#F6F4EF', accent: '#CA3E2E', text: '#141414' })), true);
  for (const name of Object.keys(site.themes)) assert.equal(site.sculptureLut(site.theme(name)), false, name);
  assert.equal(site.sculptureLut(site.theme('red-gold', { background: '#1C0708', accent: '#E9B949' })), false);
  assert.equal(site.sculptureLut(null), false);
});
test('Themes: overrides apply; unreadable ones fall back; unknown names → classic', () => {
  assert.equal(site.theme('Red Gold', { background: '#000', accent: 'ff0000' }).accent, '#FF0000');
  const bad = site.theme('all-white', { text: '#FAFAFA' });
  assert.equal(bad.text, '#141414');
  assert.equal(site.theme('nope').name, 'classic');
  assert.deepEqual({ ...site.theme('neon-green') }, { ...gsCtx.imResolveTheme_('neon-green') });
});
test('Lineup: 0 names → empty; 4 kept, a 5th and blank names dropped; long names trimmed to 48', () => {
  assert.equal(JSON.stringify(site.lineup([{ role: 'DJ', name: '  ' }])), '[]');
  const four = site.lineup([{ role: 'HOST', name: 'A' }, { role: 'DJ', name: '' }, { role: 'DJ', name: 'B' }, { role: '', name: 'C' }, { role: 'X', name: 'D' }, { role: 'Y', name: 'E' }]);
  assert.equal(JSON.stringify(four.map((x) => x.name)), JSON.stringify(['A', 'B', 'C', 'D']));
  assert.equal(site.lineup([{ name: 'N'.repeat(80) }])[0].name.length, 48);
});
test('Reveal: site and script agree on the phase every 15 minutes, Oct 2026 – Apr 2027', () => {
  for (let t = Date.UTC(2026, 9, 1); t < Date.UTC(2027, 4, 1); t += 15 * 60 * 1000) {
    const iso = new Date(t).toISOString();
    phase(iso); phase(iso, { skip: 'yes' }); phase(iso, {}, '2026-12-01 18:30');
  }
});
