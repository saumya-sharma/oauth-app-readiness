// Re-fetches every source cited by the library guides and checks each quote is really on the page.
// Writes data/verification.json, which the /verification page shows.
const fs = require('fs');
const path = require('path');
const { page } = require('../lib/fetcher');
const { norm } = require('../lib/text');
const { checkGuide } = require('../lib/evidence');

(async () => {
  const dir = path.join(__dirname, '..', 'data', 'library');
  const report = { checked_at: new Date().toISOString(), guides: [] };
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
    const g = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const textById = {}; const fetchStatus = {};
    await Promise.all(g.sources.map(async s => {
      const p = await page(s.url, { timeout: 20000, maxBytes: 4_000_000 });
      fetchStatus[s.id] = { status: p.status, error: p.error };
      if (p.ok) textById[s.id] = norm(p.text);
    }));
    const results = checkGuide(g, textById);
    const counts = results.reduce((a, r) => (a[r.status] = (a[r.status] || 0) + 1, a), {});
    report.guides.push({ slug: g.slug, name: g.name, counts, fetchStatus, results });
    console.log(g.slug, JSON.stringify(counts), JSON.stringify(fetchStatus));
    for (const r of results.filter(r => r.status === 'quote-not-found' || r.status === 'source-unreachable')) console.log('   ', r.status, r.where, r.sources);
  }
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'verification.json'), JSON.stringify(report, null, 1));
})();
