# OAuth App Readiness

A small web app that tells a developer building an AI agent how hard it will be to get a provider OAuth app set up and approved, how long it is likely to take, what will block them, and which parts an agent can do for them. It has a library of researched guides and a live agent that researches any other app and writes a shareable guide.

Built for the Composio APM (Integrations) take-home.

**Live demo:** https://oauth-app-readiness.vercel.app
**Source:** https://github.com/saumya-sharma/oauth-app-readiness

## Run it

Needs Node 18 or later. There are no required npm dependencies (`@vercel/blob` is optional and used only on Vercel).

```bash
cd app
node server.js                # http://localhost:3000
# optional: a model key for better generated guides
GROQ_API_KEY=... node server.js
# or copy .env.example to .env and run
npm run start:env
```

Other commands:

```bash
npm run verify      # re-fetch every library source and check each quote is on the page
npm run catalogue   # rebuild the list of OAuth toolkits from Composio's public docs
```

Pages:

| Path | What it is |
| --- | --- |
| `/` | Search box, library, generated guides |
| `/guides/<slug>` | A guide. Stable URL, also `.md` and `.json` |
| `/generate?q=<name or website>` | Live research with a progress log, then redirects to the guide |
| `/catalogue` | All 351 OAuth toolkits in Composio's catalogue, with managed status and a Generate link |
| `/verification` | What we checked, learned, corrected and could not verify |
| `/about` | How it works and limits |

## Deployment

The app is deployed on Vercel as a single Node function (`api/index.js` wraps `server.js`; `vercel.json` rewrites every path to it and sets `maxDuration` to 300 seconds so a live research run can finish). Locally, `node server.js` still works with no Vercel tooling.

- Library guides and the guides in `data/generated` ship with the deployment and are read-only.
- New guides are written to `/tmp` on the function instance and, when a Vercel Blob store is connected (`BLOB_READ_WRITE_TOKEN`), also to Blob so the share link keeps working on any instance. Without Blob, `/tmp` is per instance and is cleared when the instance is recycled, so a new guide's link can stop working.
- The progress stream (`/api/generate`) uses server-sent events, which Node functions support. `/api/generate-sync` is a plain fallback.
- Set `GROQ_API_KEY` as a Vercel environment variable to get model-written guides. Without it, guides are built extractively from the statements found and say so.
- `PUBLIC_URL` can be set to force the base URL used in share links; otherwise it is taken from the request.
- The hosted demo currently has no model key set, so live guides there are extractive. Library guides are unaffected.

## The problem as I understood it

An OAuth app (client) is what the provider sees when a user connects: it owns the consent screen name, the redirect URIs, the scopes it may request and the rate limits. Each end-user connection is a token issued to that app. Composio manages OAuth apps for 139 toolkits, so developers can start without registering anything. Two questions remain:

1. When should I move to my own app? (Branding, scopes, rate limits. Users reconnect once when you move, so earlier is cheaper.)
2. For the apps without a managed app, and for production on the ones with one, how long will approval take and what will block me?

Registration is usually quick. The real cost is hidden in review, verification, scope categories, business documents, marketplace rules, tenant admin consent or paid API access. Developers rarely know which of these applies until they hit it.

## Key decisions

- **Lead with time, difficulty and the blocker that matters.** The top of every guide is a difficulty rating, hands-on time, approval wait and a "Do you need your own OAuth app?" box, because that is the decision a developer is making.
- **Separate testing from production.** Most providers let you test the same day with your own account. The wait starts when strangers need to connect. Guides say which is which.
- **Evidence on every claim.** Each claim is labelled tested (a credential-free check we ran), source-backed (with the exact quote and link) or uncertain (with the reason). A script re-checks every library quote against the live page.
- **Pick library apps for variety, not popularity.** GitHub (self-serve), Slack (self-serve, but Marketplace for scale), Microsoft Outlook (tenant consent, publisher verification), X (paid credits, no managed app since Feb 2026), Meta (business verification and App Review) and Gmail (restricted scopes and a yearly security assessment).
- **Agent does research, people do accounts.** The agent reads docs and runs checks that need no login. Guides split steps into "Agent can do" and "You" so the developer knows where to take over.
- **No paid keys needed.** The live agent works without any model key (extractive mode). With a free Groq key it writes better guides. Any OpenAI-compatible endpoint works.
- **Zero dependencies.** Plain Node, server-rendered HTML, JSON files for storage. Easy to run and review.

## How the live agent works

1. Matches the input against Composio's OAuth toolkit catalogue and reads the toolkit's Composio docs page, which often has custom OAuth setup steps.
2. Finds the provider's website through Wikidata (or uses the website you typed).
3. Tests: probes `/.well-known/openid-configuration` and `/.well-known/oauth-authorization-server` on likely auth hosts, and opens console links with no session to see if they redirect to sign-in.
4. Finds developer docs on common hosts, reads `llms.txt` indexes where available (Meta's docs only work this way for a plain HTTP client), ranks links by OAuth relevance and reads up to about 11 pages over two hops.
5. Pulls out sentences about registration, redirects, scopes, review, verification, cost, tokens, rate limits, app capacity and admin consent.
6. Writes the guide:
   - **Model mode** (if `GROQ_API_KEY` or `LLM_API_KEY` is set): a model writes the guide from those excerpts only and must quote them. Default is `openai/gpt-oss-120b` on Groq, falling back to `openai/gpt-oss-20b` on rate limits.
   - **Extractive mode** (no key, or the model call fails): generic OAuth steps marked uncertain, plus the provider's own sentences grouped by topic as source-backed items.
7. Checks every quote against the fetched text. A quote that is not on the cited page downgrades the claim to uncertain.
8. In model mode, a second pass re-reads each source-backed claim against about 250 characters either side of its quote and downgrades claims the passage does not support.

Every guide records its mode, model, sources, tests, the agent log and the checker counts, and shows them at the bottom of the page. What you see is live unless the guide says "Library".

## Demo apps

- Library (researched, quotes re-checked by script): GitHub, Slack, Microsoft Outlook, X, Meta (Facebook Pages and Instagram), Gmail.
- Generated live by the agent and included in `data/generated` as examples: Zoom (managed in Composio, Marketplace review), Xero (no managed app, JavaScript-rendered docs), Strava (not in Composio's catalogue), Oura (entered as `ouraring.com`, not in the catalogue), Calendly and Pipedrive.
- To try an unfamiliar app, type any name or website on the home page. Delete a file in `data/generated` or use Regenerate to run it again.

## Verification findings

Library: 95 quoted claims across 6 guides, all found on the live pages (`npm run verify`, 9 Dec 2026). Full detail is on `/verification`.

What we learned:

- Gmail read access is the hardest path here. `gmail.readonly`, `gmail.compose` and `gmail.modify` are restricted, like full mailbox access. Google's own estimate for restricted scope verification is 6 weeks, plus a yearly CASA assessment paid to an assessor.
- Google Testing mode expires test-user authorisations after 7 days, which silently breaks agents.
- Slack: since 29 May 2025, commercial apps outside the Marketplace get 1 request per minute and 15 objects on `conversations.history` and `conversations.replies`. Marketplace review needs 10 active workspaces first and can take up to 10 business days plus up to 10 weeks.
- Microsoft has no app review, but tenants can block unverified multitenant apps. Publisher verification needs a Partner Program account.
- GitHub organisations block unapproved OAuth Apps by default.
- Strava (generated): new apps start in single player mode and need review to pass 10 athletes.

What we corrected:

- X is now pay-per-use credits, not Free, Basic and Pro tiers, and Composio removed its managed X app in Feb 2026.
- Meta's Access Verification step is retired.
- Slack's OpenID discovery document is for Sign in with Slack, not the API install flow.
- The agent first missed Strava's athlete limit. Fixed the relevance terms and the prompt budget split. The next run found it.
- The quote checker caught the model shortening, merging and in one case inverting a quote ("If" for "Unless").
- In one Zoom run the model said there is no refresh token, using a real quote about a different app type. This led to the context check.

What we could not verify:

- Meta App Review and Business Verification times, and Microsoft publisher verification time. Not published in the pages we read, so guides say unknown.
- Several consoles (Slack, Meta, Azure, X console) load a page shell and sign in through JavaScript, so the sign-in wall could not be confirmed over HTTP.
- Library hands-on times are estimates, marked uncertain.
- Xero's docs render in the browser, so the agent got little from them. Checked by hand: an organisation can connect at most five uncertified apps.

## Limitations

- No provider accounts were used and nothing was submitted for review. "Tested" means credential-free checks only.
- Generated guides can still be wrong. The checks make errors visible as uncertain; read the cited page before relying on a claim.
- JavaScript-rendered docs give the agent less to read.
- The Groq free tier has low per-minute limits. Two live runs within a minute may fall back to the smaller model or to extractive mode, and the guide says which.
- Generated guides are JSON files on the server. No accounts, edits, versions or scheduled re-checks. On hosts with ephemeral disks and no Blob store, generated guides disappear on restart (library guides do not).
- Difficulty in generated guides is a model judgement, shown next to a rough keyword-signal rating.

## What I would do next

- Run the agent over the 212 Composio OAuth toolkits without a managed app to seed the library of 100, then hand-check a sample per difficulty band.
- Re-check sources on a schedule and flag guides whose quotes have disappeared.
- Use a headless browser for JavaScript-rendered docs, and signed-in test accounts to turn more claims into "tested".
- Let developers report "this took me N days" to replace estimates with real data.

## How agents were used

- Research for the library: an agent fetched the Composio toolkit pages and provider docs, extracted the relevant passages and drafted claims. Every claim was then tied to an exact quote and re-checked by script.
- The live product itself is an agent: it plans what to read, runs credential-free tests, writes with a model and checks its own work.

## Repository layout

```
server.js              HTTP server and routes
lib/agent.js           the research agent
lib/llm.js             optional OpenAI-compatible model client
lib/fetcher.js, text.js  fetching and text helpers
lib/render.js, pages.js  HTML
lib/evidence.js        quote checking for library guides
data/library/*.json    the six researched guides
data/generated/*.json  guides written by the live agent
data/composio_toolkits.json  OAuth toolkits from Composio's docs
data/verification.json last quote-check run
data/findings.json     verification findings shown on /verification
scripts/               verify, rebuild catalogue, try the agent from the command line
```

No credentials are stored in the repository. Model keys are read from the environment only.
