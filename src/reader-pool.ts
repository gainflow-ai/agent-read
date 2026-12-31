import { parseHTML } from "linkedom";
import { resolveBrowser } from "./browser-discovery.js";
import { LocalBrowserSession } from "./browser-session.js";
import { fetchHttp } from "./http-fetch.js";
import type { ReadyHint, TextSnapshot } from "./ready.js";

export interface PoolOptions {
  concurrency?: number;
  coalesce?: boolean;
  browser?: boolean;
  timeoutMs?: number;
}

export interface PoolResult {
  url: string;
  finalUrl: string;
  status: number | null;
  title: string;
  text: string;
  tier: "http" | "chrome";
  state: "static" | TextSnapshot["state"];
}

function extract(body: string, type: string) {
  if (!type.toLowerCase().includes("html")) {
    return { title: "", text: body.trim(), render: false };
  }
  const { document } = parseHTML(body);
  const title = document.querySelector("title")?.textContent?.trim() || "";
  const scripts = document.querySelectorAll("script");
  // A thin shell, or an inline request that can replace an already visible value.
  const updates = Array.from(scripts).some(
    (s) =>
      !s.src &&
      !s.type.includes("json") &&
      /\b(fetch\s*\(|new\s+XMLHttpRequest\b)/.test(s.textContent || ""),
  );
  for (const node of document.querySelectorAll(
    "script,style,noscript,svg,template,iframe,[hidden]",
  ))
    node.remove();
  const text = (document.body?.innerText || "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return {
    title,
    text,
    render:
      updates ||
      (scripts.length > 0 &&
        (text.length < 380 ||
          /^(loading|please wait|initializing)\b/i.test(text))),
  };
}

// One owner per trusted group of callers. Each render gets a new browser context.
// No listener, disk cache, cookies or authenticated profiles are shared across jobs.
export class ReaderPool {
  private readonly limit: number;
  private readonly options: PoolOptions;
  private readonly pending = new Set<Promise<PoolResult>>();
  private readonly inflight = new Map<string, Promise<PoolResult>>();
  private readonly hints = new Map<string, ReadyHint>();
  private readonly queue: Array<() => void> = [];
  private active = 0;
  private browser?: Promise<LocalBrowserSession>;
  private closing?: Promise<void>;

  constructor(options: PoolOptions = {}) {
    this.options = { ...options };
    this.limit = options.concurrency ?? 4;
    if (!Number.isInteger(this.limit) || this.limit < 1 || this.limit > 32)
      throw new RangeError("Concurrency must be 1 to 32");
    if (
      options.timeoutMs !== undefined &&
      (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1)
    )
      throw new RangeError("Invalid timeout");
  }

  async read(input: string): Promise<PoolResult> {
    if (this.closing) throw new Error("Pool is closing");
    if (input.length > 16384) throw new Error("URL exceeds the pool limit");
    const u = new URL(input);
    if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
      throw new Error("Expected an HTTP(S) URL without credentials");
    const url = u.href;
    const other = this.inflight.get(url);
    if (other) return { ...(await other) };
    if (this.queue.length >= 256) throw new Error("Reader queue is full");
    const job = this.schedule(url);
    this.pending.add(job);
    if (this.options.coalesce) this.inflight.set(url, job);
    try {
      return await job;
    } finally {
      this.pending.delete(job);
      this.inflight.delete(url);
    }
  }

  close(): Promise<void> {
    return (this.closing ??= this.drain());
  }

  private async drain() {
    await Promise.allSettled(this.pending);
    const chrome = await this.browser?.catch(() => undefined);
    this.hints.clear();
    await chrome?.close();
  }

  private async schedule(url: string) {
    if (this.active >= this.limit)
      await new Promise<void>((resolve) => this.queue.push(resolve));
    else this.active++;
    try {
      return await this.load(url);
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }

  private async startChrome() {
    const detected = resolveBrowser("chrome");
    if (!detected)
      throw new Error("Reader pool needs a local Chrome for rendered pages");
    const session = new LocalBrowserSession(detected);
    await session.start();
    return session;
  }

  private async load(url: string): Promise<PoolResult> {
    const hint = this.hints.get(url);
    const timeoutMs = this.options.timeoutMs ?? 15000;
    if (!this.options.browser && !hint) {
      const result = await fetchHttp(url, { timeoutMs, preferHtml: true });
      if (!result.error && result.status !== null) {
        // Keep the original CLI's single local Chrome fallback for a rejected HTTP read.
        // Never retry rate limits, credentials or missing documents.
        const { title, text, render } = extract(
          result.body,
          result.contentType,
        );
        if (result.status !== 403 && (!render || result.status >= 400))
          return {
            url,
            finalUrl: result.finalUrl,
            title,
            text,
            status: result.status,
            tier: "http",
            state: "static",
          };
      }
    }
    const launch = (this.browser ??= this.startChrome());
    let session: LocalBrowserSession;
    try {
      session = await launch;
    } catch (error) {
      if (this.browser === launch) this.browser = undefined;
      throw error;
    }
    const page = await session.renderPage(url, {
      timeoutMs,
      waitMs: 3500,
      textHint: hint ?? null,
    });
    const snapshot = page.snapshot;
    if (!snapshot) throw new Error("No browser snapshot");
    this.hints.delete(url);
    if (
      snapshot.state !== "uncertain" &&
      page.status !== null &&
      page.status < 400
    ) {
      this.hints.set(url, snapshot.hint);
      if (this.hints.size > 256)
        this.hints.delete(this.hints.keys().next().value!);
    }
    return {
      url,
      finalUrl: page.finalUrl,
      status: page.status,
      title: page.title,
      text: snapshot.text,
      tier: "chrome",
      state: snapshot.state,
    };
  }
}
