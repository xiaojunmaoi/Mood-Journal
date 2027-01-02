(() => {
  'use strict';
  const J = window.Journal, Store = window.JournalStore;
  const $ = selector => document.querySelector(selector);
  const el = (tag, cls, text) => { const node = document.createElement(tag); if (cls) node.className = cls; if (text !== undefined) node.textContent = text; return node; };
  const icon = name => { const img = el('img', 'icon'); img.src = `assets/icons/${name}.svg`; img.alt = ''; return img; };
  const button = (label, cls, click) => { const b = el('button', cls, label); b.type = 'button'; b.addEventListener('click', click); return b; };
  function face(mood) { const span = el('span', 'mood-face'); span.dataset.moodFace = String(mood); span.setAttribute('aria-hidden', 'true'); return span; }
  function moodLabel(mood) { const span = el('span', 'mini-mood'); if (mood) span.append(face(mood), document.createTextNode(J.moods[mood - 1])); return span; }
  const entryTitle = entry => entry.title || (entry.note ? entry.note.split('\n')[0].slice(0, 36) : '留住这一刻');
  const dateLabel = day => new Date(`${day}T12:00:00`).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit', weekday: 'short' }).replace(/(周|星期)/, ' · $1');
  const entryRoute = id => `entry/${encodeURIComponent(id)}`;
  const footprintRoute = id => id ? `footprints/${encodeURIComponent(id)}` : 'footprints';
  const isFootprints = route => route === 'footprints' || route.startsWith('footprints/');
  function examples() {
    const files = ['lake', 'cafe', 'sunset'];
    const titles = ['山水之间，慢下来', '窗边的一杯咖啡', '晚霞替今天收尾'];
    const notes = ['今天沿着湖边走了很久。\n风从山那边吹来，连呼吸都轻了。\n\n拍下湖水、山和路边的小花，\n想记住这段不用赶路的时间。', '拐进一家小店，遇见了喜欢的光。\n一杯咖啡的时间，就这样慢慢过去。', '回家的路上抬头看了一眼。\n原来平凡的一天，也会有温柔的结尾。'];
    const places = [
      { id: 'example-lake', name: '栖山湖畔', lat: 30.247, lng: 120.132 },
      { id: 'example-cafe', name: '木窗咖啡', lat: 30.267, lng: 120.145 },
      { id: 'example-sunset', name: '南岸观景台', lat: 30.224, lng: 120.162 }
    ];
    return files.map((file, i) => {
      const d = new Date(); d.setDate(d.getDate() - i); d.setHours(0, 0, 0, 0);
      const photos = (i === 0 ? files : [file]).map((name, index) => ({ id: `demo-${i}-${index}`, src: `assets/journal-demo-${name}.webp`, name: titles[index] }));
      return J.createEntry({ id: `example-photo-${i}`, title: titles[i], note: notes[i], date: d.toISOString(), mood: i === 0 ? 5 : null, photos, tags: [], place: places[i] });
    });
  }
  function create(api) {
    let active = '', currentId = null, filter = 'all', editor = null, managing = false, processing = false, saving = false;
    let revision = 0, dirty = false, draftTimer, draftChain = Promise.resolve(), routeVersion = 0;
    let demoDrafts = new Map(), preview = [], previewIndex = 0, pendingImport = null, photoBatch;
    const urls = new Map();
    const albumList = $('#album-list');
    const swipeLayout = matchMedia('(max-width: 740px), (hover: none) and (pointer: coarse)');
    const deleteDialog = $('#album-delete-dialog');
    const confirmDelete = $('#album-delete-confirm');
    const cancelDelete = $('#album-delete-cancel');
    const deleteError = $('#album-delete-error');
    let swipeRow = null, gesture = null, draggedRow = null, deleteTarget = null, deleting = false;
    let detailBack = 'album', preselectedPlace, locationRouteFromMap = false;
    const footprints = window.JournalPlaces.createFootprints({ photoURL, onSelect: id => openFootprints(id, true) });
    const picker = window.JournalPlaces.createPicker(() => J.groupPlaces(api.data()).map(group => group.place));
    function photoURL(photo) {
      const { blob } = photo;
      if (blob instanceof Blob) {
        // A conflict copy can share a photo ID with the original and have its own Blob.
        if (!urls.has(blob)) urls.set(blob, URL.createObjectURL(blob));
        return urls.get(blob);
      }
      return /^assets\/journal-demo-(lake|cafe|sunset)\.webp$/.test(photo.src || '') ? photo.src : '';
    }
    function gcURLs() {
      const live = new Set([
        ...api.data().flatMap(entry => entry.photos || []), ...(editor?.photos || []), ...preview
      ].map(photo => photo.blob));
      for (const [blob, url] of urls) if (!live.has(blob)) { URL.revokeObjectURL(url); urls.delete(blob); }
    }
    function image(photo, className) {
      const img = el('img', className); img.src = photoURL(photo); img.alt = photo.name || '手帐照片'; img.loading = 'lazy';
      img.addEventListener('error', () => { img.alt = '照片暂时无法显示，请重新打开这篇日记。'; }); return img;
    }
    function showJournalView(map) {
      const recordsTab = $('#journal-records-tab'), placesTab = $('#journal-places-tab');
      (map ? recordsTab : placesTab).removeAttribute('aria-current');
      (map ? placesTab : recordsTab).setAttribute('aria-current', 'page');
      $('#album-record-tools').hidden = albumList.hidden = map;
      $('#album-footprints').hidden = !map;
    }

    function placeControl(entry, context) {
      const place = J.normalizePlace(entry.place);
      const legacyName = place?.name === '当前位置';
      const editPlace = () => picker.open(place, async value => {
        await api.setPlace(entry.id, value, context);
        api.toast(value ? (place ? '地点已更新。' : '地点已添加。') : '地点已移除。');
      });
      const canOpen = place && !legacyName;
      const control = canOpen ? el('a', 'journal-place-control') : button('', 'journal-place-control journal-place-add', editPlace);
      if (canOpen) control.href = `#${footprintRoute(place.id)}`;
      const mark = el('span', 'journal-place-mark');
      mark.append(icon(canOpen ? 'map-pin' : 'plus'));
      control.append(mark, el('span', '', legacyName ? '补充地名' : place?.name || '添加地点'));
      if (!canOpen) return control;
      const actions = el('span', 'journal-place-actions');
      const edit = button('', 'journal-place-edit', editPlace);
      edit.setAttribute('aria-label', `修改地点：${place.name}`);
      edit.append(icon('pencil-simple'), el('span', '', '修改'));
      actions.append(control, edit);
      return actions;
    }

    function renderAlbum() {
      showJournalView(false);
      const now = new Date(); $('#album-month').textContent = `${now.getFullYear()} · ${now.getMonth() + 1}月${api.isDemo() ? ' · 示例手帐' : ''}`;
      const all = J.sorted(api.data()).filter(entry => filter !== 'photos' || entry.photos?.length);
      const grid = albumList;
      gesture = draggedRow = null;
      setSwipeRow(null);
      grid.replaceChildren();
      $('#album-backup').hidden = api.isDemo();
      $('#album-sync-status').hidden = api.isDemo();
      if (!all.length) {
        const empty = el('div', 'empty-state'); empty.append(icon('notebook'), el('h3', '', filter === 'photos' ? '还没有照片记录' : '有些日子，一张照片就能记住。'), el('p', '', '拍下生活，也留下一点当时的心情。'), button('记录第一个片刻', 'button outline', () => api.goto('write'))); grid.append(empty);
        gcURLs();
        return;
      }
      const context = api.context();
      all.forEach(entry => {
        const row = el('article', 'album-row');
        row.dataset.entryId = entry.id;
        const title = entryTitle(entry);
        const card = el('div', `album-card${entry.photos?.length ? '' : ' text-entry'}`);
        const link = el('a', 'album-read-link', title); link.href = `#${entryRoute(entry.id)}`;
        const cross = button('', 'icon-button album-card-delete', () => openDelete(entry, context));
        cross.setAttribute('aria-label', `删除日记《${title}》`);
        const swipe = button('', 'album-swipe-delete', () => openDelete(entry, context));
        swipe.setAttribute('aria-label', `删除日记《${title}》`);
        swipe.append(icon('trash'), el('span', '', '删除'));
        swipe.disabled = true;
        if (entry.photos?.length) {
          const cover = el('div', 'album-cover');
          // Preview at most three photos from this diary; keep the complete ordered set in its detail.
          cover.dataset.previewCount = Math.min(entry.photos.length, 3);
          cover.append(...entry.photos.slice(0, 3).map(photo => image(photo)), el('span', 'photo-badge', `${entry.photos.length}张`));
          card.append(cover);
        }
        const text = el('div', 'album-card-copy');
        const meta = el('div', 'album-meta');
        const day = el('time', '', dateLabel(J.entryDay(entry))); day.dateTime = J.entryDay(entry);
        meta.append(day, placeControl(entry, context));
        const titleRow = el('div', 'album-card-title');
        const heading = el('h2'); heading.append(link); titleRow.append(heading);
        if (entry.mood) titleRow.append(moodLabel(entry.mood));
        text.append(meta, titleRow);
        if (entry.note) text.append(el('p', 'album-excerpt', entry.note));
        card.append(text);
        row.append(card, cross, swipe);
        grid.append(row);
      });
      gcURLs();
    }

    function openFootprints(id, fromMap = false) {
      locationRouteFromMap = fromMap;
      api.goto(footprintRoute(id));
    }

    function renderFootprints(focus = false) {
      showJournalView(true);
      const groups = J.groupPlaces(api.data());
      const id = active.startsWith('footprints/') ? decodeURIComponent(active.slice('footprints/'.length)) : null;
      const group = groups.find(item => item.place.id === id) || groups.find(item => item.place.lat !== undefined) || groups[0];
      const select = $('#footprint-place'), panel = $('#footprint-records');
      $('#album-month').textContent = groups.length ? `${groups.length} 个地点 · ${groups.reduce((sum, item) => sum + item.records.length, 0)} 篇记录` : '足迹地图';
      $('#album-sync-status').hidden = api.isDemo();
      select.replaceChildren(...groups.map(item => new Option(item.place.name, item.place.id)));
      select.parentElement.hidden = groups.length < 2;
      panel.replaceChildren();
      if (!group) {
        panel.append(el('h2', '', '还没有地点'), el('p', 'fine-print', '给一篇随手记录添加地点，就能在这里回看。'), button('去随手记录', 'button outline', () => api.goto('album')));
      } else {
        select.value = group.place.id;
        const cover = group.records.find(entry => entry.photos?.length)?.photos[0];
        if (cover) panel.append(image(cover, 'footprint-cover'));
        const header = el('header', 'footprint-place-heading');
        header.append(el('h2', '', group.place.name), button('在此记一笔', 'button outline', () => {
          preselectedPlace = { place: group.place, context: api.context() };
          api.goto('write');
        }));
        panel.append(header);
        if (group.place.lat === undefined) panel.append(el('p', 'fine-print', '这个地点只保存了名称。'));
        const sectionTitle = el('h3', 'footprint-section-title');
        sectionTitle.append(icon('notebook'), document.createTextNode('在这里写过'), el('span', '', `${group.records.length} 篇`));
        const list = el('ul', 'footprint-record-list');
        for (const entry of group.records) {
          const item = el('li');
          const link = el('a', 'footprint-record'); link.href = `#${entryRoute(entry.id)}`;
          const thumb = entry.photos?.[0] ? image(entry.photos[0], 'footprint-record-thumb') : el('span', 'footprint-record-thumb footprint-record-symbol');
          if (!entry.photos?.[0]) thumb.append(icon('notebook'));
          const copy = el('div', 'footprint-record-copy');
          const day = el('time', '', J.entryDay(entry).replaceAll('-', '.')); day.dateTime = J.entryDay(entry);
          copy.append(day, el('strong', '', entryTitle(entry)));
          if (entry.note) copy.append(el('p', '', entry.note));
          link.append(thumb, copy, icon('caret-right')); item.append(link); list.append(item);
        }
        panel.append(sectionTitle, list);
      }
      footprints.render(groups, group?.place.id, focus);
      gcURLs();
    }

    $('#footprint-place').addEventListener('change', event => openFootprints(event.target.value));
    const swipeWidth = row => row.querySelector('.album-swipe-delete').offsetWidth;
    function setSwipeOffset(row, offset) {
      row.style.setProperty('--album-swipe-offset', `${offset}px`);
      row.classList.toggle('swipe-revealed', offset > 0);
    }
    function setSwipeRow(row) {
      if (swipeRow && swipeRow !== row) {
        setSwipeOffset(swipeRow, 0);
        swipeRow.querySelector('.album-swipe-delete').disabled = true;
      }
      swipeRow = row;
      if (row) {
        setSwipeOffset(row, swipeWidth(row));
        row.querySelector('.album-swipe-delete').disabled = false;
      }
    }
    function finishGesture() {
      if (!gesture) return;
      const { row } = gesture;
      gesture = null;
      row.classList.remove('swipe-dragging');
      setSwipeOffset(row, swipeRow === row ? swipeWidth(row) : 0);
    }
    albumList.addEventListener('pointerdown', event => {
      draggedRow = null;
      const card = event.target.closest('.album-card');
      if (!swipeLayout.matches || !card || !event.isPrimary || event.button !== 0) return;
      const row = card.closest('.album-row');
      if (swipeRow !== row) setSwipeRow(null);
      gesture = { row, id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false };
    });
    albumList.addEventListener('pointermove', event => {
      if (gesture?.id !== event.pointerId) return;
      const { row, x, y } = gesture;
      const dx = x - event.clientX;
      const dy = Math.abs(y - event.clientY);
      if (!gesture.horizontal) {
        if (dy > 8 && dy >= Math.abs(dx)) { finishGesture(); return; }
        if (Math.abs(dx) < 8 || Math.abs(dx) <= dy) return;
        gesture.horizontal = true;
        row.classList.add('swipe-dragging');
        row.setPointerCapture(event.pointerId);
      }
      const width = swipeWidth(row);
      const offset = (swipeRow === row ? width : 0) + dx;
      setSwipeOffset(row, Math.max(0, Math.min(width, offset)));
    });
    albumList.addEventListener('pointerup', event => {
      if (gesture?.id !== event.pointerId) return;
      const { row, x, horizontal } = gesture;
      const wasOpen = row === swipeRow;
      finishGesture();
      if (!horizontal) return;
      draggedRow = row;
      const distance = x - event.clientX;
      setSwipeRow((wasOpen ? distance > -32 : distance >= 32) ? row : null);
    });
    albumList.addEventListener('pointercancel', event => {
      if (gesture?.id === event.pointerId) finishGesture();
    });
    albumList.addEventListener('lostpointercapture', event => {
      // A touch starts with implicit capture on the link, before capture moves to the row.
      if (gesture?.id === event.pointerId && gesture.row === event.target) finishGesture();
    });
    albumList.addEventListener('dragstart', event => { if (swipeLayout.matches) event.preventDefault(); });
    albumList.addEventListener('click', event => {
      const card = event.target.closest('.album-card');
      const row = event.target.closest('.album-row');
      if (card && event.detail && (row === draggedRow || row === swipeRow)) {
        event.preventDefault();
        event.stopPropagation();
        if (row !== draggedRow) setSwipeRow(null);
      }
      draggedRow = null;
    }, { capture: true });
    swipeLayout.addEventListener('change', () => { finishGesture(); setSwipeRow(null); });

    function openDelete(entry, context) {
      if (deleting || deleteDialog.open) return;
      deleteTarget = { entry, context };
      $('#album-delete-name').textContent = `《${entryTitle(entry)}》`;
      deleteError.hidden = true;
      deleteDialog.showModal();
    }

    function showViewer(photos, index = 0) { preview = photos; previewIndex = index; paintViewer(); if (!$('#photo-viewer').open) $('#photo-viewer').showModal(); }
    function paintViewer() {
      const photo = preview[previewIndex]; if (!photo) return;
      $('#viewer-image').src = photoURL(photo); $('#viewer-image').alt = photo.name || `第 ${previewIndex + 1} 张日记照片`;
      $('#viewer-position').textContent = `${previewIndex + 1} / ${preview.length}`;
      $('#viewer-prev').disabled = previewIndex === 0; $('#viewer-next').disabled = previewIndex === preview.length - 1;
    }
    function stepViewer(step) { previewIndex = Math.max(0, Math.min(preview.length - 1, previewIndex + step)); paintViewer(); }
    function renderDetail() {
      const entry = api.data().find(x => x.id === currentId);
      if (!entry) { api.toast('这篇日记不存在或已被删除。'); api.goto('album'); return; }
      const context = api.context();
      $('#detail-delete').onclick = () => openDelete(entry, context);
      $('#detail-date').textContent = `${J.entryDay(entry).replaceAll('-', '.')} · ${dateLabel(J.entryDay(entry)).split('周')[1] ? `周${dateLabel(J.entryDay(entry)).split('周')[1]}` : ''}${api.isDemo() ? ' · 示例记录' : ''}`;
      $('#detail-title').textContent = entryTitle(entry);
      $('#detail-place').replaceChildren(placeControl(entry, context));
      $('#detail-back').href = `#${detailBack}`;
      $('#detail-back span').textContent = isFootprints(detailBack) ? '地点打卡' : '我的手帐';
      $('#detail-note').textContent = entry.note; $('#detail-note').hidden = !entry.note;
      $('#detail-photos').replaceChildren();
      (entry.photos || []).forEach((photo, i) => { const b = button('', 'detail-photo', () => showViewer(entry.photos, i)); b.setAttribute('aria-label', `查看第 ${i + 1} 张照片`); b.append(image(photo)); $('#detail-photos').append(b); });
      $('#detail-mood').replaceChildren(moodLabel(entry.mood)); $('#detail-mood').hidden = !entry.mood;
      $('#detail-tags').replaceChildren(...entry.tags.map(t => el('span', '', t)));
      $('.entry-menu').open = false; gcURLs();
    }
    function draftKey() { return editor?.editingId ? `edit:${editor.editingId}` : 'new'; }
    function readEditor() {
      if (!editor) return;
      editor.title = $('#editor-title').value; editor.note = $('#editor-body').value; editor.day = $('#editor-date').value;
      editor.tags = [...document.querySelectorAll('#editor-tag-options input:checked')].map(x => x.value);
    }
    function hasContent() { return editor && (editor.title || editor.note || editor.photos.length || editor.mood || editor.editingId || editor.place); }
    function setDraftStatus(text, failed = false) { $('#draft-status').textContent = text; $('#draft-status').classList.toggle('failed', failed); }
    function changed() {
      readEditor(); revision++; dirty = true; clearTimeout(draftTimer);
      $('#editor-count').textContent = `${editor.note.length} / 5000`; $('#editor-count').classList.toggle('over', editor.note.length > 5000);
      $('#editor-error').hidden = true; $('#discard-draft').hidden = false;
      setDraftStatus(api.isDemo() ? '示例草稿 · 不影响个人记录' : '正在保存草稿…');
      if (!processing) draftTimer = setTimeout(() => flushDraft().catch(() => {}), 450);
    }
    async function flushDraft(force = false) {
      clearTimeout(draftTimer);
      if (processing && !force) return draftChain;
      if (!editor || !dirty) return draftChain;
      readEditor();
      const snapshot = structuredClone(editor), key = draftKey(), version = revision, isDemo = api.isDemo();
      draftChain = draftChain.catch(() => {}).then(async () => {
        if (isDemo) { if (hasContent()) demoDrafts.set(key, snapshot); else demoDrafts.delete(key); }
        else if (snapshot.title || snapshot.note || snapshot.photos.length || snapshot.mood || snapshot.editingId || snapshot.place) await Store.saveDraft(key, snapshot);
        else await Store.deleteDraft(key);
        if (version === revision) { dirty = false; setDraftStatus(isDemo ? '示例草稿 · 仅本次体验保留' : '草稿已保存到本机'); }
      }).catch(error => { setDraftStatus('草稿保存失败，请重试或先备份文字。', true); throw error; });
      return draftChain;
    }
    function syncMood() {
      $('#editor-mood-value').replaceChildren();
      if (editor.mood) $('#editor-mood-value').append(face(editor.mood), document.createTextNode(J.moods[editor.mood - 1]));
      else $('#editor-mood-value').textContent = '先不填写';
      document.querySelectorAll('#album-mood-options button').forEach((b, i) => b.setAttribute('aria-pressed', String(editor.mood === i + 1)));
    }
    function syncPlace() { $('#editor-place-value').textContent = J.normalizePlace(editor.place)?.name || '添加地点 · 选填'; }
    function renderPhotos() {
      const grid = $('#editor-photos'); grid.replaceChildren(); $('#photo-count').textContent = `${editor.photos.length} / 9`;
      $('#manage-photos').textContent = managing ? '完成' : '管理'; $('#manage-photos').setAttribute('aria-pressed', String(managing)); $('#manage-photos').disabled = processing || !editor.photos.length;
      editor.photos.forEach((photo, i) => {
        const cell = el('div', 'editor-photo'), thumb = button('', 'photo-thumb', () => showViewer(editor.photos, i)); thumb.setAttribute('aria-label', `预览第 ${i + 1} 张照片`); thumb.append(image(photo)); cell.append(thumb);
        if (i === 0) cell.append(el('span', 'cover-label', '封面'));
        if (managing) {
          const actions = el('div', 'photo-edit-actions');
          const move = (step) => { const target = i + step; [editor.photos[i], editor.photos[target]] = [editor.photos[target], editor.photos[i]]; changed(); renderPhotos(); };
          const prev = button('', '', () => move(-1)); prev.append(icon('caret-left')); prev.setAttribute('aria-label', `将第 ${i + 1} 张照片前移`); prev.disabled = !i || processing;
          const next = button('', '', () => move(1)); next.append(icon('caret-right')); next.setAttribute('aria-label', `将第 ${i + 1} 张照片后移`); next.disabled = i === editor.photos.length - 1 || processing;
          const cover = button('封面', '', () => { editor.photos.unshift(...editor.photos.splice(i, 1)); changed(); renderPhotos(); }); cover.disabled = !i || processing;
          const remove = button('移除', '', () => { editor.photos.splice(i, 1); changed(); renderPhotos(); }); remove.disabled = processing;
          actions.append(prev, next, cover, remove); cell.append(actions);
        }
        grid.append(cell);
      });
      if (editor.photos.length < 9) { const add = button('', 'photo-add', () => $('#photo-input').click()); add.append(icon('plus'), el('span', '', '添加照片')); add.disabled = processing; grid.append(add); }
      $('#camera-photo').disabled = processing || editor.photos.length >= 9;
    }
    async function openEditor(id) {
      const token = ++routeVersion;
      const preselect = preselectedPlace;
      preselectedPlace = null;
      await api.ready();
      if (token !== routeVersion) return;
      const original = id ? api.data().find(e => e.id === id) : null;
      if (id && !original) { api.goto('album'); return; }
      const key = id ? `edit:${id}` : 'new';
      let draft;
      try { draft = api.isDemo() ? demoDrafts.get(key) : await Store.getDraft(key); } catch { setDraftStatus('草稿暂不可用，请勿关闭尚未保存的内容。', true); }
      if (token !== routeVersion) return;
      editor = structuredClone(draft || { ...(original || {}), title: original?.title || '', note: original?.note || '', day: original ? J.entryDay(original) : J.dayKey(new Date()), photos: original?.photos || [], mood: original?.mood || null, tags: original?.tags || [], editingId: id || null });
      managing = false; dirty = false; revision++; $('#editor-heading').textContent = id ? '编辑日记' : '新建日记';
      $('#editor-title').value = editor.title; $('#editor-body').value = editor.note; $('#editor-date').value = editor.day; $('#editor-date').max = J.dayKey(new Date());
      $('#editor-count').textContent = `${editor.note.length} / 5000`; $('#editor-count').classList.toggle('over', editor.note.length > 5000);
      $('#editor-error').hidden = true; $('#photo-progress').hidden = true; $('#editor-save').disabled = false; $('#editor-save').textContent = '保存';
      $('#discard-draft').hidden = !draft;
      setDraftStatus(api.isDemo() ? '示例体验 · 不影响个人记录' : draft ? '已恢复本机草稿' : id ? '修改不会影响原记录，直到保存' : '开始记录一个片刻');
      document.querySelectorAll('#editor-tag-options input').forEach(input => { input.checked = editor.tags.includes(input.value); });
      if (!id && preselect && api.sameContext(preselect.context)) { editor.place = preselect.place; changed(); }
      syncMood(); syncPlace(); renderPhotos(); gcURLs();
    }
    async function addPhotos(files) {
      if (!files.length || processing || saving) return;
      if (files.length + editor.photos.length > 9) { showError(`还可以添加 ${9 - editor.photos.length} 张，请重新选择；已有照片保留。`); return; }
      processing = true; photoBatch = new AbortController(); clearTimeout(draftTimer);
      const original = editor.photos.slice();
      $('#editor-save').disabled = true; $('#photo-progress').hidden = false; $('#photo-cancel').hidden = false; $('#photo-cancel').disabled = false;
      $('#photo-progress').textContent = `正在整理照片 0 / ${files.length}，可以继续写日记…`; renderPhotos();
      try {
        const result = await PhotoTools.processMany(files, { signal: photoBatch.signal, onProgress: ({ completed, total, results }) => {
          editor.photos = [...original, ...results.filter(Boolean)];
          $('#photo-progress').textContent = `正在整理照片 ${completed} / ${total}，可以继续写日记…`;
          renderPhotos();
        } });
        editor.photos = [...original, ...result.photos]; changed();
        const failures = result.failures.map(item => item.message);
        $('#photo-progress').textContent = '照片已整理，正在保存草稿…';
        try { await flushDraft(true); } catch { failures.push('照片草稿尚未保存，请保留页面并重试。'); }
        if (failures.length) showError(failures.join('\n'));
        else api.toast(result.cancelled ? `已停止添加，保留 ${result.photos.length} 张处理完成的照片。` : '照片已添加，可以写下当时的感受。');
      } catch (error) { showError(`照片处理未完成：${error.message}，已完成的照片和文字仍保留。`); changed(); }
      finally { processing = false; photoBatch = null; $('#editor-save').disabled = false; $('#photo-progress').hidden = true; $('#photo-cancel').hidden = true; renderPhotos(); gcURLs(); if (dirty) flushDraft().catch(() => {}); }
    }
    function showError(message) { $('#editor-error').textContent = message; $('#editor-error').hidden = false; }
    async function saveEditor(event) {
      event.preventDefault(); if (processing || saving || !editor) return;
      readEditor(); let entry;
      try { if (!J.validDay(editor.day) || editor.day > J.dayKey(new Date())) throw new Error('请选择今天或过去的有效日期。'); entry = J.createEntry({ ...editor, id: editor.editingId || undefined, date: editor.editingId ? editor.date : new Date().toISOString(), updatedAt: new Date().toISOString() }); } catch (error) { showError(error.message); return; }
      saving = true; $('#editor-save').disabled = true; $('#editor-save').textContent = '保存中';
      try {
        clearTimeout(draftTimer); await draftChain.catch(() => {});
        const id = await api.save(entry, draftKey(), editor.syncVersion);
        demoDrafts.delete(draftKey()); dirty = false; editor = null;
        api.toast(id !== entry.id ? '日记已在另一端更新，修改已保留为本机副本。'
          : api.isDemo() ? '已保存到示例手帐' : '照片和文字，已经好好收下了。');
        api.goto(`entry/${encodeURIComponent(id)}`);
      } catch (error) { showError(`未能保存：${error.message} 当前内容已保留，请重试。`); }
      finally { saving = false; $('#editor-save').disabled = false; $('#editor-save').textContent = '保存'; }
    }
    async function beforeLeave(next) {
      if (next !== active) {
        if (deleting || picker.saving) return false;
        if (deleteDialog.open) deleteDialog.close();
        picker.close();
      }
      if (!['write', 'edit'].includes(active.split('/')[0]) || next === active) return true;
      if (processing || saving) { api.toast('照片正在处理或保存，请稍等片刻。'); return false; }
      try { await flushDraft(); return true; } catch { return window.confirm('草稿未能保存。仍然离开会有丢失风险，确定离开吗？'); }
    }
    async function route(next) {
      if (next === active) { locationRouteFromMap = false; render(); return; }
      const previous = active;
      if (isFootprints(previous) && !isFootprints(next)) footprints.close();
      if (next.startsWith('entry/') && !previous.startsWith('edit/')) detailBack = isFootprints(previous) ? previous : 'album';
      active = next;
      if (next === 'write' || next.startsWith('edit/')) await openEditor(next.startsWith('edit/') ? decodeURIComponent(next.slice(5)) : null);
      else {
        routeVersion++;
        if (next === 'album') renderAlbum();
        if (isFootprints(next)) { renderFootprints(next !== 'footprints' && !locationRouteFromMap); locationRouteFromMap = false; }
        if (next.startsWith('entry/')) { currentId = decodeURIComponent(next.slice(6)); renderDetail(); }
      }
    }
    function render() { if (active === 'album') renderAlbum(); else if (isFootprints(active)) renderFootprints(); else if (active.startsWith('entry/')) renderDetail(); }
    ['editor-title', 'editor-body', 'editor-date'].forEach(id => $(`#${id}`).addEventListener('input', changed));
    $('#album-form').addEventListener('submit', saveEditor);
    $('#editor-place').addEventListener('click', () => {
      if (!editor || saving) return;
      const target = editor, context = api.context();
      picker.open(J.normalizePlace(editor.place), place => {
        if (editor !== target || !api.sameContext(context)) throw new Error('当前手帐已切换，请重新打开记录。');
        editor.place = place; syncPlace(); changed();
      });
    });
    $('#editor-cancel').addEventListener('click', () => editor?.editingId ? api.goto(`entry/${encodeURIComponent(editor.editingId)}`) : api.backFromNew());
    $('#discard-draft').addEventListener('click', async () => {
      if (processing || saving || !window.confirm('丢弃这份未提交的草稿？已保存的日记不会改变。')) return;
      try { clearTimeout(draftTimer); await draftChain.catch(() => {}); const key = draftKey(); if (api.isDemo()) demoDrafts.delete(key); else await Store.deleteDraft(key); dirty = false; const id = editor.editingId; editor = null; api.goto(id ? `entry/${encodeURIComponent(id)}` : 'album'); } catch { showError('草稿未能删除，请重试。'); }
    });
    $('#manage-photos').addEventListener('click', () => { managing = !managing; renderPhotos(); });
    $('#photo-input').addEventListener('change', event => { const files = [...event.target.files]; event.target.value = ''; addPhotos(files); });
    $('#camera-input').addEventListener('change', event => { const files = [...event.target.files]; event.target.value = ''; addPhotos(files); });
    $('#camera-photo').addEventListener('click', () => $('#camera-input').click());
    $('#photo-cancel').addEventListener('click', () => { photoBatch?.abort(); $('#photo-cancel').disabled = true; });
    $('#editor-mood').addEventListener('click', () => $('#album-mood-dialog').showModal());
    J.moods.forEach((label, i) => {
      const b = button('', '', () => { editor.mood = i + 1; syncMood(); changed(); $('#album-mood-dialog').close(); }); b.setAttribute('aria-label', label); b.setAttribute('aria-pressed', 'false'); b.append(face(i + 1), el('span', '', label)); $('#album-mood-options').append(b);
    });
    $('#clear-album-mood').addEventListener('click', () => { editor.mood = null; syncMood(); changed(); $('#album-mood-dialog').close(); });
    J.tags.forEach(tag => { const label = el('label', 'tag-chip'), input = el('input'); input.type = 'checkbox'; input.value = tag; input.addEventListener('change', changed); label.append(input, el('span', '', tag)); $('#editor-tag-options').append(label); });
    document.querySelectorAll('[data-album-filter]').forEach(b => b.addEventListener('click', () => { filter = b.dataset.albumFilter; document.querySelectorAll('[data-album-filter]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); renderAlbum(); }));
    document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => $(`#${b.dataset.close}`).close()));
    $('#viewer-prev').addEventListener('click', () => stepViewer(-1)); $('#viewer-next').addEventListener('click', () => stepViewer(1));
    $('#photo-viewer').addEventListener('keydown', event => { if (event.key === 'ArrowLeft') stepViewer(-1); if (event.key === 'ArrowRight') stepViewer(1); });
    let touchX = null;
    $('#viewer-image').addEventListener('touchstart', e => { touchX = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    $('#viewer-image').addEventListener('touchend', e => { if (touchX !== null) { const delta = e.changedTouches[0].clientX - touchX; if (Math.abs(delta) > 60) stepViewer(delta < 0 ? 1 : -1); } touchX = null; }, { passive: true });
    $('#photo-viewer').addEventListener('close', () => { preview = []; $('#viewer-image').removeAttribute('src'); gcURLs(); });
    $('#detail-edit').addEventListener('click', () => api.goto(`edit/${encodeURIComponent(currentId)}`));
    deleteDialog.addEventListener('cancel', event => { if (deleting) event.preventDefault(); });
    confirmDelete.addEventListener('click', async () => {
      if (deleting || !deleteTarget || !deleteDialog.open) return;
      const { entry, context } = deleteTarget;
      deleting = confirmDelete.disabled = cancelDelete.disabled = true;
      deleteError.hidden = true;
      try {
        await api.remove(entry.id, entry.syncVersion, context);
      } catch (error) {
        deleteError.textContent = error.message || '删除未完成，原记录已保留，请重试。';
        deleteError.hidden = false;
        return;
      } finally {
        deleting = confirmDelete.disabled = cancelDelete.disabled = false;
      }
      deleteDialog.close();
      deleteTarget = null;
      if (active === 'album') {
        const rows = [...albumList.querySelectorAll('.album-row')];
        const index = rows.findIndex(row => row.dataset.entryId === entry.id);
        renderAlbum();
        const remaining = albumList.querySelectorAll('.album-read-link');
        const next = remaining[Math.min(Math.max(0, index), remaining.length - 1)] || $('.album-new');
        next.focus({ preventScroll: true });
      } else api.goto(detailBack);
      api.toast('这篇日记已删除，相册原图不受影响。');
    });
    $('#album-backup').addEventListener('click', () => { $('#backup-status').textContent = ''; $('#confirm-import').hidden = true; pendingImport = null; $('#backup-dialog').showModal(); });
    $('#export-journal').addEventListener('click', async () => {
      $('#export-journal').disabled = true; $('#backup-status').textContent = '正在收好文字和照片，请稍候…';
      try {
        const content = JSON.stringify(await Store.exportData(await Store.list()));
        if (new Blob([content]).size > 100 * 1024 * 1024) throw new Error('本版图文备份上限为 100 MB，当前超出上限；原记录未改变。');
        const filename = `xinqing-journal-${J.dayKey(new Date())}.json`;
        if (window.Capacitor?.isNativePlatform()) {
          const fs = Capacitor.registerPlugin('Filesystem'), share = Capacitor.registerPlugin('Share');
          const file = await fs.writeFile({ path: filename, directory: 'CACHE', data: content, encoding: 'utf8' });
          await share.share({ title: '保存心晴图文备份', url: file.uri, dialogTitle: '将备份保存到文件或发送到电脑' });
          $('#backup-status').textContent = '已打开系统保存 / 分享窗口，请确认备份文件已保存。';
        } else {
          const url = URL.createObjectURL(new Blob([content], { type: 'application/json' })), a = el('a'); a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000);
          $('#backup-status').textContent = '备份文件已生成，请检查下载位置。';
        }
      } catch (error) { $('#backup-status').textContent = `备份未完成：${error.message}`; }
      finally { $('#export-journal').disabled = false; }
    });
    $('#import-journal').addEventListener('click', () => $('#backup-input').click());
    $('#backup-input').addEventListener('change', async event => {
      const file = event.target.files[0]; event.target.value = ''; if (!file) return;
      pendingImport = null; $('#confirm-import').hidden = true; $('#import-journal').disabled = true; $('#backup-status').textContent = '正在检查备份照片与记录…';
      try { const records = await Store.readBackup(file), ids = new Set((await Store.list()).map(e => e.id)), skipped = records.filter(e => ids.has(e.id)).length; pendingImport = records; $('#backup-status').textContent = `备份中有 ${records.length} 篇日记、${records.reduce((sum, e) => sum + e.photos.length, 0)} 张照片。\n将新增 ${records.length - skipped} 篇，跳过 ${skipped} 篇已有记录。`; $('#confirm-import').hidden = records.length === skipped; }
      catch (error) { $('#backup-status').textContent = `无法导入：${error.message}`; }
      finally { $('#import-journal').disabled = false; }
    });
    $('#confirm-import').addEventListener('click', async () => {
      if (!pendingImport) return;
      $('#confirm-import').disabled = true;
      try { const result = await Store.importRecords(pendingImport); await api.refresh(); pendingImport = null; $('#confirm-import').hidden = true; $('#backup-status').textContent = `已新增 ${result.added} 篇，跳过 ${result.skipped} 篇已有记录。`; }
      catch (error) { $('#backup-status').textContent = `导入失败，没有提交本次变更：${error.message}`; }
      finally { $('#confirm-import').disabled = false; }
    });
    window.addEventListener('beforeunload', event => { if (dirty || processing || saving) { event.preventDefault(); event.returnValue = ''; } });
    document.addEventListener('visibilitychange', () => { if (document.hidden && editor) flushDraft().catch(() => {}); });
    return { route, render, beforeLeave, flushDraft };
  }
  window.AlbumUI = { create, examples };
})();
