# Tokens per page: curl, Playwright MCP and agent-read

`run.ts` reads the 30 public pages in `corpus.json` with curl, with the page snapshot of Playwright MCP 0.0.88 and with `agent-read`. The pages come from our [headless browser benchmark](https://github.com/gainflow-ai/real-web-browser-benchmark).

| 31 December 2026, macOS, Google Chrome | curl | Playwright MCP | agent-read |
| --- | ---: | ---: | ---: |
| Median tokens per page | 31,085 | 8,390 | 1,588 |

`agent-read` returned the expected text in all 90 reads (30 pages, 3 rounds). Median time was 141 ms on the 23 pages it read over HTTP and 2.2 s on the 7 that needed Chrome. Every page is in [`results-2026-12-31.json`](results-2026-12-31.json).

How to read the numbers:

- Tokens are characters divided by 4, not the count of a specific tokenizer.
- curl and Playwright MCP read each page once. Playwright waits 2 seconds after navigation, and 11 on the page that loads its text after 10 seconds.
- curl got an empty answer from crates.io, which counts as 0 tokens.
- Playwright MCP writes the snapshot to a file when it opens a page and returns it when the agent calls `browser_snapshot`. We count that second answer.
- A snapshot includes menus and element references for clicking. `agent-read` leaves out menus and can't click.
- On `pypi.org/project/httpx` the snapshot was shorter than our Markdown.
- Pages change, so your numbers will differ a little.

Run it with Node 22.18 or newer and Chrome:

```bash
npm install && cd bench && npm install && npm run bench
```

`npm run broken-page` starts the test page from the main README on port 4317.
