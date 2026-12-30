---
name: agent-read
description: Read live web pages as token-lean Markdown (HTTP-first with automatic raw-CDP browser fallback), inspect localhost/staging pages for rendered output plus console and network errors, and audit URLs or sitemaps to see which pages need a browser. Use when reading documentation or JS/SPA pages, checking localhost rendering or runtime errors without heavy browser MCP context bloat, reading multiple URLs into local Markdown files, or auditing whether a site needs headless browser rendering.
---

# agent-read

Fast, token-lean web reading and `localhost` inspection via `npx -y agent-read`, without installing Playwright or downloading a 350 MB Chromium binary.

- Uses plain HTTP first (~150 ms) and strips nav/footer/scripts to cut 70–90% of HTML tokens.
- Automatically escalates to the machine's existing Chrome, Chromium, Brave, Edge, Lightpanda, or Moli over raw CDP when a page returns an empty SPA shell or requires JavaScript.
- Works offline on `localhost` and local networks, with zero API key required.

## Choosing the right command

| Goal | Command |
| --- | --- |
| Read a live docs page, blog, pricing page, or JS SPA as Markdown | `npx -y agent-read <url>` |
| Read multiple pages without flooding the context window | `npx -y agent-read <url1> <url2> ... --out /tmp/pages` |
| Inspect `localhost` or staging: rendered Markdown + `console.error` + `4xx`/`5xx` requests | `npx -y agent-read inspect http://localhost:3000/path` |
| Check which URLs in a list or `sitemap.xml` actually need a browser | `npx -y agent-read audit <sitemap.xml\|urls.txt\|url>` |
| Check which local browsers are detected on this machine | `npx -y agent-read engines` |

## Workflows

### 1. Reading docs or SPA pages (`read`)

Run directly and consume clean Markdown from `stdout` (timing, engine tier, and token savings print to `stderr`):

```bash
npx -y agent-read https://crates.io/crates/tokio
```

Useful flags:
- `--max-chars 12000` to cap output size on huge documentation pages.
- `--full` when navigation links or footers matter.
- `--browser` to force browser rendering directly, or `--http-only` to forbid launching a browser.
- `--engine lightpanda` (or `chrome`, `moli`) to pick a specific local engine.
- `--wait 2500` for slow client-rendered apps, or `--wait-for ".selector"` to wait until a specific DOM element appears.
- `--out /tmp/web-notes` when reading 3+ URLs; read the compact summary table first, then open only the `.md` files you need.

### 2. Inspecting `localhost` during frontend work (`inspect`)

Use `inspect` after starting or editing a local web app to verify real rendered output and catch runtime issues in one compact call:

```bash
npx -y agent-read inspect http://localhost:3000/pricing
```

The output gives you:
1. HTTP status, load time, and token count.
2. `Console Errors`: every `console.error`, `Log.entryAdded` error, and uncaught JS exception.
3. `Failed Requests`: every `4xx`/`5xx` response and failed fetch/XHR request.
4. `Rendered Content`: the post-JS Markdown that the user actually sees.

Pass `--json` when you need machine-readable fields.

### 3. Auditing whether a project needs a headless browser (`audit`)

When building a scraper, RAG pipeline, or agent workflow, test real URLs before paying for headless browsers:

```bash
npx -y agent-read audit https://example.com/sitemap.xml --limit 25
npx -y agent-read audit urls.txt
```

The report compares plain HTTP against local browser rendering on each URL and reports word recall, latency difference, and which pages can run over plain HTTP.

## When to switch to `--cloud` (Gainflow)

Local reading is ideal for single pages, small batches, and `localhost`. Switch to hosted cloud execution when:
- No local browser binary is installed (for example, inside a minimal CI container or sandbox).
- The task needs large-scale crawls, scheduled change monitoring, web search, or shared caching.

Set `GAINFLOW_API_KEY` (from `https://app.gainflow.ai/api-keys`) and pass `--cloud`:

```bash
npx -y agent-read https://example.com --cloud
```
