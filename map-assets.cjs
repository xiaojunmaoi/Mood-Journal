module.exports = {
  'assets/leaflet/leaflet.css': 'node_modules/leaflet/dist/leaflet.css',
  'assets/leaflet/leaflet.js': 'node_modules/leaflet/dist/leaflet.js',
  'assets/leaflet/leaflet.markercluster.js': 'node_modules/leaflet.markercluster/dist/leaflet.markercluster.js',
  'assets/leaflet/LICENSE-leaflet.txt': 'node_modules/leaflet/LICENSE',
  'assets/leaflet/LICENSE-markercluster.txt': 'node_modules/leaflet.markercluster/MIT-LICENCE.txt',
  'assets/maplibre/maplibre-gl.js': 'node_modules/maplibre-gl/dist/maplibre-gl.js',
  'assets/maplibre/maplibre-gl.css': 'node_modules/maplibre-gl/dist/maplibre-gl.css',
  'assets/maplibre/leaflet-maplibre-gl.js': 'node_modules/@maplibre/maplibre-gl-leaflet/leaflet-maplibre-gl.js',
  'assets/maplibre/LICENSE-maplibre-gl.txt': 'node_modules/maplibre-gl/dist/LICENSE.txt',
  'assets/maplibre/LICENSE-adapter.txt': 'node_modules/@maplibre/maplibre-gl-leaflet/LICENSE',
  'assets/maps/land-110m.geojson': 'assets/maps/land-110m.geojson',
  ...Object.fromEntries(['layers.png', 'layers-2x.png', 'marker-icon.png', 'marker-icon-2x.png', 'marker-shadow.png']
    .map(name => [`assets/leaflet/images/${name}`, `node_modules/leaflet/dist/images/${name}`]))
};
