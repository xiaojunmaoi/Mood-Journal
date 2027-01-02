const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

const browserBin = process.env.BROWSER_BIN ||
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const root = path.resolve(__dirname, '../dist');
const accounts = new Map();
const photos = new Map();
const linkHash = 'a'.repeat(64);
const originalPassword = 'form-test-original';
const newPassword = 'form-test-updated';
let failAfterCommit = false;
let statusUnavailable = false;
let refreshCount = 0;
let recoveryRequests = 0;
let recoveryLimit;

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function json(response, value, status = 200) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'X-Supabase-Api-Version': '2024-01-01'
  }).end(JSON.stringify(value));
}

function getAccount(email) {
  if (!accounts.has(email)) accounts.set(email, {
    id: crypto.randomUUID(), epoch: crypto.randomUUID(), entries: new Map(), versions: new Set(), cursor: 0
  });
  return accounts.get(email);
}

function loginSession(email, accessToken = email) {
  return { user: { email, id: getAccount(email).id }, access_token: accessToken, refresh_token: email, expires_in: 3600 };
}

async function handler(request, response) {
  const url = new URL(request.url, origin);
  const name = url.pathname;
  if (name === '/sync-config.js') {
    return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(
      'window.JournalSyncConfig = ' + JSON.stringify({ url: origin, key: 'sb_publishable_browser_test' }));
  }
  if (name === '/assets/capacitor-core.js' && request.headers['x-test-platform'] === 'android') {
    return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(`
      const originalFetch = window.fetch.bind(window);
      window.fetch = (input, options) => String(input).startsWith('https://photon.komoot.io/reverse?')
        ? Promise.resolve(Response.json({ features: [{
            properties: { name: '湖滨公园', city: '杭州市', osm_type: 'N', osm_id: 42 },
            geometry: { type: 'Point', coordinates: [120.14235, 30.24955] }
          }] }))
        : originalFetch(input, options);
      window.Capacitor = {
        getPlatform: () => 'android',
        isNativePlatform: () => true,
        isPluginAvailable: name => name === 'Geolocation',
        registerPlugin: name => name === 'JournalSession' ? {
          read: async () => ({ value: sessionStorage.getItem('test.android.vault') }),
          write: async ({ value }) => sessionStorage.setItem('test.android.vault', value),
          clear: async () => sessionStorage.removeItem('test.android.vault')
        } : name === 'Geolocation' ? {
          getCurrentPosition: async () => ({ coords: { latitude: 30.24955, longitude: 120.14235 } })
        } : { addListener: async () => {} }
      };`);
  }
  if (name === '/auth/v1/signup') {
    const { email, password } = JSON.parse(await body(request));
    const account = getAccount(email);
    account.password = password;
    account.challenge = 'signup';
    return json(response, { user: { email, id: account.id } });
  }
  if (name === '/auth/v1/otp' || name === '/auth/v1/recover' || name === '/auth/v1/resend') {
    const { email } = JSON.parse(await body(request));
    if (name === '/auth/v1/recover') {
      recoveryRequests += 1;
      if (recoveryLimit) return json(response, { code: 'over_email_send_rate_limit', msg: recoveryLimit }, 429);
    }
    const account = accounts.get(email);
    if (account) account.challenge = name.endsWith('recover') ? 'recovery' : name.endsWith('resend') ? 'signup' : 'otp';
    return json(response, {});
  }
  if (name === '/auth/v1/logout') return json(response, {});
  if (name === '/auth/v1/user' && request.method === 'PUT') {
    const email = request.headers.authorization?.replace(/^Bearer recovery:/, '');
    const account = accounts.get(email);
    if (!account) return json(response, {}, 401);
    const { password } = JSON.parse(await body(request));
    account.password = password;
    return json(response, { email, id: account.id });
  }
  if (name === '/auth/v1/verify') {
    const proof = JSON.parse(await body(request));
    const email = proof.token_hash === linkHash ? 'other@example.test' : proof.email;
    const account = accounts.get(email);
    if (!account?.challenge || (proof.token !== '123456' && proof.token_hash !== linkHash)) return json(response, {}, 400);
    const recovering = account.challenge === 'recovery';
    if (recovering !== (proof.type === 'recovery')) return json(response, {}, 400);
    if (account.challenge === 'signup') account.confirmed = true;
    account.challenge = null;
    return json(response, loginSession(email, recovering ? 'recovery:' + email : email));
  }
  if (name === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
    const { email, password } = JSON.parse(await body(request));
    const account = accounts.get(email);
    if (!account || password !== account.password) return json(response, { code: 'invalid_credentials' }, 400);
    if (!account.confirmed) return json(response, { code: 'email_not_confirmed' }, 400);
    return json(response, loginSession(email));
  }
  if (name === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
    const { refresh_token: email } = JSON.parse(await body(request));
    const account = accounts.get(email);
    if (!account) return json(response, {}, 401);
    refreshCount++;
    return json(response, loginSession(email));
  }
  if (name.startsWith('/storage/') || name.startsWith('/rest/') || name.startsWith('/functions/')) {
    const owner = accounts.get(request.headers.authorization?.slice(7));
    if (!owner) return json(response, {}, 401);
    if (name.startsWith('/storage/')) {
      const key = name.split('journal-photos/')[1];
      if (!key.startsWith(owner.id + '/' + owner.epoch + '/')) return json(response, {}, 403);
      if (request.method === 'GET') {
        const photo = photos.get(key);
        if (!photo) return json(response, {}, 404);
        return response.writeHead(200, { 'Content-Type': photo.type }).end(photo.bytes);
      }
      if (photos.has(key)) return json(response, { code: 'KeyAlreadyExists', message: 'The resource already exists' }, 400);
      const form = await new Request(origin, {
        method: 'POST', body: await body(request), headers: { 'Content-Type': request.headers['content-type'] }
      }).formData();
      const file = form.get('');
      photos.set(key, { type: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
      return json(response, {});
    }
    const input = JSON.parse(await body(request));
    if (name.endsWith('journal-account')) {
      for (const key of photos.keys()) if (key.startsWith(owner.id + '/')) photos.delete(key);
      owner.epoch = crypto.randomUUID();
      owner.cursor = 0;
      owner.entries.clear();
      owner.versions.clear();
      if (input.action === 'delete') accounts.delete(request.headers.authorization.slice(7));
      return json(response, { status: 'ok', epoch: owner.epoch });
    }
    if (name.endsWith('journal_sync_status')) {
      return statusUnavailable ? json(response, {}, 503) : json(response, { epoch: owner.epoch });
    }
    if (input.p_epoch !== owner.epoch) return json(response, { status: 'reset' });
    if (name.endsWith('journal_sync_pull')) {
      const changes = [...owner.entries.values()].filter(row => row.cursor > input.p_after);
      changes.sort((a, b) => a.cursor - b.cursor);
      return json(response, { status: 'ok', changes: changes.slice(0, 24) });
    }
    assert(name.endsWith('journal_sync_push'));
    const { p_id: id, p_entry: entry, p_version: version, p_base: base } = input;
    if (owner.versions.has(version)) return json(response, { status: 'ok' });
    const current = owner.entries.get(id);
    if ((current?.version ?? null) !== base) {
      return json(response, { status: 'conflict', version: current?.version ?? null, entry: current?.entry ?? null });
    }
    for (const photo of entry?.photos || []) assert(photos.has([owner.id, owner.epoch, photo.id].join('/')));
    owner.entries.set(id, { id, entry, version, cursor: ++owner.cursor });
    owner.versions.add(version);
    if (failAfterCommit) {
      failAfterCommit = false;
      return json(response, {}, 503);
    }
    return json(response, { status: 'ok' });
  }
  const relative = name === '/' ? 'index.html' : name.slice(1);
  const file = path.resolve(root, relative);
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.webp': 'image/webp', '.svg': 'image/svg+xml' };
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(response);
}

async function until(check, label, timeout = 15000) {
  const stop = Date.now() + timeout;
  while (Date.now() < stop) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error('Timed out: ' + label);
}

async function connect(port) {
  const { webSocketDebuggerUrl } = await fetch('http://127.0.0.1:' + port + '/json/version').then(r => r.json());
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const pending = new Map();
  let sequence = 0;
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    const job = pending.get(data.id);
    if (!job) return;
    pending.delete(data.id);
    if (data.error) job.reject(new Error(data.error.message));
    else job.resolve(data.result);
  });
  function send(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  return { send, close: () => socket.close() };
}

async function page(browser, mobile = false) {
  const { browserContextId } = await browser.send('Target.createBrowserContext');
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => browser.send(method, params, sessionId);
  const evaluate = async expression => {
    const value = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (value.exceptionDetails) throw new Error(value.exceptionDetails.exception?.description || value.exceptionDetails.text);
    return value.result.value;
  };
  if (mobile) await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await send('Network.enable');
  if (mobile) await send('Network.setExtraHTTPHeaders', { headers: { 'X-Test-Platform': 'android' } });
  await send('Page.navigate', { url: origin + '/#album' });
  const wait = (condition, label) => until(() => evaluate(condition), label);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await wait("!document.querySelector('#page-account').hidden && !document.querySelector('#sync-auth').hidden", 'login page');
  if (mobile) {
    assert(await evaluate("document.querySelector('.account-card').getBoundingClientRect().top >= innerHeight * 0.45"));
    assert(await evaluate("document.querySelector('#sync-email-submit').getBoundingClientRect().bottom <= innerHeight"));
  }
  if (!await evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")) {
    await wait("!document.querySelector('.login-landscape canvas').hidden", 'animated login cover');
    await click('#landscape-toggle');
    assert(await evaluate("document.querySelector('.account-card #landscape-toggle').textContent === '开启风景动效' && !document.querySelector('.login-landscape button')"));
    await click('#landscape-toggle');
  }
  assert(await evaluate("getComputedStyle(document.querySelector('.site-header')).display === 'none' && document.querySelector('#sync-return').hidden"));
  await click('#sync-password-toggle');
  assert.equal(await evaluate("document.querySelector('#sync-password').type"), 'text');
  await click('#sync-password-toggle');
  assert.equal(await evaluate("document.querySelector('#sync-password').type"), 'password');
  return { send, evaluate, wait, click };
}

function fillCredentials(page, email, password = '') {
  return page.evaluate(`document.querySelector('#sync-email').value = ${JSON.stringify(email)};
    document.querySelector('#sync-password').value = ${JSON.stringify(password)}`);
}

async function submitEmail(page, email, password) {
  await fillCredentials(page, email, password);
  await page.evaluate("document.querySelector('#sync-email-form').requestSubmit()");
}

function submitRecoveryProof(page, proof) {
  return page.evaluate(`document.querySelector('#sync-recovery-code').value = ${JSON.stringify(proof)};
    document.querySelector('#sync-email-form').requestSubmit()`);
}

async function register(page, email, proof = '123456') {
  await page.click('#sync-create-account');
  await submitEmail(page, email, originalPassword);
  await page.wait("!document.querySelector('#sync-code-form').hidden && !document.querySelector('#sync-code-form button').disabled", 'verification code');
  assert(await page.evaluate("sessionStorage.getItem('xinqing.sync.session.v1') === null"));
  await page.evaluate(`document.querySelector('#sync-code').value = ${JSON.stringify(proof)};
    document.querySelector('#sync-code-form').requestSubmit()`);
  await page.wait("location.hash === '#today' && !document.querySelector('#page-today').hidden", 'verified account opens the home page');
  assert(await page.evaluate("document.querySelector('.login-landscape canvas').hidden"));
}

async function recover(page, email, proof = '123456') {
  await page.click('#sync-forgot');
  assert(await page.evaluate(`(() => {
    const code = document.querySelector('#sync-recovery-code');
    const send = document.querySelector('#sync-recovery-send');
    const reset = document.querySelector('#sync-email-submit');
    return code.getBoundingClientRect().width > 0 && code.disabled && reset.disabled &&
      code.getBoundingClientRect().right < send.getBoundingClientRect().left &&
      send.getBoundingClientRect().bottom < reset.getBoundingClientRect().top;
  })()`));
  await fillCredentials(page, email);
  await page.click('#sync-recovery-send');
  assert.equal(getAccount(email).challenge, null);
  await fillCredentials(page, email, newPassword);
  await page.click('#sync-recovery-send');
  await page.wait("!document.querySelector('#sync-recovery-code').disabled && !document.querySelector('#sync-email-submit').disabled", 'password recovery verification form');
  assert(await page.evaluate(`(() => {
    const send = document.querySelector('#sync-recovery-send');
    return document.activeElement.id === 'sync-recovery-code' && document.querySelector('#sync-password').type === 'password' &&
      send.disabled && /^发送验证码（[0-9]+s）$/.test(send.textContent) && !document.querySelector('#sync-recovery-wait');
  })()`));
  await submitRecoveryProof(page, '000000');
  await page.wait("document.querySelector('#sync-status').textContent.includes('核对验证码')", 'invalid recovery code rejected');
  assert.equal(getAccount(email).password, originalPassword);
  await submitRecoveryProof(page, proof);
  await page.wait("document.querySelector('#sync-status').textContent.includes('密码已重置')", 'password changed');
  assert(await page.evaluate("sessionStorage.getItem('xinqing.sync.session.v1') === null"));
}

async function recoverWithExistingMail(page, email, proof) {
  await page.click('#sync-forgot');
  await fillCredentials(page, email, newPassword);
  recoveryLimit = 'For security purposes, you can only request this after 2 seconds.';
  await page.click('#sync-recovery-send');
  await page.wait("document.querySelector('#sync-recovery-send').disabled && document.querySelector('#sync-status').textContent.includes('距离上次发送')", 'mail interval distinguished from quota');
  await page.wait("!document.querySelector('#sync-recovery-send').disabled && document.querySelector('#sync-recovery-send').textContent === '发送验证码'", 'send button label restored after countdown');

  recoveryLimit = 'email rate limit exceeded';
  await page.click('#sync-recovery-send');
  await page.wait(`(() => {
    const send = document.querySelector('#sync-recovery-send');
    const notice = document.querySelector('#sync-recovery-error');
    const code = document.querySelector('#sync-recovery-code');
    return send.disabled && /发送验证码（(29[0-9]|300)s）/.test(send.textContent) &&
      !notice.hidden && notice.textContent.includes('5 分钟后重试') &&
      getComputedStyle(notice).color === 'rgb(162, 45, 45)' &&
      notice.getBoundingClientRect().top > code.getBoundingClientRect().bottom &&
      !document.querySelector('#sync-status').textContent.includes('额度已用完');
  })()`, 'project quota displayed beneath the code input with a five-minute retry');
  const requests = recoveryRequests;
  await page.click('#sync-recovery-send');
  assert.equal(recoveryRequests, requests, 'a duplicate submission cannot send mail during cooldown');
  assert(await page.evaluate("document.querySelector('#sync-recovery-code').disabled && !document.querySelector('#sync-use-recovery-mail').disabled"));

  getAccount(email).challenge = 'recovery';
  await page.click('#sync-use-recovery-mail');
  await page.wait("!document.querySelector('#sync-recovery-code').disabled && !document.querySelector('#sync-email-submit').disabled", 'use existing recovery email');
  assert.equal(recoveryRequests, requests, 'using existing mail does not request another email');
  await submitRecoveryProof(page, proof);
  await page.wait("document.querySelector('#sync-status').textContent.includes('密码已重置')", 'existing recovery mail changes password');
  assert.equal(getAccount(email).password, newPassword);
  assert(await page.evaluate("sessionStorage.getItem('xinqing.sync.session.v1') === null"));
}

function waitRecord(page, note) {
  return page.wait(`JournalStore.list().then(rows => rows.some(row => row.note === ${JSON.stringify(note)}))`, note);
}

async function write(page, note, withPhoto = false) {
  await page.evaluate("location.hash = 'write'");
  await page.wait("!document.querySelector('#page-editor').hidden && !document.querySelector('#editor-save').disabled", 'editor');
  await page.evaluate(`document.querySelector('#editor-body').value = ${JSON.stringify(note)};
    document.querySelector('#editor-body').dispatchEvent(new Event('input'))`);
  if (withPhoto) {
    const fixture = fs.readFileSync(path.join(root, 'assets/journal-demo-cafe.webp'), 'base64');
    await page.evaluate(`(() => {
      const bytes = Uint8Array.from(atob('${fixture}'), character => character.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'cafe.webp', { type: 'image/webp' }));
      const input = document.querySelector('#photo-input');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await page.wait("document.querySelector('#photo-count').textContent === '1 / 9' && !document.querySelector('#editor-save').disabled", 'photo');
  }
  await page.click('#editor-save');
  await waitRecord(page, note);
}

function foreground(page) {
  return page.evaluate("window.dispatchEvent(new Event('focus'))");
}

async function captureProfilePage(page, name, width, height) {
  const folder = process.env.XINQING_PROFILE_SCREENSHOTS;
  if (!folder) return;
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 640 });
  try {
    await page.evaluate('document.activeElement?.blur(); window.scrollTo(0, 0)');
    const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(path.join(folder, name + '.png'), Buffer.from(data, 'base64'));
  } finally {
    await page.send('Emulation.clearDeviceMetricsOverride');
  }
}

const server = http.createServer((request, response) => {
  handler(request, response).catch(error => {
    console.error(error.message);
    if (!response.headersSent) json(response, {}, 500);
    else response.end();
  });
});
let origin;
async function main() {
  if (!fs.existsSync(root + '/journal-sync.js')) throw new Error('Run npm run build first.');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  const profile = fs.mkdtempSync(path.join(temporaryRoot, 'xinqing-sync-'));
  const executable = spawn(browserBin, ['--headless', '--disable-gpu', '--no-first-run',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: 'ignore' });
  executable.on('error', error => process.stderr.write(error.message + '\n'));
  let browser;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    await until(() => fs.existsSync(portFile), 'browser launch');
    browser = await connect(fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0]);
    const phone = await page(browser, true);
    const network = offline => ({ offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    statusUnavailable = true;
    await register(phone, 'owner@example.test');
    assert(await phone.evaluate("sessionStorage.getItem('test.android.vault') !== null && sessionStorage.getItem('xinqing.sync.session.v1') === null"));
    await phone.wait("document.querySelector('#album-sync-status').textContent.startsWith('同步失败')", 'automatic sync after sign-in');
    await phone.send('Network.emulateNetworkConditions', network(true));
    await write(phone, '手机照片日记', true);
    assert.equal(getAccount('owner@example.test').entries.size, 0);
    statusUnavailable = false;
    await phone.send('Network.emulateNetworkConditions', network(false));
    await until(() => getAccount('owner@example.test').entries.size === 1, 'photo upload after reconnect');

    const pc = await page(browser);
    const linkPath = '/auth/v1/verify?token=' + linkHash + '&type=signup';
    assert(await pc.evaluate(`JournalSyncAPI.verify('owner@example.test', ${JSON.stringify('https://other.example.test' + linkPath)}).then(() => false, () => true)`));
    await recover(pc, 'owner@example.test');
    await submitEmail(pc, 'owner@example.test', originalPassword);
    await pc.wait("document.querySelector('#sync-status').textContent.includes('密码有误')", 'old password rejected');
    await submitEmail(pc, 'owner@example.test', newPassword);
    await pc.wait("location.hash === '#today' && !document.querySelector('#page-today').hidden", 'successful login with the new password opens the home page');
    await waitRecord(pc, '手机照片日记');
    assert(await pc.evaluate("JournalStore.list().then(rows => rows[0].photos[0].blob.size > 0)"));

    const id = await pc.evaluate('JournalStore.list().then(rows => rows[0].id)');
    const go = (page, route) => page.evaluate('location.hash = ' + JSON.stringify(route));
    await go(phone, 'entry/' + id);
    await phone.wait("!!document.querySelector('#detail-place .journal-place-add')", 'phone opens a synced photo record');
    await phone.send('Network.emulateNetworkConditions', network(true));
    await phone.click('#detail-place .journal-place-add');
    await phone.click('#journal-place-locate');
    await phone.wait("document.querySelector('#journal-place-name').value === '湖滨公园' && !document.querySelector('#journal-place-save').disabled", 'native coordinates resolve to a place');
    await phone.click('#journal-place-save');
    await phone.wait("document.querySelector('#detail-place').textContent.includes('湖滨公园')", 'place is saved locally while offline');
    const cloud = getAccount('owner@example.test');
    assert.equal(cloud.entries.get(id).entry.place, undefined);
    await phone.send('Network.emulateNetworkConditions', network(false));
    await until(() => cloud.entries.get(id).entry.place?.id === 'osm-N-42', 'saved location pushes even when the existing photo returns a conflict');
    assert.deepEqual(cloud.entries.get(id).entry.place, { id: 'osm-N-42', name: '湖滨公园', address: '杭州市', lat: 30.24955, lng: 120.14235 });
    assert.equal(photos.size, 1, 'location update reuses the original cloud photo');
    await foreground(pc);
    await go(pc, 'entry/' + id);
    await pc.wait("document.querySelector('#detail-place .journal-place-control')?.textContent === '湖滨公园'", 'web record receives the phone location');
    await pc.click('#detail-place .journal-place-control');
    await pc.wait("!!document.querySelector('.footprint-pin-face.selected .footprint-pin-photo')", 'synced location appears as a photo pin');
    assert.equal(await pc.evaluate("document.querySelector('.footprint-record')?.getAttribute('href')"), '#entry/' + id);

    await pc.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });
    await go(pc, 'account');
    await pc.wait("!document.querySelector('#page-account').hidden && !document.querySelector('#sync-session').hidden", 'signed-in profile view');
    assert.equal(await pc.evaluate("document.querySelector('#profile-display-title').textContent"), '心晴用户');
    assert(await pc.evaluate(`!document.querySelector('#account-data-actions').open &&
      !document.querySelector('#profile-summary').hidden && document.querySelector('#profile-form').hidden &&
      document.querySelector('#profile-edit').getAttribute('aria-expanded') === 'false' &&
      document.querySelector('#profile-account-email').textContent === 'owner@example.test' &&
      document.querySelector('#sync-account-email').textContent === 'owner@example.test'`));
    assert(await pc.evaluate(`(() => {
      const overview = document.querySelector('.profile-overview').getBoundingClientRect();
      const settings = document.querySelector('.account-settings').getBoundingClientRect();
      return Math.abs(overview.top - settings.top) < 1 && settings.left > overview.right;
    })()`));
    await pc.click('#profile-edit');
    await pc.wait(`document.querySelector('#profile-summary').hidden && !document.querySelector('#profile-form').hidden &&
      document.querySelector('#profile-edit').getAttribute('aria-expanded') === 'true'`, 'editor replaces profile summary');
    await pc.evaluate(`(() => {
      const title = document.querySelector('#profile-title');
      title.value = '湖边漫步者'; title.dispatchEvent(new Event('input'));
      const data = new DataTransfer();
      data.items.add(new File(['invalid'], 'avatar.png', { type: 'image/png' }));
      const input = document.querySelector('#profile-file'); input.files = data.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await pc.wait("document.querySelector('#profile-status').textContent.includes('无法解码')", 'invalid image is reported');
    await pc.evaluate(`(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 400, height: 200 });
      const context = canvas.getContext('2d');
      context.fillStyle = '#c9dbc5'; context.fillRect(0, 0, 400, 200);
      context.fillStyle = '#315e4e'; context.beginPath(); context.arc(200, 126, 74, 0, 2 * Math.PI); context.fill();
      context.fillStyle = '#f5c67f'; context.beginPath(); context.arc(200, 73, 41, 0, 2 * Math.PI); context.fill();
      const data = new DataTransfer();
      data.items.add(new File([await new Promise(resolve => canvas.toBlob(resolve))], 'avatar.png', { type: 'image/png' }));
      const input = document.querySelector('#profile-file'); input.files = data.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await pc.wait(`[...document.querySelectorAll('#profile-avatar-image, #profile-draft-image')].every(image =>
      !image.hidden && image.naturalWidth === 256 && image.naturalHeight === 256)`, 'square previews are decoded');
    assert.equal(await pc.evaluate("document.querySelector('#profile-display-title').textContent"), '湖边漫步者');
    assert.equal(await pc.evaluate("document.querySelector('#profile-saved-title').textContent"), '未设置');
    await pc.click('#profile-save');
    await pc.wait(`document.querySelector('#profile-form').hidden && !document.querySelector('#profile-summary').hidden &&
      document.querySelector('#profile-saved-title').textContent === '湖边漫步者' &&
      document.querySelector('#profile-status').textContent === '资料已保存。'`, 'profile is saved and returns to the summary');
    await pc.click('#profile-edit');
    await pc.click('#profile-remove-avatar');
    assert(await pc.evaluate("document.querySelector('#profile-avatar-image').hidden"));
    await pc.evaluate(`(() => {
      const title = document.querySelector('#profile-title');
      title.value = '未保存'; title.dispatchEvent(new Event('input'));
    })()`);
    await pc.click('#profile-cancel');
    assert(await pc.evaluate(`!document.querySelector('#profile-avatar-image').hidden &&
      document.querySelector('#profile-display-title').textContent === '湖边漫步者' &&
      document.activeElement === document.querySelector('#profile-edit')`));
    await pc.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
    await pc.click('#profile-edit');
    assert(await pc.evaluate(`(() => {
      const overview = document.querySelector('.profile-overview').getBoundingClientRect();
      const settings = document.querySelector('.account-settings').getBoundingClientRect();
      const field = document.querySelector('#profile-title').getBoundingClientRect();
      return document.documentElement.scrollWidth <= innerWidth && field.right <= innerWidth &&
        Math.abs(overview.left - settings.left) < 1 && settings.top > overview.bottom;
    })()`));
    await pc.click('#profile-cancel');
    await pc.send('Emulation.clearDeviceMetricsOverride');
    await captureProfilePage(pc, 'xinqing-workspace-desktop', 1440, 920);
    await captureProfilePage(pc, 'xinqing-workspace-mobile', 390, 880);
    await pc.click('#profile-edit');
    await captureProfilePage(pc, 'xinqing-workspace-edit-desktop', 1440, 920);
    await captureProfilePage(pc, 'xinqing-workspace-edit-mobile', 390, 880);
    await pc.click('#profile-cancel');
    await go(pc, 'edit/' + id);
    await pc.wait("document.querySelector('#editor-body').value === '手机照片日记'", 'existing editor');
    await pc.evaluate(`document.querySelector('#editor-body').value = '在电脑编辑';
      document.querySelector('#editor-body').dispatchEvent(new Event('input'))`);
    await pc.click('#editor-save');
    await until(() => getAccount('owner@example.test').entries.get(id).entry.note === '在电脑编辑', 'PC saved to cloud');
    await foreground(phone);
    await waitRecord(phone, '在电脑编辑');

    await go(pc, 'entry/' + id);
    await pc.wait("!document.querySelector('#page-entry').hidden", 'PC detail');
    await pc.click('#detail-delete');
    await pc.click('#album-delete-confirm');
    await until(() => getAccount('owner@example.test').entries.get(id).entry === null, 'PC delete');
    await foreground(phone);
    await phone.wait('JournalStore.list().then(rows => rows.length === 0)', 'phone sees deletion');

    await phone.send('Network.emulateNetworkConditions', network(true));
    await write(phone, '断网仍可保存', true);
    const owner = getAccount('owner@example.test');
    assert.equal(owner.entries.size, 1);
    failAfterCommit = true;
    await phone.send('Network.emulateNetworkConditions', network(false));
    await until(() => !failAfterCommit, 'commit followed by simulated connection failure');
    await foreground(phone);
    await phone.wait("document.querySelector('#album-sync-status').textContent === '已同步'", 'idempotent retry');
    await foreground(pc);
    await waitRecord(pc, '断网仍可保存');
    assert.equal([...owner.entries.values()].filter(row => row.entry?.note === '断网仍可保存').length, 1);

    const shared = [...owner.entries.values()].find(row => row.entry?.note === '断网仍可保存').id;
    async function edit(page, note) {
      await go(page, 'edit/' + shared);
      await page.wait("document.querySelector('#editor-body').value === '断网仍可保存'", 'concurrent editor');
      await page.evaluate(`document.querySelector('#editor-body').value = ${JSON.stringify(note)};
        document.querySelector('#editor-body').dispatchEvent(new Event('input'))`);
      await page.click('#editor-save');
      await waitRecord(page, note);
    }
    await phone.send('Network.emulateNetworkConditions', network(true));
    await edit(phone, '手机离线修改');
    await edit(pc, '电脑先提交');
    await until(() => owner.entries.get(shared).entry.note === '电脑先提交', 'PC revision');
    await phone.send('Network.emulateNetworkConditions', network(false));
    await waitRecord(phone, '电脑先提交');
    const conflictCopy = await phone.evaluate(`JournalStore.list().then(rows => {
      const copy = rows.find(row => row.note === '手机离线修改' && row.title.includes('冲突副本'));
      const original = rows.find(row => row.id === ${JSON.stringify(shared)});
      if (copy?.photos[0]?.id === original?.photos[0]?.id && copy?.photos[0]?.blob.size > 0) return copy.id;
      return null;
    })`);
    assert(conflictCopy, 'the local conflict copy keeps the same photo as the original');
    assert.equal(owner.entries.get(shared).entry.note, '电脑先提交');
    await go(phone, 'album');
    await phone.wait("document.querySelectorAll('#album-list .album-cover img').length === 2", 'both records have a photo preview');
    assert(await phone.evaluate(`(async () => {
      const covers = [...document.querySelectorAll('#album-list .album-cover img')];
      for (const img of covers) {
        const response = await fetch(img.src);
        if (!response.ok) return false;
        img.scrollIntoView();
        await img.decode();
        if (!img.naturalWidth) return false;
      }
      return true;
    })()`), 'previews for both copies stay readable');
    await go(phone, 'entry/' + conflictCopy);
    await phone.wait("document.querySelector('#detail-note').textContent === '手机离线修改'", 'conflict copy opens');
    await phone.click('#detail-photos .detail-photo');
    await phone.wait("document.querySelector('#photo-viewer').open && document.querySelector('#viewer-image').naturalWidth > 0", 'conflict copy photo opens at full size');
    await phone.click('[data-close=photo-viewer]');

    await phone.send('Network.emulateNetworkConditions', network(true));
    await write(phone, '清空之前的离线日记');
    await go(pc, 'album');
    await pc.wait("!document.querySelector('#page-album').hidden", 'PC album before reset');
    await pc.click('#journal-sync-button');
    await pc.wait("!document.querySelector('#page-account').hidden", 'account settings');
    await pc.evaluate("window.confirm = () => true; document.querySelector('#account-data-actions').open = true");
    await pc.click('#sync-clear');
    await pc.evaluate("document.querySelector('#sync-email-form').requestSubmit()");
    await pc.wait("!document.querySelector('#sync-code-form').hidden && !document.querySelector('#sync-code-form button').disabled", 'reset verification');
    await pc.evaluate("document.querySelector('#sync-code').value = '123456'; document.querySelector('#sync-code-form').requestSubmit()");
    await pc.wait("document.querySelector('#sync-status').textContent === '云端日记已清空。'", 'account reset');
    await pc.click('#sync-return');
    await pc.wait("!document.querySelector('#page-album').hidden", 'back to journal after cloud reset');
    await phone.send('Network.emulateNetworkConditions', network(false));
    await phone.wait("JournalStore.list().then(rows => rows.some(row => row.note === '清空之前的离线日记' && row.title.includes('待恢复') && row.syncVersion === null))", 'old device recovers unsynced draft locally');
    assert.equal(owner.entries.size, 0);
    await write(phone, '清空后的新日记');
    await until(() => [...owner.entries.values()].some(row => row.entry?.note === '清空后的新日记'), 'auto sync resumes after reset');
    assert.equal(owner.entries.size, 1);
    await pc.evaluate(`(() => {
      const key = 'xinqing.sync.session.v1';
      const session = JSON.parse(sessionStorage.getItem(key));
      sessionStorage.setItem(key, JSON.stringify({ ...session, expires_at: Math.floor(Date.now() / 1000) - 60 }));
      window.beforeSyncReload = true;
    })()`);
    await pc.send('Page.reload');
    await pc.wait("!window.beforeSyncReload && window.JournalStore && document.querySelector('#journal-sync-button')?.hidden === false", 'restored session');
    await waitRecord(pc, '清空后的新日记');
    await until(() => refreshCount > 0, 'SDK refreshes expired session');
    assert.equal(refreshCount, 1, 'expired access token refreshed automatically');

    await pc.click('#journal-sync-button');
    await pc.wait("!document.querySelector('#page-account').hidden", 'logout page');
    assert.equal(await pc.evaluate("document.querySelector('#profile-display-title').textContent"), '湖边漫步者');
    await pc.wait("!document.querySelector('#profile-avatar-image').hidden && document.querySelector('#profile-avatar-image').naturalWidth === 256", 'profile survives a reload and cloud diary reset');
    await pc.click('#sync-sign-out');
    await pc.wait("!document.querySelector('#sync-auth').hidden", 'logout');
    await register(pc, 'other@example.test', origin + linkPath);
    await pc.wait("document.querySelector('#album-sync-status').textContent === '已同步'", 'other account sync');
    assert.equal(await pc.evaluate('JournalStore.list().then(rows => rows.length)'), 0);
    await pc.click('#journal-sync-button');
    await pc.wait("!document.querySelector('#page-account').hidden", 'other account logout page');
    assert.equal(await pc.evaluate("document.querySelector('#profile-display-title').textContent"), '心晴用户');
    assert(await pc.evaluate("document.querySelector('#profile-avatar-image').hidden"));
    await pc.click('#sync-sign-out');
    await pc.wait("!document.querySelector('#sync-auth').hidden", 'other account logout');
    await pc.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await recoverWithExistingMail(pc, 'other@example.test', origin + '/auth/v1/verify?token=' + linkHash + '&type=recovery');
    console.log('Passed: account profile editing and isolation, standalone login, verified registration, password reset, offline uploads, Android location sync, session refresh, conflict recovery and cloud reset.');
  } finally {
    browser?.close();
    executable.kill();
    server.closeAllConnections();
    server.close();
    await delay(500);
    try {
      if (fs.realpathSync(profile).startsWith(path.join(temporaryRoot, 'xinqing-sync-'))) {
        fs.rmSync(profile, { recursive: true, force: true });
      }
    } catch {}
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
