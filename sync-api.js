/* Supabase HTTP adapter shared by the static site and the Capacitor bundle. */
(() => {
  'use strict';
  const config = window.JournalSyncConfig;
  if (!config || window.Capacitor?.getPlatform() === 'ios') return;
  const sessionKey = 'xinqing.sync.session.v1';
  const native = window.Capacitor?.getPlatform() === 'android'
    ? window.Capacitor.registerPlugin('JournalSession') : null;
  let session = null;
  let refreshing;

  async function remember(value) {
    const stored = value ? JSON.stringify(value) : null;
    if (native) {
      if (stored) await native.write({ value: stored });
      else await native.clear();
    } else if (stored) {
      sessionStorage.setItem(sessionKey, stored);
    } else {
      sessionStorage.removeItem(sessionKey);
    }
    session = value;
    return value?.user || null;
  }

  async function restore() {
    const raw = native ? (await native.read()).value : sessionStorage.getItem(sessionKey);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved.user?.id && saved.project === config.url) session = saved;
    }
    return session?.user || null;
  }

  async function request(path, { method = 'POST', token, json, body, binary = false, timeout = 30000 } = {}) {
    const headers = { apikey: config.key };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(config.url + path, {
        method, headers, body, signal: controller.signal, cache: 'no-store'
      });
      if (binary && response.ok) return await response.blob();
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        const error = new Error('云端请求未完成。');
        error.status = response.status;
        error.code = result?.code || result?.error_code || result?.error;
        if (path === '/auth/v1/recover' && response.status === 429) {
          const retryAfter = response.headers.get('Retry-After') || '';
          error.retryAfter = /^\d+$/.test(retryAfter) ? Number(retryAfter)
            : Math.max(0, Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000)) || 0;
          const detail = result?.msg || result?.message || '';
          const wait = /you can only request this after (\d+) seconds?/i.exec(detail);
          error.emailWait = wait ? Number(wait[1]) : 0;
        }
        throw error;
      }
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function saveSession(result) {
    if (!result?.access_token || !result.refresh_token || !result.user?.id) {
      throw new Error('登录会话无效。');
    }
    const expiresAt = result.expires_at || Math.floor(Date.now() / 1000) + Number(result.expires_in || 0);
    return remember({ ...result, project: config.url, expires_at: expiresAt });
  }

  async function authorize() {
    if (!session) throw new Error('请先登录。');
    if (session.expires_at > Date.now() / 1000 + 30) return session.access_token;
    const previous = session;
    refreshing ||= (async () => {
      try {
        const result = await request('/auth/v1/token?grant_type=refresh_token', {
          json: { refresh_token: previous.refresh_token }
        });
        if (session !== previous) throw new Error('登录会话已切换。');
        await saveSession(result);
        return result.access_token;
      } catch (error) {
        if ([400, 401, 403].includes(error.status)) error.reauthenticate = true;
        throw error;
      }
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function sendSignInEmail(email, createUser = true) {
    await request('/auth/v1/otp', { json: { email, create_user: createUser } });
  }

  async function signUp(email, password) {
    const result = await request('/auth/v1/signup', { json: { email, password } });
    if (result?.access_token) {
      const error = new Error('邮箱确认尚未启用。');
      error.code = 'email_confirmation_disabled';
      throw error;
    }
  }

  async function signIn(email, password, owner) {
    const result = await request('/auth/v1/token?grant_type=password', { json: { email, password } });
    checkIdentity(result, email, owner);
    return saveSession(result);
  }

  async function resendSignUp(email) {
    await request('/auth/v1/resend', { json: { email, type: 'signup' } });
  }

  async function requestPasswordReset(email) {
    await request('/auth/v1/recover', { json: { email } });
  }

  function verificationPayload(email, value, kind) {
    if (/^[0-9]{6,10}$/.test(value)) {
      return { email, token: value, type: kind === 'recovery' ? 'recovery' : 'email' };
    }

    let link;
    try { link = new URL(value); } catch { throw new Error('请输入验证码，或粘贴邮件中的登录链接。'); }
    const tokenHash = link.searchParams.get('token');
    const type = link.searchParams.get('type');
    const allowed = kind === 'recovery' ? ['recovery']
      : kind === 'signup' ? ['signup', 'email'] : ['magiclink', 'email'];
    if (link.origin !== config.url || link.username || link.password ||
        link.pathname !== '/auth/v1/verify' ||
        !/^[A-Za-z0-9_-]{20,256}$/.test(tokenHash || '') ||
        !allowed.includes(type)) {
      throw new Error('请粘贴心晴登录邮件中的原始链接。');
    }
    return { token_hash: tokenHash, type };
  }

  function checkIdentity(result, email, owner) {
    if (result?.user?.email?.toLowerCase() !== email.toLowerCase() ||
        (owner && result.user.id !== owner)) {
      throw new Error('登录邮件与当前邮箱不匹配。');
    }
  }

  async function verify(email, value, owner, kind = 'email') {
    const result = await request('/auth/v1/verify', { json: verificationPayload(email, value, kind) });
    checkIdentity(result, email, owner);
    return saveSession(result);
  }

  async function resetPassword(email, value, password, owner) {
    const result = await request('/auth/v1/verify', { json: verificationPayload(email, value, 'recovery') });
    checkIdentity(result, email, owner);
    const token = result.access_token;
    if (!token) throw new Error('密码重置验证未完成。');
    try {
      await request('/auth/v1/user', { method: 'PUT', token, json: { password } });
    } catch (error) {
      error.recoveryVerified = true;
      throw error;
    } finally {
      request('/auth/v1/logout?scope=local', { token, timeout: 5000 }).catch(() => {});
    }
  }

  async function authorized(path, options) {
    try {
      return await request(path, { ...options, token: await authorize() });
    } catch (error) {
      if (error.status === 401) error.reauthenticate = true;
      throw error;
    }
  }

  function rpc(name, json = {}) {
    return authorized('/rest/v1/rpc/' + name, { json });
  }

  const objectPath = path => '/storage/v1/object/journal-photos/' + path.split('/').map(encodeURIComponent).join('/');
  async function upload(path, photo) {
    const body = new FormData();
    body.set('cacheControl', '0');
    body.set('', photo.blob, photo.id);
    try {
      await authorized(objectPath(path), { body, timeout: 90000 });
    } catch (error) {
      if (error.status !== 409 && !['Duplicate', 'ResourceAlreadyExists'].includes(error.code)) throw error;
    }
  }

  function download(path) {
    return authorized(objectPath(path).replace('/object/', '/object/authenticated/'), {
      method: 'GET', binary: true, timeout: 90000
    });
  }

  async function signOut() {
    const token = session?.access_token;
    await remember(null);
    if (token) request('/auth/v1/logout?scope=local', { token, timeout: 5000 }).catch(() => {});
  }

  window.JournalSyncAPI = {
    restore, signUp, resendSignUp, signIn, requestPasswordReset, resetPassword,
    sendSignInEmail, verify, rpc, upload, download, signOut,
    closeCloud: action => authorized('/functions/v1/journal-account', { json: { action }, timeout: 90000 })
  };
})();
