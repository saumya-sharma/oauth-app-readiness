const fs = require('fs');
const path = require('path');
const { layout, esc } = require('./render');

function verificationPage(library, generated, report) {
  const findings = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'findings.json'), 'utf8'));
  const group = (title, items) => `<h2>${esc(title)}</h2><ul class="findings">${items.map(f => `<li><b>${esc(f.app)}</b>: ${esc(f.text)}${f.sources?.length ? ' <span class="small">' + f.sources.map(s => `<a href="${esc(s)}" target="_blank" rel="noopener">source</a>`).join(' ') + '</span>' : ''}</li>`).join('')}</ul>`;
  const rows = report.guides.map(g => `<tr><td><a href="/guides/${esc(g.slug)}">${esc(g.name)}</a></td><td>${g.counts['quote-verified'] || 0}</td><td>${(g.counts['quote-not-found'] || 0) + (g.counts['source-unreachable'] || 0)}</td><td>${g.counts.tested || 0}</td><td>${g.counts.uncertain || 0}</td></tr>`).join('');
  const genRows = generated.map(g => `<tr><td><a href="/guides/${esc(g.slug)}">${esc(g.name)}</a></td><td>${esc(g.mode)}</td><td>${g.verification?.quotes_verified ?? '-'}</td><td>${g.verification?.downgraded ?? '-'}</td><td>${(g.sources || []).length}</td></tr>`).join('');
  const body = `<h1>Verification</h1>
<p>What we checked, what we learned, what we corrected and what we could not verify. No provider accounts were used, so "tested" means a credential-free check such as fetching a discovery document or opening a console URL without a session.</p>
${group('What we learned', findings.learned)}
${group('What we corrected', findings.corrected)}
${group('What we could not verify', findings.unverified)}
${findings.generated_review?.length ? group('Manual review of generated guides', findings.generated_review) : ''}
<h2>Automated quote check: library</h2>
<p class="small">Run with <code>npm run verify</code>. It re-fetches every cited page and checks that each quoted sentence is on it. Last run ${esc(report.checked_at.slice(0, 16).replace('T', ' '))} UTC.</p>
<table class="blockers"><tr><th>Guide</th><th>Quotes found on page</th><th>Not found</th><th>Tested claims</th><th>Uncertain claims</th></tr>${rows}</table>
<h2>Automated quote check: generated guides</h2>
<p class="small">Each live run checks the model's quotes against the text it fetched. A claim whose quote is not on the cited page is downgraded to uncertain.</p>
<table class="blockers"><tr><th>Guide</th><th>Mode</th><th>Quotes found</th><th>Downgraded</th><th>Pages read</th></tr>${genRows || '<tr><td colspan="5">None yet</td></tr>'}</table>`;
  return layout('Verification', body);
}

function aboutPage(cfg) {
  const body = `<h1>How it works</h1>
<h2>The problem</h2>
<p>When an agent product lets its users connect Gmail or Slack, the provider asks "which app is asking?". That app is an OAuth app (client) the developer registers with the provider. It carries the name on the consent screen, the redirect URIs, the scopes it may ask for and the rate limits. Every end-user connection is a token issued to that app. Registering it is usually quick. Getting it approved so that anyone can connect can take weeks, and the cost is often hidden until you hit it: restricted scopes, business verification, marketplace review, admin consent or paid API access.</p>
<p>Composio already manages OAuth apps for 139 toolkits, so a developer can start without registering anything. The question that remains is when and how to move to their own app, and for the other OAuth toolkits there is no managed app at all. This tool answers: how hard is it, how long will it take, what will block me, what can an agent do and what must I do myself.</p>
<h2>Scope</h2>
<ul><li>A library of six guides picked for different challenges: GitHub (self-serve), Slack (self-serve, but marketplace review for scale), Microsoft Outlook (tenant consent and publisher verification), X (paid credits, no managed app), Meta (business verification and App Review) and Gmail (restricted scopes and a yearly security assessment).</li>
<li>A live agent that researches any app by name or website and writes a guide with a stable, shareable link.</li>
<li>Evidence on every claim: tested, source-backed with the quote, or uncertain.</li></ul>
<h2>The live agent</h2>
<ol><li>Matches the app against Composio's catalogue of OAuth toolkits and reads its Composio toolkit page if there is one.</li>
<li>Finds the provider website through Wikidata, or uses the website you entered.</li>
<li>Probes OpenID and OAuth discovery documents on likely auth hosts, and opens developer console links without a session to see if there is a sign-in wall. These are the "tested" claims.</li>
<li>Finds developer docs on common hosts (developer., developers., docs. and so on), reads <code>llms.txt</code> indexes where they exist, ranks links by OAuth relevance and reads up to about 11 pages, following one more hop.</li>
<li>Pulls out sentences about registration, redirect URIs, scopes, review, verification, cost, tokens, rate limits and admin consent.</li>
<li>Writes the guide. ${cfg ? `With a model key set (currently ${esc(cfg.provider)}, ${esc(cfg.model)}), a language model writes it from the excerpts only and must quote its sources.` : 'No model key is set on this server, so guides are built extractively.'} Without a key, the guide is built extractively: generic steps marked uncertain, plus the provider's own sentences grouped by topic.</li>
<li>Checks every quote against the fetched page text. Anything it cannot find is downgraded to uncertain.</li>
<li>In model mode, a second, smaller model pass re-reads each source-backed claim against the text around its quote and downgrades claims the passage does not support (a real quote used in the wrong context is the failure a plain quote check cannot catch).</li></ol>
<h2>Limits</h2>
<ul><li>No provider accounts were used. Nothing was submitted for review, so review times come from provider statements or are marked unknown.</li>
<li>Docs that need JavaScript or block automated fetches give the agent less to go on. The guide then says so through fewer sources and more uncertain items.</li>
<li>The difficulty rating in generated guides is a judgement from the excerpts, not a measurement.</li>
<li>Generated guides can still be wrong. The checks make errors visible as "uncertain"; they do not remove the need to read the cited page before you rely on a claim.</li>
<li>Generated guides are stored as JSON files on the server. There are no accounts, versions or edits.</li></ul>`;
  return layout('How it works', body);
}

module.exports = { verificationPage, aboutPage };
