const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../journal-basemap.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

function setup(native = false) {
  const calls = [];
  const timers = new Set();
  const events = new EventEmitter();
  const map = Object.assign(new EventEmitter(), {
    whenReady: callback => callback(), createPane: () => ({ style: {} }), attributionControl: { setPrefix() {} }
  });
  const message = { textContent: '' };
  const retry = Object.assign(new EventEmitter(), { addEventListener: EventEmitter.prototype.on, removeEventListener: EventEmitter.prototype.off });
  const status = { hidden: true, querySelector: key => key === '[data-basemap-message]' ? message : retry };

  function layer(kind) {
    return Object.assign(new EventEmitter(), {
      addTo() { calls.push(kind); return this; }, remove() { calls.push('remove ' + kind); }
    });
  }

  const raster = layer('raster');
  const vector = layer('vector');
  const vectorEvents = new EventEmitter();
  vector.getMaplibreMap = () => vectorEvents;
  const window = {
    Capacitor: { isNativePlatform: () => native }, maplibregl: {},
    addEventListener: events.on.bind(events), removeEventListener: events.off.bind(events),
    L: { map: () => map, tileLayer: () => raster, maplibreGL: () => vector, geoJSON: () => layer('outline') }
  };
  const navigator = { onLine: true };
  runInNewContext(source, {
    window, navigator, document: { querySelector: () => ({}) }, queueMicrotask,
    setTimeout: callback => { timers.add(callback); return callback; },
    clearTimeout: callback => timers.delete(callback),
    fetch: async () => ({ ok: true, json: async () => ({ type: 'FeatureCollection', features: [] }) })
  });
  window.JournalBasemap.create({}, status);
  return { calls, timers, raster, vectorEvents, status, message, retry, map, events };
}

test('a stalled raster map switches to vector, then stops showing the loading notice', async () => {
  const { calls, timers, vectorEvents, status, retry } = setup();
  assert.deepEqual(calls, ['raster']);
  assert.equal(status.hidden, false);
  [...timers][0]();
  await settle();
  assert.deepEqual(calls.slice(0, 2), ['raster', 'remove raster']);
  assert.ok(calls.includes('vector'));
  assert.ok(calls.includes('outline'));
  vectorEvents.emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'loaded' } });
  vectorEvents.emit('idle');
  assert.equal(status.hidden, true);
  assert.equal(retry.hidden, true);
  assert.equal(timers.size, 0);
  assert.equal(calls.at(-1), 'remove outline');
});

test('an Android map falls back to the local outline and can retry the online map', async () => {
  const { calls, raster, vectorEvents, status, message, retry, map, events } = setup(true);
  await settle();
  assert.deepEqual(calls, ['vector']);
  vectorEvents.emit('idle'); // The vector renderer reached idle with no loaded tiles.
  await settle();
  assert.ok(calls.includes('raster'));
  raster.emit('tileerror');
  raster.emit('load');
  await settle();
  assert.equal(status.hidden, false);
  assert.match(message.textContent, /离线简图/);
  assert.equal(retry.hidden, false);
  retry.emit('click');
  await settle();
  vectorEvents.emit('sourcedata', { sourceId: 'openmaptiles', tile: { state: 'loaded' } });
  vectorEvents.emit('idle');
  assert.equal(status.hidden, true);
  map.emit('unload');
  assert.equal(retry.listenerCount('click'), 0);
  assert.equal(events.listenerCount('online'), 0);
});
