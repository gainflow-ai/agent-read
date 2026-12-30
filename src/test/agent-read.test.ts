import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { detectAvailableBrowsers } from "../browser-discovery.js";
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

test("end-to-end localhost read, SPA escalation, inspect, and audit", { timeout: 30_000 }, async (t) => {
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
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
