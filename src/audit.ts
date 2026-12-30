import fs from "node:fs";
import { resolveBrowser } from "./browser-discovery.js";
import { LocalBrowserSession } from "./browser-session.js";
import { computeRecall, extractMarkdownFromHtml, extractPlainDocument } from "./extract.js";
import { fetchHttp } from "./http-fetch.js";
import { detectJsNeeded } from "./js-detector.js";
import type { AuditReport, AuditRow, EnginePreference } from "./types.js";

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2)
    : sorted[mid]!;
}

function isHtml(contentType: string): boolean {
  const low = contentType.toLowerCase();
  return !low || low.includes("html") || low.includes("xhtml");
}

export async function loadAuditUrls(inputs: string[], limit = 30): Promise<string[]> {
  const urls: string[] = [];
  for (const input of inputs) {
    if (fs.existsSync(input) && fs.statSync(input).isFile()) {
      const content = fs.readFileSync(input, "utf8");
      if (input.endsWith(".json")) {
        const parsed = JSON.parse(content) as unknown;
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (typeof entry === "string") urls.push(entry);
            else if (
              entry &&
              typeof entry === "object" &&
              "url" in entry &&
              typeof entry.url === "string"
            ) {
              urls.push(entry.url);
            }
          }
        }
      } else {
        for (const line of content.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith("#")) urls.push(trimmed);
        }
      }
      continue;
    }

    if (/sitemap.*\.xml/i.test(input)) {
      const res = await fetchHttp(input, { timeoutMs: 15_000 });
      const locs = [...res.body.matchAll(/<loc>\s*(https?:\/\/[^<\s]+)\s*<\/loc>/gi)].map(
        (m) => m[1]!,
      );
      urls.push(...locs);
      continue;
    }

    urls.push(input);
  }
  return [...new Set(urls)].slice(0, limit);
}

export async function auditUrls(
  urls: string[],
  options: {
    engine?: EnginePreference;
    timeoutMs?: number;
    waitMs?: number;
    recallThreshold?: number;
  } = {},
): Promise<AuditReport> {
  const detected = resolveBrowser(options.engine ?? "auto", "read");
  if (!detected) {
    throw new Error(
      "audit needs a local browser to compare plain HTTP against JS rendering. Install Chrome/Chromium/Lightpanda or set AGENT_READ_CHROME_PATH.",
    );
  }
  const threshold = options.recallThreshold ?? 0.85;
  const session = new LocalBrowserSession(detected);
  const rows: AuditRow[] = [];

  try {
    await session.start();
    for (const url of urls) {
      const httpRes = await fetchHttp(url, { timeoutMs: options.timeoutMs ?? 15_000 });
      const httpExt = isHtml(httpRes.contentType)
        ? extractMarkdownFromHtml(httpRes.body, { baseUrl: httpRes.finalUrl })
        : extractPlainDocument(httpRes.body, httpRes.contentType);
      const heuristic = detectJsNeeded({
        status: httpRes.status,
        contentType: httpRes.contentType,
        rawHtml: httpRes.body,
        extractedMarkdown: httpExt.markdown,
        extractedWords: httpExt.stats.wordCount,
      });

      try {
        const rendered = await session.renderPage(url, {
          timeoutMs: options.timeoutMs ?? 20_000,
          waitMs: options.waitMs ?? 1_500,
        });
        const browserExt = extractMarkdownFromHtml(rendered.html, {
          baseUrl: rendered.finalUrl,
        });
        const recall = computeRecall(browserExt.markdown, httpExt.markdown);
        const needsBrowser =
          httpRes.status === null ||
          httpRes.status >= 400 ||
          (browserExt.stats.wordCount >= 8 && recall < threshold);
        const reason = needsBrowser
          ? heuristic.reason ?? `low_http_recall:${Math.round(recall * 100)}%`
          : `http_ok:${Math.round(recall * 100)}%_recall`;

        rows.push({
          url,
          httpStatus: httpRes.status,
          httpMs: httpRes.elapsedMs,
          httpWords: httpExt.stats.wordCount,
          browserMs: rendered.elapsedMs,
          browserWords: browserExt.stats.wordCount,
          recall,
          needsBrowser,
          reason,
          rawTokens: browserExt.stats.rawTokens,
          mdTokens: browserExt.stats.mdTokens,
        });
      } catch (err) {
        rows.push({
          url,
          httpStatus: httpRes.status,
          httpMs: httpRes.elapsedMs,
          httpWords: httpExt.stats.wordCount,
          browserMs: null,
          browserWords: null,
          recall: null,
          needsBrowser: heuristic.needsBrowser,
          reason: heuristic.reason ?? "browser_error",
          rawTokens: httpExt.stats.rawTokens,
          mdTokens: httpExt.stats.mdTokens,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  } finally {
    await session.close();
  }

  const okRows = rows.filter((r) => !r.error);
  return {
    engine: detected.engine,
    totalUrls: rows.length,
    httpSufficient: okRows.filter((r) => !r.needsBrowser).length,
    needsBrowser: okRows.filter((r) => r.needsBrowser).length,
    failed: rows.filter((r) => Boolean(r.error)).length,
    medianHttpMs: median(okRows.map((r) => r.httpMs)),
    medianBrowserMs: median(
      okRows.map((r) => r.browserMs).filter((v): v is number => v !== null),
    ),
    rows,
  };
}
