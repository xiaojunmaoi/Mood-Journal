(() => {
  'use strict';
  const sounds = {
    rain: { name: '细雨', icon: 'cloud-rain', copy: '听雨滴轻轻落在叶片上。' },
    ocean: { name: '海浪', icon: 'waves', copy: '让思绪，跟着海浪慢慢放松。' },
    forest: { name: '森林', icon: 'tree', copy: '在树影与鸟鸣之间，停留片刻。' },
    stream: { name: '溪流', icon: 'drop', copy: '听潺潺的流水，不急着向前。' }
  };
  const make = (tag, className, text) => { const n = document.createElement(tag); if (className) n.className = className; if (text) n.textContent = text; return n; };
  const image = (src, className, alt = '') => { const n = make('img', className); n.src = src; n.alt = alt; n.draggable = false; return n; };
  const icon = name => image(`assets/icons/${name}.svg`, 'icon');
  const button = (text, className, click) => { const n = make('button', className, text); n.type = 'button'; n.addEventListener('click', click); return n; };
  const clock = seconds => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

  const focusModes = {
    focus: { name: '专注', minutes: 25, sound: 'rain' },
    relax: { name: '放松', minutes: 10, sound: 'forest' },
    sleep: { name: '助眠', minutes: 30, sound: 'ocean' }
  };

  function createFocusPlayer(root, getVolume) {
    const modeButtons = [...root.querySelectorAll('[data-focus-mode]')];
    const toggle = root.querySelector('.focus-play');
    const playIcon = toggle.querySelector('img');
    const clockDisplay = root.querySelector('.focus-time');
    const status = root.querySelector('.focus-status');
    const picker = root.querySelector('.focus-pick');
    const soundName = root.querySelector('.focus-sound-name');
    const soundIcon = root.querySelector('.focus-sound-icon');
    const surface = root.querySelector('.focus-surface');
    const soundsPanel = root.querySelector('.focus-sounds');
    const soundGrid = root.querySelector('.focus-sound-grid');
    const wave = root.querySelector('.focus-wave');
    let mode = focusModes.focus, sound = mode.sound;
    let remaining = mode.minutes * 60000;
    let startedAt = null, ticker = null;

    for (let i = 0; i < 70; i++) {
      const bar = make('span');
      bar.style.setProperty('--bar-height', `${16 + Math.abs(Math.cos(i * .19) * Math.sin(i * 1.73)) * 83}%`);
      bar.style.setProperty('--bar-delay', `${-(i % 9) * .13}s`);
      wave.append(bar);
    }

    function showSounds(open, moveFocus = true) {
      surface.inert = open;
      soundsPanel.hidden = !open;
      picker.setAttribute('aria-expanded', String(open));
      if (moveFocus) (open ? soundButtons.get(sound) : picker).focus({ preventScroll: true });
    }
    const soundButtons = new Map(Object.entries(sounds).map(([key, option]) => {
      const choice = button('', 'focus-sound-option', () => {
        sound = key;
        updateChoice();
        audio.select(key);
        showSounds(false);
      });
      choice.append(icon(option.icon), document.createTextNode(option.name));
      soundGrid.append(choice);
      return [key, choice];
    }));

    function updateChoice() {
      const { name, icon: glyph } = sounds[sound];
      soundName.textContent = name;
      soundIcon.src = `assets/icons/${glyph}.svg`;
      picker.setAttribute('aria-label', `选择自然声，当前为${name}`);
      for (const [key, choice] of soundButtons) choice.setAttribute('aria-pressed', String(key === sound));
    }

    function timeLeft() {
      return Math.max(0, remaining - (startedAt === null ? 0 : Date.now() - startedAt));
    }
    function updateClock() {
      const left = timeLeft();
      const label = clock(Math.ceil(left / 1000));
      if (clockDisplay.textContent !== label) clockDisplay.textContent = label;
      if (left === 0 && startedAt !== null) audio.dispose();
    }
    const audio = new window.NatureAudio({ onChange: playback => {
      if (playback.state === 'playing') {
        if (startedAt === null) {
          startedAt = Date.now();
          ticker = setInterval(updateClock, 250);
        }
      } else if (startedAt !== null) {
        remaining = timeLeft();
        startedAt = null;
        clearInterval(ticker);
        ticker = null;
      }
      const state = playback.state;
      root.dataset.playing = String(state === 'playing');
      root.dataset.status = state;
      playIcon.src = `assets/icons/${playback.wantsPlayback ? 'pause' : 'play'}.svg`;
      const action = { playing: '暂停', loading: '取消加载', paused: '继续', error: '重试播放' }[state] || '开始';
      toggle.setAttribute('aria-label', `${action}${mode.name}`);
      status.textContent = state === 'error' ? '声音加载失败，可重试' :
        state === 'loading' ? '正在准备声音' : remaining === 0 ? `${mode.name}计时结束` : '';
      updateClock();
    }});

    modeButtons.forEach(choice => choice.addEventListener('click', () => {
      const key = choice.dataset.focusMode;
      if (root.dataset.mode === key) return;
      audio.dispose();
      root.dataset.mode = key;
      mode = focusModes[key];
      remaining = mode.minutes * 60000;
      sound = mode.sound;
      modeButtons.forEach(control => control.setAttribute('aria-pressed', String(control === choice)));
      updateChoice();
      audio.select(sound);
      updateClock();
      toggle.setAttribute('aria-label', `开始${mode.name}`);
      status.textContent = '';
    }));
    toggle.addEventListener('click', () => {
      if (audio.wantsPlayback) {
        audio.pause();
      } else {
        if (!remaining) remaining = mode.minutes * 60000;
        audio.setVolume(getVolume());
        audio.play();
      }
    });
    picker.addEventListener('click', () => showSounds(true));
    root.querySelector('.focus-close').addEventListener('click', () => showSounds(false));
    soundsPanel.addEventListener('keydown', event => {
      if (event.key === 'Escape') showSounds(false);
    });
    updateChoice();

    return () => {
      if (audio.wantsPlayback) audio.pause();
      if (!soundsPanel.hidden) showSounds(false, false);
    };
  }

  function bindHomeCarePages(stage, stopFocus) {
    const pages = [...stage.querySelectorAll('[data-care-page]')];
    const previous = document.querySelector('#home-care-prev');
    const next = document.querySelector('#home-care-next');
    const position = document.querySelector('#home-care-position');
    const dots = [...stage.parentElement.querySelectorAll('.home-care-dots i')];
    let index = 0;
    let swipeStart = null;

    function flip(direction) {
      const outgoing = pages[index];
      if (outgoing.contains(document.activeElement)) {
        (direction === 1 ? next : previous).focus({ preventScroll: true });
      }
      if (outgoing.id === 'focus-player') stopFocus();
      outgoing.hidden = true;
      index = (index + direction + pages.length) % pages.length;
      stage.dataset.direction = direction === 1 ? 'next' : 'previous';
      pages[index].hidden = false;
      position.textContent = `${pages[index].dataset.carePage} · ${index + 1} / ${pages.length}`;
      dots.forEach((dot, i) => dot.classList.toggle('current', i === index));
    }

    previous.addEventListener('click', () => flip(-1));
    next.addEventListener('click', () => flip(1));
    previous.parentElement.addEventListener('keydown', event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      flip(event.key === 'ArrowLeft' ? -1 : 1);
    });
    stage.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' || !event.isPrimary || event.target.closest('button')) return;
      swipeStart = { id: event.pointerId, x: event.clientX, y: event.clientY };
    });
    stage.addEventListener('pointerup', event => {
      if (swipeStart?.id !== event.pointerId) return;
      const dx = event.clientX - swipeStart.x;
      const dy = event.clientY - swipeStart.y;
      swipeStart = null;
      if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) flip(dx < 0 ? 1 : -1);
    });
    stage.addEventListener('pointercancel', event => {
      if (swipeStart?.id === event.pointerId) swipeStart = null;
    });
  }

  function create() {
    let selected = 'ocean', player = null, session = null, timer = null;
    let volume = .4, timerChoice = 0;
    const stopFocus = createFocusPlayer(document.querySelector('#focus-player'), () => volume);
    bindHomeCarePages(document.querySelector('#home-care-stage'), stopFocus);

    function buildSoundChoices(container) {
      container.setAttribute('role', 'group');
      container.setAttribute('aria-label', '选择自然声音');
      Object.entries(sounds).forEach(([key, sound]) => {
        const choice = button('', 'sound-tile', () => {
          selected = key;
          container.querySelectorAll('button').forEach(tile => {
            tile.setAttribute('aria-pressed', String(tile === choice));
          });
          player?.select(key);
          updateSoundUI();
        });
        choice.dataset.sound = key;
        choice.setAttribute('aria-label', sound.name);
        choice.setAttribute('aria-pressed', String(key === selected));
        const label = make('span', 'sound-label');
        label.append(icon(sound.icon), document.createTextNode(sound.name));
        choice.append(image(`assets/sound-${key}.webp`, 'sound-thumbnail'), label);
        container.append(choice);
      });
    }
    function totalElapsed() { return session ? session.elapsed + (session.playing ? Date.now() - session.started : 0) : 0; }
    function updateSoundUI() {
      if (!session) return;
      const state = player?.state || 'idle', name = sounds[selected].name;
      if (session.lastState !== `${state}:${selected}`) {
      session.status.textContent = state === 'playing' ? `正在播放 · ${name}` : state === 'loading' ? `正在准备${name}…` : state === 'paused' ? `已暂停 · ${name}` : state === 'error' ? '声音暂时未能加载，请重试或换一种声音。' : `已选择${name}，准备好时点一下播放`;
      session.copy.textContent = sounds[selected].copy;
      session.toggle.replaceChildren(icon(state === 'playing' ? 'pause' : 'play'), document.createTextNode(state === 'playing' ? '暂停' : state === 'loading' ? '取消加载' : state === 'error' ? '重新播放' : state === 'paused' ? '继续播放' : `播放${name}`));
      session.wave.classList.toggle('is-playing', state === 'playing');
        session.lastState = `${state}:${selected}`;
      }
      session.remaining.textContent = session.limit ? `剩余 ${clock(Math.max(0, Math.ceil((session.limit - totalElapsed()) / 1000)))}` : '不定时 · 随时可以结束';
    }
    function stopSound() {
      clearInterval(timer); timer = null;
      session = null;
      const old = player; player = null; old?.dispose();
    }
    function openSound({ content, controls, finish }) {
      stopSound();
      const choices = make('div', 'sound-grid'); buildSoundChoices(choices); content.append(choices);
      const playback = make('div', 'sound-playback'), wave = icon('waves'); wave.classList.add('sound-wave');
      const text = make('div'), status = make('p', 'sound-status'), copy = make('p', 'muted small-text'); status.id = 'noise-status'; status.setAttribute('role', 'status'); text.append(status, copy); playback.append(wave, text); content.append(playback);
      const volumeRow = make('label', 'sound-volume'); volumeRow.append(icon('speaker-high'), document.createTextNode('音量'));
      const range = make('input'); range.type = 'range'; range.min = '0'; range.max = '100'; range.value = String(volume * 100); range.id = 'noise-volume'; range.setAttribute('aria-label', '白噪音音量');
      const value = make('output', '', `${Math.round(volume * 100)}%`); value.htmlFor = 'noise-volume';
      range.addEventListener('input', () => { volume = Number(range.value) / 100; value.textContent = `${range.value}%`; player?.setVolume(volume); }); volumeRow.append(range, value); content.append(volumeRow);
      const timerRow = make('div', 'sound-timer'); timerRow.append(make('span', '', '定时停止'));
      const choicesTimer = make('div', 'timer-options'); choicesTimer.setAttribute('role', 'group'); choicesTimer.setAttribute('aria-label', '定时停止');
      [0, 5, 15, 30].forEach(minutes => {
        const b = button(minutes ? `${minutes}分钟` : '不定时', 'timer-choice', () => {
          timerChoice = minutes; session.limit = minutes ? totalElapsed() + minutes * 60000 : 0;
          choicesTimer.querySelectorAll('button').forEach(choice => choice.setAttribute('aria-pressed', String(choice === b))); updateSoundUI();
        }); b.dataset.minutes = minutes; b.setAttribute('aria-pressed', String(timerChoice === minutes)); choicesTimer.append(b);
      }); timerRow.append(choicesTimer); content.append(timerRow);
      const remaining = make('p', 'sound-remaining'); remaining.id = 'noise-remaining'; content.append(remaining);
      const toggle = button('', 'button primary', () => player.wantsPlayback ? player.pause() : player.play()); toggle.id = 'noise-toggle';
      controls.append(toggle, button('结束休息', 'button outline', finish));
      session = { elapsed: 0, started: 0, playing: false, limit: timerChoice * 60000, status, copy, toggle, wave, remaining };
      player = new window.NatureAudio({ onChange: p => {
        if (!session) return;
        if (session.playing && p.state !== 'playing') session.elapsed += Date.now() - session.started;
        if (!session.playing && p.state === 'playing') session.started = Date.now();
        session.playing = p.state === 'playing'; updateSoundUI();
      }});
      player.setVolume(volume); player.select(selected); updateSoundUI();
      timer = setInterval(() => {
        if (!session) return;
        if (session.limit && totalElapsed() >= session.limit) { finish(); return; }
        updateSoundUI();
      }, 250);
    }
    return { openSound, stopSound, stopFocus, selectedSound: () => selected };
  }
  window.CareUI = { create, sounds };
})();
