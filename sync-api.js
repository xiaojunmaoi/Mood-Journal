/* Supabase Auth and sync adapter shared by the site and the Android bundle. */
(() => {
  'use strict';
  const config = window.JournalSyncConfig;
  const AuthClient = window.supabase?.AuthClient;
  if (!config || !AuthClient || window.Capacitor?.getPlatform() === 'ios') return;
  const authUrl = config.url + '/auth/v1';
  const sessionKey = 'xinqing.sync.session.v1';
  const native = window.Capacitor?.getPlatform() === 'android'
    ? window.Capacitor.registerPlugin('JournalSession') : null;

  async function remember(value) {
    const stored = value ? JSON.stringify({ ...value, project: config.url }) : null;
    if (native) {
      if (stored) await native.write({ value: stored });
      else await native.clear();
    } else if (stored) {
      sessionStorage.setItem(sessionKey, stored);
    } else {
      sessionStorage.removeItem(sessionKey);
    }
    return value?.user || null;
  }

  async function readSession() {
    const raw = native ? (await native.read()).value : sessionStorage.getItem(sessionKey);
    const saved = raw ? JSON.parse(raw) : null;
    return saved?.user?.id && saved.project === config.url ? saved : null;
  }

  // Reuse the existing per-tab and encrypted Android stores for SDK sessions.
  const storage = {
    async getItem(key) {
      if (key !== sessionKey) return null;
      const saved = await readSession();
      return saved ? JSON.stringify(saved) : null;
    },
    async setItem(key, value) {
      if (key === sessionKey) await remember(JSON.parse(value));
    },
    async removeItem(key) {
      if (key === sessionKey) await remember(null);
    }
  };

  async function authFetch(input, options) {
    const controller = new AbortController();
    const timeout = typeof input === 'string' && input.startsWith(authUrl + '/logout?') ? 5000 : 30000;
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await fetch(input, { ...options, signal: controller.signal, cache: 'no-store' });
    } finally {
      clearTimeout(timer);
    }
  }

  const authOptions = {
    url: authUrl,
    headers: { apikey: config.key },
    autoRefreshToken: false,
    detectSessionInUrl: false,
    skipAutoInitialize: true,
    persistSession: false,
    fetch: authFetch
  };
  const auth = new AuthClient({ ...authOptions, storageKey: sessionKey, persistSession: true, storage });
  const verification = new AuthClient({ ...authOptions, storageKey: sessionKey + '.verification' });
  let recoveryRetryAfter = '';
  const recovery = new AuthClient({
    ...authOptions,
    storageKey: sessionKey + '.recovery',
    fetch: async (input, options) => {
      const response = await authFetch(input, options);
      if (input === authUrl + '/recover') recoveryRetryAfter = response.headers.get('Retry-After') || '';
      return response;
    }
  });

  async function authResult(result) {
    const { data, error } = await result;
    if (error) throw error;
    return data;
  }

  async function restore() {
    // Select the local diary offline without triggering a remote token refresh.
    return (await readSession())?.user || null;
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
        error.bodyStatus = Number(result?.statusCode ?? result?.httpStatusCode);
        throw error;
      }
      return result;
    } finally {
      clearTimeout(timer);
    }
  }

  async function saveSession(session) {
    if (!session?.access_token || !session.refresh_token || !session.user?.id) {
      throw new Error('登录会话无效。');
    }
    return remember(session);
  }

  async function authorize() {
    const { data, error } = await auth.getSession();
    if (data.session?.access_token) return data.session.access_token;
    const failure = error || new Error('请先登录。');
    if (!error || [400, 401, 403].includes(error.status)) failure.reauthenticate = true;
    throw failure;
  }

  async function sendSignInEmail(email, createUser = true) {
    await authResult(verification.signInWithOtp({ email, options: { shouldCreateUser: createUser } }));
  }

  async function signUp(email, password) {
    const { session } = await authResult(verification.signUp({ email, password }));
    if (session) {
      await verification.signOut({ scope: 'local' });
      const error = new Error('邮箱确认尚未启用。');
      error.code = 'email_confirmation_disabled';
      throw error;
    }
  }

  async function signIn(email, password, owner) {
    const result = await authResult(verification.signInWithPassword({ email, password }));
    checkIdentity(result, email, owner);
    return saveSession(result.session);
  }

  async function resendSignUp(email) {
    await authResult(verification.resend({ email, type: 'signup' }));
  }

  async function requestPasswordReset(email) {
    recoveryRetryAfter = '';
    const { error } = await recovery.resetPasswordForEmail(email);
    if (!error) return;
    if (error.status === 429) {
      const wait = /you can only request this after (\d+) seconds?/i.exec(error.message);
      error.emailWait = wait ? Number(wait[1]) : 0;
      error.retryAfter = /^\d+$/.test(recoveryRetryAfter) ? Number(recoveryRetryAfter)
        : Math.max(0, Math.ceil((Date.parse(recoveryRetryAfter) - Date.now()) / 1000)) || 0;
    }
    throw error;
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
    const result = await authResult(verification.verifyOtp(verificationPayload(email, value, kind)));
    checkIdentity(result, email, owner);
    return saveSession(result.session);
  }

  async function resetPassword(email, value, password, owner) {
    const result = await authResult(recovery.verifyOtp(verificationPayload(email, value, 'recovery')));
    let verified = false;
    try {
      checkIdentity(result, email, owner);
      verified = true;
      await authResult(recovery.updateUser({ password }));
    } catch (error) {
      error.recoveryVerified = verified;
      throw error;
    } finally {
      await recovery.signOut({ scope: 'local' }).catch(() => {});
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
      // Storage can return HTTP 400 for a duplicate object with an underlying 409.
      const duplicate = error.bodyStatus === 409 ||
        ['KeyAlreadyExists', 'ResourceAlreadyExists', 'Duplicate', 'already_exists'].includes(error.code);
      if (error.status !== 409 && !(error.status === 400 && duplicate)) throw error;
    }
  }

  function download(path) {
    return authorized(objectPath(path).replace('/object/', '/object/authenticated/'), {
      method: 'GET', binary: true, timeout: 90000
    });
  }

  async function signOut() {
    const token = (await readSession())?.access_token;
    await remember(null);
    if (token) auth.admin.signOut(token, 'local').catch(() => {});
  }

  window.JournalSyncAPI = {
    restore, signUp, resendSignUp, signIn, requestPasswordReset, resetPassword,
    sendSignInEmail, verify, rpc, upload, download, signOut,
    closeCloud: action => authorized('/functions/v1/journal-account', { json: { action }, timeout: 90000 })
  };
})();
