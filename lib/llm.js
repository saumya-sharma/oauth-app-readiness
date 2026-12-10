// Optional language model call through any OpenAI-compatible endpoint.
// Defaults to Groq's free tier if GROQ_API_KEY is set. Keys are read from the environment only.
function config() {
  if (process.env.LLM_API_KEY) return { base: process.env.LLM_BASE_URL || 'https://api.openai.com/v1', key: process.env.LLM_API_KEY, model: process.env.LLM_MODEL || 'gpt-4o-mini', provider: 'custom' };
  if (process.env.GROQ_API_KEY) return { base: 'https://api.groq.com/openai/v1', key: process.env.GROQ_API_KEY, model: process.env.LLM_MODEL || 'openai/gpt-oss-120b', provider: 'groq' };
  return null;
}

// Tries the main model, waits briefly on rate limits, then tries a smaller fallback model (Groq free tier has low per-minute limits).
async function chatJSON(system, user, opts = {}) {
  const c = config();
  if (!c) throw new Error('no model key configured');
  const small = c.provider === 'groq' && !process.env.LLM_MODEL ? ['openai/gpt-oss-20b'] : [];
  const models = opts.preferSmall && small.length ? [...small, c.model] : [c.model, ...small];
  let last;
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await once(system, user, { ...opts, model }); }
      catch (e) {
        last = e;
        if (e.status === 429 && attempt === 0 && e.retryAfter && e.retryAfter <= 20) { await new Promise(r => setTimeout(r, e.retryAfter * 1000 + 500)); continue; }
        if (e.status === 400 && attempt === 0) continue;
        break;
      }
    }
  }
  throw last;
}

async function once(system, user, { timeout = 90000, model } = {}) {
  if (!config()) throw new Error('no model key configured');
  const c = { ...config() };
  if (model) c.model = model;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`${c.base}/chat/completions`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${c.key}` },
      body: JSON.stringify({ model: c.model, temperature: 0.2, max_completion_tokens: Number(process.env.LLM_MAX_TOKENS || 4200), ...(c.provider === 'groq' && /gpt-oss/.test(c.model) ? { reasoning_effort: 'low' } : {}), response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] })
    });
    if (!res.ok) {
      let detail = '';
      let retryAfter = parseFloat(res.headers.get('retry-after')) || null;
      try { const e = await res.json(); detail = e.error?.code || e.error?.type || ''; const m = /try again in ([\d.]+)s/.exec(e.error?.message || ''); if (m) retryAfter = parseFloat(m[1]); } catch (_) {}
      const err = new Error(`model call failed: HTTP ${res.status} ${detail}`.trim()); err.status = res.status; err.retryAfter = retryAfter; throw err;
    }
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || '';
    return { json: JSON.parse(content), model: c.model, provider: c.provider };
  } finally { clearTimeout(t); }
}

module.exports = { config, chatJSON };
