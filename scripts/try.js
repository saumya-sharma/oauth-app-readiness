const { investigate } = require('../lib/agent');
const fs = require('fs');
(async () => {
  const g = await investigate(process.argv[2], e => console.log('>', e.msg));
  fs.writeFileSync('/tmp/try-' + g.slug + '.json', JSON.stringify(g, null, 2));
  console.log(JSON.stringify({ mode: g.mode, diff: g.difficulty, time: g.time, ver: g.verification, steps: g.steps.length, gotchas: g.gotchas.length, sources: g.sources.map(s => s.url) }, null, 1));
})();
