// Run from a built checkout on macOS or Linux. No model or external site needed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { shareReader } from "../dist/index.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const jobs = Number(process.argv[2] ?? 12);
const distinct = Number(process.argv[3] ?? 3);
assert(
  Number.isInteger(jobs) && jobs >= 1 && jobs <= 48,
  "Choose 1 to 48 clients",
);
assert(
  Number.isInteger(distinct) && distinct >= 1 && distinct <= jobs,
  "Distinct URLs must be between 1 and the number of clients",
);
if (process.platform === "win32")
  throw Error("This example needs Unix sockets");

let requests = 0;
const origin = createServer((req, res) => {
  const match = /^\/(page|value)\/(\d+)$/.exec(req.url);
  res.setHeader("Cache-Control", "no-store");
  if (!match) {
    res.writeHead(204).end();
    return;
  }
  const [, kind, id] = match;
  if (kind === "value") {
    requests++;
    res.setHeader("Content-Type", "text/plain");
    setTimeout(() => res.end("Updated item " + id), 180);
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(`<!doctype html><body>Loading<script>
    fetch("/value/${id}").then(r => r.text()).then(s => document.body.innerText = s)
  </script></body>`);
});

async function wave(coalesce) {
  requests = 0;
  const start = performance.now();
  const reader = await shareReader({ concurrency: 4, coalesce });
  try {
    const clients = Array.from({ length: jobs }, async (_, i) => {
      const id = i % distinct;
      const url = `http://127.0.0.1:${origin.address().port}/page/${id}`;
      const { stdout } = await exec(
        process.execPath,
        [cli, "via", reader.path, url],
        { timeout: 65000 },
      );
      assert.equal(stdout.trim(), "Updated item " + id);
    });
    const results = await Promise.allSettled(clients);
    for (const result of results)
      if (result.status === "rejected") throw result.reason;
    console.log(
      `${coalesce ? "Join duplicates" : "Read separately"}    ${jobs} verified    ${requests} data requests    ${Math.round(performance.now() - start)} ms`,
    );
  } finally {
    await reader.close();
  }
}

origin.listen(0, "127.0.0.1");
try {
  await once(origin, "listening");
  console.log(
    `${jobs} local processes, ${distinct} distinct URLs, up to 4 active reads per wave`,
  );
  await wave(false);
  await wave(true);
} finally {
  origin.close();
  origin.closeAllConnections();
}
