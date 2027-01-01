(() => {
  'use strict';
  const api = window.JournalSyncAPI;
  const Store = window.JournalStore;
  const RECOVERY_RESEND_INTERVAL = 60;
  const RECOVERY_QUOTA_RETRY_INTERVAL = 5 * 60;
  const byId = id => document.getElementById(id);
  const withAccountLock = (owner, work) => navigator.locks
    ? navigator.locks.request('xinqing-journal-' + owner, work)
    : work();

  function create({ refresh, changeScope, toast, goto }) {
    if (!api) return { start: async () => {}, schedule: () => {}, open: () => {}, beforeLeave: () => true, needsSignIn: () => false };
    const panel = byId('page-account');
    const accountLink = byId('journal-sync-button');
    const emailInput = byId('sync-email');
    const passwordInput = byId('sync-password');
    const passwordToggle = byId('sync-password-toggle');
    const codeInput = byId('sync-code');
    const emailSubmit = byId('sync-email-submit');
    const recoveryCode = byId('sync-recovery-code');
    const recoverySend = byId('sync-recovery-send');
    const recoveryNotice = byId('sync-recovery-error');
    const resendButton = byId('sync-resend');
    const useRecoveryMail = byId('sync-use-recovery-mail');
    const status = byId('sync-status');
    const albumStatus = byId('album-sync-status');
    const privacyNote = byId('sync-privacy-note');
    const profile = window.AccountProfile.create();
    let user, account, running, timer, requested = false;
    let busy = false, sentTo, action, authMode = 'login', requiresLogin = false, guestCount = 0;
    const recoveryWaitUntil = new Map();
    let recoveryTimer;

    function message(text) {
      status.textContent = text;
    }

    function showRecoveryNotice(text = '') {
      recoveryNotice.hidden = !text;
      recoveryNotice.textContent = text;
    }

    function syncMessage(text) {
      if (albumStatus.textContent !== text) albumStatus.textContent = text;
      privacyNote.textContent = account ? text : '日记保存在本机。';
    }

    function render() {
      const signedIn = Boolean(user && !requiresLogin);
      const verifying = !signedIn || Boolean(action);
      const signingUp = authMode === 'signup';
      const recovering = authMode === 'recovery';
      const canVerifyRecovery = recovering && Boolean(sentTo);
      const settingPassword = signingUp || recovering;
      document.body.dataset.accountView = verifying ? 'auth' : 'session';
      accountLink.textContent = signedIn ? '账号' : '登录';
      byId('sync-title').textContent = action ? '确认账号操作' : signedIn ? '账号'
        : { login: '登录', signup: '创建账号', recovery: '找回密码' }[authMode];
      byId('sync-auth').hidden = !verifying;
      byId('sync-email-form').hidden = Boolean(sentTo) && !recovering;
      byId('sync-password-row').hidden = Boolean(action);
      byId('sync-password-label').textContent = recovering ? '新密码' : '密码';
      byId('sync-password-help').hidden = !settingPassword;
      byId('sync-forgot').hidden = settingPassword;
      emailSubmit.textContent = action ? '发送验证邮件' : recovering ? '重置密码'
        : signingUp ? '创建账号' : '登录';
      byId('sync-recovery-fields').hidden = !recovering;
      recoveryCode.disabled = !canVerifyRecovery;
      recoveryCode.required = canVerifyRecovery;
      byId('sync-recovery-code-help').textContent = canVerifyRecovery
        ? '输入邮件中的验证码，或粘贴邮件里的重置链接地址。'
        : '发送验证码后，可在此输入。';
      useRecoveryMail.hidden = !recovering || canVerifyRecovery;
      byId('sync-code-form').hidden = !verifying || !sentTo || recovering;
      byId('sync-create-account').hidden = Boolean(user || sentTo || action || authMode !== 'login');
      byId('sync-back-login').hidden = Boolean(action || authMode === 'login');
      resendButton.hidden = !sentTo || recovering;
      byId('sync-session').hidden = verifying;
      profile.setOwner(verifying ? null : user.id, verifying ? '' : user.email || '');
      byId('sync-guest').hidden = !guestCount;
      byId('sync-guest').textContent = `上传本机 ${guestCount} 篇日记`;
      byId('sync-return').hidden = verifying;
      byId('sync-cancel').hidden = !action;
      emailInput.readOnly = Boolean(user) || (recovering && busy);
      passwordInput.readOnly = recovering && busy;
      passwordInput.required = !action;
      passwordInput.minLength = settingPassword ? 8 : 0;
      passwordInput.autocomplete = settingPassword ? 'new-password' : 'current-password';
      panel.querySelectorAll('button[data-sync-action]').forEach(button => { button.disabled = busy; });
      emailSubmit.disabled = busy || (recovering && !canVerifyRecovery);
      renderRecoveryWait();
    }

    function recoveryWait(email) {
      const deadline = Math.max(recoveryWaitUntil.get(email.toLowerCase()) || 0, recoveryWaitUntil.get('') || 0);
      return Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    }

    function setRecoveryWait(email, seconds) {
      const now = Date.now();
      for (const [key, deadline] of recoveryWaitUntil) {
        if (deadline <= now) recoveryWaitUntil.delete(key);
      }
      recoveryWaitUntil.set(email.toLowerCase(), now + seconds * 1000);
    }

    function renderRecoveryWait() {
      clearTimeout(recoveryTimer);
      const seconds = authMode === 'recovery' ? recoveryWait(sentTo || emailInput.value.trim()) : 0;
      recoverySend.disabled = busy || seconds > 0;
      recoverySend.textContent = seconds ? `发送验证码（${seconds}s）` : sentTo ? '重新发送' : '发送验证码';
      if (seconds) recoveryTimer = setTimeout(renderRecoveryWait, 1000);
    }

    async function select(owner) {
      account = Store.selectAccount(owner);
      await changeScope(owner);
    }

    async function start() {
      message('');
      try {
        user = await api.restore();
        if (user) await select(user.id);
        syncMessage(account ? '日记待同步' : '');
        schedule();
      } catch {
        message('登录会话暂未恢复，请重新登录。');
      }
      accountLink.hidden = false;
      render();
    }

    function schedule(localChange) {
      if (!account || requiresLogin) return;
      if (localChange === true) syncMessage('已保存到本机 · 待同步');
      if (navigator.onLine === false) return;
      clearTimeout(timer);
      timer = setTimeout(() => sync(), 200);
    }

    async function hydrate(owner, epoch, change, local) {
      if (!change.entry) return { id: change.id, version: change.version, entry: null };
      const cached = new Map((await local.entry(change.id))?.photos.map(photo => [photo.id, photo.blob]));
      const photos = [];
      for (const photo of change.entry.photos) {
        const blob = cached.get(photo.id) || await api.download([owner, epoch, photo.id].join('/'));
        if (!/^image\/(jpeg|png|webp)$/.test(blob.type) || !blob.size) {
          throw new Error('云端照片文件无效。');
        }
        photos.push({ ...photo, blob });
      }
      return { id: change.id, version: change.version, entry: Journal.createEntry({ ...change.entry, photos }) };
    }

    async function push(owner, epoch, operation) {
      let entry = null;
      if (operation.entry) {
        const photos = [];
        for (const photo of operation.entry.photos) {
          await api.upload([owner, epoch, photo.id].join('/'), photo);
          const { id, name, width, height } = photo;
          photos.push({ id, name, width, height });
        }
        entry = { ...operation.entry, photos };
      }
      return api.rpc('journal_sync_push', {
        p_epoch: epoch, p_id: operation.id, p_version: operation.version,
        p_base: operation.base, p_entry: entry
      });
    }

    async function syncAccount(owner, local) {
      const remote = await api.rpc('journal_sync_status');
      if (remote.deleted) {
        await local.erase();
        await api.signOut();
        window.AccountProfile.clear(owner);
        user = null;
        resetVerification();
        await select(null);
        message('账号已注销。');
        syncMessage('');
        goto('account');
        return;
      }
      if (remote.blocked) {
        syncMessage('云端正在清理，完成后自动同步。');
        return;
      }
      const state = await local.state();
      const epoch = remote.epoch;
      if (state?.epoch !== epoch && await local.configure(epoch)) {
        await refresh();
        toast('云端日记已清空。未同步的日记保留在本机。');
      }
      for (let count = 0; count < 32; count++) {
        const operation = await local.next();
        if (!operation) break;
        const result = await push(owner, epoch, operation);
        if (result.status === 'reset') { requested = true; return; }
        if (result.status === 'conflict') {
          const change = await hydrate(owner, epoch, { id: operation.id, ...result }, local);
          const recovered = await local.conflict(operation, change);
          await refresh();
          if (recovered) toast('发现两端编辑冲突，已在本机保留副本。');
          else toast('这篇日记已在另一端更新，请核对后再删除。');
        } else if (result.status === 'ok') {
          await local.acknowledge(operation);
        } else {
          throw new Error('未识别的同步结果。');
        }
      }
      if (await local.pending()) { requested = true; return; }

      let after = state?.epoch === epoch ? state.cursor : 0;
      for (let page = 0; page < 4; page++) {
        const batch = await api.rpc('journal_sync_pull', { p_epoch: epoch, p_after: after });
        if (batch.status === 'reset') { requested = true; return; }
        if (!batch.changes.length) break;
        for (const row of batch.changes) {
          const change = await hydrate(owner, epoch, row, local);
          if (!await local.apply(change, row.cursor, epoch)) { requested = true; return; }
          after = row.cursor;
        }
        await refresh();
        if (batch.changes.length < 24) break;
        if (page === 3) requested = true;
      }
      syncMessage(requested || await local.pending() ? '日记待同步' : '已同步');
    }

    function sync() {
      if (!user || !account || busy || requiresLogin) return Promise.resolve();
      if (running) { requested = true; return running; }
      const owner = user.id;
      const local = account;
      requested = false;
      running = Promise.resolve().then(() => withAccountLock(owner, () => syncAccount(owner, local))).catch(error => {
        if (error.reauthenticate) {
          requiresLogin = true;
          message('登录已失效，请重新登录。');
        }
        syncMessage(requiresLogin ? '请重新登录，待同步日记仍保存在本机。'
          : navigator.onLine === false ? '已保存到本机 · 待同步' : '同步失败，待同步日记仍保存在本机。');
      }).finally(() => {
        running = null;
        render();
        if (requested) schedule();
      });
      return running;
    }

    async function perform(work, onError) {
      if (busy) return;
      busy = true;
      render();
      try { await running; return await work(); }
      catch (error) { message(onError(error)); }
      finally {
        busy = false;
        render();
        schedule();
      }
    }

    function resetVerification() {
      sentTo = null;
      action = null;
      authMode = 'login';
      codeInput.value = '';
      recoveryCode.value = '';
      showRecoveryNotice();
      passwordInput.value = '';
      setPasswordVisibility(false);
    }

    function setPasswordVisibility(visible) {
      passwordInput.type = visible ? 'text' : 'password';
      passwordToggle.setAttribute('aria-pressed', String(visible));
    }

    passwordToggle.addEventListener('click', () => {
      setPasswordVisibility(passwordInput.type === 'password');
    });
    emailInput.addEventListener('input', () => {
      if (authMode === 'recovery' && sentTo && emailInput.value.trim().toLowerCase() !== sentTo.toLowerCase()) {
        sentTo = null;
        recoveryCode.value = '';
        message('请用新填写的邮箱验证后再重置密码。');
        render();
      } else renderRecoveryWait();
    });

    async function open() {
      if (user) emailInput.value = user.email;
      guestCount = (await Store.listGuest().catch(() => [])).length;
      render();
    }

    function beforeLeave() {
      if (busy) return false;
      profile.close();
      resetVerification();
      message(requiresLogin ? '登录已失效，请重新登录。' : '');
      render();
      return true;
    }

    byId('sync-cancel').addEventListener('click', beforeLeave);

    for (const [id, mode] of [['sync-create-account', 'signup'], ['sync-forgot', 'recovery'], ['sync-back-login', 'login']]) {
      byId(id).addEventListener('click', () => {
        resetVerification();
        authMode = mode;
        message('');
        render();
        emailInput.focus();
      });
    }

    async function signedIn(profile) {
      user = profile;
      requiresLogin = false;
      await select(user.id);
      resetVerification();
      message('已登录。');
      syncMessage('日记待同步');
      return true;
    }

    function sendError(error) {
      if (error.status === 429) return '请求太频繁，请稍后再试。';
      if (error.code === 'weak_password') return '请选择更长、更难猜的密码。';
      if (error.code === 'email_confirmation_disabled') return '注册暂不可用，邮箱确认服务尚未启用。';
      return '邮件操作未完成，请核对邮箱或稍后重试。';
    }

    async function sendRecovery(email) {
      await api.requestPasswordReset(email);
      setRecoveryWait(email, RECOVERY_RESEND_INTERVAL);
    }

    function recoverySendError(error, email) {
      if (error.status !== 429) return sendError(error);
      const outOfQuota = error.code === 'over_email_send_rate_limit' && !error.emailWait;
      if (outOfQuota) {
        const wait = Math.max(error.retryAfter || 0, RECOVERY_QUOTA_RETRY_INTERVAL);
        setRecoveryWait('', wait);
        const retry = wait === RECOVERY_QUOTA_RETRY_INTERVAL ? '请在 5 分钟后重试。' : '请在按钮倒计时结束后重试。';
        showRecoveryNotice(`邮件发送额度已用完。${retry}已有邮件仍可用于验证。`);
        return '';
      }
      const wait = Math.max(error.retryAfter, error.emailWait) || RECOVERY_RESEND_INTERVAL;
      setRecoveryWait(email, wait);
      return error.emailWait ? '距离上次发送邮件太近。' : sendError(error);
    }

    function showVerification(email) {
      sentTo = email;
      codeInput.value = '';
      message('请查收邮箱验证邮件。');
      render();
      codeInput.focus();
    }

    function openRecoveryCode(email, instruction) {
      sentTo = email;
      recoveryCode.value = '';
      message(instruction);
      render();
      recoveryCode.focus();
    }

    for (const button of [recoverySend, useRecoveryMail]) {
      button.addEventListener('click', () => {
        const email = emailInput.value.trim();
        const sending = button === recoverySend;
        if (busy || !emailInput.reportValidity() || !passwordInput.reportValidity()) return;
        if (!sending) return openRecoveryCode(email, '请使用已收到的重置邮件完成验证。');
        if (recoveryWait(email)) return;
        showRecoveryNotice();
        setPasswordVisibility(false);
        return perform(async () => {
          await sendRecovery(email);
          openRecoveryCode(email, '如果邮箱已注册，请查收重置邮件，并在本页输入验证码。');
        }, error => recoverySendError(error, email));
      });
    }

    byId('sync-email-form').addEventListener('submit', async event => {
      event.preventDefault();
      const email = emailInput.value.trim();
      if (busy || !email) return;
      const password = passwordInput.value;
      setPasswordVisibility(false);
      if (authMode === 'recovery') {
        const proof = recoveryCode.value.trim();
        if (!sentTo || sentTo.toLowerCase() !== email.toLowerCase() || !proof) return;
        return perform(async () => {
          await api.resetPassword(email, proof, password, user?.id);
          resetVerification();
          message('密码已重置，请用新密码登录。');
        }, error => {
          if (!error.recoveryVerified) return verificationError(error);
          resetVerification();
          authMode = 'recovery';
          return error.code === 'weak_password' || error.code === 'same_password'
            ? '请填写符合要求且与旧密码不同的新密码，再发送验证码。'
            : '暂时无法确认新密码是否已保存。请尝试用新密码登录，或重新发送验证码。';
        });
      }
      passwordInput.value = '';
      const loggedIn = await perform(async () => {
        if (action) await api.sendSignInEmail(email, false);
        else if (authMode === 'signup') await api.signUp(email, password);
        else return signedIn(await api.signIn(email, password, user?.id));
        showVerification(email);
      }, error => {
        if (action || authMode !== 'login' || error.status === 429) return sendError(error);
        if (error.code === 'email_not_confirmed') return '请先验证邮箱，再登录。';
        if (error.status === 400 || error.status === 401) return '邮箱或密码有误，请重试。';
        return '登录暂未完成，请检查网络后重试。';
      });
      if (loggedIn) goto('today');
    });

    resendButton.addEventListener('click', () => perform(async () => {
      if (action) await api.sendSignInEmail(sentTo, false);
      else await api.resendSignUp(sentTo);
      showVerification(sentTo);
    }, sendError));

    function verificationError(error) {
      if (error.code === 'cleanup_incomplete') return '清理尚未完成，请重新验证邮箱并重试。';
      if (error.code === 'weak_password' || error.status === 429) return sendError(error);
      return '操作未完成，请核对验证码，或重新发送验证邮件后再试。';
    }

    byId('sync-code-form').addEventListener('submit', async event => {
      event.preventDefault();
      if (!sentTo || authMode === 'recovery') return;
      const proof = codeInput.value.trim();
      const loggedIn = await perform(async () => {
        if (action) {
          user = await api.verify(sentTo, proof, user.id);
          requiresLogin = false;
          await withAccountLock(user.id, async () => {
            const result = await api.closeCloud(action);
            if (action === 'delete') {
              await account.erase();
              await api.signOut();
              window.AccountProfile.clear(user.id);
              user = null;
              emailInput.value = '';
              await select(null);
              message('账号已注销。');
              syncMessage('');
            } else {
              await account.configure(result.epoch);
              await refresh();
              message('云端日记已清空。');
            }
          });
        } else {
          return signedIn(await api.verify(sentTo, proof, undefined, 'signup'));
        }
        resetVerification();
      }, verificationError);
      if (loggedIn) goto('today');
    });

    byId('sync-guest').addEventListener('click', () => perform(async () => {
      const records = await Store.listGuest();
      const photos = records.reduce((total, entry) => total + entry.photos.length, 0);
      if (!window.confirm(`将本机 ${records.length} 篇日记、${photos} 张照片上传到当前账号？`)) return;
      const result = await account.importRecords(records);
      await refresh();
      if (result.added) syncMessage('已保存到本机 · 待同步');
      message(result.added ? `已加入 ${result.added} 篇日记，等待同步。` : '这些日记已存在。');
    }, () => '本机日记暂未加入同步，请重试。'));

    byId('sync-sign-out').addEventListener('click', () => perform(async () => {
      if (await account?.pending() &&
          !window.confirm('还有待同步的日记，退出后下次登录此账号可继续。确定退出？')) return;
      await api.signOut();
      user = null;
      requiresLogin = false;
      resetVerification();
      emailInput.value = '';
      await select(null);
      message('已退出账号');
      syncMessage('');
    }, () => '退出失败，请重试。'));

    for (const [id, next, prompt] of [
      ['sync-clear', 'clear', '清空云端日记和照片？可以先导出账号日记。'],
      ['sync-delete', 'delete', '注销账号并删除云端日记和照片？可以先导出账号日记。']
    ]) {
      byId(id).addEventListener('click', () => {
        if (!window.confirm(prompt)) return;
        resetVerification();
        action = next;
        emailInput.value = user.email;
        message('请验证邮箱后确认这一操作。');
        render();
      });
    }

    window.addEventListener('online', () => schedule());
    window.addEventListener('focus', () => schedule());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
    if (window.Capacitor?.getPlatform() === 'android') {
      window.Capacitor.registerPlugin('App').addListener('appStateChange', ({ isActive }) => {
        if (isActive) schedule();
      }).catch(() => {});
    }
    setInterval(() => { if (!document.hidden && !running) schedule(); }, 20000);
    return { start, schedule, open, beforeLeave, needsSignIn: () => !user };
  }

  window.JournalSync = { create };
})();
