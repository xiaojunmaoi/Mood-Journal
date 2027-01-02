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
      if (photo) {
        const image = document.createElement('img');
        image.alt = '';
        image.src = photoURL(photo);
        image.addEventListener('error', () => image.remove(), { once: true });
        box.append(image);
      } else {
        const icon = document.createElement('img');
        icon.alt = '';
        icon.src = 'assets/icons/map-pin.svg';
        icon.className = 'footprint-pin-symbol';
        box.append(icon);
      }
      const count = document.createElement('span');
      count.className = 'footprint-pin-count';
      count.textContent = group.records.length;
      box.append(count);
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
    let session, map, marker;

    const equivalentName = value => value.trim().normalize('NFKC').toLocaleLowerCase();
    function paintPosition() {
      const coords = session.coords;
      position.textContent = coords ? `地图坐标 ${coords.map(value => value.toFixed(5)).join('，')}` : '只填写名称也可以保存地点。';
      if (map && coords) {
        if (marker) marker.setLatLng(coords);
        else marker = window.L.circleMarker(coords, { radius: 8, color: '#215546', fillOpacity: 1, fillColor: '#fff' }).addTo(map);
      }
    }

    function paintRecent() {
      const query = equivalentName(name.value);
      const matches = getPlaces().filter(place => !query || equivalentName(place.name).includes(query)).slice(0, 5);
      recent.replaceChildren(...matches.map(place => {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'button outline'; button.textContent = place.name;
        if (session.coordsChanged) button.disabled = true;
        button.addEventListener('click', () => apply(place));
        return button;
      }));
    }

    function setPoint(lat, lng) {
      session.coords = [lat, lng];
      session.coordsChanged = true;
      error.hidden = true;
      paintPosition();
      paintRecent();
    }

    async function apply(place) {
      if (!session || session.saving) return;
      const current = session;
      current.saving = true;
      for (const control of form.elements) control.disabled = true;
      close.disabled = true;
      error.hidden = true;
      try {
        await current.onSave(place);
        if (session === current) dialog.close();
      } catch (reason) {
        if (session === current) { error.textContent = reason.message || '未能保存地点，请重试。'; error.hidden = false; }
      } finally {
        if (session === current) {
          current.saving = false;
          for (const control of form.elements) control.disabled = false;
          close.disabled = false;
          paintRecent();
        }
      }
    }

    function open(place, onSave) {
      if (dialog.open) return;
      session = { place, coords: place && point(place), coordsChanged: false, onSave, saving: false };
      name.value = place?.name || '';
      $('#journal-place-title').textContent = place ? '更换地点' : '添加地点';
      locate.disabled = pin.disabled = confirm.disabled = remove.disabled = name.disabled = close.disabled = false;
      remove.hidden = !place;
      error.hidden = true;
      paintRecent(); paintPosition();
      dialog.showModal();
    }

    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      session = null;
      map?.remove(); map = marker = null;
      mapElement.hidden = true;
      pin.setAttribute('aria-expanded', 'false');
    });
    dialog.addEventListener('cancel', event => { if (session?.saving) event.preventDefault(); });
    close.addEventListener('click', () => dialog.close());
    name.addEventListener('input', () => { error.hidden = true; paintRecent(); });
    remove.addEventListener('click', () => apply(null));
    locate.addEventListener('click', async () => {
      const current = session;
      locate.disabled = true;
      error.hidden = true;
      position.textContent = '正在定位…';
      try {
        const location = await currentPosition();
        if (current !== session || !dialog.open || current.saving) return;
        const { latitude, longitude } = location.coords;
        if (!name.value.trim()) name.value = '当前位置';
        setPoint(latitude, longitude);
        map?.setView(session.coords, 15);
      } catch {
        if (current === session && dialog.open && !current.saving) { paintPosition(); error.textContent = '未能取得当前位置。你可以手动输入名称，或在地图上选点。'; error.hidden = false; }
      } finally { if (current === session && !current.saving) locate.disabled = false; }
    });
    pin.addEventListener('click', () => {
      if (!window.L) { error.textContent = '地图暂不可用，可以输入地点名称。'; error.hidden = false; return; }
      mapElement.hidden = !mapElement.hidden;
      pin.setAttribute('aria-expanded', String(!mapElement.hidden));
      if (mapElement.hidden) return;
      if (!map) {
        map = createMap(mapElement);
        map.on('click', event => { if (session && !session.saving) setPoint(event.latlng.lat, event.latlng.wrap().lng); });
        if (session.coords) map.setView(session.coords, 15);
      }
      map.invalidateSize();
      paintPosition();
      if (!session.coords) position.textContent = '移动或缩放地图，点击你要记录的位置。';
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!session || session.saving) return;
      const label = name.value.trim();
      if (!label) { error.textContent = '请输入地点名称。'; error.hidden = false; return; }
      const existing = !session.coordsChanged && getPlaces().find(place => equivalentName(place.name) === equivalentName(label));
      if (existing) { apply(existing); return; }
      const samePlace = session.place && !session.coordsChanged && equivalentName(session.place.name) === equivalentName(label);
      const id = samePlace ? session.place.id : crypto.randomUUID();
      const coords = session.coords;
      const place = J.normalizePlace({ id, name: label, lat: coords?.[0], lng: coords?.[1] });
      apply(place);
    });
    return { open, close: () => { if (dialog.open) dialog.close(); }, get saving() { return session?.saving; } };
  }

  window.JournalPlaces = { createFootprints, createPicker };
})();
