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
let failAfterCommit = false;

async function body(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
}

function getAccount(email) {
  if (!accounts.has(email)) accounts.set(email, {
    id: crypto.randomUUID(), epoch: crypto.randomUUID(), entries: new Map(), versions: new Set(), cursor: 0
  });
  return accounts.get(email);
}

async function handler(request, response) {
  const url = new URL(request.url, origin);
  const name = url.pathname;
  if (name === '/sync-config.js') {
    return response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(
      'window.JournalSyncConfig = ' + JSON.stringify({ url: origin, key: 'sb_publishable_browser_test' }));
  }
  if (name === '/auth/v1/otp' || name === '/auth/v1/logout') return json(response, {});
  if (name === '/auth/v1/verify') {
    const proof = JSON.parse(await body(request));
    const email = proof.token === '123456' && proof.type === 'email' ? proof.email
      : proof.token_hash === linkHash && proof.type === 'magiclink' ? 'owner@example.test' : null;
    if (!email) return json(response, {}, 400);
    return json(response, {
      user: { email, id: getAccount(email).id }, access_token: email, refresh_token: email, expires_in: 3600
    });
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
      if (photos.has(key)) return json(response, { code: 'Duplicate' }, 409);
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
    if (name.endsWith('journal_sync_status')) return json(response, { epoch: owner.epoch });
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
  await send('Page.navigate', { url: origin + '/#album' });
  const wait = (condition, label) => until(() => evaluate(condition), label);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await wait("document.querySelector('#journal-sync-button')?.hidden === false", 'account entry');
  return { send, evaluate, wait, click };
}

async function login(page, email, proof = '123456') {
  await page.click('#journal-sync-button');
  await page.wait("document.querySelector('#sync-dialog').open", 'account dialog');
  await page.evaluate(`document.querySelector('#sync-email').value = ${JSON.stringify(email)};
    document.querySelector('#sync-email-form').requestSubmit()`);
  await page.wait("!document.querySelector('#sync-code-form').hidden && !document.querySelector('#sync-code-form button').disabled", 'verification code');
  await page.evaluate(`document.querySelector('#sync-code').value = ${JSON.stringify(proof)};
    document.querySelector('#sync-code-form').requestSubmit()`);
  await page.wait("!document.querySelector('#sync-session').hidden && !document.querySelector('#sync-sign-out').disabled", 'sign-in');
  await page.click('#sync-enable');
  await page.wait("document.querySelector('#sync-status').textContent === '已同步'", 'first sync');
  await page.click('#sync-close');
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
    await page.evaluate(`(async () => {
      const body = await fetch('/assets/journal-demo-cafe.webp').then(response => response.blob());
      const transfer = new DataTransfer();
      transfer.items.add(new File([body], 'cafe.webp', { type: body.type }));
      const input = document.querySelector('#photo-input');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change'));
    })()`);
    await page.wait("document.querySelector('#photo-count').textContent === '1 / 9' && !document.querySelector('#editor-save').disabled", 'photo');
  }
  await page.click('#editor-save');
  await waitRecord(page, note);
}

async function sync(page) {
  await page.evaluate("location.hash = 'album'");
  await page.wait("!document.querySelector('#page-album').hidden", 'album');
  await page.click('#journal-sync-button');
  await page.wait("document.querySelector('#sync-dialog').open", 'sync controls');
  await page.click('#sync-now');
  await page.click('#sync-close');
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
    const pc = await page(browser);
    await login(phone, 'owner@example.test');
    const linkPath = '/auth/v1/verify?token=' + linkHash + '&type=magiclink';
    assert(await pc.evaluate(`JournalSyncAPI.verify('owner@example.test', ${JSON.stringify('https://other.example.test' + linkPath)}).then(() => false, () => true)`));
    await login(pc, 'owner@example.test', origin + linkPath);
    await write(phone, '手机照片日记', true);
    await until(() => getAccount('owner@example.test').entries.size === 1, 'photo upload');
    await sync(pc);
    await waitRecord(pc, '手机照片日记');
    assert(await pc.evaluate("JournalStore.list().then(rows => rows[0].photos[0].blob.size > 0)"));

    const id = await pc.evaluate('JournalStore.list().then(rows => rows[0].id)');
    const go = (page, route) => page.evaluate('location.hash = ' + JSON.stringify(route));
    await go(pc, 'edit/' + id);
    await pc.wait("document.querySelector('#editor-body').value === '手机照片日记'", 'existing editor');
    await pc.evaluate(`document.querySelector('#editor-body').value = '在电脑编辑';
      document.querySelector('#editor-body').dispatchEvent(new Event('input'))`);
    await pc.click('#editor-save');
    await until(() => getAccount('owner@example.test').entries.get(id).entry.note === '在电脑编辑', 'PC saved to cloud');
    await sync(phone);
    await waitRecord(phone, '在电脑编辑');

    await go(pc, 'entry/' + id);
    await pc.wait("!document.querySelector('#page-entry').hidden", 'PC detail');
    await pc.click('#detail-delete');
    await pc.click('#album-delete-confirm');
    await until(() => getAccount('owner@example.test').entries.get(id).entry === null, 'PC delete');
    await sync(phone);
    await phone.wait('JournalStore.list().then(rows => rows.length === 0)', 'phone sees deletion');

    const network = offline => ({ offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await phone.send('Network.emulateNetworkConditions', network(true));
    await write(phone, '断网仍可保存');
    const owner = getAccount('owner@example.test');
    assert.equal(owner.entries.size, 1);
    failAfterCommit = true;
    await phone.send('Network.emulateNetworkConditions', network(false));
    await until(() => !failAfterCommit, 'commit followed by simulated connection failure');
    await sync(phone);
    await phone.wait("document.querySelector('#album-sync-status').textContent === '已同步'", 'idempotent retry');
    await sync(pc);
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
    assert(await phone.evaluate("JournalStore.list().then(rows => rows.some(row => row.note === '手机离线修改' && row.title.includes('冲突副本')))"));
    assert.equal(owner.entries.get(shared).entry.note, '电脑先提交');

    await phone.send('Network.emulateNetworkConditions', network(true));
    await write(phone, '清空之前的离线日记');
    await go(pc, 'album');
    await pc.wait("!document.querySelector('#page-album').hidden", 'PC album before reset');
    await pc.click('#journal-sync-button');
    await pc.wait("document.querySelector('#sync-dialog').open", 'cloud reset dialog');
    await pc.evaluate("window.confirm = () => true; document.querySelector('#sync-clear').click()");
    await pc.evaluate("document.querySelector('#sync-email-form').requestSubmit()");
    await pc.wait("!document.querySelector('#sync-code-form').hidden && !document.querySelector('#sync-code-form button').disabled", 'reset verification');
    await pc.evaluate("document.querySelector('#sync-code').value = '123456'; document.querySelector('#sync-code-form').requestSubmit()");
    await pc.wait("document.querySelector('#album-sync-status').textContent === '云端日记已清空。'", 'account reset');
    await pc.click('#sync-close');
    await phone.send('Network.emulateNetworkConditions', network(false));
    await phone.wait("document.querySelector('#album-sync-status').textContent.includes('重新开启同步')", 'old device observes reset');
    await waitRecord(phone, '清空之前的离线日记');
    assert.equal(owner.entries.size, 0);

    await pc.click('#journal-sync-button');
    await pc.wait("document.querySelector('#sync-dialog').open", 'logout dialog');
    await pc.click('#sync-sign-out');
    await pc.wait("!document.querySelector('#sync-auth').hidden", 'logout');
    await pc.click('#sync-close');
    await login(pc, 'other@example.test');
    assert.equal(await pc.evaluate('JournalStore.list().then(rows => rows.length)'), 0);
    console.log('Passed: photo upload, PC edit and delete, offline retry, conflict recovery, cloud reset and account isolation.');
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
