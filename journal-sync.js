(() => {
  'use strict';
  const api = window.JournalSyncAPI;
  const Store = window.JournalStore;
  const byId = id => document.getElementById(id);

  function create({ refresh, changeScope, toast }) {
    if (!api) return { start: async () => {}, schedule: () => {} };
    const dialog = byId('sync-dialog');
    const emailInput = byId('sync-email');
    const codeInput = byId('sync-code');
    const status = byId('sync-status');
    let user, account, enabled = false, running, timer, requested = false;
    let busy = false, sentTo, action, requiresLogin = false, guestCount = 0;

    function message(text) {
      status.textContent = text;
      byId('album-sync-status').textContent = text;
      if (enabled) byId('sync-privacy-note').textContent = text;
    }

    function render() {
      const verifying = !user || requiresLogin || Boolean(action);
      byId('sync-auth').hidden = !verifying;
      byId('sync-code-form').hidden = !verifying || !sentTo;
      byId('sync-account-email').textContent = user?.email || '';
      byId('sync-session').hidden = !user || verifying;
      byId('sync-enable').hidden = enabled;
      byId('sync-now').hidden = !enabled;
      byId('sync-guest').hidden = !guestCount;
      byId('sync-guest').textContent = `上传本机 ${guestCount} 篇日记`;
      byId('sync-privacy-note').textContent = enabled
        ? status.textContent
        : '日记保存在本机，可选择登录同步。';
      emailInput.readOnly = Boolean(user);
      dialog.querySelectorAll('button[data-sync-action]').forEach(button => { button.disabled = busy; });
    }

    async function select(owner) {
      account = Store.selectAccount(owner);
      await changeScope(owner);
    }

    async function start() {
      try {
        user = await api.restore();
        if (user) {
          const state = await Store.account(user.id).state();
          if (state) {
            enabled = state.enabled;
            await select(user.id);
          }
        }
        message(enabled ? '正在准备同步…' : '本机记录');
        schedule();
      } catch {
        message('登录会话暂未恢复，请重新登录。');
      }
      byId('journal-sync-button').hidden = false;
      render();
    }

    function schedule(localChange) {
      if (!account || !enabled || requiresLogin) return;
      if (localChange === true) message('已保存到本机 · 待同步');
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
      const state = await local.state();
      if (!state?.enabled) return;
      if (remote.deleted) {
        await local.erase();
        await api.signOut();
        user = null;
        enabled = false;
        await select(null);
        message('账号已注销。');
        return;
      }
      if (remote.blocked) {
        message('云端正在清理，等清理完成后再同步。');
        return;
      }
      if (state.epoch !== remote.epoch) {
        await local.configure(remote.epoch, false);
        enabled = false;
        await refresh();
        message('云端日记已清空。请确认后重新开启同步。');
        return;
      }
      const epoch = state.epoch;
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

      let after = state.cursor;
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
      message(requested || await local.pending() ? '日记待同步' : '已同步');
    }

    function sync() {
      if (!user || !account || !enabled || busy || requiresLogin) return Promise.resolve();
      if (running) { requested = true; return running; }
      const owner = user.id;
      const local = account;
      message('正在同步…');
      requested = false;
      const work = () => syncAccount(owner, local);
      running = Promise.resolve().then(() => navigator.locks
        ? navigator.locks.request('xinqing-journal-' + owner, work)
        : work()).catch(error => {
        if (error.reauthenticate) requiresLogin = true;
        message(requiresLogin ? '请重新验证账号，待同步日记仍保存在本机。'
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
      try { await running; await work(); }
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
      codeInput.value = '';
      emailInput.value = user?.email || '';
    }

    byId('journal-sync-button').addEventListener('click', async () => {
      if (user) emailInput.value = user.email;
      guestCount = (await Store.listGuest().catch(() => [])).length;
      render();
      dialog.showModal();
    });
    byId('sync-close').addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => { resetVerification(); render(); });

    byId('sync-email-form').addEventListener('submit', event => {
      event.preventDefault();
      const email = emailInput.value.trim();
      if (!email) return;
      perform(async () => {
        await api.sendSignInEmail(email, !user);
        sentTo = email;
        message('登录邮件已发送，请查看邮箱。');
        render();
        codeInput.focus();
      }, error => error.status === 429 ? '请求太频繁，请稍后再发送。' : '登录邮件发送失败，请确认邮箱及网络后重试。');
    });

    byId('sync-code-form').addEventListener('submit', event => {
      event.preventDefault();
      if (!sentTo) return;
      perform(async () => {
        user = await api.verify(sentTo, codeInput.value.trim(), user?.id);
        requiresLogin = false;
        if (action) {
          const result = await api.closeCloud(action);
          if (action === 'delete') {
            await Store.account(user.id).erase();
            await api.signOut();
            user = null;
            enabled = false;
            await select(null);
            message('账号已注销。');
          } else {
            await Store.account(user.id).configure(result.epoch, false);
            enabled = false;
            await refresh();
            message('云端日记已清空。');
          }
        } else {
          const state = await Store.account(user.id).state();
          if (state) {
            enabled = state.enabled;
            await select(user.id);
          }
          message(enabled ? '正在准备同步…' : '已登录，请确认开启同步。');
        }
        resetVerification();
      }, error => error.code === 'cleanup_incomplete'
        ? '清理尚未完成，请重新验证邮箱并重试。' : '操作未完成，请核对验证码或登录链接后重试。');
    });

    byId('sync-enable').addEventListener('click', () => perform(async () => {
      const state = await api.rpc('journal_sync_status');
      if (state.blocked) { message('云端正在清理，请完成清理后重试。'); return; }
      await Store.account(user.id).configure(state.epoch);
      enabled = true;
      await select(user.id);
      message('正在准备同步…');
    }, () => '暂未开启同步，请检查网络后重试。'));

    byId('sync-guest').addEventListener('click', () => perform(async () => {
      const records = await Store.listGuest();
      const photos = records.reduce((total, entry) => total + entry.photos.length, 0);
      if (!window.confirm(`将本机 ${records.length} 篇日记、${photos} 张照片上传到当前账号？`)) return;
      const state = await api.rpc('journal_sync_status');
      if (state.blocked) { message('云端正在清理，请完成清理后重试。'); return; }
      const local = Store.account(user.id);
      await local.configure(state.epoch);
      const result = await local.importRecords(records);
      enabled = true;
      await select(user.id);
      if (result.added) toast(`已加入 ${result.added} 篇日记，等待同步。`);
      message(result.added ? '日记待同步' : '这些日记已存在。');
    }, () => '本机日记暂未加入同步，请重试。'));

    byId('sync-now').addEventListener('click', sync);
    byId('sync-sign-out').addEventListener('click', () => perform(async () => {
      if (await account?.pending() &&
          !window.confirm('还有待同步的日记，退出后下次登录此账号可继续。确定退出？')) return;
      await api.signOut();
      user = null;
      enabled = false;
      requiresLogin = false;
      await select(null);
      message('已退出账号');
    }, () => '退出失败，请重试。'));

    for (const [id, next, prompt] of [
      ['sync-clear', 'clear', '清空云端日记和照片？可以先导出账号日记。'],
      ['sync-delete', 'delete', '注销账号并删除云端日记和照片？可以先导出账号日记。']
    ]) {
      byId(id).addEventListener('click', () => {
        if (!window.confirm(prompt)) return;
        action = next;
        emailInput.value = user.email;
        message('请验证邮箱后确认这一操作。');
        render();
      });
    }

    window.addEventListener('online', () => schedule());
    document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule(); });
    if (window.Capacitor?.getPlatform() === 'android') {
      window.Capacitor.registerPlugin('App').addListener('appStateChange', ({ isActive }) => {
        if (isActive) schedule();
      }).catch(() => {});
    }
    setInterval(() => { if (!document.hidden && !running) schedule(); }, 20000);
    return { start, schedule };
  }

  window.JournalSync = { create };
})();
