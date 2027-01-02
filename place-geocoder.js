(function (root) {
  'use strict';
  const endpoint = 'https://photon.komoot.io/';
  const text = value => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  const key = value => value.normalize('NFKC').toLowerCase();
  function coordinates(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return [Number(lat.toFixed(5)), Number(lng.toFixed(5))];
  }

  function readPlaces(response) {
    const seen = new Set(), places = [];
    for (const feature of Array.isArray(response?.features) ? response.features : []) {
      const props = feature?.properties;
      if (!props || feature.geometry?.type !== 'Point' || !Array.isArray(feature.geometry.coordinates)) continue;
      const [lng, lat] = feature.geometry.coordinates;
      const point = coordinates(lat, lng);
      if (!point) continue;
      const street = [props.street, props.housenumber].map(text).filter(Boolean).join(' ');
      const name = [props.name, street, props.district, props.locality, props.city, props.county, props.state].map(text).find(Boolean)?.slice(0, 60);
      if (!name) continue;
      const parts = [props.state, props.city, props.county, props.district, props.locality, street].map(text).filter(part => part && part !== name);
      const address = [...new Set(parts.length ? parts : [text(props.country)].filter(part => part && part !== name))].join(' · ').slice(0, 160);
      const signature = key(`${name}|${address}`);
      if (seen.has(signature)) continue;
      seen.add(signature);
      const sourceId = String(props.osm_id ?? '');
      const sourceType = String(props.osm_type ?? '');
      const id = /^[NRW]$/.test(sourceType) && /^\d{1,18}$/.test(sourceId) ? `osm-${sourceType}-${sourceId}` : null;
      places.push({ id, name, address, lat: point[0], lng: point[1] });
    }
    return places;
  }

  function create(fetcher = globalThis.fetch) {
    const cache = new Map();
    async function request(path, params, signal) {
      signal?.throwIfAborted();
      const url = new URL(path, endpoint);
      url.search = new URLSearchParams(params);
      const cached = cache.get(url.href);
      if (cached && Date.now() - cached.time < 300000) return cached.places;
      const controller = new AbortController();
      const abort = () => controller.abort(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const response = await fetcher(url, { signal: controller.signal, headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!response.ok) throw new Error('地址服务暂不可用。');
        const places = readPlaces(await response.json());
        cache.delete(url.href);
        cache.set(url.href, { places, time: Date.now() });
        if (cache.size > 24) cache.delete(cache.keys().next().value);
        return places;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    }
    return {
      async search(query, signal) {
        const places = await request('api/', { q: query, limit: 7 }, signal);
        if (places.length) return places;
        // Chinese addresses are commonly entered without spaces between administrative areas.
        const spaced = query.replace(/([\p{Script=Han}]{2,}?)(特别行政区|自治区|自治州|街道|[省市区县旗镇乡])(?=\p{Script=Han})/gu, '$1$2 ');
        return spaced === query ? places : request('api/', { q: spaced, limit: 7 }, signal);
      },
      reverse: ([lat, lng], signal) => request('reverse', { lat, lon: lng, limit: 5, radius: 4 }, signal)
    };
  }

  const api = { coordinates, readPlaces, create };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PlaceGeocoder = api;
})(typeof window !== 'undefined' ? window : globalThis);
