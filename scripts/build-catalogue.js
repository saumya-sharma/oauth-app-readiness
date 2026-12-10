// Builds data/composio_toolkits.json from Composio's public toolkit index (docs.composio.dev/toolkits.md).
// Keeps only toolkits whose auth methods include an OAuth scheme.
const fs = require('fs');
const path = require('path');
(async () => {
  const res = await fetch('https://docs.composio.dev/toolkits.md');
  const md = await res.text();
  const rows = [];
  for (const line of md.split('\n')) {
    const m = line.match(/^\| \[(.+?)\]\(\/toolkits\/(.+?)\.md\) \| `(.+?)` \| (\d+) \| (\d+) \| (.+?) \| (.+?) \|$/);
    if (!m) continue;
    const auth = m[6].split(',').map(s => s.trim());
    if (!auth.some(a => a === 'OAUTH2' || a === 'OAUTH1')) continue;
    rows.push({ name: m[1], page: m[2], slug: m[3], tools: +m[4], triggers: +m[5], auth, managed: m[7].trim() === 'Yes' });
  }
  const out = { source: 'https://docs.composio.dev/toolkits.md', fetched_at: new Date().toISOString(), count: rows.length, toolkits: rows };
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'composio_toolkits.json'), JSON.stringify(out, null, 1));
  console.log('OAuth toolkits:', rows.length, 'managed:', rows.filter(r => r.managed).length);
})();
