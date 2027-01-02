(() => {
  'use strict';
  const J = window.Journal;
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const icon = name => { const img = el('img'); img.src = `assets/icons/${name}.svg`; img.alt = ''; return img; };
  const ENTRY_KEY = 'xinqing.entries.v1', CARE_KEY = 'xinqing.care.v1';
  let entries = [], careLogs = [], demo = false, demoEntries = [...window.AlbumUI.examples(), ...J.examples()], demoCare = [], editingId = null, deletingId = null;
  let selectedMood = 0, page = 'today', toastTimeout, quickEntryId;
  let rawCorrupt = null, album, shop, sync, readyPromise, storageReady = false, writeReturn = 'album';
  const drafts = { personal: { mood: 0, tags: [], note: '' }, demo: { mood: 4, tags: ['工作'], note: '' } };
  const quickDrafts = new Map();
  let journalScope = null;
  const activityNames = { breathe: '1分钟呼吸练习', rain: '温柔雨声', noise: '白噪音', walk: '5分钟散步' };
  let activity = null, activityTimer = null;
  const care = window.CareUI.create();
  const trend = window.TrendUI.create({ data, isDemo: () => demo });
  const moodDialog = $('#mood-dialog'), moodDetailsForm = $('#mood-details-form');
  const closeMoodDialog = $('#close-mood-dialog'), confirmMoodSave = $('#confirm-mood-save'), moodSaveError = $('#mood-save-error');

  function warning(message) { $('#storage-warning').textContent = message; $('#storage-warning').hidden = false; }
  try {
    const raw = localStorage.getItem(ENTRY_KEY);
    const parsed = J.parseEntries(raw);
    entries = parsed.entries;
    if (parsed.error) { rawCorrupt = raw; warning('部分本地记录无法读取。可用记录已保留，原始数据会在下次保存时备份。'); }
    const careRaw = localStorage.getItem(CARE_KEY);
    if (careRaw) {
      const data = JSON.parse(careRaw);
      careLogs = Array.isArray(data) ? data.filter(x => x && activityNames[x.kind] && typeof x.date === 'string' && Number.isFinite(Date.parse(x.date)) && ['好一点了', '差不多', '更难受了', '未填写'].includes(x.feedback)) : [];
    }
  } catch { warning('浏览器存储暂不可用或数据格式异常。保存时会再次检查，请勿将这里作为重要记录的唯一备份。'); }

  function persist(key, value) {
    try {
      if (key === ENTRY_KEY && rawCorrupt !== null) { localStorage.setItem(`${ENTRY_KEY}.backup.${Date.now()}`, rawCorrupt); rawCorrupt = null; }
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch { warning('未能保存到浏览器，可能是存储已满或权限受限。你的输入仍保留在页面中，请先复制备份。'); return false; }
  }
  function toast(message) { clearTimeout(toastTimeout); $('#toast').textContent = message; $('#toast').hidden = false; toastTimeout = setTimeout(() => { $('#toast').hidden = true; }, 3600); }
  function data() { return demo ? demoEntries : entries; }
  function feedbackData() { return demo ? demoCare : careLogs; }
  function shortDate(value) { return new Date(value).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }); }
  function setDate() {
    const now = new Date();
    const date = $('#today-date');
    date.dateTime = J.dayKey(now);
    date.textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(now);
  }
  function tagsSelected() { return $$('#tag-options input:checked').map(input => input.value); }
  function buildForm() {
    J.moods.forEach((label, i) => {
      const wrapper = el('label', 'mood-choice');
      const input = el('input'); input.type = 'radio'; input.name = 'mood'; input.value = String(i + 1); input.setAttribute('aria-label', label);
      const face = el('span', 'mood-face'); face.dataset.moodFace = String(i + 1); face.setAttribute('aria-hidden', 'true');
      wrapper.append(input, face, el('span', 'mood-label', label));
      $('#mood-options').append(wrapper);
      input.addEventListener('change', () => { selectedMood = i + 1; $('#form-error').hidden = true; updateSuggestion(J.recommend({ mood: selectedMood, tags: tagsSelected() })); });
    });
    J.tags.forEach(tag => {
      const wrapper = el('label', 'tag-chip');
      const input = el('input'); input.type = 'checkbox'; input.value = tag;
      wrapper.append(input, el('span', '', tag)); $('#tag-options').append(wrapper);
      input.addEventListener('change', () => {
        updateMoodDetails();
        updateSuggestion(J.recommend({ mood: selectedMood || 3, tags: tagsSelected() }));
      });
    });
    $('#journal-note').addEventListener('input', updateMoodDetails);
  }
  function updateMoodDetails() {
    const note = $('#journal-note').value;
    $('#note-count').textContent = `${note.length} / 500`;
    confirmMoodSave.textContent = editingId ? '保存修改' : note.trim() || tagsSelected().length ? '保存记录' : '仅保存心情';
  }
  function setForm(entry = { mood: 0, tags: [], note: '' }) {
    quickEntryId = undefined;
    selectedMood = entry.mood;
    $$('#mood-options input').forEach(input => { input.checked = Number(input.value) === entry.mood; });
    $$('#tag-options input').forEach(input => { input.checked = entry.tags.includes(input.value); });
    $('#journal-note').value = entry.note;
    updateMoodDetails(); $('#form-error').hidden = true; $('#save-success').hidden = true;
    $('#save-entry').textContent = editingId ? '保存修改' : '保存心情';
    $('#cancel-edit').hidden = !editingId;
    updateSuggestion(entry.mood || entry.tags.length ? J.recommend(entry) : null);
  }
  function syncMoodViewport() {
    const viewport = window.visualViewport;
    if (!moodDialog.open || !viewport) return;
    moodDialog.style.setProperty('--mood-viewport-height', `${viewport.height}px`);
    moodDialog.style.setProperty('--mood-viewport-bottom', `${Math.max(0, innerHeight - viewport.height - viewport.offsetTop)}px`);
  }
  function openMoodDetails(event) {
    event.preventDefault();
    if (moodDialog.open || confirmMoodSave.disabled) return;
    if (!selectedMood) {
      $('#form-error').textContent = '先选一个最贴近此刻的心情吧。';
      $('#form-error').hidden = false;
      $('#mood-options input').focus();
      return;
    }
    $('#record-mood-face').dataset.moodFace = selectedMood;
    $('#record-mood-label').textContent = J.moods[selectedMood - 1];
    moodSaveError.hidden = true;
    moodDialog.showModal();
    moodDialog.scrollTop = 0;
    syncMoodViewport();
  }
  function dismissMoodDetails() {
    if (!confirmMoodSave.disabled) moodDialog.close();
  }
  function setMoodSaving(saving) {
    closeMoodDialog.disabled = saving;
    for (const control of moodDetailsForm.elements) control.disabled = saving;
  }
  function sameJournal(context) { return context.owner === journalScope && context.demo === demo; }
  async function saveEntry(event) {
    event.preventDefault();
    if (!moodDialog.open || confirmMoodSave.disabled) return;
    const context = { owner: journalScope, demo };
    const existing = editingId ? data().find(e => e.id === editingId) : null;
    const wasEditing = Boolean(editingId);
    moodSaveError.hidden = true;
    setMoodSaving(true);
    let entry, errorMessage;
    try {
      entry = J.createEntry({ ...existing, id: existing?.id || quickEntryId, mood: selectedMood, tags: tagsSelected(), note: $('#journal-note').value, updatedAt: new Date().toISOString() });
      quickEntryId = entry.id;
      await saveRecord(entry, undefined, existing?.syncVersion, context);
    } catch (error) {
      errorMessage = `未能保存：${error.message} 输入已保留，请重试。`;
    } finally {
      setMoodSaving(false);
    }
    if (!sameJournal(context)) return;
    if (errorMessage) {
      moodSaveError.textContent = errorMessage;
      moodSaveError.hidden = false;
      if (moodDialog.open) confirmMoodSave.focus();
      return;
    }
    moodDialog.close();
    editingId = null; setForm(); updateSuggestion(J.recommend(entry)); renderData();
    $('#save-success').textContent = demo ? '示例已更新，个人手帐没有改变。' : wasEditing ? '修改已保存。每一种感受，都值得被认真对待。' : '已记下你的感受。现在，给自己留一点时间吧。';
    $('#save-success').hidden = false;
    toast(demo ? '已保存到示例手帐' : wasEditing ? '日记已更新' : '这一刻，已经好好收下了。');
  }
  function updateSuggestion(kind) {
    const label = { breathe: '呼吸练习', rain: '听自然声', noise: '听自然声', walk: '散步建议' }[kind];
    $('#home-care-suggestion').textContent = label ? `建议 · ${label}` : '';
  }
  async function refreshRecords() { if (storageReady) entries = await window.JournalStore.list(); renderData(); }
  async function changeJournalScope(owner) {
    if (owner !== journalScope) {
      moodDialog.close();
      if (!demo) drafts.personal = { mood: selectedMood, tags: tagsSelected(), note: $('#journal-note').value, editingId };
      quickDrafts.set(journalScope, drafts.personal);
      drafts.personal = quickDrafts.get(owner) || { mood: 0, tags: [], note: '' };
      journalScope = owner;
      if (!demo) {
        editingId = drafts.personal.editingId || null;
        setForm(drafts.personal);
      }
    }
    await refreshRecords();
  }
  async function saveRecord(entry, draftKey, expectedVersion, context) {
    await readyPromise;
    if (context && !sameJournal(context)) throw new Error('当前手帐已切换，请重新打开补充记录。');
    let id = entry.id;
    if (demo) { demoEntries = data().some(e => e.id === entry.id) ? data().map(e => e.id === entry.id ? entry : e) : [...data(), entry]; }
    else {
      if (!storageReady) throw new Error('本机数据库暂不可用');
      id = await window.JournalStore.save(entry, draftKey, expectedVersion) || entry.id;
      entries = await window.JournalStore.list();
      sync.schedule(true);
    }
    renderData();
    return id;
  }
  async function removeRecord(id, expectedVersion, context) {
    await readyPromise;
    if (!sameJournal(context)) {
      throw new Error('当前手帐已切换，请重新选择要删除的日记。');
    }
    if (demo) demoEntries = data().filter(e => e.id !== id);
    else {
      if (!storageReady) throw new Error('本机数据库暂不可用');
      await window.JournalStore.remove(id, expectedVersion);
      entries = await window.JournalStore.list();
      sync.schedule(true);
    }
    // The caller navigates away before re-rendering a removed detail.
  }
  async function setRecordPlace(id, place, context) {
    await readyPromise;
    if (!sameJournal(context)) throw new Error('当前手帐已切换，请重新打开记录。');
    if (demo) demoEntries = demoEntries.map(entry => entry.id === id ? { ...entry, place } : entry);
    else {
      if (!storageReady) throw new Error('本机数据库暂不可用');
      await window.JournalStore.setPlace(id, place);
      entries = await window.JournalStore.list();
      sync.schedule(true);
    }
    renderData();
  }
  async function changePage(next) {
    await readyPromise;
    trend.closeMenus();
    next = /^(today|review|care|album|footprints(?:\/[\w-]{1,80})?|account|write|drinks|drink-write|drink\/[^/]+|drink-edit\/[^/]+|entry\/[^/]+|edit\/[^/]+)$/.test(next) ? next : 'today';
    if (sync.needsSignIn() && next !== 'account') {
      history.replaceState(null, '', '#account');
      next = 'account';
    }
    if (page === 'account' && next !== page && !sync.beforeLeave()) { history.replaceState(null, '', '#account'); return; }
    if (album && !await album.beforeLeave(next)) { history.replaceState(null, '', `#${page}`); return; }
    if (shop && !await shop.beforeLeave(next)) { history.replaceState(null, '', `#${page}`); return; }
    $('#save-success').hidden = true;
    if (page === 'today' && next !== 'today') {
      moodDialog.close();
      care.stopFocus();
    }
    page = next;
    const surface = next === 'drink-write' || next.startsWith('drink-edit/') ? 'drink-editor' : next.startsWith('drink/') ? 'drink-detail' : next === 'write' || next.startsWith('edit/') ? 'editor' : next.startsWith('entry/') ? 'entry' : next.split('/')[0] === 'footprints' ? 'album' : next;
    const nav = ['drinks', 'drink-detail', 'drink-editor'].includes(surface) ? 'care' : ['editor', 'entry'].includes(surface) ? 'album' : surface;
    document.body.dataset.surface = surface;
    $$('.page').forEach(section => { section.hidden = section.id !== `page-${surface}`; });
    $$('.main-nav a').forEach(link => { const active = link.dataset.page === nav; link.classList.toggle('active', active); if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current'); });
    if (surface === 'account') $('#journal-sync-button').setAttribute('aria-current', 'page');
    else $('#journal-sync-button').removeAttribute('aria-current');
    document.title = `${{ today: '今日心情', review: '情绪回顾', care: '解忧杂货店', drinks: '骏马特调', 'drink-detail': '酒单详情', 'drink-editor': '收录一杯', album: '我的手帐', account: '账号', editor: '写日记', entry: '日记' }[surface]} · 心晴`;
    if (album) { try { await album.route(next); await shop?.route(next); } catch (error) { toast(`页面暂未准备好：${error.message}`); } }
    if (surface === 'account' && page === 'account') {
      await sync.open();
      if (page === 'account') $('#sync-title').focus({ preventScroll: true });
    }
    renderData();
  }
  function goto(next) { if (next === 'write') writeReturn = page === 'today' || page.split('/')[0] === 'footprints' ? page : 'album'; if (location.hash === `#${next}`) changePage(next); else location.hash = next; window.scrollTo({ top: 0, behavior: 'instant' }); }
  function bindSectionSwipe() {
    const sections = $$('.main-nav a[data-page]').map(link => link.dataset.page);
    const content = $('#main');
    const mobile = matchMedia('(max-width: 740px), (hover: none) and (pointer: coarse)');
    const localControls = 'a, button, input, select, textarea, label, summary, [contenteditable], .album-row, #home-care-stage, .chart-wrap';
    let swipe = null;

    window.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch') return;
      swipe = null;
      if (!event.isPrimary || !mobile.matches || !content.contains(event.target) ||
          event.target.closest(localControls) || $('dialog[open]')) return;

      const index = sections.indexOf(page === 'drinks' ? 'care' : page);
      const width = document.documentElement.clientWidth;
      // Leave the edges available for the phone's back gesture.
      if (index < 0 || event.clientX < 24 || event.clientX > width - 24) return;
      swipe = { id: event.pointerId, x: event.clientX, y: event.clientY, index, page, hash: location.hash };
    });
    window.addEventListener('pointermove', event => {
      if (event.pointerId !== swipe?.id) return;
      const vertical = Math.abs(event.clientY - swipe.y);
      if (vertical > 16 && vertical >= Math.abs(event.clientX - swipe.x)) swipe = null;
    });
    window.addEventListener('pointercancel', event => {
      if (event.pointerId === swipe?.id) swipe = null;
    });
    window.addEventListener('pointerup', event => {
      if (event.pointerId !== swipe?.id) return;
      const start = swipe;
      swipe = null;
      if (page !== start.page || location.hash !== start.hash || $('dialog[open]') ||
          window.getSelection()?.isCollapsed === false) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const next = sections[start.index + (dx < 0 ? 1 : -1)];
      if (next) goto(next);
    });
  }
  function toggleDemo() {
    if (['editor', 'drink-editor'].includes(document.body.dataset.surface)) { toast('先保存或退出当前编辑，再切换示例。'); return; }
    moodDialog.close();
    drafts[demo ? 'demo' : 'personal'] = { mood: selectedMood, tags: tagsSelected(), note: $('#journal-note').value, editingId };
    demo = !demo;
    editingId = drafts[demo ? 'demo' : 'personal'].editingId || null;
    if (editingId && !data().some(entry => entry.id === editingId)) editingId = null;
    $('#demo-banner').hidden = !demo;
    setForm(drafts[demo ? 'demo' : 'personal']);
    updateSuggestion(J.recommend({ mood: selectedMood || 3, tags: tagsSelected() }));
    renderData(); toast(demo ? '进入示例手帐，不影响个人记录' : '已回到你的手帐');
  }
  function emptyState(title, copy, action) {
    const wrap = el('div', 'empty-state'); wrap.append(icon('notebook'), el('h3', '', title), el('p', '', copy));
    if (action) { const button = el('button', 'button outline', '记下此刻的心情'); button.type = 'button'; button.addEventListener('click', () => goto('today')); wrap.append(button); }
    return wrap;
  }
  function renderCareHistory() {
    const list = $('#care-history-list'); list.replaceChildren();
    if (!feedbackData().length) { list.append(emptyState('给自己留一点时间，就很好。', demo ? '在示例中也可以体验一次练习，反馈不会写入个人记录。' : '完成一项小练习后，这里会收好你的关怀记录。', false)); return; }
    [...feedbackData()].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 12).forEach(item => {
      const row = el('div', 'care-history-row'); row.append(el('span', '', item.kind === 'noise' && window.CareUI.sounds[item.sound] ? `白噪音 · ${window.CareUI.sounds[item.sound].name}` : activityNames[item.kind]), el('span', 'care-feedback-label', item.feedback), el('time', 'date', shortDate(item.date))); list.append(row);
    });
  }
  function renderData() {
    setDate(); $('#home-data-label').textContent = $('#review-data-label').textContent = demo ? '示例数据' : '我的记录';
    renderCareHistory(); album?.render(); shop?.render();
    trend.render();
  }

  function cleanupActivity() {
    clearInterval(activityTimer); activityTimer = null;
    care.stopFocus();
    care.stopSound();
  }
  function control(text, className, handler) { const button = el('button', `button ${className}`, text); button.type = 'button'; button.addEventListener('click', handler); return button; }
  function clockText(seconds) { return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`; }
  function elapsed() { return activity.elapsed + (activity.running ? Date.now() - activity.started : 0); }
  function updateTimer() {
    if (!activity || activity.kind === 'noise') return;
    const milliseconds = elapsed(), seconds = Math.max(0, activity.duration - Math.floor(milliseconds / 1000));
    $('#timer-readout').textContent = clockText(seconds);
    if (activity.kind === 'breathe') {
      const inhale = Math.floor(milliseconds / 4000) % 2 === 0, orb = $('#breathing-orb');
      orb.textContent = activity.running ? (inhale ? '轻轻吸气' : '慢慢呼气') : activity.elapsed ? '暂停片刻' : '准备好了';
      orb.classList.toggle('inhale', activity.running && inhale); orb.classList.toggle('exhale', activity.running && !inhale);
    }
    if (seconds === 0) finishActivity();
  }
  function toggleTimer() {
    if (activity.running) { activity.elapsed += Date.now() - activity.started; activity.running = false; clearInterval(activityTimer); activityTimer = null; $('#timer-toggle').textContent = '继续练习'; }
    else { activity.running = true; activity.started = Date.now(); $('#timer-toggle').textContent = '暂停一下'; activityTimer = setInterval(updateTimer, 250); }
    updateTimer();
  }
  function openActivity(kind) {
    cleanupActivity();
    activity = { kind, elapsed: 0, running: false, started: 0, duration: kind === 'walk' ? 300 : 60, demo, entryId: data().length ? [...data()].sort((a,b) => new Date(b.date) - new Date(a.date))[0].id : null };
    $('#activity-title').textContent = activityNames[kind];
    $('#activity-dialog').classList.toggle('noise-dialog', kind === 'noise');
    $('#activity-eyebrow').textContent = demo ? '示例体验 · 不影响个人记录' : '把这一小段时间，留给自己';
    $('#activity-feedback').hidden = true; $('#activity-content').hidden = false; $('#activity-controls').hidden = false;
    const content = $('#activity-content'), controls = $('#activity-controls'); content.replaceChildren(); controls.replaceChildren();
    $('#activity-description').textContent = { breathe: '不用刻意深呼吸，以舒服的节奏，轻轻吸气、慢慢呼气。', noise: '选一种自然的声音，陪自己慢下来。', walk: '不用走很远，也不用计步。只是一段属于自己的小休息。' }[kind];
    $('#activity-note').textContent = kind === 'breathe' ? '感到不适时，请停下来，恢复自然呼吸。' : kind === 'noise' ? '关闭窗口后，声音会停止。' : '留意周围环境，以身体舒服为准。计时暂停后可以随时继续。';
    if (kind === 'breathe') { const orb = el('div', 'breathing-orb', '准备好了'); orb.id = 'breathing-orb'; content.append(orb); }
    if (kind === 'walk') {
      const steps = el('ol', 'walk-steps'); ['起身舒展一下，找一段安全、方便行走的路。', '放慢脚步，看看身边三样不同颜色的事物。', '把注意力放在脚步上，不急着想下一件事。'].forEach(text => steps.append(el('li', '', text))); content.append(steps);
    }
    if (kind === 'noise') {
      care.openSound({ content, controls, finish: finishActivity });
    } else {
      const timer = el('p', 'timer-readout', clockText(activity.duration)); timer.id = 'timer-readout'; timer.setAttribute('aria-label', '剩余时间'); content.append(timer);
      const toggle = control('开始练习', 'primary', toggleTimer); toggle.id = 'timer-toggle'; controls.append(toggle, control('结束并记录感受', 'outline', finishActivity));
    }
    $('#activity-dialog').showModal();
  }
  function finishActivity() {
    if (!activity) return;
    cleanupActivity(); activity.running = false;
    $('#activity-content').hidden = true; $('#activity-controls').hidden = true; $('#activity-feedback').hidden = false;
    $('#activity-description').textContent = '谢谢你，愿意为自己留出这一小段时间。';
    $('#activity-note').textContent = '不需要立刻好起来，愿意照顾自己就已经很好。';
  }
  function saveFeedback(feedback) {
    if (!activity) return;
    const item = { kind: activity.kind, ...(activity.kind === 'noise' ? { sound: care.selectedSound() } : {}), date: new Date().toISOString(), feedback, entryId: activity.entryId };
    const next = [...(activity.demo ? demoCare : careLogs), item];
    if (!activity.demo && !persist(CARE_KEY, next)) { toast('反馈未能保存，请先检查浏览器存储。'); return; }
    if (activity.demo) demoCare = next; else careLogs = next;
    $('#activity-dialog').close(); renderCareHistory();
    toast(feedback === '更难受了' ? '谢谢你如实记录。可以先停下来，找信任的人陪一会儿。' : '这段照顾自己的时光，已经记下了。');
  }

  buildForm(); setForm();
  $('#mood-form').addEventListener('submit', openMoodDetails);
  moodDetailsForm.addEventListener('submit', saveEntry);
  closeMoodDialog.addEventListener('click', dismissMoodDetails);
  moodDialog.addEventListener('cancel', event => {
    if (confirmMoodSave.disabled) event.preventDefault();
  });
  window.visualViewport?.addEventListener('resize', syncMoodViewport);
  window.visualViewport?.addEventListener('scroll', syncMoodViewport);
  $('#cancel-edit').addEventListener('click', () => { editingId = null; setForm(); toast('已取消编辑，原记录没有改变。'); });
  $('#demo-exit').addEventListener('click', toggleDemo);
  $$('[data-goto]').forEach(control => control.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    goto(control.dataset.goto);
  }));
  window.addEventListener('hashchange', () => changePage(location.hash.slice(1)));
  bindSectionSwipe();
  $('.skip-link').addEventListener('click', event => { event.preventDefault(); $('#main').focus(); $('#main').scrollIntoView(); });
  let resizeTimeout; window.addEventListener('resize', () => { clearTimeout(resizeTimeout); resizeTimeout = setTimeout(renderData, 100); });
  $$('[data-activity]').forEach(button => button.addEventListener('click', () => openActivity(button.dataset.activity)));
  $('#close-activity').addEventListener('click', () => $('#activity-dialog').close());
  $('#activity-dialog').addEventListener('close', () => { if ($('#activity-dialog').open) return; cleanupActivity(); activity = null; });
  $$('[data-feedback]').forEach(button => button.addEventListener('click', () => saveFeedback(button.dataset.feedback)));
  $('#skip-feedback').addEventListener('click', () => saveFeedback('未填写'));
  $('#cancel-delete').addEventListener('click', () => $('#confirm-dialog').close());
  $('#privacy-button').addEventListener('click', () => $('#privacy-dialog').showModal());
  ['#close-privacy', '#privacy-understood'].forEach(selector => $(selector).addEventListener('click', () => $('#privacy-dialog').close()));
  window.addEventListener('pagehide', cleanupActivity);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) renderData(); });
  album = window.AlbumUI.create({
    data,
    isDemo: () => demo,
    context: () => ({ owner: journalScope, demo }),
    sameContext: sameJournal,
    ready: () => readyPromise,
    save: saveRecord,
    setPlace: setRecordPlace,
    remove: removeRecord,
    refresh: async () => { await refreshRecords(); sync.schedule(); },
    goto,
    toast,
    backFromNew: () => goto(writeReturn),
  });
  shop = window.DrinksUI.create({ isDemo: () => demo, goto, toast, toggleDemo });
  sync = window.JournalSync.create({ refresh: refreshRecords, changeScope: changeJournalScope, toast, goto });
  readyPromise = window.JournalStore.init().then(async saved => {
    entries = saved;
    storageReady = true;
    await sync.start();
    renderData();
  }).catch(error => { warning(`图文存储暂不可用：${error.message} 旧记录仍可查看，请勿清除浏览器数据。`); });
  if (window.Capacitor?.getPlatform() === 'android') {
    window.Capacitor.registerPlugin('App').addListener('backButton', () => {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) {
        if (dialog === moodDialog) dismissMoodDetails();
        else dialog.close();
        return;
      }
      if (trend.closeMenus()) return;
      if (page === 'drink-write' || page.startsWith('drink-edit/')) { $('#drink-editor-cancel').click(); return; }
      if (page.startsWith('drink/')) { goto('drinks'); return; }
      if (page === 'write' || page.startsWith('edit/')) { $('#editor-cancel').click(); return; }
      if (page.startsWith('entry/')) { $('#detail-back').click(); return; }
      if (page.split('/')[0] === 'footprints') { goto('album'); return; }
      if (page !== 'today') { goto('today'); return; }
      window.Capacitor.registerPlugin('App').minimizeApp();
    }).catch(() => {});
  }
  changePage(location.hash.slice(1));
})();
