const fs = require('node:fs');
const path = require('node:path');

const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: key } = process.env;
if (Boolean(url) !== Boolean(key)) {
  throw new Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY together.');
}
if (process.argv.includes('--require-sync') && !url) {
  throw new Error('Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in Vercel before deploying the account-enabled site.');
}

let config = null;
if (url) {
  const endpoint = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (endpoint.pathname !== '/' || endpoint.search || endpoint.hash ||
      endpoint.username || endpoint.password ||
      (endpoint.protocol !== 'https:' && !(local && endpoint.protocol === 'http:'))) {
    throw new Error('SUPABASE_URL must be an HTTPS origin or a local HTTP origin.');
  }
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw new Error('Use a Supabase publishable key. This key is included in the app bundle.');
  }
  config = { url: endpoint.origin, key };
}

module.exports = 'window.JournalSyncConfig = ' + JSON.stringify(config) + ';\n';
