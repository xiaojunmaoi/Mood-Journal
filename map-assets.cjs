module.exports = {
  'assets/leaflet/leaflet.css': 'node_modules/leaflet/dist/leaflet.css',
  'assets/leaflet/leaflet.js': 'node_modules/leaflet/dist/leaflet.js',
  'assets/leaflet/leaflet.markercluster.js': 'node_modules/leaflet.markercluster/dist/leaflet.markercluster.js',
  'assets/leaflet/LICENSE-leaflet.txt': 'node_modules/leaflet/LICENSE',
  'assets/leaflet/LICENSE-markercluster.txt': 'node_modules/leaflet.markercluster/MIT-LICENCE.txt',
  ...Object.fromEntries(['layers.png', 'layers-2x.png', 'marker-icon.png', 'marker-icon-2x.png', 'marker-shadow.png']
    .map(name => [`assets/leaflet/images/${name}`, `node_modules/leaflet/dist/images/${name}`]))
};
