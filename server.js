// Zero-dependency Node server. Run: node server.js  (Node 18+)
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const R = require('./lib/render');
const { investigate, slugify, catalogue } = require('./lib/agent');
const llm = require('./lib/llm');
const pages = require('./lib/pages');

const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, 'data');
const LIB = path.join(DATA, 'library');
const ON_VERCEL = !!process.env.VERCEL;
// Bundled example guides ship with the app and are read-only on Vercel.
const SEED = path.join(DATA, 'generated');
// New guides go here. On Vercel only /tmp is writable, and it does not persist across instances.
const GEN = process.env.GENERATED_DIR || (ON_VERCEL ? '/tmp/generated' : SEED);
fs.mkdirSync(GEN, { recursive: true });
const store = require('./lib/store');

const readJSON = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const library = () => fs.readdirSync(LIB).filter(f => f.endsWith('.json')).map(f => readJSON(path.join(LIB, f)))
  .sort((a, b) => a.difficulty.level - b.difficulty.level);
const readDir = d => { try { return fs.readdirSync(d).filter(f => f.endsWith('.json')).map(f => readJSON(path.join(d, f))); } catch (_) { return []; } };
async function generated() {
  const all = new Map();
  for (const g of readDir(SEED)) all.set(g.slug, g);
  if (GEN !== SEED) for (const g of readDir(GEN)) all.set(g.slug, g);
  for (const g of await store.list()) all.set(g.slug, g);
  return [...all.values()].sort((a, b) => (b.generated_at || '').localeCompare(a.generated_at || ''));
}
async function findGuide(slug) {
  const lf = path.join(LIB, slug + '.json'); if (fs.existsSync(lf)) return readJSON(lf);
  for (const d of [GEN, SEED]) { const gf = path.join(d, slug + '.json'); if (fs.existsSync(gf)) return readJSON(gf); }
  return await store.get(slug);
}
// map a query to an existing library guide (by slug, name or Composio slug)
function libraryHit(q) {
  const k = slugify(q).replace(/-/g, '');
  return library().find(g => [g.slug, g.name, g.composio?.slug, g.website].filter(Boolean).some(x => slugify(x).replace(/-/g, '') === k || slugify(x).replace(/-/g, '').startsWith(k) && k.length >= 4));
}

const baseUrl = req => process.env.PUBLIC_URL || `${(req.headers['x-forwarded-proto'] || 'http').split(',')[0]}://${req.headers['x-forwarded-host'] || req.headers.host}`;
const send = (res, code, body, type = 'text/html; charset=utf-8', extra = {}) => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra }); res.end(body); };

const running = new Map(); // slug -> promise
const MAX_CONCURRENT = 3;

async function runGeneration(q, emit) {
  const slugGuess = slugify(q);
  if (running.has(slugGuess)) { emit({ type: 'step', msg: 'Someone is already researching this app. Waiting for that run.' }); return running.get(slugGuess); }
  if (running.size >= MAX_CONCURRENT) throw new Error('Too many live runs at once. Try again in a minute.');
  const p = (async () => {
    const g = await investigate(q, emit);
    if ((await findGuide(g.slug))?.kind === 'library') g.slug = g.slug + '-generated';
    fs.writeFileSync(path.join(GEN, g.slug + '.json'), JSON.stringify(g, null, 1));
    g.persisted = await store.put(g); // true only when a durable store (Vercel Blob) is configured
    return g;
  })();
  running.set(slugGuess, p);
  try { return await p; } finally { running.delete(slugGuess); }
}

async function handler(req, res) {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  try {
    if (p.startsWith('/static/')) {
      const f = path.join(__dirname, 'public', path.basename(p));
      if (!fs.existsSync(f)) return send(res, 404, 'Not found', 'text/plain');
      return send(res, 200, fs.readFileSync(f), p.endsWith('.css') ? 'text/css' : 'application/javascript', { 'Cache-Control': 'max-age=300' });
    }
    if (p === '/') return send(res, 200, R.homePage(library(), await generated(), catalogue));
    if (p === '/catalogue') {
      const have = {}; for (const g of [...library(), ...(await generated())]) if (g.composio?.slug) have[g.composio.slug] = g.slug;
      return send(res, 200, R.cataloguePage(catalogue, have));
    }
    if (p === '/verification') return send(res, 200, pages.verificationPage(library(), await generated(), readJSON(path.join(DATA, 'verification.json'))));
    if (p === '/about') return send(res, 200, pages.aboutPage(llm.config()));
    if (p === '/healthz') return send(res, 200, JSON.stringify({ ok: true, model: !!llm.config(), durableStore: store.enabled(), storedGuides: store.enabled() ? (await store.list()).length : 0 }), 'application/json');

    let m = p.match(/^\/guides\/([a-z0-9-]+)(\.md|\.json)?$/);
    if (m) {
      const g = await findGuide(m[1]);
      if (!g) return send(res, 404, R.layout('Not found', `<h1>No guide called ${R.esc(m[1])}</h1><p><a href="/generate?q=${encodeURIComponent(m[1])}">Generate one now</a></p>`));
      const url = `${baseUrl(req)}/guides/${g.slug}`;
      if (m[2] === '.json') return send(res, 200, JSON.stringify(g, null, 2), 'application/json');
      if (m[2] === '.md') return send(res, 200, R.markdown(g, url), 'text/markdown; charset=utf-8');
      return send(res, 200, R.guidePage(g, { url, fresh: u.searchParams.has('new') }));
    }

    if (p === '/generate') {
      const q = (u.searchParams.get('q') || '').trim().slice(0, 200);
      if (!q) return send(res, 302, '', 'text/plain', { Location: '/' });
      const force = u.searchParams.get('force') === '1';
      const hit = !force && libraryHit(q);
      if (hit) return send(res, 200, R.layout(hit.name, `<h1>${R.esc(hit.name)} is already in the library</h1><p><a class="button" href="/guides/${hit.slug}">Open the library guide</a> or <a href="/generate?q=${encodeURIComponent(q)}&force=1">watch the agent research it live anyway</a> to compare.</p>`));
      const existing = !force && await findGuide(slugify(q));
      if (existing) return send(res, 302, '', 'text/plain', { Location: `/guides/${existing.slug}` });
      return send(res, 200, R.generatePage(q, force));
    }

    if (p === '/api/generate') { // Server-sent events
      const q = (u.searchParams.get('q') || '').trim().slice(0, 200);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
      const emit = e => res.write(`data: ${JSON.stringify(e)}\n\n`);
      const ping = setInterval(() => res.write(': ping\n\n'), 10000);
      try { const g = await runGeneration(q, emit); emit({ type: 'done', slug: g.slug, mode: g.mode }); }
      catch (e) { emit({ type: 'error', msg: e.message }); }
      finally { clearInterval(ping); res.end(); }
      return;
    }
    if (p === '/api/generate-sync') {
      const q = (u.searchParams.get('q') || '').trim().slice(0, 200);
      const g = await runGeneration(q, () => {});
      return send(res, 302, '', 'text/plain', { Location: `/guides/${g.slug}?new=1` });
    }
    if (p === '/api/catalogue') return send(res, 200, JSON.stringify(catalogue), 'application/json');
    return send(res, 404, R.layout('Not found', '<h1>Not found</h1>'));
  } catch (e) {
    console.error(e);
    return send(res, 500, R.layout('Error', `<h1>Something went wrong</h1><p>${R.esc(e.message)}</p>`));
  }
}

module.exports = handler;

if (require.main === module) {
  http.createServer(handler).listen(PORT, () => console.log(`OAuth App Readiness on http://localhost:${PORT}  (model: ${llm.config() ? llm.config().provider + ' ' + llm.config().model : 'none, extractive mode'})`));
}
