(() => {
  'use strict';
  const osmCredit = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>';
  const vectorCredit = '<a href="https://openfreemap.org/" target="_blank" rel="noopener noreferrer">OpenFreeMap</a> · © OpenMapTiles · ' + osmCredit;
  const tileWait = 5500;
  let vectorAssets, landData;

  function loadAsset(tag, attributes) {
    return new Promise((resolve, reject) => {
      const element = Object.assign(document.createElement(tag), attributes);
      const discard = () => {
        clearTimeout(deadline);
        element.remove();
        reject(new Error('地图资源未能加载。'));
      };
      const deadline = setTimeout(discard, tileWait);
      element.onload = () => { clearTimeout(deadline); resolve(); };
      element.onerror = discard;
      document.head.append(element);
    });
  }

  function loadVectorAssets() {
    vectorAssets ??= Promise.all([
      window.maplibregl || loadAsset('script', { src: 'assets/maplibre/maplibre-gl.js' }),
      document.querySelector('#maplibre-style') || loadAsset('link', { id: 'maplibre-style', rel: 'stylesheet', href: 'assets/maplibre/maplibre-gl.css' })
    ]).then(() => window.L.maplibreGL || loadAsset('script', { src: 'assets/maplibre/leaflet-maplibre-gl.js' }))
      .catch(error => { vectorAssets = null; throw error; });
    return vectorAssets;
  }

  function create(container, status) {
    const L = window.L;
    const map = L.map(container, { scrollWheelZoom: false, maxZoom: 19 });
    map.attributionControl.setPrefix(false);
    map.createPane('offlineOutline').style.zIndex = '180';
    const message = status.querySelector('[data-basemap-message]');
    const retryButton = status.querySelector('[data-basemap-retry]');
    const providers = window.Capacitor?.isNativePlatform() ? ['vector', 'raster'] : ['raster', 'vector'];
    let attempt = 0, timer, layer, outline, unavailable = false;

    function show(text, retry = false) {
      message.textContent = text;
      retryButton.hidden = !retry;
      status.hidden = false;
    }

    function showOutline(current) {
      if (outline) return;
      landData ??= fetch('assets/maps/land-110m.geojson').then(response => {
        if (!response.ok) throw new Error('离线简图未能加载。');
        return response.json();
      }).catch(error => { landData = null; throw error; });
      landData.then(data => {
        if (current !== attempt || status.hidden) return;
        outline = L.geoJSON(data, {
          pane: 'offlineOutline', interactive: false, attribution: 'Natural Earth',
          style: { color: '#a9bcaa', weight: 1, fillColor: '#e7ede2', fillOpacity: 1 }
        }).addTo(map);
        if (unavailable) show('底图暂不可用 · 离线简图', true);
      }).catch(() => {});
    }

    function load(index = 0) {
      const current = ++attempt;
      clearTimeout(timer);
      timer = null;
      layer?.remove();
      layer = null;
      unavailable = index >= providers.length || navigator.onLine === false;
      if (unavailable) {
        show(outline ? '底图暂不可用 · 离线简图' : '底图暂不可用', true);
        showOutline(current);
        return;
      }

      show(index ? '正在切换底图…' : '正在加载底图…');
      if (index) showOutline(current);
      const isCurrent = () => current === attempt;
      const fail = () => { if (isCurrent()) load(index + 1); };
      const startTimer = () => {
        if (!isCurrent()) return;
        clearTimeout(timer);
        timer = setTimeout(fail, tileWait);
      };
      const ready = () => {
        if (!isCurrent()) return;
        clearTimeout(timer);
        timer = null;
        status.hidden = true;
        outline?.remove();
        outline = null;
      };
      startTimer();

      if (providers[index] === 'raster') {
        let failed = false;
        layer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: osmCredit, maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin'
        }).on('loading', () => { failed = false; startTimer(); })
          .on('tileerror', () => { failed = true; })
          .on('load', () => { if (failed) queueMicrotask(fail); else ready(); });
        layer.addTo(map);
        return;
      }

      loadVectorAssets().then(() => {
        if (!isCurrent()) return;
        layer = L.maplibreGL({
          style: 'https://tiles.openfreemap.org/styles/positron', interactive: false,
          attributionControl: { customAttribution: vectorCredit }
        });
        try {
          layer.addTo(map);
        } catch (error) {
          // The adapter may attach its container before a WebGL context can be created.
          if (!layer.getMaplibreMap()) {
            layer.getContainer()?.remove();
            layer.onRemove = () => {};
          }
          throw error;
        }
        const vector = layer.getMaplibreMap();
        let drewTile = false;
        vector.on('sourcedataloading', event => {
          if (isCurrent() && !timer && event.sourceId === 'openmaptiles' && event.tile) {
            drewTile = false;
            startTimer();
          }
        });
        vector.on('sourcedata', event => {
          if (event.sourceId === 'openmaptiles' && event.tile?.state === 'loaded') drewTile = true;
        });
        vector.on('idle', () => {
          if (!isCurrent() || !timer) return;
          if (drewTile) ready();
          else fail();
        });
        vector.on('webglcontextlost', fail);
      }).catch(fail);
    }

    const retry = () => load();
    const reconnect = () => { if (unavailable) retry(); };
    retryButton.addEventListener('click', retry);
    window.addEventListener('online', reconnect);
    map.on('unload', () => {
      ++attempt;
      clearTimeout(timer);
      retryButton.removeEventListener('click', retry);
      window.removeEventListener('online', reconnect);
      status.hidden = true;
    });
    map.whenReady(retry);
    return map;
  }

  window.JournalBasemap = { create };
})();
