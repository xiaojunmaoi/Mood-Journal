const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const binary = process.env.AGENT_BROWSER_BIN;
if (!binary) throw new Error('Set AGENT_BROWSER_BIN.');
const session = 'xinqing-care-acceptance';
function command(...args) { return execFileSync(binary, ['--session', session, ...args], { encoding: 'utf8', timeout: 30000 }); }
function evaluate(code) { return JSON.parse(execFileSync(binary, ['--session', session, 'eval', '--stdin'], { input: code, encoding: 'utf8', timeout: 30000 }).trim()); }
function check(value, text) { assert.ok(value, text); console.log(`PASS: ${text}`); }
const text = selector => command('get', 'text', selector).trim();
command('open', process.env.TEST_URL || 'http://127.0.0.1:4174');
command('reload');
command('set', 'viewport', '1487', '1058');
evaluate('window.scrollTo(0,0); true');
evaluate(`window.__media = []; const NativeAudio = window.Audio; window.Audio = function(src) { const media = new NativeAudio(src); window.__media.push(media); return media; }; true`);
check(evaluate('document.querySelectorAll("#page-today #focus-player").length === 1 && document.querySelector("#focus-player").closest(".home-care") && document.querySelectorAll(".home-care .home-practice").length === 2'), 'one module contains the panorama and both practices');
command('click', '[data-focus-mode=relax]');
check(text('.focus-time') === '10:00' && text('.focus-sound-name') === '森林', 'relax uses the forest and a ten minute timer');
check(evaluate('window.__media.length === 0'), 'selecting a mode stays silent');
command('click', '.focus-play');
command('wait', '600');
check(evaluate('window.__media.some(m => !m.paused && m.src.endsWith("forest.m4a"))'), 'the homepage panorama plays the selected sound');
command('click', '#home-care-next');
check(evaluate('document.querySelector("#focus-player").hidden && window.__media.every(m => m.paused)'), 'turning the page pauses the panorama');
command('click', '.home-care [data-activity=breathe]');
check(evaluate('document.querySelector("#activity-dialog").open'), 'breathing opens its exercise dialog');
command('click', '#close-activity');
command('click', '#home-care-next');
command('click', '.home-care [data-activity=walk]');
check(evaluate('document.querySelector("#activity-dialog .walk-steps").children.length === 3'), 'walking opens the existing suggestions');
command('click', '#close-activity');
command('click', '.home-care-heading a');
command('click', '#page-care [data-activity=noise]');
command('click', '.sound-tile[data-sound=forest]');
check(evaluate('window.__media.every(m => m.paused)'), 'changing the library sound selection stays silent');
command('click', '#noise-toggle');
command('wait', '800');
check(text('#noise-status').includes('正在播放 · 森林'), 'the library starts the selected recording');
check(evaluate('window.__media.some(m => !m.paused && m.currentTime > 0 && m.duration > 10)'), 'real local audio decodes and advances');
for (const sound of ['rain', 'ocean', 'stream']) {
  command('click', `.sound-tile[data-sound=${sound}]`); command('wait', '700');
  check(evaluate(`window.__media.filter(m => !m.paused).length === 1 && window.__media.find(m => !m.paused).src.includes('/${sound}.m4a')`), `switch to ${sound} leaves only one recording playing`);
}
evaluate(`const input = document.querySelector('#noise-volume'); input.value = 20; input.dispatchEvent(new Event('input', { bubbles: true })); true`);
check(evaluate('Math.abs(window.__media.find(m => !m.paused).volume - .2) < .01'), 'volume control changes actual playback volume');
command('click', '[data-minutes="5"]');
command('wait', '1100');
check(text('#noise-remaining') !== '剩余 05:00', 'sleep timer counts down while playing');
command('click', '#noise-toggle');
const paused = text('#noise-remaining'); command('wait', '1100');
check(text('#noise-remaining') === paused && evaluate('window.__media.every(m=>m.paused)'), 'pause freezes both sound and remaining listening time');
command('click', '.sound-tile[data-sound=ocean]');
check(evaluate('window.__media.every(m=>m.paused)'), 'switching while paused remains silent');
command('click', '#noise-toggle'); command('wait', '650');
evaluate('window.__originalNow = Date.now; Date.now = () => window.__originalNow() + 301000; true');
command('wait', '350');
check(evaluate('!document.querySelector("#activity-feedback").hidden && window.__media.every(m=>m.paused)'), 'timer expiry stops playback and opens feedback');
evaluate('Date.now = window.__originalNow; true');
command('click', '[data-feedback="好一点了"]');
check(evaluate(`JSON.parse(localStorage.getItem('xinqing.care.v1')).some(item => item.kind === 'noise' && item.sound === 'ocean')`), 'feedback stores the selected natural sound');
command('click', '[data-page=care]');
command('click', '[data-activity=noise]');
check(evaluate('window.__media.every(m=>m.paused)'), 'care entry opens the selector silently');
command('click', '#noise-toggle'); command('wait', '600');
command('click', '#close-activity');
check(evaluate('window.__media.every(m=>m.paused)'), 'closing the dialog stops audio');
command('click', '[data-page=today]');
for (const width of [320, 390, 768, 1024, 1487, 1912]) {
  command('set', 'viewport', String(width), '1058');
  check(evaluate(`document.documentElement.scrollWidth <= innerWidth && Array.from(document.querySelectorAll('.home-care button:not([hidden])')).filter(b => b.getClientRects().length).every(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })`), `care module fits ${width}px`);
}
check(evaluate('Array.from(document.images).filter(i=>i.getAttribute("src") && i.getClientRects().length && i.loading !== "lazy").every(i=>i.complete && i.naturalWidth > 0)'), 'visible illustrations and icons load');
check(command('errors').trim() === '', 'no uncaught browser errors');
console.log('Care feature acceptance passed.');
