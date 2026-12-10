// The research agent. Given an app name or website it:
//  1. matches the app against Composio's OAuth toolkit catalogue,
//  2. finds the provider's website and developer docs (Wikidata, common doc hosts, llms.txt),
//  3. probes OAuth discovery documents and console sign-in walls (credential-free tests),
//  4. fetches the most relevant doc pages and pulls out OAuth-related statements,
//  5. writes a guide with a language model if one is configured, otherwise extractively,
//  6. checks every quoted claim against the fetched page text and downgrades anything it cannot find.
const fs = require('fs');
const path = require('path');
const { get, page } = require('./fetcher');
const { norm, sentences } = require('./text');
const llm = require('./llm');

const DATA = path.join(__dirname, '..', 'data');
const catalogue = JSON.parse(fs.readFileSync(path.join(DATA, 'composio_toolkits.json'), 'utf8'));

const slugify = s => String(s).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const key = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------- 1. resolve ----------
function parseInput(q) {
  q = q.trim();
  const looksUrl = /^https?:\/\//i.test(q) || /^[\w-]+(\.[\w-]+)+(\/.*)?$/.test(q);
  if (looksUrl) {
    const u = new URL(/^https?:/i.test(q) ? q : 'https://' + q);
    const host = u.hostname.replace(/^www\./, '');
    const label = host.split('.').slice(-2, -1)[0] || host;
    return { name: label.charAt(0).toUpperCase() + label.slice(1), website: `https://${u.hostname}`, domain: baseDomain(u.hostname) };
  }
  return { name: q, website: null, domain: null };
}

function baseDomain(host) {
  const parts = host.replace(/^www\./, '').split('.');
  const twoLevel = /^(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
  return parts.slice(twoLevel ? -3 : -2).join('.');
}

function matchCatalogue(name) {
  const k = key(name);
  if (!k) return null;
  const all = catalogue.toolkits;
  return all.find(t => key(t.name) === k || key(t.slug) === k)
    || all.filter(t => key(t.name).startsWith(k) || k.startsWith(key(t.name))).sort((a, b) => b.tools - a.tools)[0]
    || null;
}

async function findWebsite(name) {
  const r = await get(`https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(name + ' software company')}&gsrlimit=3&prop=pageprops&ppprop=wikibase_item&format=json`, { timeout: 8000 });
  try {
    const pages = Object.values(JSON.parse(r.body).query.pages).sort((a, b) => a.index - b.index);
    for (const p of pages) {
      if (!p.pageprops?.wikibase_item) continue;
      if (!key(p.title).includes(key(name).slice(0, 5))) continue;
      const w = await get(`https://www.wikidata.org/wiki/Special:EntityData/${p.pageprops.wikibase_item}.json`, { timeout: 8000 });
      const ent = Object.values(JSON.parse(w.body).entities)[0];
      const site = ent.claims?.P856?.[0]?.mainsnak?.datavalue?.value;
      if (site) return { website: site, via: `Wikidata ${p.pageprops.wikibase_item} (${p.title})` };
    }
  } catch (_) {}
  const guess = `https://${key(name)}.com`;
  const g = await get(guess, { timeout: 8000, maxBytes: 200000 });
  if (g.ok) return { website: g.url || guess, via: 'guessed domain, reachable' };
  return { website: null, via: 'not found' };
}

// ---------- signals used for the rating and for picking sentences ----------
const TOPICS = {
  register: /\b(create|register|new)\b[^.]{0,40}\b(app|application|client|integration)\b|client id|client secret|developer (portal|console|account|dashboard)/i,
  redirect: /redirect ur[il]|callback ur[il]|\bhttps\b.*redirect/i,
  scopes: /\bscopes?\b|\bpermissions?\b/i,
  review: /capacity|single player|connected (users|athletes|accounts|organi[sz]ations)|uncertified|certif(y|ied|ication)|submit your app|app review|review process|submit(ted)? (your |the )?app|for review|security review|\bverif(y|ied|ication)\b|approv(al|e|ed)|marketplace|app (store|directory|gallery)|listing|publish/i,
  business: /business verification|legal entity|company (name|details|registration)|privacy policy|terms of (service|use)|domain (ownership|verification)/i,
  security: /security (assessment|audit|questionnaire)|penetration test|pen test|soc ?2|iso ?27001|casa/i,
  cost: /pricing|\bpaid\b|\bplan\b|subscription|\bfee\b|credits|partner program|partnership|enterprise (plan|tier)|sandbox account|developer account/i,
  tokens: /refresh token|expir|lifetime|\bpkce\b|offline[_ ]access|access token/i,
  limits: /rate limit|quota|requests? per (second|minute|hour|day)/i,
  admin: /\badmin(istrator)?\b|\bconsent\b|\binstall(ation)?\b/i,
};
const OAUTHY = /oauth|authori[sz]|token|scope|client|redirect|callback|consent|review|marketplace|install|permission|capacity|single player|approv|verif|certif/i;

function scoreSentence(s) {
  if (!OAUTHY.test(s)) return { score: 0, topics: [] };
  const topics = Object.entries(TOPICS).filter(([, re]) => re.test(s)).map(([k]) => k);
  let score = topics.length + (/oauth/i.test(s) ? 1 : 0);
  if (topics.some(t => ['review', 'business', 'security', 'cost'].includes(t))) score += 1;
  if (/capacity|single player|until your app (has been|is) (reviewed|approved)|maximum of \w+ (users|uncertified)|limited to \d+/i.test(s)) score += 2;
  return { score, topics };
}

const URL_WORDS = /oauth|authori[sz]ation|authentication|\bauth\b|scopes|permissions|app-review|review|verification|publish|marketplace|distribution|listing|getting-started|quickstart|create-an?-app|register|rate-limit|pricing|partner|consent|tokens?/i;
function scoreLink(l) {
  const hay = (l.url + ' ' + l.text).toLowerCase();
  let s = 0;
  for (const w of ['oauth', 'authoriz', 'authoris', 'authentication', 'scope', 'permission', 'review', 'verif', 'publish', 'marketplace', 'distribut', 'listing', 'quickstart', 'getting-started', 'create-an-app', 'register', 'rate-limit', 'pricing', 'partner', 'consent', 'token', 'app-approval', 'go live', 'production', 'agreement', 'api-policy', 'api_policy', 'api policy', 'guidelines', 'developer program', 'settings/api', 'create', 'manage your app', 'limits', 'getting started', 'terms'])
    if (hay.includes(w)) s += w === 'oauth' ? 3 : /^(authentication|authoriz|authoris|scope|permission|review|verif)$/.test(w) ? 2 : 1;
  try {
    const u = new URL(l.url);
    if (/^(developers?|docs|dev|api|platform|marketplace)\./.test(u.hostname)) s += 1;
    if (/\/(login|log-in|signin|sign-in|signup|sign-up|register\/free|join|session|cart|pricing\/consumer)/i.test(u.pathname)) s -= 6;
    if (u.search.length > 30) s -= 1;
  } catch (_) {}
  if (/\/(blog|careers|jobs|press|legal\/cookie|community|forum|changelog\/\d{4}\/0?[1-9]\/)/.test(hay)) s -= 2;
  return s;
}

// ---------- the run ----------
async function investigate(query, emit = () => {}) {
  const started = Date.now();
  const log = [];
  const step = (msg, data) => { log.push({ t: Date.now() - started, msg }); emit({ type: 'step', msg, data }); };

  const input = parseInput(query);
  step(`Input read as ${input.website ? 'a website: ' + input.website : 'an app name: ' + input.name}`);

  // Composio catalogue
  const tk = matchCatalogue(input.name) || (input.domain ? matchCatalogue(input.domain.split('.')[0]) : null);
  if (tk) step(`Found in Composio's OAuth toolkit catalogue: ${tk.name} (${tk.slug}). Composio-managed OAuth app: ${tk.managed ? 'yes' : 'no'}.`);
  else step(`Not in Composio's OAuth toolkit catalogue (${catalogue.count} OAuth toolkits checked). Continuing with the provider's own docs.`);
  const name = tk && !input.website ? tk.name : input.name;

  const sources = []; // {id,url,title,status,text,kind}
  const addSource = (p, kind) => {
    const id = 'S' + (sources.length + 1);
    sources.push({ id, url: p.url, title: (p.title || p.url).replace(/\s+/g, ' ').slice(0, 120), status: p.status, text: p.text || '', kind });
    return id;
  };
  const tests = []; // {id, what, result, ok}
  const addTest = (what, result, data) => { const id = 'T' + (tests.length + 1); tests.push({ id, what, result, ...data }); step(`Test ${id}: ${what}: ${result}`); return id; };

  let composioLinks = [];
  if (tk) {
    const url = `https://docs.composio.dev/toolkits/${tk.page}.md`;
    const p = await page(url, { maxBytes: 3_000_000 });
    if (p.ok) {
      const cut = p.body.search(/^## (Tools|Triggers|Actions)\b/m);
      const head = cut > 0 ? p.body.slice(0, cut) : p.body.slice(0, 20000);
      addSource({ ...p, text: head.replace(/!\[[^\]]*\]\([^)]*\)/g, '') }, 'composio');
      composioLinks = p.links.filter(l => !/composio\.dev|composio\.ai/.test(l.url) && !/\.(webp|png|jpg)$/.test(l.url));
      step(`Read Composio's ${tk.name} toolkit page (${head.length} characters before the tool list).`);
    } else step(`Could not read Composio's toolkit page (HTTP ${p.status || p.error}).`);
  }

  // Website
  let website = input.website, via = 'given';
  if (!website) {
    const fromComposio = composioLinks.find(l => !/github\.com\/ComposioHQ|wikipedia/.test(l.url));
    const w = await findWebsite(name);
    website = w.website || (fromComposio ? new URL(fromComposio.url).origin : null);
    via = w.website ? w.via : fromComposio ? 'link in Composio docs' : 'not found';
  }
  if (!website) {
    step('Could not find the provider website. Stopping research early.');
  } else step(`Provider website: ${website} (via ${via}).`);
  const domain = website ? baseDomain(new URL(website).hostname) : null;
  const providerDomains = new Set(domain ? [domain] : []);
  for (const l of composioLinks) { try { const h = new URL(l.url).hostname; if (!/github\.com|google\.com\/search|wikipedia/.test(h) || (domain && h.endsWith(domain))) providerDomains.add(baseDomain(h)); } catch (_) {} }
  const onProvider = u => { try { const h = new URL(u).hostname; return [...providerDomains].some(d => h === d || h.endsWith('.' + d)); } catch (_) { return false; } };

  // Discovery documents (credential-free test)
  if (domain) {
    step('Probing OAuth and OpenID discovery documents on likely auth hosts.');
    const hosts = [domain, `www.${domain}`, `accounts.${domain}`, `login.${domain}`, `auth.${domain}`, `oauth.${domain}`, `api.${domain}`, `id.${domain}`];
    const probes = [];
    for (const h of hosts) for (const p of ['/.well-known/openid-configuration', '/.well-known/oauth-authorization-server']) probes.push(`https://${h}${p}`);
    const res = await Promise.all(probes.map(u => get(u, { timeout: 6000, maxBytes: 200000 }).then(r => ({ u, r }))));
    const found = [];
    for (const { u, r } of res) {
      if (!r.ok) continue;
      try { const j = JSON.parse(r.body); if (j.authorization_endpoint && !found.some(f => f.j.authorization_endpoint === j.authorization_endpoint)) found.push({ u, j }); } catch (_) {}
    }
    if (found.length) for (const { u, j } of found.slice(0, 2)) addTest(`Fetched ${u}`, `discovery document found. Authorisation endpoint ${j.authorization_endpoint}; token endpoint ${j.token_endpoint}; PKCE methods ${(j.code_challenge_methods_supported || ['not listed']).join(', ')}; ${j.scopes_supported ? (j.scopes_supported.length + ' scopes listed') : 'no scope list'}`, { ok: true, kind: 'discovery', url: u });
    else addTest(`Tried ${probes.length} well-known discovery URLs on ${hosts.length} hosts`, 'none returned a discovery document, so endpoints must come from the docs', { ok: false, kind: 'discovery' });
  }

  // Developer doc roots
  let candidates = [];
  const roots = domain ? [`https://developer.${domain}`, `https://developers.${domain}`, `https://docs.${domain}`, `https://dev.${domain}`, `https://${domain}/developers`, `https://www.${domain}/developers`, `https://api.${domain}`, `https://api.${domain}/docs`, `https://cloud.${domain}/docs`, `https://developer.${domain}/docs`, `https://${domain}/docs`, `https://www.${domain}/api`, `https://platform.${domain}`] : [];
  for (const l of composioLinks) if (onProvider(l.url)) roots.push(l.url);
  step(`Looking for developer documentation on ${roots.length} candidate locations.`);
  const rootPages = (await Promise.all([...new Set(roots)].map(u => page(u, { timeout: 9000, maxBytes: 1_500_000 })))).filter(p => p.ok && p.text.length > 200);
  const seen = new Set();
  const origins = new Set();
  for (const p of rootPages) {
    if (seen.has(p.url)) continue; seen.add(p.url);
    origins.add(new URL(p.url).origin);
    candidates.push(...p.links.filter(l => onProvider(l.url)));
    if (scoreLink({ url: p.url, text: p.title }) >= 2) candidates.push({ url: p.url, text: p.title, direct: true });
  }
  if (rootPages.length) step(`Developer pages found: ${[...seen].slice(0, 5).join(', ')}`); else step('No developer site found at the usual addresses.');

  // llms.txt indexes are the most reliable way into JavaScript-heavy doc sites
  for (const o of [...origins].slice(0, 4)) {
    const r = await get(`${o}/llms.txt`, { timeout: 8000, maxBytes: 2_000_000 });
    if (r.ok && /\]\(https?:/.test(r.body)) {
      const links = [...r.body.matchAll(/\[([^\]]*)\]\((https?:[^)\s]+)\)/g)].map(m => ({ url: m[2], text: m[1] }));
      candidates.push(...links.filter(l => onProvider(l.url)));
      step(`Read ${o}/llms.txt (${links.length} doc links).`);
    }
  }

  // rank and fetch
  const fetched = new Set();
  const readBatch = async (urls) => {
    const pages = await Promise.all(urls.map(u => { fetched.add(u); fetched.add(u.replace(/\.md$/, '')); return page(u, { timeout: 12000, maxBytes: 2_500_000 }); }));
    for (const p of pages) {
      const req = urls[pages.indexOf(p)];
      if (p.ok && req && p.url && p.url.replace(/\/$/, '') !== req.replace(/\/$/, '') && /login|signin|sign-in|sign_in|session/i.test(new URL(p.url).pathname + new URL(p.url).hostname)) {
        addTest(`Opened ${req} with no session`, `redirected to sign-in (${p.url.slice(0, 90)})`, { ok: true, kind: 'console', url: req });
        continue;
      }
      const dup = sources.some(s => s.url.replace(/\/$/, '') === (p.url || '').replace(/\/$/, ''));
      if (p.ok && p.text.length > 300 && !dup) { addSource(p, 'provider'); step(`Read ${p.url} (HTTP ${p.status}).`); candidates.push(...p.links.filter(l => onProvider(l.url))); }
      else if (!dup) step(`Skipped ${p.url} (${p.status ? 'HTTP ' + p.status : p.error || 'empty'}).`);
    }
  };
  const rank = () => {
    const byUrl = new Map();
    for (const c of candidates) {
      const u = c.url.split('#')[0].replace(/\?(cta|element|source|utm_)[^]*$/, '').replace(/\/$/, '');
      if (fetched.has(u)) continue;
      const s = scoreLink(c) + (c.direct ? 1 : 0);
      if (s <= 0 || /\/(login|log-in|signin|sign-in|signup|sign-up|register)(\/|$|\?)/i.test(u)) continue;
      const k = u.replace(/\.md$/, '');
      if (fetched.has(k) || fetched.has(k + '.md')) continue;
      const prev = byUrl.get(k);
      byUrl.set(k, { u: prev && /\.md$/.test(prev.u) ? prev.u : u, s: Math.max(prev?.s || 0, s) });
    }
    return [...byUrl.values()].sort((a, b) => b.s - a.s).map(x => x.u);
  };
  for (const s of sources) fetched.add(s.url.replace(/\/$/, ''));
  const first = rank().slice(0, 6);
  step(`Reading the ${first.length} most relevant doc pages.`);
  await readBatch(first);
  const second = rank().slice(0, Math.max(0, 11 - sources.length));
  if (second.length) { step(`Following ${second.length} more links found on those pages.`); await readBatch(second); }

  // console sign-in wall probe
  const consoleLinks = [...new Set(candidates.filter(l => /(my ?apps|create (an? )?app|build (an? )?app|developer (console|dashboard|portal)|app dashboard|\/apps\/?$|\/console|\/dashboard)/i.test(l.url + ' ' + l.text)).map(l => l.url))].slice(0, 2);
  for (const u of consoleLinks) {
    const r = await get(u, { timeout: 9000, maxBytes: 300000 });
    const wall = /login|signin|sign-in|sign_in|\/auth|sso|oauth\/authorize/i.test(r.url || '') && r.url !== u;
    addTest(`Opened ${u} with no session`, r.status ? (wall ? `redirected to sign-in (${(r.url || '').slice(0, 90)})` : `HTTP ${r.status}, no redirect to sign-in seen (the page may handle sign-in in the browser)`) : `failed (${r.error})`, { ok: !!r.status, kind: 'console', url: u });
  }

  // extract statements
  const excerpts = {};
  const signals = {};
  for (const s of sources) {
    const scored = sentences(s.text).map(x => ({ x, ...scoreSentence(x) })).filter(x => x.score >= 2);
    scored.sort((a, b) => b.score - a.score);
    const top = scored.slice(0, s.kind === 'composio' ? 40 : 22);
    excerpts[s.id] = top;
    for (const t of top) for (const tp of t.topics) (signals[tp] ||= new Set()).add(s.id);
  }
  step(`Extracted ${Object.values(excerpts).reduce((a, b) => a + b.length, 0)} OAuth-related statements from ${sources.length} sources.`);

  const rating = heuristicRating(excerpts, tk);
  const base = {
    slug: slugify(name), name, website, kind: 'generated', query,
    generated_at: new Date().toISOString(),
    composio: tk ? { slug: tk.slug, managed: tk.managed, auth: tk.auth, url: `https://docs.composio.dev/toolkits/${tk.page}` } : null,
    signals: Object.fromEntries(Object.entries(signals).map(([k, v]) => [k, [...v]])),
    heuristic: rating,
    tests: tests.map(({ id, what, result, ok, kind, url }) => ({ id, what, result, ok, kind, url })),
    log,
  };

  let guide = null;
  const cfg = llm.config();
  if (cfg && sources.length) {
    step(`Writing the guide with a language model (${cfg.provider}, ${cfg.model}). Only the excerpts above are given to it.`);
    try { guide = await writeWithModel(base, sources, excerpts, tests); guide.mode = 'llm'; }
    catch (e) { console.error('model error:', e.message); step(`Model step failed (${e.message}). Falling back to the extractive guide.`); }
  } else if (!cfg) step('No model key configured, so the guide is built extractively from the statements found.');
  if (!guide) { guide = extractiveGuide(base, sources, excerpts, tests, rating); guide.mode = 'extractive'; }

  // verify every quote
  const textById = Object.fromEntries(sources.map(s => [s.id, norm(s.text)]));
  const testIds = new Set(tests.map(t => t.id));
  let verified = 0, downgraded = 0;
  for (const item of walk(guide)) {
    if (Array.isArray(item.ev)) item.ev = item.ev[0];
    if (item.ev && typeof item.ev.s === 'string') item.ev.s = [item.ev.s];
    const ev = item.ev;
    if (!ev) { item.ev = { t: 'uncertain', note: 'No evidence given.' }; continue; }
    if (ev.t === 'tested') { if (!(ev.s || []).some(id => testIds.has(id))) { item.ev = { t: 'uncertain', note: 'Marked as tested but no matching test was run.' }; downgraded++; } continue; }
    if (ev.t !== 'source') continue;
    const qs = (Array.isArray(ev.q) ? ev.q : [ev.q]).filter(Boolean);
    const found = q => String(q).split(/\.\.\.|…/).map(x => norm(x).replace(/^[\s"'.,;:]+|[\s"'.,;:]+$/g, '')).filter(x => x.length > 12).every(part => (ev.s || []).some(id => textById[id] && textById[id].includes(part)));
    const ok = qs.length && qs.every(found);
    if (ok) { ev.verified = true; verified++; }
    else { item.ev = { t: 'uncertain', s: ev.s, q: ev.q, note: `The cited quote was not found on ${(ev.s || []).join(', ') || 'any fetched page'}, so this is unverified.` }; downgraded++; }
  }
  // second pass: does the passage around each quote actually support the claim?
  if (cfg && guide.mode === 'llm') {
    const r = await contextCheck(guide, sources, textById);
    guide.verification_context = r;
    if (r.checked) step(`Context check by a second model pass: ${r.checked} claims read against the text around their quotes, ${r.downgraded} downgraded, ${r.partial} flagged as partly supported.`);
    else step(`Context check skipped (${r.reason}).`);
  }
  if (!guide.agent_can?.length) guide.agent_can = (guide.steps || []).filter(x => x.who === 'agent').map(x => x.title);
  if (!guide.you_must?.length) guide.you_must = (guide.steps || []).filter(x => x.who === 'you').map(x => x.title);
  if (!guide.checklist?.length) guide.checklist = (guide.steps || []).map(x => x.title);
  if (guide.time?.ev && guide.time.ev.t !== 'source') guide.time.ev = { t: 'uncertain', note: guide.mode === 'llm' ? 'Time figures are the model\'s estimate from the excerpts, not a provider statement.' : 'No timeline extracted.' };
  guide.verification = { quotes_verified: verified, downgraded };
  scrubDashes(guide);
  guide.sources = sources.map(({ id, url, title, status, kind }) => ({ id, url, title, status, kind }));
  guide.duration_ms = Date.now() - started;
  step(`Checked quotes: ${verified} found on the cited pages, ${downgraded} downgraded to uncertain.`);
  return guide;
}

function scrubDashes(o) {
  for (const k of Object.keys(o)) {
    if (k === 'q' || k === 'log' || k === 'sources') continue;
    if (typeof o[k] === 'string') o[k] = o[k].replace(/\s*—\s*/g, ', ').replace(/(\d)\s*[–‑]\s*(\d)/g, '$1 to $2').replace(/\s–\s/g, ', ').replace(/‑/g, '-');
    else if (o[k] && typeof o[k] === 'object') scrubDashes(o[k]);
  }
}

async function contextCheck(guide, sources, textById) {
  const items = [];
  for (const it of walk(guide)) {
    const ev = it.ev;
    if (!ev || ev.t !== 'source' || !ev.verified || it === guide.time) continue;
    const q = norm((Array.isArray(ev.q) ? ev.q[0] : ev.q) || '').replace(/^[\s"'.,;:]+|[\s"'.,;:]+$/g, '');
    const id = (ev.s || []).find(x => textById[x]?.includes(q));
    if (!id) continue;
    const t = textById[id]; const i = t.indexOf(q);
    const ctx = t.slice(Math.max(0, i - 260), i + q.length + 260);
    const claim = it.text || (it.title ? it.title + ': ' + (it.detail || '') : (it.blocker ? it.blocker + ': ' + it.fix : ''));
    items.push({ n: items.length + 1, it, claim, ctx });
    if (items.length >= 22) break;
  }
  if (!items.length) return { checked: 0, reason: 'no source-backed claims' };
  const sys = 'You check claims in a developer guide against the source passage they cite. For each item answer "supported" if the passage clearly supports the whole claim in this context, "partly" if it supports only part or the claim overstates it, or "not_supported" if the passage is about a different product, flow, programme or situation, or says something different. Be strict. Return JSON {"results":[{"n":1,"verdict":"supported|partly|not_supported","why":"short reason"}]}.';
  const user = items.map(x => `#${x.n}\nClaim: ${x.claim}\nPassage: ...${x.ctx}...`).join('\n\n');
  let res;
  try { res = await llm.chatJSON(sys, user, { preferSmall: true }); } catch (e) { return { checked: 0, reason: e.message }; }
  let downgraded = 0, partial = 0;
  for (const r of res.json.results || []) {
    const x = items.find(y => y.n === Number(r.n));
    if (!x) continue;
    if (r.verdict === 'not_supported') { x.it.ev = { t: 'uncertain', s: x.it.ev.s, q: x.it.ev.q, note: `Context check: the quote is on the page, but the passage around it does not support this claim (${String(r.why || '').slice(0, 200)}).` }; downgraded++; }
    else if (r.verdict === 'partly') { x.it.ev.partial = String(r.why || '').slice(0, 200); partial++; }
  }
  return { checked: items.length, downgraded, partial, model: res.model };
}

function* walk(g) {
  if (g.time) yield g.time;
  for (const k of ['decide_first', 'steps', 'requirements', 'gotchas', 'blockers']) for (const it of g[k] || []) yield it;
}

function heuristicRating(excerpts, tk) {
  const has = tp => Object.values(excerpts).some(list => list.some(x => x.topics.includes(tp)));
  let level = 1; const why = [];
  if (has('review')) { level++; why.push('review, verification or marketplace language found'); }
  if (has('business')) { level++; why.push('business, legal or domain requirements found'); }
  if (has('security')) { level++; why.push('security assessment language found'); }
  if (has('cost')) { level++; why.push('pricing, partner or paid plan language found'); }
  if (!Object.keys(excerpts).length) why.push('no sources read');
  return { level: Math.min(level, 5), why, note: 'Keyword signals only. A statement about review may describe an optional step.' };
}

const SYSTEM = `You write OAuth app setup guides for developers building AI agents that connect to third-party apps on behalf of their users.
You are given numbered source excerpts (S1, S2...) that an agent fetched from the provider's documentation and from Composio's docs, and test results (T1, T2...) from credential-free checks.
Rules:
- Use only the excerpts and tests. Do not use outside knowledge for any factual claim.
- Every item has an "ev" object. Use {"t":"source","s":["S2"],"q":"<exact text copied character for character from S2's excerpt, 8 to 30 words>"} when an excerpt supports it.
- Use {"t":"tested","s":["T1"],"note":"..."} only for what a test showed.
- Otherwise use {"t":"uncertain","note":"why it is uncertain, for example general OAuth practice not confirmed for this provider"}.
- Never invent durations, prices, limits or review steps. If the excerpts give no timeline, say the wait is unknown and mark it uncertain.
- Plain British English. No em dashes or en dashes. Short sentences. No marketing tone.
- Separate what works straight away (testing, your own account or workspace) from what is needed before any user can connect (production, review, verification). Do not imply review is needed for testing unless an excerpt says so.
- "who" is "you" (the developer must do it, for example sign-ins, legal, payments, provider forms that need an account), "agent" (an AI agent can do or prepare it, for example drafting, choosing scopes, filling values, checking config) or "provider" (waiting on the provider).
Return JSON with keys: summary (2 or 3 sentences), difficulty {level 1-5, label, reason}, time {hands_on, approval_wait, total, ev}, decide_first [ {text, ev} ], steps [ {title, detail, who, ev} ] (5 to 8), requirements [ {text, ev} ] (3 to 6), gotchas [ {text, ev} ] (3 to 8, the provider-specific surprises matter most: review, verification, user caps, token expiry, rate limits, admin approval, paid access), agent_can [string] (3 to 5), you_must [string] (3 to 5), blockers [ {blocker, fix, ev} ] (2 to 4), checklist [string] (4 to 8 short items).
Fill every list. Prefer source-backed items; use uncertain items for sensible general steps.`;

async function writeWithModel(base, sources, excerpts, tests) {
  // Share the prompt budget across sources so a long first page cannot crowd out the rest.
  const budget = 9500;
  const withEx = sources.filter(s => (excerpts[s.id] || []).length);
  const per = Math.max(700, Math.floor(budget / Math.max(1, withEx.length)));
  const parts = [];
  for (const s of withEx) {
    let block = `### ${s.id}: ${s.title}\nURL: ${s.url}\n`;
    for (const e of excerpts[s.id]) { const line = '- ' + e.x + '\n'; if (block.length + line.length > per) break; block += line; }
    parts.push(block.trim());
  }
  const testText = tests.map(t => `- ${t.id}: ${t.what}: ${t.result}`).join('\n') || '- none';
  const comp = base.composio ? `Composio catalogue: ${base.composio.slug}, auth ${base.composio.auth.join(', ')}, Composio-managed OAuth app available: ${base.composio.managed ? 'yes' : 'no'}.` : 'Not in Composio\'s OAuth catalogue.';
  const user = `App: ${base.name}\nWebsite: ${base.website || 'unknown'}\n${comp}\nKeyword signals (rough): level ${base.heuristic.level}; ${base.heuristic.why.join('; ')}\n\nTests:\n${testText}\n\nSources:\n${parts.join('\n\n')}`;
  const { json, model } = await llm.chatJSON(SYSTEM, user);
  const g = { ...base, ...pick(json), model };
  return g;
}

function pick(j) {
  const arr = x => Array.isArray(x) ? x : [];
  return {
    summary: String(j.summary || ''),
    difficulty: { level: Math.max(1, Math.min(5, parseInt(j.difficulty?.level) || 3)), label: String(j.difficulty?.label || ''), reason: String(j.difficulty?.reason || '') },
    time: { hands_on: String(j.time?.hands_on || 'Unknown'), approval_wait: String(j.time?.approval_wait || 'Unknown'), total: String(j.time?.total || 'Unknown'), ev: j.time?.ev },
    decide_first: arr(j.decide_first).map(x => ({ text: String(x.text || x), ev: x.ev })),
    steps: arr(j.steps).map(x => ({ title: String(x.title || ''), detail: String(x.detail || ''), who: ['you', 'agent', 'provider'].includes(x.who) ? x.who : 'you', ev: x.ev })),
    requirements: arr(j.requirements).map(x => ({ text: String(x.text || x), ev: x.ev })),
    gotchas: arr(j.gotchas).map(x => ({ text: String(x.text || x), ev: x.ev })),
    agent_can: arr(j.agent_can).map(String),
    you_must: arr(j.you_must).map(String),
    blockers: arr(j.blockers).map(x => ({ blocker: String(x.blocker || ''), fix: String(x.fix || ''), ev: x.ev })),
    checklist: arr(j.checklist).map(String),
  };
}

function extractiveGuide(base, sources, excerpts, tests, rating) {
  const pickTopic = (topics, n) => {
    const out = []; const used = new Set();
    for (const s of sources) for (const e of excerpts[s.id] || []) {
      if (out.length >= n) break;
      if (!e.topics.some(t => topics.includes(t)) || used.has(e.x)) continue;
      used.add(e.x); out.push({ text: e.x, ev: { t: 'source', s: [s.id], q: e.x } });
    }
    return out;
  };
  const general = note => ({ t: 'uncertain', note: note || 'General OAuth pattern, not confirmed for this provider.' });
  const lvl = rating.level;
  return {
    ...base,
    summary: !sources.length ? 'The agent could not find readable developer documentation for this app at the usual addresses, so this guide has no provider-specific facts. Try the app\'s developer site address instead of its name, or check the provider docs by hand.' : `Built without a language model. The agent read ${sources.length} pages and grouped the OAuth-related statements it found below. Treat the steps as a general pattern and the quoted statements as the provider-specific part.`,
    difficulty: { level: lvl, label: ['', 'Probably easy', 'Probably moderate', 'Moderate to hard', 'Probably hard', 'Probably hard'][lvl], reason: 'Keyword signals: ' + (rating.why.join('; ') || 'none found') },
    time: { hands_on: 'Unknown', approval_wait: 'Unknown', total: 'Unknown', ev: general('No timeline extracted. Read the review statements below.') },
    decide_first: base.composio ? [{ text: base.composio.managed ? 'Composio has a managed OAuth app for this toolkit, so you can prototype without registering your own.' : 'Composio has no managed OAuth app for this toolkit, so you need your own.', ev: { t: 'source', s: [sources.find(s => s.kind === 'composio')?.id].filter(Boolean), q: `Composio-managed OAuth available? ${base.composio.managed ? 'Yes' : 'No'}` } }] : [],
    steps: [
      { title: 'Create a developer account and register an app', detail: 'Usually in the provider developer portal.', who: 'you', ev: general() },
      { title: 'Add your redirect URI', detail: 'It must match exactly what your integration sends.', who: 'agent', ev: general() },
      { title: 'Choose the minimum scopes', detail: 'Check the scope statements below.', who: 'agent', ev: general() },
      { title: 'Copy the client ID and secret', detail: 'Store the secret in a secrets manager.', who: 'you', ev: general() },
      { title: 'Check for review or verification before going live', detail: 'See the review statements below.', who: 'you', ev: general() },
    ],
    requirements: pickTopic(['register', 'redirect', 'business', 'cost'], 6),
    gotchas: pickTopic(['review', 'security', 'tokens', 'limits', 'admin', 'scopes'], 8),
    agent_can: ['Read the provider docs and pull out the statements above.', 'Prepare the redirect URI and scope list for you to paste.'],
    you_must: ['Sign in to the provider and create the app.', 'Handle any review, legal or payment step.'],
    blockers: [],
    checklist: ['Create the app', 'Add the redirect URI', 'Pick scopes', 'Store the secret', 'Check review requirements'],
  };
}

module.exports = { investigate, slugify, matchCatalogue, parseInput, catalogue };
