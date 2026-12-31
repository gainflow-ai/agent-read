import { settledText, type ReadyHint, type TextSnapshot } from "./ready.js";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { CdpClient } from "./cdp-client.js";
import type { ConsoleEntry, DetectedBrowser, FailedRequest } from "./types.js";

export interface BrowserRenderResult {
  finalUrl: string;
  title: string;
  status: number | null;
  html: string;
  snapshot?: TextSnapshot;
  elapsedMs: number;
  consoleErrors: ConsoleEntry[];
  failedRequests: FailedRequest[];
}

const DEFAULT_SETTLE_MS = 5_000;
// The first Chrome start on a fresh Linux machine took 6 to 18 s on GitHub runners; later ones about 0.2 s.
const BROWSER_START_TIMEOUT_MS = 30_000;

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate local port")));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

async function waitForWsEndpoint(
  port: number,
  engine: DetectedBrowser["engine"],
  proc: ChildProcess,
): Promise<string> {
  const deadline = Date.now() + BROWSER_START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      throw new Error(`Browser (${engine}) exited with code ${proc.exitCode ?? proc.signalCode} before it was ready`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (res.ok) {
        const data = (await res.json()) as { webSocketDebuggerUrl?: string };
        if (data.webSocketDebuggerUrl) return data.webSocketDebuggerUrl;
      }
    } catch {
      if (engine === "lightpanda") {
        // Lightpanda accepts direct CDP WebSocket connections on the root port.
        try {
          const probe = await CdpClient.connect(`ws://127.0.0.1:${port}`, 700);
          await probe.close();
          return `ws://127.0.0.1:${port}`;
        } catch {
          // Still booting.
        }
      }
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Browser (${engine}) did not open CDP port ${port} within ${BROWSER_START_TIMEOUT_MS}ms`);
}

function buildSpawnArgs(browser: DetectedBrowser, port: number, userDataDir: string): string[] {
  if (browser.engine === "lightpanda") {
    return ["serve", "--host", "127.0.0.1", "--port", String(port)];
  }
  if (browser.engine === "moli") {
    return ["serve", "--host", "127.0.0.1", "--port", String(port), "-t", "15"];
  }
  const args = [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-sync",
    "--metrics-recording-only",
    "--mute-audio",
    "--window-size=1280,720",
    "about:blank",
  ];
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  if (process.platform === "linux" && (isRoot || Boolean(process.env.CI))) {
    args.push("--no-sandbox");
  }
  return args;
}

function formatRemoteObject(obj: Record<string, unknown>): string {
  if (typeof obj.value === "string") return obj.value;
  if (typeof obj.value === "number" || typeof obj.value === "boolean") return String(obj.value);
  if (typeof obj.description === "string") return obj.description;
  return "[object]";
}

export class LocalBrowserSession {
  readonly browser: DetectedBrowser;
  private proc: ChildProcess | null = null;
  private client: CdpClient | null = null;
  private wsUrl: string | null = null;
  private userDataDir: string | null = null;

  constructor(browser: DetectedBrowser) {
    this.browser = browser;
  }

  async start(): Promise<void> {
    if (this.proc) return;
    const port = await getFreePort();
    this.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-read-"));
    const args = buildSpawnArgs(this.browser, port, this.userDataDir);

    this.proc = spawn(this.browser.binaryPath, args, {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" },
    });

    let stderrTail = "";
    this.proc.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-800);
    });

    try {
      this.wsUrl = await waitForWsEndpoint(port, this.browser.engine, this.proc);
      if (this.browser.engine !== "lightpanda") {
        this.client = await CdpClient.connect(this.wsUrl);
      }
    } catch (err) {
      await this.close();
      const suffix = stderrTail.trim() ? ` (${stderrTail.trim().slice(0, 200)})` : "";
      throw new Error(`${err instanceof Error ? err.message : String(err)}${suffix}`);
    }
  }

  async renderPage(
    url: string,
    options: {
      timeoutMs?: number;
      waitMs?: number;
      waitFor?: string;
      textHint?: ReadyHint | null;
    } = {},
  ): Promise<BrowserRenderResult> {
    if (!this.proc || !this.wsUrl) await this.start();
    const timeoutMs = options.timeoutMs ?? 20_000;
    const waitMs = options.waitMs ?? DEFAULT_SETTLE_MS;
    const t0 = performance.now();

    // Lightpanda allows one context per CDP connection, so use a fresh WebSocket per page.
    const ownClient = this.browser.engine === "lightpanda";
    const client = ownClient ? await CdpClient.connect(this.wsUrl!) : this.client!;

    let browserContextId: string | undefined;
    let targetId: string | undefined;
    let sessionId: string | undefined;
    const unsubs: Array<() => void> = [];

    const consoleErrors: ConsoleEntry[] = [];
    const failedRequests: FailedRequest[] = [];
    const reqMeta = new Map<string, { url: string; method: string; resourceType?: string }>();
    const inflight = new Set<string>();
    let docStatus: number | null = null;
    let lastActivity = Date.now();

    try {
      const ctxRes = await client.send("Target.createBrowserContext", {}, undefined, 8_000);
      browserContextId = ctxRes.browserContextId as string | undefined;
      const targetRes = await client.send(
        "Target.createTarget",
        { url: "about:blank", ...(browserContextId ? { browserContextId } : {}) },
        undefined,
        8_000,
      );
      targetId = targetRes.targetId as string;
      const attachRes = await client.send(
        "Target.attachToTarget",
        { targetId, flatten: true },
        undefined,
        8_000,
      );
      sessionId = attachRes.sessionId as string;

      await Promise.all([
        client.send("Page.enable", {}, sessionId, 8_000),
        client.send("Runtime.enable", {}, sessionId, 8_000),
        client.send("Network.enable", {}, sessionId, 8_000),
        client.send("Log.enable", {}, sessionId, 8_000).catch(() => ({})),
        client
          .send(
            "Emulation.setDeviceMetricsOverride",
            { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false },
            sessionId,
            5_000,
          )
          .catch(() => ({})),
      ]);

      let resolveLoad!: () => void;
      const loadFired = new Promise<void>((r) => {
        resolveLoad = r;
      });

      const loadEvent =
        options.textHint === undefined ? "Page.loadEventFired" : "Page.domContentEventFired";
      unsubs.push(
        client.on(loadEvent, (_p, sid) => {
          if (sid === sessionId) {
            lastActivity = Date.now();
            resolveLoad();
          }
        }),
        client.on("Network.requestWillBeSent", (p, sid) => {
          if (sid !== sessionId) return;
          const id = String(p.requestId ?? "");
          const req = (p.request as Record<string, unknown>) ?? {};
          reqMeta.set(id, {
            url: String(req.url ?? ""),
            method: String(req.method ?? "GET"),
            resourceType: typeof p.type === "string" ? p.type : undefined,
          });
          const rType = String(p.type ?? "");
          if (rType === "Document" || rType === "XHR" || rType === "Fetch" || rType === "Script") {
            inflight.add(id);
            lastActivity = Date.now();
          }
        }),
        client.on("Network.responseReceived", (p, sid) => {
          if (sid !== sessionId) return;
          const id = String(p.requestId ?? "");
          const resp = (p.response as Record<string, unknown>) ?? {};
          const status = typeof resp.status === "number" ? resp.status : null;
          const rType = String(p.type ?? "");
          if (rType === "Document" && docStatus === null && status !== null) {
            docStatus = status;
          }
          if (status !== null && status >= 400) {
            const meta = reqMeta.get(id);
            failedRequests.push({
              url: String(resp.url ?? meta?.url ?? ""),
              method: meta?.method ?? "GET",
              status,
              resourceType: rType || meta?.resourceType,
            });
          }
        }),
        client.on("Network.loadingFinished", (p, sid) => {
          if (sid !== sessionId) return;
          inflight.delete(String(p.requestId ?? ""));
          lastActivity = Date.now();
        }),
        client.on("Network.loadingFailed", (p, sid) => {
          if (sid !== sessionId) return;
          const id = String(p.requestId ?? "");
          inflight.delete(id);
          lastActivity = Date.now();
          const errText = String(p.errorText ?? "failed");
          const canceled = Boolean(p.canceled);
          if (!canceled && errText !== "net::ERR_ABORTED") {
            const meta = reqMeta.get(id);
            failedRequests.push({
              url: meta?.url ?? "(unknown)",
              method: meta?.method ?? "GET",
              errorText: errText,
              resourceType: typeof p.type === "string" ? p.type : meta?.resourceType,
            });
          }
        }),
        client.on("Runtime.consoleAPICalled", (p, sid) => {
          if (sid !== sessionId) return;
          const type = String(p.type ?? "");
          if (type !== "error") return;
          const args = Array.isArray(p.args) ? (p.args as Array<Record<string, unknown>>) : [];
          const text = args.map(formatRemoteObject).join(" ").trim();
          if (text) consoleErrors.push({ level: "error", text });
        }),
        client.on("Runtime.exceptionThrown", (p, sid) => {
          if (sid !== sessionId) return;
          const details = (p.exceptionDetails as Record<string, unknown>) ?? {};
          const exc = (details.exception as Record<string, unknown>) ?? {};
          const text =
            (typeof exc.description === "string" && exc.description.split("\n")[0]) ||
            (typeof details.text === "string" ? details.text : "Uncaught exception");
          consoleErrors.push({
            level: "error",
            text,
            url: typeof details.url === "string" ? details.url : undefined,
            line: typeof details.lineNumber === "number" ? details.lineNumber + 1 : undefined,
          });
        }),
        client.on("Log.entryAdded", (p, sid) => {
          if (sid !== sessionId) return;
          const entry = (p.entry as Record<string, unknown>) ?? {};
          if (entry.level === "error" && typeof entry.text === "string") {
            consoleErrors.push({
              level: "error",
              text: entry.text,
              url: typeof entry.url === "string" ? entry.url : undefined,
            });
          }
        }),
      );

      const navRes = await client.send("Page.navigate", { url }, sessionId, timeoutMs);
      if (typeof navRes.errorText === "string" && navRes.errorText) {
        throw new Error(`Navigation failed: ${navRes.errorText}`);
      }

      const loadTimeout = Math.max(2_000, timeoutMs - Math.round(performance.now() - t0));
      let loadTimer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          loadFired,
          new Promise<void>((_, reject) => {
            loadTimer = setTimeout(
              () => reject(new Error(`Page load timed out after ${timeoutMs}ms`)),
              loadTimeout,
            );
            loadTimer.unref();
          }),
        ]);
      } finally {
        if (loadTimer) clearTimeout(loadTimer);
      }

      if (options.textHint !== undefined) {
        const budget = Math.max(0, Math.min(waitMs, timeoutMs - (performance.now() - t0)));
        if (!sessionId) throw new Error("Missing CDP session");
        const snapshot = await settledText(client, sessionId, options.textHint, budget, () =>
          [...inflight].some((id) => {
            const type = reqMeta.get(id)?.resourceType;
            return type === "XHR" || type === "Fetch";
          }),
        );
        return {
          finalUrl: snapshot.href,
          title: snapshot.title,
          status: docStatus,
          html: "",
          snapshot,
          elapsedMs: Math.round(performance.now() - t0),
          consoleErrors: [],
          failedRequests: [],
        };
      }

      // Wait for an explicit CSS selector if requested, otherwise settle briefly on network idle.
      if (options.waitFor) {
        const selectorDeadline = Date.now() + Math.max(waitMs, 5_000);
        const selJson = JSON.stringify(options.waitFor);
        while (Date.now() < selectorDeadline) {
          const check = await client
            .send(
              "Runtime.evaluate",
              { expression: `Boolean(document.querySelector(${selJson}))`, returnByValue: true },
              sessionId,
              3_000,
            )
            .catch(() => null);
          if ((check?.result as { value?: boolean } | undefined)?.value === true) {
            await new Promise((r) => setTimeout(r, 150));
            break;
          }
          await new Promise((r) => setTimeout(r, 120));
        }
      } else {
        // Leaves as soon as API calls are done; the cap only matters for slow backends and polling pages.
        const settleDeadline = Date.now() + waitMs;
        const minSettleUntil = Date.now() + Math.min(350, waitMs);
        while (Date.now() < settleDeadline) {
          if (Date.now() >= minSettleUntil && inflight.size === 0 && Date.now() - lastActivity >= 350) {
            break;
          }
          await new Promise((r) => setTimeout(r, 60));
        }
      }

      const evalRes = await client.send(
        "Runtime.evaluate",
        {
          expression:
            "JSON.stringify({ html: document.documentElement ? document.documentElement.outerHTML : '', title: document.title || '', href: location.href })",
          returnByValue: true,
        },
        sessionId,
        8_000,
      );
      const val = (evalRes.result as { value?: string } | undefined)?.value ?? "{}";
      const parsed = JSON.parse(val) as { html?: string; title?: string; href?: string };

      return {
        finalUrl: parsed.href || url,
        title: (parsed.title || "").trim(),
        status: docStatus,
        html: parsed.html || "",
        elapsedMs: Math.round(performance.now() - t0),
        consoleErrors: deduplicateConsole(consoleErrors),
        failedRequests,
      };
    } finally {
      for (const off of unsubs) off();
      if (targetId) {
        await client.send("Target.closeTarget", { targetId }, undefined, 3_000).catch(() => ({}));
      }
      if (browserContextId) {
        await client
          .send("Target.disposeBrowserContext", { browserContextId }, undefined, 3_000)
          .catch(() => ({}));
      }
      if (ownClient) {
        await client.close();
      }
    }
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.client = null;
    }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      if (p.exitCode === null) {
        p.kill("SIGTERM");
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            if (p.exitCode === null) p.kill("SIGKILL");
            resolve();
          }, 1_500);
          p.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
    }
    if (this.userDataDir) {
      // Chrome's child processes can still write here for a moment after it exits.
      // A leftover temp folder must not cost the user a page that was already read.
      try {
        fs.rmSync(this.userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Left for the OS to clean up.
      }
      this.userDataDir = null;
    }
  }
}

function deduplicateConsole(entries: ConsoleEntry[]): ConsoleEntry[] {
  const seen = new Set<string>();
  const out: ConsoleEntry[] = [];
  for (const e of entries) {
    const key = `${e.level}:${e.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}
