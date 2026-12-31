---
name: agent-read
description: Reads web pages as full Markdown and checks localhost pages in the user's own Chrome, including console errors and failed requests. Use it after a frontend change to verify a local route. Use it instead of WebFetch or curl to read documentation and other public pages when you need the exact text or code, or when the page needs JavaScript. It can also save several pages to files and find out which URLs need a browser.
---

# agent-read

Run it with `npx -y agent-read`. It tries plain HTTP first and starts a browser already installed on this machine (Chrome, Chromium, Brave, Edge, Lightpanda or Moli) only when the page needs JavaScript. No API key is needed.

| Goal | Command |
| --- | --- |
| Check a page on `localhost` or staging | `npx -y agent-read inspect http://localhost:3000/path` |
| Read one page | `npx -y agent-read <url>` |
| Read several pages | `npx -y agent-read <url1> <url2> ... --out /tmp/pages` |
| See which URLs need a browser | `npx -y agent-read audit <sitemap.xml\|urls.txt\|url>` |
| List the browsers it found | `npx -y agent-read engines` |

## Checking localhost after a change

```bash
npx -y agent-read inspect http://localhost:3000/pricing
```

The report has the HTTP status, console errors and uncaught exceptions, every `4xx`/`5xx` or failed request, and the text of the page after JavaScript has run. Read all of it before you say the change works: a page can return 200 and still show an error message in its text.

It doesn't click, fill in forms or sign in. Use Playwright for that. It opens a fresh browser context, so pages behind a login show the login screen.

## Reading pages

```bash
npx -y agent-read https://crates.io/crates/tokio
```

The Markdown goes to stdout. One line on stderr gives the time, the token count and the reason if a browser was started.

- `--out <dir>` for three or more pages: read the table it prints, then open only the files you need.
- `--max-chars 12000` for very long pages.
- `--full` when you need menus or footers.
- `--wait-for ".selector" --wait 12000` when content is missing because it loads late. The default wait is 5 seconds.
- `--browser` when the site sent its own shorter Markdown and you need the page people see.
- `--http-only` when no browser may be started.
- `--json` for structured output.

## Finding pages that need a browser

```bash
npx -y agent-read audit https://example.com/sitemap.xml --limit 25
```

For every URL it compares the words from plain HTTP with the words the browser shows. `HTTP` means the plain request was enough.

## No browser on the machine

Public pages can be read through the hosted Gainflow API. Use this only if the user has set `GAINFLOW_API_KEY`, because the URL is sent to Gainflow. It can't reach `localhost`.

```bash
npx -y agent-read https://example.com --cloud
```
