// Polite fetch with timeout, size cap and a visible user agent.
const { htmlToText, extractLinks, markdownLinks } = require('./text');
const UA = 'Mozilla/5.0 (compatible; OAuthGuideAgent/0.1; take-home demo)';

async function get(url, { timeout = 12000, maxBytes = 2_000_000, accept } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'User-Agent': UA, 'Accept-Language': 'en', ...(accept ? { Accept: accept } : {}) } });
    const reader = res.body?.getReader();
    let size = 0; const chunks = [];
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length; chunks.push(value);
        if (size > maxBytes) { ctrl.abort(); break; }
      }
    }
    const body = Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8');
    return { ok: res.ok, status: res.status, url: res.url, type: res.headers.get('content-type') || '', body };
  } catch (e) {
    return { ok: false, status: 0, url, type: '', body: '', error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally { clearTimeout(t); }
}

// Fetch a page and return readable text plus links.
async function page(url, opts) {
  const r = await get(url, opts);
  const isHtml = /html/.test(r.type) || /^\s*</.test(r.body.slice(0, 50));
  const text = isHtml ? htmlToText(r.body) : r.body;
  const links = isHtml ? extractLinks(r.body, r.url || url) : markdownLinks(r.body, r.url || url);
  const title = (r.body.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] || r.body.match(/^#\s+(.+)$/m)?.[1] || '').trim();
  return { ...r, text, links, title };
}

module.exports = { get, page, UA };
