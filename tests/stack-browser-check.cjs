const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const binary = process.env.AGENT_BROWSER_BIN;
if (!binary) throw new Error('Set AGENT_BROWSER_BIN.');
const session = 'xinqing-home-care';
const url = process.env.TEST_URL || 'http://127.0.0.1:4174';
const command = (...args) => execFileSync(binary, ['--session', session, ...args], { encoding: 'utf8', timeout: 30000 });
const evaluate = code => JSON.parse(execFileSync(binary, ['--session', session, 'eval', '--stdin'], { input: code, encoding: 'utf8', timeout: 30000 }).trim());
function check(value, message) { assert.ok(value, message); console.log(`PASS: ${message}`); }
command('open', url); command('reload'); command('set', 'viewport', '1487', '1058');
const moduleFits = () => evaluate(`(() => {
  const care = document.querySelector('.home-care');
  const chart = document.querySelector('.home-trend').getBoundingClientRect();
  const card = document.querySelector('#focus-player').getBoundingClientRect();
  const bounds = care.getBoundingClientRect();
  const aligned = innerWidth > 900
    ? chart.right < bounds.left && Math.abs(chart.top - bounds.top) < 2 && Math.abs(chart.bottom - bounds.bottom) < 2
    : Math.abs(bounds.left - chart.left) < 2 && Math.abs(bounds.right - chart.right) < 2 && chart.bottom < bounds.top;
  return document.documentElement.scrollWidth <= innerWidth
    && aligned
    && card.left >= bounds.left && card.right <= bounds.right
    && [...care.querySelectorAll('button')].filter(b => b.getClientRects().length).every(b => {
      const rect = b.getBoundingClientRect();
      return rect.width > 0 && rect.left >= bounds.left && rect.right <= bounds.right
        && rect.bottom <= bounds.bottom;
    });
  })()`);
for (const width of [320, 390, 740, 768, 900, 901, 1024, 1487, 1912]) {
  command('set', 'viewport', String(width), '1058');
  check(moduleFits(), `panorama and practices fit the care module at ${width}px`);
  command('click', '.focus-pick');
  check(moduleFits(), `sound chooser fits the care module at ${width}px`);
  command('press', 'Escape');
  check(evaluate('document.activeElement.matches(".focus-pick")'), 'closing the sound chooser returns focus');
}
command('click', '#home-care-prev');
check(evaluate('document.querySelector("#home-care-position").textContent === "散步建议 · 3 / 3"'), 'previous wraps to the last activity');
command('press', 'ArrowRight');
check(evaluate('document.querySelector("#home-care-position").textContent === "听自然声 · 1 / 3"'), 'keyboard arrow wraps to the first activity');
command('set', 'viewport', '390', '900');
evaluate(`const stage = document.querySelector('.home-care-stage');
  const pointer = { bubbles: true, pointerType: 'touch', pointerId: 12, isPrimary: true, clientY: 100 };
  stage.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, clientX: 270 }));
  stage.dispatchEvent(new PointerEvent('pointerup', { ...pointer, clientX: 80 })); true`);
check(evaluate('document.querySelector("#home-care-position").textContent === "呼吸练习 · 2 / 3"'), 'left swipe opens breathing');
check(evaluate('document.querySelectorAll(".home-care [data-care-page]:not([hidden])").length === 1'), 'only the active page is visible');
command('click', '#home-care-prev');
command('click', '[data-focus-mode=sleep]');
const mood = 'input[name=mood][value="1"]';
evaluate(`const input = document.querySelector('${mood}'); input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); true`);
check(evaluate(`document.querySelector('#home-care-suggestion').textContent.includes('建议')
  && document.querySelector('#focus-player').dataset.mode === 'sleep'
  && document.querySelector('.focus-time').textContent === '30:00'`), 'a mood suggestion leaves the chosen mode and timer alone');
console.log('Home care layout passed.');
