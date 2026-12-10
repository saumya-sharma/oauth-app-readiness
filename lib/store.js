// Optional durable storage for generated guides, using Vercel Blob.
// Active only when BLOB_READ_WRITE_TOKEN is set and @vercel/blob is installed.
// Without it, everything below is a no-op and the server uses local files (or /tmp on Vercel).
let blob = null;
function sdk() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  if (blob === null) { try { blob = require('@vercel/blob'); } catch (_) { blob = false; } }
  return blob || null;
}
const enabled = () => !!sdk();

async function put(guide) {
  const b = sdk(); if (!b) return false;
  try {
    await b.put(`generated/${guide.slug}.json`, JSON.stringify(guide), { access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 60 });
    return true;
  } catch (e) { console.error('blob put failed:', e.message); return false; }
}

async function get(slug) {
  const b = sdk(); if (!b) return null;
  try {
    const r = await b.list({ prefix: `generated/${slug}.json`, limit: 1 });
    const hit = r.blobs.find(x => x.pathname === `generated/${slug}.json`);
    if (!hit) return null;
    const res = await fetch(hit.url + '?t=' + Date.now());
    return res.ok ? await res.json() : null;
  } catch (e) { console.error('blob get failed:', e.message); return null; }
}

async function list() {
  const b = sdk(); if (!b) return [];
  try {
    const r = await b.list({ prefix: 'generated/', limit: 100 });
    const out = await Promise.all(r.blobs.map(async x => { try { const res = await fetch(x.url + '?t=' + Date.now()); return res.ok ? await res.json() : null; } catch (_) { return null; } }));
    return out.filter(Boolean);
  } catch (e) { console.error('blob list failed:', e.message); return []; }
}

module.exports = { put, get, list, enabled };
