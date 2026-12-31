import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import test from "node:test";
import { detectAvailableBrowsers } from "../browser-discovery.js";
import { LocalBrowserSession } from "../browser-session.js";
import { computeRecall, extractMarkdownFromHtml } from "../extract.js";
import { detectJsNeeded } from "../js-detector.js";
import { auditUrls } from "../audit.js";
import { inspectUrl, readUrl } from "../pipeline.js";

test("extractMarkdownFromHtml strips boilerplate and preserves main content", () => {
  const html = `<!doctype html>
    <html>
      <head><title>API Docs</title><style>.x{color:red}</style></head>
      <body>
        <nav><a href="/home">Home</a><a href="/login">Login</a></nav>
        <main>
          <h1>Fast API Guide</h1>
          <p>Read pages quickly and save context tokens for coding agents.</p>
          <pre><code>curl https://example.com/api</code></pre>
        </main>
        <footer>Copyright 2026</footer>
        <script>console.log("noise")</script>
      </body>
    </html>`;
  const res = extractMarkdownFromHtml(html, { baseUrl: "https://example.com/docs" });
  assert.equal(res.title, "API Docs");
  assert.match(res.markdown, /# Fast API Guide/);
  assert.match(res.markdown, /curl https:\/\/example\.com\/api/);
  assert.doesNotMatch(res.markdown, /Copyright 2026/);
  assert.doesNotMatch(res.markdown, /console\.log/);
  assert.ok(res.stats.savedPct > 0);
});

test("extractMarkdownFromHtml keeps line breaks and indentation in highlighted code", () => {
  const cases: Array<{ name: string; html: string; code: string }> = [
    {
      name: "Pygments, <pre> without <code> (Sphinx)",
      html: `<div class="highlight"><pre><span></span><span class="k">def</span> <span class="nf">main</span>():\n    <span class="nb">print</span>(1)\n\nmain()\n</pre></div>`,
      code: "def main():\n    print(1)\n\nmain()",
    },
    {
      name: "Pygments, empty <span> before <code> (MkDocs)",
      html: `<pre><span></span><code><span id="l1">def main():\n</span><span id="l2">    print(1)\n</span></code></pre>`,
      code: "def main():\n    print(1)",
    },
    {
      name: "Shiki lines without newlines (Tailwind docs)",
      html: `<pre class="shiki"><code><span class="line">import a from 'a'</span><span class="line"></span><span class="line">  a()</span></code></pre>`,
      code: "import a from 'a'\n\n  a()",
    },
    {
      name: "Shiki lines with newlines",
      html: `<pre class="shiki"><code><span class="line">one</span>\n<span class="line"></span>\n<span class="line">two</span></code></pre>`,
      code: "one\n\ntwo",
    },
    {
      name: "Expressive Code (Astro, Express)",
      html: `<pre data-language="js"><code><div class="ec-line"><div class="code">if (x) {</div></div><div class="ec-line"><div class="code">\n</div></div><div class="ec-line"><div class="code">  y()</div></div><div class="ec-line"><div class="code">}</div></div></code></pre>`,
      code: "if (x) {\n\n  y()\n}",
    },
    {
      name: "Prism token lines (Docusaurus)",
      html: `<pre class="prism-code language-bash"><code><div class="token-line">npm i<br/></div><div class="token-line"><br/></div><div class="token-line">npm test<br/></div></code></pre>`,
      code: "npm i\n\nnpm test",
    },
    {
      name: "Twoslash type popups are not code (Svelte, Vue)",
      html: `<pre class="twoslash"><code>let <span>todos<span class="twoslash-popover" aria-hidden="true">let todos: string[]<pre><code>example()</code></pre></span></span> = [];</code></pre>`,
      code: "let todos = [];",
    },
    {
      name: "copy button and line numbers are not code",
      html: `<pre><button>Copy</button><code><span class="lineno">1</span>a = 1\n<span class="lineno">2</span>b = 2\n</code></pre>`,
      code: "a = 1\nb = 2",
    },
  ];
  for (const { name, html, code } of cases) {
    const { markdown } = extractMarkdownFromHtml(`<html><body><main><h1>Doc</h1>${html}</main></body></html>`);
    const fenced = /```[^\n]*\n([\s\S]*?)\n```/.exec(markdown)?.[1];
    assert.equal(fenced, code, name);
  }
});

test("asides with notes or code stay, asides that are link lists go", () => {
  const { markdown } = extractMarkdownFromHtml(`<html><body><main><h1>Doc</h1><p>Body text.</p>
    <aside aria-label="Caution"><p>Never commit the secret key. See <a href="/keys">keys</a>.</p></aside>
    <aside class="toc"><h2>On this page</h2><ul><li><a href="#a">First long section</a></li><li><a href="#b">Second long section</a></li></ul></aside>
    </main></body></html>`);
  assert.match(markdown, /Never commit the secret key/);
  assert.doesNotMatch(markdown, /First long section/);
});

test("token savings never round up to 100% while there is output", () => {
  const { stats } = extractMarkdownFromHtml(
    `<html><body><main><p>Hello world</p></main><script>${"x".repeat(50_000)}</script></body></html>`,
  );
  assert.equal(stats.savedPct, 99);
});

test("detectJsNeeded flags SPA shells and passes static HTML", () => {
  const spaHtml = `<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>`;
  const spaExt = extractMarkdownFromHtml(spaHtml);
  const spaDecision = detectJsNeeded({
    status: 200,
    contentType: "text/html",
    rawHtml: spaHtml,
    extractedMarkdown: spaExt.markdown,
    extractedWords: spaExt.stats.wordCount,
  });
  assert.equal(spaDecision.needsBrowser, true);
  assert.equal(spaDecision.reason, "spa_empty_shell:#root");

  const docParagraphs = Array.from(
    { length: 20 },
    (_, i) => `<p>Documentation section ${i} explains architecture, configuration, latency, and deployment details clearly.</p>`,
  ).join("");
  const staticHtml = `<!doctype html><html><body><main><h1>Guide</h1>${docParagraphs}</main><script src="/analytics.js"></script></body></html>`;
  const staticExt = extractMarkdownFromHtml(staticHtml);
  const staticDecision = detectJsNeeded({
    status: 200,
    contentType: "text/html",
    rawHtml: staticHtml,
    extractedMarkdown: staticExt.markdown,
    extractedWords: staticExt.stats.wordCount,
  });
  assert.equal(staticDecision.needsBrowser, false);
  assert.equal(staticDecision.reason, null);
});

test("computeRecall measures token overlap accurately", () => {
  assert.equal(computeRecall("alpha beta gamma delta", "alpha beta gamma delta"), 1);
  assert.equal(computeRecall("alpha beta gamma delta", "alpha beta"), 0.5);
  assert.equal(computeRecall("alpha beta gamma delta", ""), 0);
});

test("closing a session does not fail when its temp folder cannot be removed", async (t) => {
  t.mock.method(fs, "rmSync", () => {
    throw Object.assign(new Error("ENOTEMPTY: directory not empty"), { code: "ENOTEMPTY" });
  });
  const session = new LocalBrowserSession({ engine: "chrome", label: "Chrome", binaryPath: "unused" });
  Object.assign(session, { userDataDir: "/tmp/agent-read-test" });
  await session.close();
});

test("a browser that exits at once fails right away with its exit code", async () => {
  const session = new LocalBrowserSession({ engine: "chrome", label: "Chrome", binaryPath: process.execPath });
  const startedAt = Date.now();
  // Node rejects Chrome's flags and exits, like a broken browser install.
  await assert.rejects(session.start(), /exited with code \d+ before it was ready/);
  assert.ok(Date.now() - startedAt < 5_000);
});

test("end-to-end localhost read, SPA escalation, inspect, and audit", { timeout: 90_000 }, async (t) => {
  const browsers = detectAvailableBrowsers();
  if (browsers.length === 0) {
    t.skip("No local browser available in this environment");
    return;
  }

  const server = http.createServer((req, res) => {
    if (req.url === "/static") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      const body = Array.from(
        { length: 15 },
        (_, i) => `<p>Static paragraph ${i} with documentation tokens about HTTP fast path rendering.</p>`,
      ).join("");
      res.end(`<!doctype html><html><head><title>Static Page</title></head><body><main><h1>Static Docs</h1>${body}</main></body></html>`);
      return;
    }

    if (req.url === "/api/broken") {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "database unreachable" }));
      return;
    }

    if (req.url === "/spa") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
        <html>
          <head><title>Local SPA</title></head>
          <body>
            <div id="root"></div>
            <script>
              document.getElementById("root").innerHTML =
                "<main><h1>Hydrated Pricing</h1><p>Starter plan is $19 per month with 15,000 credits and clean Markdown output.</p></main>";
              console.error("PricingBanner: missing promo config");
              fetch("/api/broken");
            </script>
          </body>
        </html>`);
      return;
    }

    if (req.url === "/api/slow") {
      setTimeout(() => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ text: "Slow plan costs $49 per month" }));
      }, 2_300);
      return;
    }

    if (req.url === "/slow-spa") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><head><title>Slow SPA</title></head><body><div id="root"></div><script>
        document.getElementById("root").innerHTML = "<main><h1>Plans</h1><p id='p'>Loading</p></main>";
        fetch("/api/slow").then((r) => r.json()).then((d) => { document.getElementById("p").textContent = d.text; });
      </script></body></html>`);
      return;
    }

    res.writeHead(404);
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Static page stays on HTTP (no browser launch)
    const staticRes = await readUrl(`${base}/static`);
    assert.equal(staticRes.tier, "http");
    assert.equal(staticRes.escalated, false);
    assert.match(staticRes.markdown, /Static Docs/);

    // 2. SPA auto-escalates to local browser over raw CDP
    const spaRes = await readUrl(`${base}/spa`, { waitMs: 600 });
    assert.notEqual(spaRes.tier, "http");
    assert.equal(spaRes.escalated, true);
    assert.match(spaRes.markdown, /Hydrated Pricing/);
    assert.match(spaRes.markdown, /\$19 per month/);

    // 3. inspect captures rendered content + console.error + failed 500 request
    const insp = await inspectUrl(`${base}/spa`, { waitMs: 600 });
    assert.equal(insp.status, 200);
    assert.match(insp.markdown, /Hydrated Pricing/);
    assert.ok(
      insp.consoleErrors.some((e) => e.text.includes("PricingBanner: missing promo config")),
      `Expected console error, got: ${JSON.stringify(insp.consoleErrors)}`,
    );
    assert.ok(
      insp.failedRequests.some((r) => r.status === 500 && r.url.includes("/api/broken")),
      `Expected 500 failed request, got: ${JSON.stringify(insp.failedRequests)}`,
    );

    // 4. audit classifies static as HTTP and SPA as BROWSER
    const audit = await auditUrls([`${base}/static`, `${base}/spa`], { waitMs: 600 });
    assert.equal(audit.totalUrls, 2);
    assert.equal(audit.httpSufficient, 1);
    assert.equal(audit.needsBrowser, 1);

    // 5. By default the page waits for an API call still in flight; an explicit --wait stays a hard cap
    const slow = await readUrl(`${base}/slow-spa`);
    assert.match(slow.markdown, /Slow plan costs \$49 per month/);
    const capped = await readUrl(`${base}/slow-spa`, { waitMs: 500 });
    assert.doesNotMatch(capped.markdown, /Slow plan/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
