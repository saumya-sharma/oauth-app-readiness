// Walks a guide and checks every quoted claim against the text of the sources it cites.
const { norm } = require('./text');

function* claims(g) {
  const lists = ['decide_first', 'steps', 'requirements', 'gotchas', 'blockers'];
  if (g.time?.ev) yield { where: 'time', item: g.time };
  for (const k of lists) for (const [i, item] of (g[k] || []).entries()) if (item.ev) yield { where: `${k}[${i}]`, item };
}

function checkGuide(g, textById) {
  const results = [];
  for (const { where, item } of claims(g)) {
    const ev = item.ev;
    if (ev.t !== 'source') { results.push({ where, type: ev.t, status: ev.t }); continue; }
    const quotes = Array.isArray(ev.q) ? ev.q : [ev.q];
    let allFound = true; const foundIn = [];
    for (const q of quotes) {
      const nq = norm(q || '').replace(/^[\s"'.,;:]+|[\s"'.,;:]+$/g, '');
      const hit = (ev.s || []).find(id => textById[id] && nq && textById[id].includes(nq));
      if (hit) foundIn.push(hit); else allFound = false;
    }
    const unreachable = (ev.s || []).every(id => textById[id] == null);
    results.push({ where, type: 'source', status: allFound ? 'quote-verified' : unreachable ? 'source-unreachable' : 'quote-not-found', sources: ev.s, foundIn });
  }
  return results;
}

module.exports = { checkGuide, claims };
