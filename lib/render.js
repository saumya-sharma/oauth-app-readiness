// Server-side HTML. Every page works without JavaScript except the live generation log and the checklist ticks.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function layout(title, body, { desc = '' } = {}) {
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<link rel="stylesheet" href="/static/style.css"></head><body>
<header class="top"><a class="brand" href="/">OAuth App Readiness</a><nav><a href="/">Library</a><a href="/catalogue">All OAuth apps</a><a href="/verification">Verification</a><a href="/about">How it works</a></nav></header>
<main>${body}</main>
<footer>Guides are built from public documentation and credential-free checks. Every claim says whether it was tested, is backed by a quoted source, or is uncertain.</footer>
<script src="/static/app.js" defer></script></body></html>`;
}

const LEVELS = ['', 'Easy', 'Fairly easy', 'Moderate', 'Hard', 'Very hard'];
const cap = x => { x = String(x || ''); return x.charAt(0).toUpperCase() + x.slice(1); };
function meter(level) {
  let d = '';
  for (let i = 1; i <= 5; i++) d += `<span class="dot ${i <= level ? 'on l' + level : ''}"></span>`;
  return `<span class="meter" title="Difficulty ${level} of 5">${d}</span>`;
}

function chip(ev, g) {
  if (!ev) return '';
  const srcs = (ev.s || []).map(id => {
    const s = (g.sources || []).find(x => x.id === id);
    const t = (g.tests || []).find(x => x.id === id);
    if (s) return `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(id)}</a>`;
    if (t) return `<a href="#test-${esc(id)}">${esc(id)}</a>`;
    return esc(id);
  }).join(', ');
  const quotes = (Array.isArray(ev.q) ? ev.q : ev.q ? [ev.q] : []).map(q => `<q>${esc(q)}</q>`).join(' ');
  if (ev.t === 'tested') return `<details class="ev tested"><summary>Tested ${srcs}</summary>${esc(ev.note || '')}</details>`;
  if (ev.t === 'source') return `<details class="ev source"><summary>Source ${srcs}${ev.verified ? ' <span class="tick" title="Quote found on the page by the checker">quote checked</span>' : ''}${ev.partial ? ' <span class="tick">partly supported</span>' : ''}</summary>${quotes}${ev.partial ? `<br><span class="small">Context check: ${esc(ev.partial)}</span>` : ''}</details>`;
  return `<details class="ev uncertain"><summary>${srcs ? 'Uncertain ' + srcs : 'Uncertain, no source'}</summary>${esc(ev.note || '')}${quotes ? '<br>' + quotes : ''}</details>`;
}

const WHO = { you: ['you', 'You'], agent: ['agent', 'Agent can do'], provider: ['provider', 'Provider wait'] };

function guidePage(g, { url, fresh } = {}) {
  const lvl = g.difficulty?.level || 3;
  const comp = g.composio;
  const counts = { tested: 0, source: 0, uncertain: 0 };
  for (const k of ['decide_first', 'steps', 'requirements', 'gotchas', 'blockers']) for (const it of g[k] || []) if (it.ev) counts[it.ev.t] = (counts[it.ev.t] || 0) + 1;
  if (g.time?.ev) counts[g.time.ev.t]++;
  const kindLabel = g.kind === 'library' ? `Library guide, researched and checked on ${esc(g.checked_on)}` : `Generated live by the agent on ${esc(new Date(g.generated_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }))} UTC in ${g.mode === 'llm' ? 'model mode (' + esc(g.model) + ')' : 'extractive mode (no model)'}`;
  const list = (items, k = 'text') => (items || []).map(it => `<li><div>${esc(it[k])}</div>${chip(it.ev, g)}</li>`).join('');
  const body = `
<article class="guide" data-slug="${esc(g.slug)}">
${fresh ? '<p class="notice">Your guide is ready. The link below is stable, so you can share it.</p>' : ''}
<div class="title-row"><h1>${esc(g.name)}</h1><span class="badge ${g.kind}">${g.kind === 'library' ? 'Library' : 'Generated'}</span></div>
<p class="meta">${kindLabel}. ${g.website ? `Website: <a href="${esc(g.website)}" target="_blank" rel="noopener">${esc(g.website)}</a>.` : ''}</p>
<div class="share"><input readonly value="${esc(url)}" aria-label="Shareable link"><button data-copy="${esc(url)}">Copy link</button><a href="/guides/${esc(g.slug)}.md">Markdown</a><a href="/guides/${esc(g.slug)}.json">JSON</a>${g.kind === 'generated' ? `<a href="/generate?q=${encodeURIComponent(g.query || g.name)}&force=1">Regenerate</a>` : ''}</div>

<section class="overview">
  <div class="card"><h3>Difficulty</h3>${meter(lvl)}<p class="big">${esc(cap(g.difficulty?.label || LEVELS[lvl]))}</p><p>${esc(g.difficulty?.reason)}</p></div>
  <div class="card"><h3>Time and effort</h3><dl><dt>Hands-on</dt><dd>${esc(g.time?.hands_on)}</dd><dt>Approval wait</dt><dd>${esc(g.time?.approval_wait)}</dd><dt>Overall</dt><dd>${esc(g.time?.total)}</dd></dl>${chip(g.time?.ev, g)}</div>
  <div class="card"><h3>Do you need your own OAuth app?</h3>${comp ? (comp.managed
    ? `<p><b>Not to start.</b> Composio has a managed OAuth app for ${esc(comp.slug)}, so you can connect users today. You need your own app for your name on the consent screen, your own scopes or your own rate limits.</p>`
    : `<p><b>Yes.</b> Composio lists ${esc(comp.slug)} without a managed OAuth app, so you must register your own.</p>`) + `<p class="small"><a href="${esc(comp.url)}" target="_blank" rel="noopener">Composio toolkit page</a></p>`
    : '<p>Not in Composio\'s OAuth catalogue, so assume you need your own app.</p>'}</div>
</section>
<p class="summary">${esc(g.summary)}</p>
<p class="evcount">Evidence in this guide: <span class="pill tested">${counts.tested} tested</span> <span class="pill source">${counts.source} source-backed</span> <span class="pill uncertain">${counts.uncertain} uncertain</span>${g.verification ? `. Checker: ${g.verification.quotes_verified} quotes found on their pages, ${g.verification.downgraded} claims downgraded.` : ''}${g.verification_context?.checked ? ` Context check: ${g.verification_context.checked} claims re-read, ${g.verification_context.downgraded} downgraded, ${g.verification_context.partial} partly supported.` : ''}</p>

${g.decide_first?.length ? `<section><h2>Decide first</h2><ul class="claims">${list(g.decide_first)}</ul></section>` : ''}

<section><h2>Steps</h2><ol class="steps">${(g.steps || []).map(s => `<li><div class="step-h"><b>${esc(s.title)}</b><span class="who ${WHO[s.who]?.[0] || 'you'}">${WHO[s.who]?.[1] || 'You'}</span></div><div>${esc(s.detail)}</div>${chip(s.ev, g)}</li>`).join('')}</ol></section>

<section class="two"><div><h2>Requirements</h2><ul class="claims">${list(g.requirements)}</ul></div><div><h2>Gotchas</h2><ul class="claims">${list(g.gotchas)}</ul></div></section>

<section class="two"><div class="card"><h2>What an agent can do</h2><ul>${(g.agent_can || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div><div class="card"><h2>Where you take over</h2><ul>${(g.you_must || []).map(x => `<li>${esc(x)}</li>`).join('')}</ul></div></section>

${g.blockers?.length ? `<section><h2>If you get stuck</h2><table class="blockers"><tr><th>Blocker</th><th>What to do</th></tr>${g.blockers.map(b => `<tr><td>${esc(b.blocker)}</td><td>${esc(b.fix)}${chip(b.ev, g)}</td></tr>`).join('')}</table></section>` : ''}

<section><h2>Checklist</h2><ul class="checklist">${(g.checklist || []).map((c, i) => `<li><label><input type="checkbox" data-i="${i}"> ${esc(c)}</label></li>`).join('')}</ul><p class="small">Ticks are saved in this browser only.</p></section>

<section><h2>Evidence</h2>
<h3>Sources read</h3><ol class="sources">${(g.sources || []).map(s => `<li id="src-${esc(s.id)}"><b>${esc(s.id)}</b> <a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title || s.url)}</a> <span class="small">${esc(s.url)}</span></li>`).join('')}</ol>
<h3>Tests run</h3>${(g.tests || []).length ? `<ul class="tests">${g.tests.map(t => `<li id="test-${esc(t.id)}"><b>${esc(t.id)}</b> ${esc(t.what)}: ${esc(t.result)}</li>`).join('')}</ul>` : '<p>None.</p>'}
${g.signals ? `<h3>Keyword signals</h3><p class="small">Rough rating from keywords: ${g.heuristic?.level}/5. ${esc((g.heuristic?.why || []).join('; '))}. ${esc(g.heuristic?.note || '')}</p>` : ''}
${g.log ? `<details><summary>Agent log (${g.log.length} steps, ${Math.round((g.duration_ms || 0) / 1000)} s)</summary><ol class="log">${g.log.map(l => `<li><span>${(l.t / 1000).toFixed(1)}s</span> ${esc(l.msg)}</li>`).join('')}</ol></details>` : ''}
</section>
</article>`;
  return layout(`${g.name}: OAuth app setup and approval guide`, body, { desc: `${LEVELS[lvl]} (${lvl}/5). ${g.summary || ''}`.slice(0, 200) });
}

function homePage(library, generated, catalogue) {
  const card = g => `<a class="lib-card" href="/guides/${esc(g.slug)}"><div class="lc-h"><b>${esc(g.name)}</b>${meter(g.difficulty.level)}</div><div class="small">${esc(cap(g.difficulty.label))}</div><div class="small">${g.kind === 'generated' ? 'Generated ' + esc((g.generated_at || '').slice(0, 10)) + (g.mode === 'llm' ? ', model mode' : ', extractive mode') : ''}</div><div class="lc-t">${esc(cap(g.time.total))}</div></a>`;
  const managed = catalogue.toolkits.filter(t => t.managed).length;
  const body = `
<section class="hero"><h1>How long will it take to get an OAuth app approved?</h1>
<p>Look up an app to see how hard setup is, the likely wait for approval, the requirements that trip people up, and which parts an agent can do for you. Or ask the agent to research any app now.</p>
<form action="/generate" method="get" class="gen"><input name="q" placeholder="App name or website, for example Zoom or strava.com" required autofocus><button>Research this app</button></form>
<p class="small">Live research reads public docs, so a new app takes about 20 to 60 seconds. Library guides open instantly.</p></section>

<section><h2>Library</h2><p class="small">Six apps picked for different setup challenges. Each was researched by hand with agent help, and every quote was re-checked against the live page by a script.</p><div class="lib-grid">${library.map(card).join('')}</div></section>

${generated.length ? `<section><h2>Generated by the agent</h2><div class="lib-grid">${generated.map(card).join('')}</div></section>` : ''}

<section><h2>All ${catalogue.count} OAuth apps in Composio's catalogue</h2><p>${managed} have a Composio-managed OAuth app, so developers can start without registering anything. The other ${catalogue.count - managed} need the developer's own app, which is where these guides matter most. <a href="/catalogue">Browse and generate a guide for any of them</a>.</p></section>`;
  return layout('OAuth App Readiness', body, { desc: 'Guides for getting an OAuth app set up and approved, with evidence.' });
}

function cataloguePage(catalogue, haveSlugs) {
  const rows = catalogue.toolkits.map(t => `<tr data-name="${esc((t.name + ' ' + t.slug).toLowerCase())}" data-managed="${t.managed}"><td>${esc(t.name)}</td><td><code>${esc(t.slug)}</code></td><td>${esc(t.auth.join(', '))}</td><td>${t.managed ? 'Yes' : '<b>No, bring your own</b>'}</td><td>${haveSlugs[t.slug] ? `<a href="/guides/${esc(haveSlugs[t.slug])}">Open guide</a>` : `<a href="/generate?q=${encodeURIComponent(t.name)}">Generate</a>`}</td></tr>`).join('');
  const body = `<h1>OAuth apps in Composio's catalogue</h1>
<p class="small">From <a href="${esc(catalogue.source)}">${esc(catalogue.source)}</a>, fetched ${esc(catalogue.fetched_at.slice(0, 10))}. Only toolkits whose auth includes OAUTH2 or OAUTH1.</p>
<div class="filters"><input id="filter" placeholder="Filter by name"><label><input type="checkbox" id="onlyown"> Only apps without a managed OAuth app</label></div>
<table class="cat"><thead><tr><th>App</th><th>Slug</th><th>Auth</th><th>Composio-managed app</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
  return layout('All OAuth apps', body);
}

function generatePage(q, force) {
  const body = `<h1>Researching ${esc(q)}</h1>
<p class="small">The agent is reading public documentation and running credential-free checks. You will be taken to the guide when it is done.</p>
<ol id="live" class="log live" data-q="${esc(q)}" data-force="${force ? 1 : 0}"></ol>
<p id="done"></p>
<noscript>This page needs JavaScript to show progress. <a href="/api/generate-sync?q=${encodeURIComponent(q)}">Run without progress</a>.</noscript>`;
  return layout(`Researching ${q}`, body);
}

function markdown(g, url) {
  const ev = e => !e ? '' : e.t === 'source' ? ` _[source ${(e.s || []).join(', ')}]_` : e.t === 'tested' ? ` _[tested ${(e.s || []).join(', ')}]_` : ` _[uncertain: ${e.note || ''}]_`;
  const L = [];
  L.push(`# ${g.name}: OAuth app setup and approval`, '', `Link: ${url}`, '', `**Difficulty:** ${g.difficulty?.level}/5, ${g.difficulty?.label}. ${g.difficulty?.reason}`, '',
    `**Hands-on:** ${g.time?.hands_on}  `, `**Approval wait:** ${g.time?.approval_wait}  `, `**Overall:** ${g.time?.total}${ev(g.time?.ev)}`, '', g.summary || '', '');
  if (g.composio) L.push(`**Composio-managed OAuth app:** ${g.composio.managed ? 'yes' : 'no'} (${g.composio.slug})`, '');
  const sec = (h, items, f) => { if (items?.length) { L.push(`## ${h}`, ''); items.forEach((x, i) => L.push(f(x, i))); L.push(''); } };
  sec('Decide first', g.decide_first, x => `- ${x.text}${ev(x.ev)}`);
  sec('Steps', g.steps, (x, i) => `${i + 1}. **${x.title}** (${WHO[x.who]?.[1] || 'You'}). ${x.detail}${ev(x.ev)}`);
  sec('Requirements', g.requirements, x => `- ${x.text}${ev(x.ev)}`);
  sec('Gotchas', g.gotchas, x => `- ${x.text}${ev(x.ev)}`);
  sec('What an agent can do', g.agent_can, x => `- ${x}`);
  sec('Where you take over', g.you_must, x => `- ${x}`);
  sec('If you get stuck', g.blockers, x => `- **${x.blocker}**: ${x.fix}${ev(x.ev)}`);
  sec('Checklist', g.checklist, x => `- [ ] ${x}`);
  sec('Sources', g.sources, x => `- ${x.id}: ${x.title} ${x.url}`);
  sec('Tests', g.tests, x => `- ${x.id}: ${x.what}: ${x.result}`);
  return L.join('\n');
}

module.exports = { layout, guidePage, homePage, cataloguePage, generatePage, markdown, esc };
