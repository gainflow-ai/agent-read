// A pricing page with two bugs: a missing config and an API route that returns 500.
// Like most React or Vue apps, the HTML is an empty shell and the page is built in /app.js.
// Run `node broken-page.ts`, then `npx -y agent-read inspect http://localhost:4317/pricing`.
import http from "node:http";

const PORT = 4317;

const page = `<!doctype html><html><head><title>Pricing</title></head><body><div id="root"></div>
<script type="module" src="/app.js"></script></body></html>`;

const app = `const root = document.getElementById("root");
root.innerHTML = '<nav><a href="/">Home</a><a href="/docs">Docs</a><a href="/login">Log in</a></nav><main><h1>Pricing</h1><p>Pick a plan. Change it any time.</p><div id="plans">Loading plans...</div><h2>Questions</h2><p>Can I cancel? Yes, from the billing page.</p></main><footer>Acme 2026</footer>';
if (!window.__PROMO__) console.error("PricingBanner: missing promo config");
const res = await fetch("/api/plans");
if (!res.ok) document.getElementById("plans").textContent = "Could not load plans.";
const { plans } = await res.json();
document.getElementById("plans").textContent = plans.map((p) => p.name).join(", ");
`;

function reply(res: http.ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { "content-type": type });
  res.end(body);
}

http
  .createServer((req, res) => {
    if (req.url === "/api/plans") reply(res, 500, "application/json", '{"error":"db down"}');
    else if (req.url === "/app.js") reply(res, 200, "text/javascript", app);
    else if (req.url === "/favicon.ico") reply(res, 204, "image/x-icon", "");
    else reply(res, 200, "text/html; charset=utf-8", page);
  })
  .listen(PORT, () => console.log(`http://localhost:${PORT}/pricing`));
