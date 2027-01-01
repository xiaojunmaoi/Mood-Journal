(() => {
  'use strict';

  const keyFor = owner => `xinqing.account-profile.v1.${owner}`;
  const byId = id => document.getElementById(id);
  const emptyProfile = () => ({ title: '', avatar: '' });

  function load(owner) {
    try {
      const value = JSON.parse(localStorage.getItem(keyFor(owner)));
      const title = typeof value?.title === 'string' ? value.title.trim().slice(0, 24) : '';
      const avatar = typeof value?.avatar === 'string' && value.avatar.length < 200000 &&
        /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(value.avatar) ? value.avatar : '';
      return { title, avatar };
    } catch {
      return emptyProfile();
    }
  }

  async function makeAvatar(file, signal) {
    const { blob } = await window.PhotoTools.normalize(file, { signal });
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (signal.aborted) throw new DOMException('已取消头像处理', 'AbortError');
      const side = Math.min(image.naturalWidth, image.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256;
      const context = canvas.getContext('2d');
      if (!side || !context) throw new Error('无法处理头像，请换一张图片重试。');
      context.fillStyle = '#edf2ed';
      context.fillRect(0, 0, 256, 256);
      context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2,
        side, side, 0, 0, 256, 256);
      return canvas.toDataURL('image/jpeg', .86);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function create() {
    const form = byId('profile-form');
    const summary = byId('profile-summary');
    const profileImage = byId('profile-avatar-image');
    const draftImage = byId('profile-draft-image');
    const displayTitle = byId('profile-display-title');
    const savedTitle = byId('profile-saved-title');
    const cardEmail = byId('profile-account-email');
    const summaryEmail = byId('sync-account-email');
    const title = byId('profile-title');
    const edit = byId('profile-edit');
    const picker = byId('profile-pick-avatar');
    const file = byId('profile-file');
    const remove = byId('profile-remove-avatar');
    const saveButton = byId('profile-save');
    const status = byId('profile-status');
    let owner = null, saved = emptyProfile(), draftAvatar = '', processing = null;

    function showAvatar(image, avatar) {
      image.hidden = !avatar;
      if (avatar) image.src = avatar;
      else image.removeAttribute('src');
    }

    function previewAvatar(avatar) {
      showAvatar(profileImage, avatar);
      showAvatar(draftImage, avatar);
      remove.hidden = !avatar && !processing;
    }

    function previewTitle(value) {
      displayTitle.textContent = value.trim() || '心晴用户';
    }

    function stopProcessing() {
      processing?.abort();
      processing = null;
      saveButton.disabled = false;
    }

    function close(restoreFocus = false) {
      const wasEditing = !form.hidden;
      stopProcessing();
      form.hidden = true;
      summary.hidden = false;
      edit.setAttribute('aria-expanded', 'false');
      file.value = '';
      draftAvatar = saved.avatar;
      title.value = '';
      previewTitle(saved.title);
      savedTitle.textContent = saved.title || '未设置';
      previewAvatar(saved.avatar);
      status.textContent = '';
      if (restoreFocus && wasEditing) edit.focus({ preventScroll: true });
    }

    function setOwner(nextOwner, email) {
      cardEmail.textContent = summaryEmail.textContent = email;
      if (owner === nextOwner) return;
      owner = nextOwner;
      saved = owner ? load(owner) : emptyProfile();
      close();
      byId('account-data-actions').open = false;
    }

    edit.addEventListener('click', () => {
      if (!owner || !form.hidden) return;
      draftAvatar = saved.avatar;
      title.value = saved.title;
      status.textContent = '';
      form.hidden = false;
      edit.setAttribute('aria-expanded', 'true');
      summary.hidden = true;
      const firstControl = matchMedia('(pointer: coarse)').matches ? picker : title;
      firstControl.focus();
    });
    title.addEventListener('input', () => previewTitle(title.value));
    form.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      close(true);
    });
    byId('profile-cancel').addEventListener('click', () => close(true));
    picker.addEventListener('click', () => file.click());
    remove.addEventListener('click', () => {
      stopProcessing();
      draftAvatar = '';
      previewAvatar(draftAvatar);
      status.textContent = '保存后将移除头像。';
      picker.focus({ preventScroll: true });
    });
    file.addEventListener('change', async () => {
      const chosen = file.files[0];
      file.value = '';
      if (!chosen || !owner || form.hidden) return;
      stopProcessing();
      const request = new AbortController();
      processing = request;
      saveButton.disabled = true;
      remove.hidden = false;
      status.textContent = '正在准备头像…';
      try {
        const image = await makeAvatar(chosen, request.signal);
        if (processing !== request) return;
        draftAvatar = image;
        status.textContent = '头像已预览，保存后生效。';
      } catch (error) {
        if (processing !== request) return;
        status.textContent = error.message || '头像处理失败，请重试。';
      } finally {
        if (processing === request) {
          processing = null;
          saveButton.disabled = false;
          previewAvatar(draftAvatar);
        }
      }
    });

    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!owner || form.hidden || processing) return;
      const next = { title: title.value.trim().slice(0, 24), avatar: draftAvatar };
      try {
        if (next.title || next.avatar) localStorage.setItem(keyFor(owner), JSON.stringify(next));
        else localStorage.removeItem(keyFor(owner));
      } catch {
        status.textContent = '此设备暂时无法保存资料，请检查浏览器存储。';
        return;
      }
      saved = next;
      close(true);
      status.textContent = '资料已保存。';
    });

    return { setOwner, close };
  }

  function clear(owner) {
    try { localStorage.removeItem(keyFor(owner)); } catch { /* Best effort when local storage is unavailable. */ }
  }

  window.AccountProfile = { create, clear };
})();
