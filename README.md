# agent-read

Ask your coding agent whether the page it just changed works. With `agent-read` it opens that page on `localhost` in the Chrome you already have, and reads what a user would see together with the console errors and failed requests.

It reads docs and other public pages as Markdown too. A plain HTTP request goes first, and Chrome starts only if the page needs JavaScript.

```bash
npx skills add gainflow-ai/agent-read
```

This installs an Agent Skill that calls a small CLI. There is no account, API key or browser download, and the license is MIT.

For parallel agents, the experimental [reader pool](POOL.md) shares a local Chrome process, limits active reads and can combine simultaneous requests for the same page. Build it from this checkout.

## Compared with WebFetch, curl and Playwright MCP

We read the same 30 public pages with curl, Playwright MCP and `agent-read` on 31 December 2026.

| | Median tokens per page | Opens `localhost` | Runs JavaScript |
| --- | ---: | --- | --- |
| `curl` | ~31,100 | yes | no |
| Playwright MCP, page snapshot | ~8,400 | yes | yes |
| `agent-read` | ~1,600 | yes | yes |
| Claude Code WebFetch | not measured | no | no |

**WebFetch** in Claude Code refuses `localhost` and tells the agent to use curl. On most other pages a second model reads the text and passes on an answer, so Claude doesn't see the page itself. For `petstore.swagger.io`, which is built with JavaScript, it returned only the title.

**Playwright MCP** can click, type and sign in, and `agent-read` can't. Its snapshots are longer partly because they carry the references an agent needs for clicking. If the agent has to use the page, take Playwright. If it only has to read the page, `agent-read` was shorter on 29 of the 30.

Tokens are characters divided by 4. The script and the result for every page are in [`bench/`](bench/).

## What your agent can do with it

### Check a page on localhost

```bash
npx -y agent-read inspect http://localhost:3000/pricing
```

Here is the report for [a test page with two bugs](bench/broken-page.ts). It took about a second and is roughly 180 tokens long.

```markdown
# Inspect: http://localhost:4317/pricing
- Status: 200 | Engine: chrome (CDP) | Load: 505 ms | Tokens: ~31 (from ~104 raw HTML, -70%)
- Title: Pricing
- Console errors: 3 | Failed requests: 1

## Console Errors
- [error] PricingBanner: missing promo config
- [error] Failed to load resource: the server responded with a status of 500 (Internal Server Error) (http://localhost:4317/api/plans)
- [error] TypeError: Cannot read properties of undefined (reading 'map') (http://localhost:4317/app.js:7)

## Failed Requests
- HTTP 500 GET http://localhost:4317/api/plans [Fetch]

## Rendered Content

# Pricing

Pick a plan. Change it any time.

Could not load plans.

## Questions

Can I cancel? Yes, from the billing page.
```

### Read a page

```bash
npx -y agent-read https://crates.io/crates/tokio
```

The Markdown goes to stdout. A line on stderr says how the page was read:

```text
[agent-read] tier=chrome status=200 1640ms | ~2,645 tokens (from ~113,949 raw, -98%) | escalated: noscript_js_required
```

Of our 30 pages, 23 came back over plain HTTP in a median of 141 ms. The other 7 needed Chrome and took 2.2 s. Starting the command adds about 0.2 s.

For several pages, save them to files. The agent gets a short table and opens only what it needs:

```bash
npx -y agent-read https://react.dev/learn https://vite.dev/guide/ https://crates.io/crates/tokio --out /tmp/docs
```

### Find out which pages need a browser

`audit` loads each page twice, over HTTP and in your browser, and compares the words. It takes URLs, a `sitemap.xml`, a text file with one URL per line or a JSON list.

```bash
npx -y agent-read audit https://docs.python.org/3/library/asyncio.html \
  https://stripe.com/pricing \
  https://crates.io/crates/tokio \
  https://quotes.toscrape.com/js/
```

```markdown
# HTTP vs Browser Audit (chrome)
- **2 / 4 pages (50%) did not need a browser.**
- Needs JS/browser: 2 | Failed: 0 | Median: HTTP 420 ms vs chrome 1636 ms (3.9x faster)

| Verdict | HTTP | Browser | Recall | Tokens | URL | Reason |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| HTTP | 232 ms | 1393 ms | 100% | ~1399 | https://docs.python.org/3/library/asyncio.html | http_ok:100%_recall |
| HTTP | 607 ms | 5911 ms | 100% | ~4436 | https://stripe.com/pricing | http_ok:100%_recall |
| BROWSER | 399 ms | 1527 ms | 0% | ~2645 | https://crates.io/crates/tokio | noscript_js_required |
| BROWSER | 441 ms | 1744 ms | 5% | ~382 | https://quotes.toscrape.com/js/ | low_content_script_heavy:7w |
```

## Limits

- It reads pages. It doesn't click, fill in forms or sign in.
- We picked the 30 pages for our [headless browser benchmark](https://github.com/gainflow-ai/real-web-browser-benchmark), so 23 of 30 isn't a share of the whole web.
- After a page loads, `agent-read` waits up to 5 seconds for its API calls to finish. Use a longer `--wait` for slower APIs. For text that shows up on a timer, name an element to wait for: `--wait-for ".quote" --wait 12000`.
- By default you get the main content without menus and footers. Add `--full` if you need them.
- Some sites send agents their own Markdown, and it can be shorter than the page people see. `--browser` reads the rendered page instead.
- `npm audit` reports a high-severity issue in `domutils`, which comes in through `linkedom`: a page with extremely deep nesting could hang the parser. There is no fixed `linkedom` release yet.

## How it decides to start a browser

The rules are in [`src/js-detector.ts`](src/js-detector.ts), and the one that matched is printed on stderr:

- `http_status_*`: an error status or an empty response.
- `noscript_js_required`: a short page that asks you to turn on JavaScript.
- `spa_empty_shell:*`: scripts and an empty `#root`, `#app`, `#__next`, `#swagger-ui` or similar container.
- `loading_placeholder`: a short page that only says it is loading.
- `low_content_script_heavy`: scripts and very little text.

It talks to the browser over the Chrome DevTools Protocol and works with Chrome, Chromium, Brave, Edge, Lightpanda and Moli. Every page gets a fresh browser context, so your own tabs, cookies and logins aren't used. `npx -y agent-read engines` lists the browsers it found.

The CLI needs Node 20 or newer and has four dependencies: `linkedom`, `turndown`, `turndown-plugin-gfm` and `ws`.

## CLI options

```text
agent-read <url> [url2 ...] [options]         Read page(s) as Markdown
agent-read inspect <url> [options]            Rendered Markdown, console errors and failed requests
agent-read audit <url|sitemap.xml|file> ...   Compare plain HTTP with a browser
agent-read engines                            List local browsers

Options:
  --engine <auto|chrome|lightpanda|moli>      Browser to use (default: auto)
  --http-only                                 Never start a browser
  --browser                                   Skip HTTP and render in the browser
  --cloud                                     Read through the Gainflow API (needs GAINFLOW_API_KEY)
  --full                                      Keep menus and footers
  --wait <ms>                                 Max wait after load for API calls to finish (default: 5000)
  --wait-for <selector>                       Wait until a CSS selector appears
  --timeout <ms>                              Timeout per page
  --max-chars <n>                             Cut the Markdown after n characters
  --limit <n>                                 Max URLs for audit (default: 30)
  --out <dir>                                 Save pages as .md files and print a table
  --meta                                      Add a YAML header to stdout
  --json                                      JSON output
```

To point it at a specific browser, set `AGENT_READ_CHROME_PATH` (also for Chromium, Brave and Edge), `AGENT_READ_LIGHTPANDA_PATH` or `AGENT_READ_MOLI_PATH`. `AGENT_READ_ENGINE` changes the default engine.

## No browser on the machine?

In a container without a browser you can read public pages through the hosted [Gainflow](https://gainflow.ai/?utm_source=github&utm_medium=readme&utm_campaign=agent-read) API, which we build. This is the only mode that sends anything to us, and it needs [a key](https://app.gainflow.ai/api-keys):

```bash
export GAINFLOW_API_KEY=...
npx -y agent-read https://example.com --cloud
```

## Development

```bash
npm install
npm run typecheck
npm test
```

## License

MIT
