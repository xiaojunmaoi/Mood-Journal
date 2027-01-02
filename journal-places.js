(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const J = window.Journal;
  const initialView = [32.5, 108];
  const tileURL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  const attribution = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>';
  const point = place => place.lat === undefined ? null : [place.lat, place.lng];

  function createMap(container, status) {
    const L = window.L;
    if (!L) return null;
    const map = L.map(container, { scrollWheelZoom: false, maxZoom: 19 }).setView(initialView, 4);
    map.attributionControl.setPrefix(false);
    const tiles = L.tileLayer(tileURL, { attribution, maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin' });
    if (status) {
      tiles.on('tileerror', () => { status.textContent = '底图暂不可用，仍可从地点列表打开记录。'; status.hidden = false; });
      tiles.on('tileload', () => { status.hidden = true; });
    }
    tiles.addTo(map);
    return map;
  }

  function createFootprints({ onSelect, photoURL }) {
    const container = $('#footprint-map'), status = $('#footprint-map-status');
    const allButton = $('#footprint-overview'), cityButton = $('#footprint-city');
    let map, markers, signature, groups = [], selected, mode = 'overview';

    function setMode(next) {
      mode = next;
      allButton.setAttribute('aria-pressed', String(next === 'overview'));
      cityButton.setAttribute('aria-pressed', String(next === 'city'));
    }

    function overview() {
      if (!map) return;
      setMode('overview');
      const points = groups.map(group => point(group.place)).filter(Boolean);
      if (points.length) map.fitBounds(points, { padding: [36, 55], maxZoom: 13, animate: false });
      else map.setView(initialView, 4, { animate: false });
    }

    function city() {
      const coords = selected && point(selected.place);
      if (!map || !coords) return;
      setMode('city');
      map.setView(coords, 14, { animate: false });
    }

    function pinIcon(group, photo) {
      const box = document.createElement('span');
      box.className = 'footprint-pin-face';
      const media = document.createElement('span');
      media.className = 'footprint-pin-media';
      const icon = document.createElement('img');
      icon.alt = '';
      icon.src = 'assets/icons/map-pin.svg';
      icon.className = 'footprint-pin-symbol';
      media.append(icon);
      const src = photo && photoURL(photo);
      if (src) {
        const image = document.createElement('img');
        image.className = 'footprint-pin-photo';
        image.alt = '';
        image.src = src;
        image.addEventListener('error', () => image.remove(), { once: true });
        media.append(image);
      }
      const count = document.createElement('span');
      count.className = 'footprint-pin-count';
      count.textContent = group.records.length;
      box.append(media, count);
      const active = selected?.place.id === group.place.id;
      box.classList.toggle('selected', active);
      return window.L.divIcon({ html: box, className: 'footprint-pin', iconSize: [54, 42], iconAnchor: [27, 42], tooltipAnchor: [0, 5] });
    }

    function render(next, id, focus = false) {
      groups = next;
      selected = groups.find(group => group.place.id === id);
      allButton.disabled = !groups.some(group => point(group.place));
      cityButton.disabled = !selected || !point(selected.place);
      if (!window.L) { status.textContent = '地图未能加载，请使用地点列表。'; status.hidden = false; return; }
      const fresh = !map;
      if (fresh) {
        map = createMap(container, status);
        markers = window.L.markerClusterGroup({ maxClusterRadius: 55, showCoverageOnHover: false, disableClusteringAtZoom: 18,
          iconCreateFunction(cluster) {
            const count = document.createElement('span');
            count.textContent = cluster.getChildCount();
            return window.L.divIcon({ html: count, className: 'footprint-cluster', iconSize: [42, 42] });
          }
        });
        markers.addTo(map);
      }
      const visible = groups.filter(group => point(group.place)).map(group => ({ group, photo: group.records.find(e => e.photos?.length)?.photos[0] }));
      const nextSignature = JSON.stringify([id, visible.map(({ group, photo }) => [group.place, group.records.length, photo?.id, photo && photoURL(photo)])]);
      if (nextSignature !== signature) {
        signature = nextSignature;
        markers.clearLayers();
        markers.addLayers(visible.map(({ group, photo }) => {
          const { place } = group;
          const name = document.createElement('span'); name.textContent = place.name;
          return window.L.marker(point(place), { icon: pinIcon(group, photo), title: `${place.name} · ${group.records.length} 篇`, alt: place.name })
            .bindTooltip(name, { direction: 'bottom', className: 'footprint-pin-label', permanent: id === place.id })
            .on('click', () => onSelect(place.id));
        }));
      }
      map.invalidateSize({ pan: false });
      if (focus && !cityButton.disabled) city();
      else if (fresh || (mode === 'city' && cityButton.disabled)) overview();
    }

    function close() {
      map?.remove();
      map = markers = signature = selected = null;
      groups = [];
      setMode('overview');
      status.hidden = true;
    }
    allButton.addEventListener('click', overview);
    cityButton.addEventListener('click', city);
    return { render, close };
  }

  async function currentPosition() {
    const options = { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 };
    if (window.Capacitor?.isNativePlatform() && window.Capacitor.isPluginAvailable('Geolocation')) {
      return window.Capacitor.registerPlugin('Geolocation').getCurrentPosition(options);
    }
    if (!navigator.geolocation) throw new Error('此设备暂不支持定位。');
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, options));
  }

  function createPicker(getPlaces) {
    const dialog = $('#journal-place-dialog'), form = $('#journal-place-form'), name = $('#journal-place-name');
    const locate = $('#journal-place-locate'), pin = $('#journal-place-pin'), mapElement = $('#journal-pick-map');
    const confirm = $('#journal-place-save'), remove = $('#journal-place-remove'), close = $('#journal-place-close');
    const error = $('#journal-place-error'), position = $('#journal-place-position'), recent = $('#journal-recent-places');
    const history = $('#journal-place-history'), suggestions = $('#journal-place-suggestions');
    const results = $('#journal-place-results'), resultsTitle = $('#journal-place-results-title'), searchStatus = $('#journal-place-search-status');
    const geo = window.PlaceGeocoder, geocoder = geo.create();
    let session, map, marker;

    const equivalentName = value => value.trim().normalize('NFKC').toLocaleLowerCase();
    const genericName = value => equivalentName(value) === '当前位置';
    const active = request => dialog.open && session?.request === request && !session.saving;
    const showError = message => { error.textContent = message; error.hidden = false; };
    const setSearchStatus = message => { searchStatus.textContent = message; searchStatus.hidden = !message; };

    function cancelLookup() {
      if (!session) return;
      clearTimeout(session.timer);
      session.request?.abort();
      session.request = null;
      locate.disabled = confirm.disabled = false;
    }

    function startLookup() {
      cancelLookup();
      return session.request = new AbortController();
    }

    function paintPosition() {
      const { coords, selected } = session;
      position.textContent = selected?.address || (coords ? '已选地图位置，可修改名称后确认。' : '也可以直接填写自定义地点名称。');
      if (!map) return;
      if (!coords) { marker?.remove(); marker = null; }
      else if (marker) marker.setLatLng(coords);
      else marker = window.L.circleMarker(coords, { radius: 8, color: '#215546', fillOpacity: 1, fillColor: '#fff' }).addTo(map);
    }

    function option(place) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'place-option';
      const marker = document.createElement('img');
      marker.src = 'assets/icons/map-pin.svg'; marker.alt = '';
      const content = document.createElement('span'), title = document.createElement('strong');
      title.textContent = place.name;
      content.append(title);
      if (place.address) {
        const address = document.createElement('small');
        address.textContent = place.address;
        content.append(address);
      }
      button.append(marker, content);
      button.addEventListener('click', () => {
        cancelLookup();
        session.selected = place;
        session.coords = point(place);
        session.keepPoint = false;
        name.value = place.name;
        error.hidden = true;
        paintPosition();
        paintResults();
        history.hidden = true;
        if (map && session.coords) map.setView(session.coords, 15);
        confirm.focus();
      });
      return button;
    }

    function paintResults(places = [], title = '地址推荐') {
      resultsTitle.textContent = title;
      results.replaceChildren(...places.map(option));
      suggestions.hidden = !places.length;
      setSearchStatus('');
    }

    function paintRecent() {
      const query = equivalentName(name.value);
      const matches = getPlaces().filter(place => !genericName(place.name) &&
        (!query || equivalentName(`${place.name} ${place.address || ''}`).includes(query))).slice(0, 4);
      recent.replaceChildren(...matches.map(option));
      history.hidden = !matches.length;
    }

    function onInput(composing = false) {
      if (!session || session.saving) return;
      cancelLookup();
      error.hidden = true;
      const query = name.value.trim();
      if (session.selected && equivalentName(session.selected.name) !== equivalentName(query)) {
        session.selected = null;
        if (!session.keepPoint) session.coords = null;
      }
      paintPosition(); paintResults(); paintRecent();
      if (composing || [...query].length < 2) return;
      const request = startLookup();
      setSearchStatus('正在找可选地点…');
      session.timer = setTimeout(async () => {
        if (!active(request)) return;
        try {
          const places = await geocoder.search(query, request.signal);
          if (!active(request)) return;
          const savedIds = new Set(getPlaces().filter(place => equivalentName(`${place.name} ${place.address || ''}`).includes(equivalentName(query))).map(place => place.id));
          const matches = places.filter(place => !savedIds.has(place.id));
          paintResults(matches);
          if (!places.length && history.hidden) setSearchStatus('没有找到匹配地址，可以换个关键词或保存自定义名称。');
        } catch {
          if (active(request)) setSearchStatus('地址推荐暂不可用，可以继续填写名称。');
        }
      }, 650);
    }

    async function resolvePoint(coords, request) {
      session.coords = coords;
      session.selected = null;
      session.keepPoint = true;
      name.value = '';
      paintPosition(); paintResults();
      history.hidden = true;
      position.textContent = '正在查询这里的地名…';
      if (map && !mapElement.hidden) map.setView(coords, Math.max(map.getZoom(), 14));
      try {
        const [place, ...nearby] = await geocoder.reverse(coords, request.signal);
        if (!active(request)) return;
        if (!place) throw new Error('No named result');
        const closeToPoint = Math.abs(place.lat - coords[0]) < .001 && Math.abs(place.lng - coords[1]) < .001;
        session.selected = { ...place, id: closeToPoint ? place.id : null };
        name.value = place.name;
        paintPosition();
        paintResults(nearby, '附近地点');
      } catch {
        if (active(request)) position.textContent = '已获得坐标，暂未查到地名。请填写名称后确认。';
      } finally {
        if (active(request)) cancelLookup();
      }
    }

    async function apply(place) {
      if (!session || session.saving) return;
      cancelLookup();
      const current = session;
      current.saving = true;
      for (const control of form.elements) control.disabled = true;
      close.disabled = true;
      error.hidden = true;
      try {
        await current.onSave(place);
        if (session === current) dialog.close();
      } catch (reason) {
        if (session === current) showError(reason.message || '未能保存地点，请重试。');
      } finally {
        if (session === current) {
          current.saving = false;
          for (const control of form.elements) control.disabled = false;
          close.disabled = false;
        }
      }
    }

    function open(place, onSave) {
      if (dialog.open) return;
      session = { selected: place, coords: place && point(place), keepPoint: false, onSave, saving: false };
      const missingName = place && genericName(place.name);
      name.value = missingName ? '' : (place?.name || '');
      $('#journal-place-title').textContent = place ? '修改地点' : '添加地点';
      locate.disabled = pin.disabled = confirm.disabled = remove.disabled = name.disabled = close.disabled = false;
      remove.hidden = !place;
      error.hidden = true;
      paintRecent(); paintPosition(); paintResults();
      dialog.showModal();
      if (session.coords && missingName) {
        const request = startLookup();
        confirm.disabled = true;
        resolvePoint(session.coords, request);
      }
    }

    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      cancelLookup();
      session = null;
      map?.remove(); map = marker = null;
      mapElement.hidden = true;
      pin.setAttribute('aria-expanded', 'false');
    });
    dialog.addEventListener('cancel', event => { if (session?.saving) event.preventDefault(); });
    close.addEventListener('click', () => dialog.close());
    name.addEventListener('input', event => onInput(event.isComposing));
    name.addEventListener('compositionend', () => onInput());
    name.addEventListener('keydown', event => {
      if (event.key !== 'ArrowDown' || event.isComposing) return;
      const next = (!suggestions.hidden && results.firstElementChild) || (!history.hidden && recent.firstElementChild);
      if (next) { event.preventDefault(); next.focus(); }
    });
    remove.addEventListener('click', () => apply(null));
    locate.addEventListener('click', async () => {
      const request = startLookup();
      locate.disabled = confirm.disabled = true;
      error.hidden = true;
      paintResults();
      history.hidden = true;
      position.textContent = '正在定位…';
      try {
        const location = await currentPosition();
        if (!active(request)) return;
        const coords = geo.coordinates(location.coords.latitude, location.coords.longitude);
        if (!coords) throw new Error('Invalid position');
        await resolvePoint(coords, request);
      } catch {
        if (active(request)) { paintPosition(); paintRecent(); showError('未能取得设备位置。你可以搜索地址，或在地图上选点。'); }
      } finally { if (active(request)) cancelLookup(); }
    });
    pin.addEventListener('click', () => {
      if (!window.L) { showError('地图暂不可用，可以搜索或填写地点名称。'); return; }
      mapElement.hidden = !mapElement.hidden;
      pin.setAttribute('aria-expanded', String(!mapElement.hidden));
      if (mapElement.hidden) return;
      if (!map) {
        map = createMap(mapElement);
        map.on('click', event => {
          if (!session || session.saving) return;
          const coords = geo.coordinates(event.latlng.lat, event.latlng.wrap().lng);
          if (!coords) return;
          const request = startLookup();
          error.hidden = true;
          if (name.value.trim() && !session.selected && !genericName(name.value)) {
            session.coords = coords; session.keepPoint = true; paintPosition(); paintResults();
            return;
          }
          confirm.disabled = true;
          session.coords = coords; paintPosition(); paintResults();
          session.timer = setTimeout(() => { if (active(request)) resolvePoint(coords, request); }, 300);
        });
        if (session.coords) map.setView(session.coords, 15);
      }
      map.invalidateSize();
      paintPosition();
      if (!session.coords) position.textContent = '移动或缩放地图，点击你要记录的位置。';
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!session || session.saving || confirm.disabled) return;
      const label = name.value.trim();
      if (!label || genericName(label)) { showError('请输入具体的地点名称。'); return; }
      const selected = session.selected;
      const coords = session.coords;
      if (!selected && !coords) {
        const matches = getPlaces().filter(place => equivalentName(place.name) === equivalentName(label));
        if (matches.length === 1) { apply(matches[0]); return; }
      }
      const place = J.normalizePlace({ id: selected?.id || crypto.randomUUID(), name: label, address: selected?.address, lat: coords?.[0], lng: coords?.[1] });
      apply(place);
    });
    return { open, close: () => { if (dialog.open) dialog.close(); }, get saving() { return session?.saving; } };
  }

  window.JournalPlaces = { createFootprints, createPicker };
})();
