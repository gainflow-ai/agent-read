// A pricing page with two bugs: a missing config and an API route that returns 500.
// Run `node broken-page.ts`, then `npx agent-read inspect http://localhost:4317/pricing`.
import http from "node:http";

const PORT = 4317;

const page = `<!doctype html><html><head><title>Pricing</title></head><body><div id="root"></div>
<script type="module">
const root = document.getElementById("root");
root.innerHTML = '<nav><a href="/">Home</a><a href="/docs">Docs</a><a href="/login">Log in</a></nav><main><h1>Pricing</h1><p>Pick a plan. Change it any time.</p><div id="plans">Loading plans...</div><h2>Questions</h2><p>Can I cancel? Yes, from the billing page.</p></main><footer>Acme 2026</footer>';
if (!window.__PROMO__) console.error("PricingBanner: missing promo config");
const res = await fetch("/api/plans");
if (!res.ok) document.getElementById("plans").textContent = "Could not load plans.";
const { plans } = await res.json();
document.getElementById("plans").textContent = plans.map((p) => p.name).join(", ");
</script></body></html>`;

http
  .createServer((req, res) => {
    if (req.url === "/api/plans") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end('{"error":"db down"}');
    } else if (req.url === "/favicon.ico") {
      res.writeHead(204);
      res.end();
    } else {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(page);
    }
  })
  .listen(PORT, () => console.log(`http://localhost:${PORT}/pricing`));
