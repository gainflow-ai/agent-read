import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import {
  resolveBrowser,
  ReaderPool,
  shareReader,
  readShared,
} from "../index.js";

async function serve(handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    url: "http://127.0.0.1:" + address.port,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

test("pool bounds jobs, joins only concurrent duplicates and drains", async () => {
  let active = 0,
    peak = 0,
    total = 0;
  const server = await serve((req, res) => {
    active++;
    total++;
    peak = Math.max(peak, active);
    const v = total;
    setTimeout(() => {
      active--;
      res.setHeader("Content-Type", "text/plain");
      res.end(req.url + " " + v);
    }, 30);
  });
  const pool = new ReaderPool({ concurrency: 2, coalesce: true });
  try {
    const values = await Promise.all(
      ["a", "a", "b", "c", "d"].map((k) => pool.read(server.url + "/" + k)),
    );
    assert.equal(peak, 2);
    assert.equal(total, 4);
    assert.equal(values[0]?.text, values[1]?.text);
    const last = pool.read(server.url + "/a");
    const closing = pool.close();
    assert.notEqual((await last).text, values[0]?.text);
    await closing;
    await assert.rejects(pool.read(server.url), /closing/);
  } finally {
    await pool.close();
    server.close();
  }
});

test("sharing is off by default, credentials and non-web URLs are rejected", async () => {
  const pool = new ReaderPool();
  let count = 0;
  const server = await serve((_req, res) => {
    count++;
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<html><body><p>Visible</p><p hidden>private</p></body></html>");
  });
  try {
    const results = await Promise.all([
      pool.read(server.url),
      pool.read(server.url),
    ]);
    assert.equal(count, 2);
    assert.equal(results[0]?.text, "Visible");
    await assert.rejects(pool.read("file:///example"));
    await assert.rejects(pool.read("http://user:pass@localhost"));
    assert.throws(() => new ReaderPool({ concurrency: 0 }), RangeError);
  } finally {
    await pool.close();
    server.close();
  }
});

test(
  "separate clients can read through one private socket",
  { skip: process.platform === "win32" },
  async () => {
    const server = await serve((req, res) => {
      res.setHeader("Content-Type", "text/plain");
      res.end(req.url);
    });
    const reader = await shareReader();
    try {
      assert.equal((await stat(reader.path.slice(0, -2))).mode & 0o077, 0);
      const values = await Promise.all(
        ["one", "two"].map((v) =>
          readShared(reader.path, server.url + "/" + v),
        ),
      );
      assert.deepEqual(
        values.map((r) => r.text),
        ["/one", "/two"],
      );
      await assert.rejects(readShared(reader.path, "file:///foo"));
    } finally {
      await reader.close();
      server.close();
    }
    await assert.rejects(stat(reader.path));
  },
);

test(
  "simultaneous renders have isolated storage and refresh delayed values",
  { skip: !resolveBrowser("chrome"), timeout: 45000 },
  async () => {
    let next = 40;
    const server = await serve((req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (req.url === "/price") {
        const price = ++next;
        setTimeout(() => res.end(String(price)), 180);
        return;
      }
      if (req.url === "/favicon.ico") {
        res.writeHead(204);
        res.end();
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><body>Old price 10<script>
    const previous=localStorage.getItem('saved')||'empty';
    localStorage.setItem('saved','present');
    setTimeout(async()=>{let p=await fetch('/price').then(r=>r.text());document.body.innerText=previous+' price '+p},120)
  </script></body>`);
    });
    const pool = new ReaderPool({ concurrency: 3 });
    try {
      const first = await Promise.all([
        pool.read(server.url),
        pool.read(server.url + "/two"),
        pool.read(server.url + "/three"),
      ]);
      for (const item of first) {
        assert.equal(item.tier, "chrome");
        assert.match(item.text, /^empty price 4[1-3]$/);
      }
      const last = await pool.read(server.url);
      assert.equal(last.text, "empty price 44");
      assert.equal(last.state, "matched");
    } finally {
      await pool.close();
      server.close();
    }
  },
);

test(
  "a pending request can replace an apparently stable value",
  { skip: !resolveBrowser("chrome"), timeout: 25000 },
  async () => {
    const server = await serve((req, res) => {
      if (req.url === "/value") {
        setTimeout(() => res.end("updated"), 1450);
        return;
      }
      res.setHeader("Content-Type", "text/html");
      res.end(`<!doctype html><body>original<script>
     fetch("/value").then(r=>r.text()).then(value=>{document.body.innerText=value})
   </script></body>`);
    });
    const pool = new ReaderPool();
    try {
      assert.equal((await pool.read(server.url)).text, "updated");
    } finally {
      await pool.close();
      server.close();
    }
  },
);
