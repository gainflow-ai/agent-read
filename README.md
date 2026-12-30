# agent-read

An Agent Skill and tiny zero-Playwright CLI that gives Claude Code, Codex, Cursor, Antigravity, Gemini CLI, and OpenCode three practical web capabilities without downloading a 350 MB Chromium binary or bloating your MCP context window:

1. **Token-lean live web reading (`read`):** tries plain HTTP first (~165 ms), strips boilerplate to cut 70–95% of HTML tokens, and automatically escalates to your machine's existing Chrome, Chromium, Brave, Edge, Lightpanda, or Moli over raw CDP when a page returns an empty SPA shell.
2. **One-shot `localhost` inspection (`inspect`):** renders a local or staging URL over raw CDP and returns rendered Markdown, `console.error` / uncaught JS exceptions, and failed `4xx`/`5xx` network requests in one compact ~1–2k token report.
3. **HTTP vs. browser auditing (`audit`):** compares plain HTTP against real browser rendering across a list of URLs or a `sitemap.xml` so you know which pages do not need a headless browser at all.

Zero API key required for local use. Works on `localhost` and private networks.

## Install as an Agent Skill

```bash
npx skills add gainflow-ai/agent-read
```

Works with Claude Code, Codex, Cursor, Antigravity, Gemini CLI, OpenCode, and any agent that reads `SKILL.md`. Unlike heavy browser MCP servers that inject dozens of tool schemas into every turn, the skill stays dormant (~30 tokens in the index) until your agent needs to read a page or inspect `localhost`.

## What your agent can do with it

### 1. Read docs and JS SPAs without burning context

```bash
npx -y agent-read https://crates.io/crates/tokio
```

Plain HTTP runs first (with `Accept: text/markdown, text/html`), so static docs, SSR pages, and Markdown-native endpoints finish in ~150–300 ms with zero browser processes. Pure client-rendered SPAs automatically escalate to your local browser over raw WebSocket CDP:

```text
[agent-read] tier=chrome status=200 2240ms | ~2,645 tokens (from ~131,800 raw, -98%) | escalated: noscript_js_required
```

Reading several pages at once? Save them to disk so the agent reads only a compact summary table instead of dumping 50k tokens into chat:

```bash
npx -y agent-read https://react.dev/learn https://vite.dev/guide/ https://crates.io/crates/tokio --out /tmp/docs
```

### 2. Inspect `localhost` in one shot (Markdown + console errors + failed requests)

Ask your agent to check a local route after editing frontend code:

```bash
npx -y agent-read inspect http://localhost:3000/pricing
```

Output:

```markdown
# Inspect: http://localhost:3000/pricing
- Status: 200 | Engine: chrome (CDP) | Load: 642 ms | Tokens: ~1,120 (from ~14,800 raw HTML, -92%)
- Title: Pricing
- Console errors: 1 | Failed requests: 1

## Console Errors
- [error] PricingBanner: missing promo config

## Failed Requests
- HTTP 500 GET http://localhost:3000/api/plans [Fetch]

## Rendered Content

# Pricing
...
```

### 3. Audit whether a site even needs a headless browser

Born directly from our [8-engine real-web browser benchmark](https://github.com/gainflow-ai/real-web-browser-benchmark), where 23 of 30 public pages did not need a browser:

```bash
npx -y agent-read audit https://docs.python.org/3/library/asyncio.html \
  https://stripe.com/pricing \
  https://crates.io/crates/tokio \
  https://quotes.toscrape.com/js/
```

Real output:

```markdown
# HTTP vs Browser Audit (chrome)
- **2 / 4 pages (50%) did not need a browser.**
- Needs JS/browser: 2 | Failed: 0 | Median: HTTP 325 ms vs chrome 1767 ms (5.4x faster)

| Verdict | HTTP | Browser | Recall | Tokens | URL | Reason |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| HTTP | 165 ms | 1016 ms | 100% | ~1358 | https://docs.python.org/3/library/asyncio.html | http_ok:100%_recall |
| HTTP | 571 ms | 2455 ms | 100% | ~4436 | https://stripe.com/pricing | http_ok:100%_recall |
| BROWSER | 218 ms | 1720 ms | 0% | ~2645 | https://crates.io/crates/tokio | noscript_js_required |
| BROWSER | 431 ms | 1813 ms | 5% | ~382 | https://quotes.toscrape.com/js/ | low_content_script_heavy:7w |
```

You can also pass a `sitemap.xml` URL, a text file of URLs, or a JSON array (`--limit 30`).

## Verified on the 30-page live benchmark corpus

Tested on all 30 live public URLs from [`gainflow-ai/real-web-browser-benchmark`](https://github.com/gainflow-ai/real-web-browser-benchmark) (10 static docs, 12 SSR framework/pricing pages, 8 CSR SPAs, using the corpus assertions and `--wait-for ".quote"` on the 10-second delayed test page):

- **30 / 30 passed**
- **23 / 30** served directly over plain HTTP (**165 ms** median)
- **7 / 30** (all 7 pure CSR SPAs) auto-escalated to system Chrome over raw CDP
- **203 ms** median latency across all 30 pages
- **-89%** median token reduction (raw HTML to Markdown)

## How it works

1. **Zero Playwright, zero browser download:** only 4 small pure-JS runtime dependencies (`linkedom`, `turndown`, `turndown-plugin-gfm`, `ws`). Connects directly over raw Chrome DevTools Protocol WebSockets to the Chrome, Chromium, Brave, Edge, Lightpanda, or Moli binary already on your machine. Run `npx -y agent-read engines` to check what was detected.
2. **Fresh browser context per page:** when reading multiple SPA pages or running `audit`, one local browser process is reused with an isolated `Target.createBrowserContext` per page (or a fresh CDP connection per page for Lightpanda) so memory stays flat and processes are always cleaned up on exit.
3. **Five transparent SPA/JS detection rules** (`src/js-detector.ts`):
   - `http_status_*`: HTTP `403`, `429`, `503`, empty body, or transport error.
   - `noscript_js_required`: `<noscript>` or thin body explicitly asking to enable JavaScript.
   - `spa_empty_shell:*`: empty `#root`, `#app`, `#__next`, `#__nuxt`, `#swagger-ui`, `app-root`, or `.ember-application` container with `<script>` tags present.
   - `loading_placeholder`: thin body showing only a loading/initializing placeholder.
   - `low_content_script_heavy`: script-bearing HTML yielding under 40 unique words / 60 total words.

## CLI options

```text
agent-read <url> [url2 ...] [options]         Read page(s) as clean Markdown
agent-read inspect <url> [options]            Rendered Markdown + console & network errors
agent-read audit <url|sitemap.xml|file> ...   HTTP vs browser recall & latency audit
agent-read engines                            Show detected local browsers

Options:
  --engine <auto|chrome|lightpanda|moli>      Select local CDP engine (default: auto)
  --http-only                                 Never launch a browser
  --browser                                   Skip HTTP check and render in local browser
  --cloud                                     Use Gainflow cloud API (requires GAINFLOW_API_KEY)
  --full                                      Keep nav/footer instead of narrowing to main content
  --wait <ms>                                 Max post-load settle time for JS (default: 1500)
  --wait-for <selector>                       Wait until a CSS selector appears in the DOM
  --timeout <ms>                              Per-page timeout in ms
  --max-chars <n>                             Truncate Markdown output after N chars
  --limit <n>                                 Max URLs for audit (default: 30)
  --out <dir>                                 Save pages to .md files and print a summary table
  --meta                                      Prepend YAML metadata header to stdout
  --json                                      Structured JSON output
```

Environment overrides:
- `AGENT_READ_CHROME_PATH` — custom Chrome/Chromium/Brave/Edge executable path
- `AGENT_READ_LIGHTPANDA_PATH` — custom Lightpanda binary path
- `AGENT_READ_MOLI_PATH` — custom Moli binary path
- `AGENT_READ_ENGINE` — default engine (`auto`, `chrome`, `lightpanda`, `moli`)

## Optional hosted cloud mode (`--cloud`)

Local execution covers single pages, small batches, and `localhost` with zero account needed. When you are inside a minimal container without a local browser, or need shared caching, large crawls, scheduled change monitoring, or web search, set `GAINFLOW_API_KEY` ([get a key](https://app.gainflow.ai/api-keys)) and pass `--cloud`:

```bash
export GAINFLOW_API_KEY=...
npx -y agent-read https://example.com --cloud
```

Built by [Gainflow](https://gainflow.ai).

## Development

```bash
npm install
npm run typecheck
npm test
```

## License

MIT
