import { resolveBrowser } from "./browser-discovery.js";
import { LocalBrowserSession } from "./browser-session.js";
import { applyMaxChars, scrapeViaGainflowCloud } from "./cloud-gainflow.js";
import { extractMarkdownFromHtml, extractPlainDocument } from "./extract.js";
import { fetchHttp } from "./http-fetch.js";
import { detectJsNeeded } from "./js-detector.js";
import type { InspectResult, ReadOptions, ReadResult } from "./types.js";

function isHtmlContentType(ct: string): boolean {
  const low = ct.toLowerCase();
  return !low || low.includes("html") || low.includes("xhtml");
}

export async function readUrl(
  url: string,
  options: ReadOptions = {},
  sharedSession?: LocalBrowserSession,
): Promise<ReadResult> {
  if (options.cloud) {
    return scrapeViaGainflowCloud(url, options);
  }

  const full = options.full ?? false;
  let httpRes = null;
  let extracted = null;
  let escalationReason: string | null = null;

  if (!options.browser) {
    httpRes = await fetchHttp(url, {
      timeoutMs: options.timeoutMs,
      userAgent: options.userAgent,
    });
    const isHtml = isHtmlContentType(httpRes.contentType);
    extracted = isHtml
      ? extractMarkdownFromHtml(httpRes.body, { baseUrl: httpRes.finalUrl, full })
      : extractPlainDocument(httpRes.body, httpRes.contentType);

    if (options.httpOnly) {
      const { text, truncated } = applyMaxChars(extracted.markdown, options.maxChars);
      return {
        url,
        finalUrl: httpRes.finalUrl,
        title: extracted.title,
        status: httpRes.status,
        contentType: httpRes.contentType,
        tier: "http",
        escalated: false,
        escalationReason: null,
        elapsedMs: httpRes.elapsedMs,
        stats: extracted.stats,
        markdown: text,
        truncated,
        error: httpRes.error,
      };
    }

    const decision = detectJsNeeded({
      status: httpRes.status,
      contentType: httpRes.contentType,
      rawHtml: httpRes.body,
      extractedMarkdown: extracted.markdown,
      extractedWords: extracted.stats.wordCount,
    });

    if (!decision.needsBrowser) {
      const { text, truncated } = applyMaxChars(extracted.markdown, options.maxChars);
      return {
        url,
        finalUrl: httpRes.finalUrl,
        title: extracted.title,
        status: httpRes.status,
        contentType: httpRes.contentType,
        tier: "http",
        escalated: false,
        escalationReason: null,
        elapsedMs: httpRes.elapsedMs,
        stats: extracted.stats,
        markdown: text,
        truncated,
      };
    }
    escalationReason = decision.reason;
  } else {
    escalationReason = "forced_browser";
  }

  const ownSession = !sharedSession;
  let session = sharedSession;
  if (!session) {
    const detected = resolveBrowser(options.engine ?? "auto", "read");
    if (!detected) {
      if (extracted && httpRes) {
        const { text, truncated } = applyMaxChars(extracted.markdown, options.maxChars);
        return {
          url,
          finalUrl: httpRes.finalUrl,
          title: extracted.title,
          status: httpRes.status,
          contentType: httpRes.contentType,
          tier: "http",
          escalated: false,
          escalationReason: `${escalationReason ?? "js_needed"} (no local browser found; pass --cloud with GAINFLOW_API_KEY)`,
          elapsedMs: httpRes.elapsedMs,
          stats: extracted.stats,
          markdown: text,
          truncated,
        };
      }
      throw new Error(
        "No local Chromium/Chrome, Brave, Edge, Lightpanda, or Moli binary found. Set AGENT_READ_CHROME_PATH or pass --cloud with GAINFLOW_API_KEY.",
      );
    }
    session = new LocalBrowserSession(detected);
  }

  try {
    const rendered = await session.renderPage(url, {
      timeoutMs: options.timeoutMs ?? 20_000,
      waitMs: options.waitMs ?? 1_500,
      waitFor: options.waitFor,
    });
    const browserExtracted = extractMarkdownFromHtml(rendered.html, {
      baseUrl: rendered.finalUrl,
      full,
    });
    const { text, truncated } = applyMaxChars(browserExtracted.markdown, options.maxChars);
    return {
      url,
      finalUrl: rendered.finalUrl,
      title: rendered.title || browserExtracted.title,
      status: rendered.status,
      contentType: "text/html",
      tier: session.browser.engine,
      escalated: !options.browser,
      escalationReason,
      elapsedMs: (httpRes?.elapsedMs ?? 0) + rendered.elapsedMs,
      stats: browserExtracted.stats,
      markdown: text,
      truncated,
    };
  } finally {
    if (ownSession) await session.close();
  }
}

export async function readMany(
  urls: string[],
  options: ReadOptions = {},
): Promise<ReadResult[]> {
  let sharedSession: LocalBrowserSession | undefined;
  const results: ReadResult[] = [];
  const full = options.full ?? false;

  try {
    for (const url of urls) {
      if (options.cloud || options.httpOnly) {
        results.push(await readUrl(url, options));
        continue;
      }

      if (!options.browser) {
        const httpRes = await fetchHttp(url, {
          timeoutMs: options.timeoutMs,
          userAgent: options.userAgent,
        });
        const isHtml = isHtmlContentType(httpRes.contentType);
        const extracted = isHtml
          ? extractMarkdownFromHtml(httpRes.body, { baseUrl: httpRes.finalUrl, full })
          : extractPlainDocument(httpRes.body, httpRes.contentType);
        const decision = detectJsNeeded({
          status: httpRes.status,
          contentType: httpRes.contentType,
          rawHtml: httpRes.body,
          extractedMarkdown: extracted.markdown,
          extractedWords: extracted.stats.wordCount,
        });
        if (!decision.needsBrowser) {
          const { text, truncated } = applyMaxChars(extracted.markdown, options.maxChars);
          results.push({
            url,
            finalUrl: httpRes.finalUrl,
            title: extracted.title,
            status: httpRes.status,
            contentType: httpRes.contentType,
            tier: "http",
            escalated: false,
            escalationReason: null,
            elapsedMs: httpRes.elapsedMs,
            stats: extracted.stats,
            markdown: text,
            truncated,
          });
          continue;
        }

        if (!sharedSession) {
          const detected = resolveBrowser(options.engine ?? "auto", "read");
          if (detected) {
            sharedSession = new LocalBrowserSession(detected);
            await sharedSession.start();
          }
        }
        if (!sharedSession) {
          const { text, truncated } = applyMaxChars(extracted.markdown, options.maxChars);
          results.push({
            url,
            finalUrl: httpRes.finalUrl,
            title: extracted.title,
            status: httpRes.status,
            contentType: httpRes.contentType,
            tier: "http",
            escalated: false,
            escalationReason: `${decision.reason ?? "js_needed"} (no local browser found)`,
            elapsedMs: httpRes.elapsedMs,
            stats: extracted.stats,
            markdown: text,
            truncated,
          });
          continue;
        }

        const rendered = await sharedSession.renderPage(url, {
          timeoutMs: options.timeoutMs ?? 20_000,
          waitMs: options.waitMs ?? 1_500,
          waitFor: options.waitFor,
        });
        const browserExtracted = extractMarkdownFromHtml(rendered.html, {
          baseUrl: rendered.finalUrl,
          full,
        });
        const { text, truncated } = applyMaxChars(browserExtracted.markdown, options.maxChars);
        results.push({
          url,
          finalUrl: rendered.finalUrl,
          title: rendered.title || browserExtracted.title,
          status: rendered.status,
          contentType: "text/html",
          tier: sharedSession.browser.engine,
          escalated: true,
          escalationReason: decision.reason,
          elapsedMs: httpRes.elapsedMs + rendered.elapsedMs,
          stats: browserExtracted.stats,
          markdown: text,
          truncated,
        });
        continue;
      }

      if (!sharedSession) {
        const detected = resolveBrowser(options.engine ?? "auto", "read");
        if (!detected) {
          throw new Error(
            "No local Chromium/Chrome, Brave, Edge, Lightpanda, or Moli binary found.",
          );
        }
        sharedSession = new LocalBrowserSession(detected);
        await sharedSession.start();
      }
      results.push(await readUrl(url, options, sharedSession));
    }
  } finally {
    if (sharedSession) await sharedSession.close();
  }
  return results;
}

export async function inspectUrl(
  url: string,
  options: Omit<ReadOptions, "httpOnly" | "cloud" | "browser"> = {},
): Promise<InspectResult> {
  const detected = resolveBrowser(options.engine ?? "auto", "inspect");
  if (!detected) {
    throw new Error(
      "inspect requires a local browser (Chrome, Chromium, Brave, Edge, Moli, or Lightpanda). Set AGENT_READ_CHROME_PATH if installed in a custom location.",
    );
  }
  const session = new LocalBrowserSession(detected);
  try {
    const rendered = await session.renderPage(url, {
      timeoutMs: options.timeoutMs ?? 20_000,
      waitMs: options.waitMs ?? 1_500,
      waitFor: options.waitFor,
    });
    const extracted = extractMarkdownFromHtml(rendered.html, {
      baseUrl: rendered.finalUrl,
      full: options.full ?? false,
    });
    const { text, truncated } = applyMaxChars(extracted.markdown, options.maxChars);
    return {
      url,
      finalUrl: rendered.finalUrl,
      title: rendered.title || extracted.title,
      status: rendered.status,
      contentType: "text/html",
      tier: detected.engine,
      escalated: false,
      escalationReason: null,
      elapsedMs: rendered.elapsedMs,
      stats: extracted.stats,
      markdown: text,
      truncated,
      consoleErrors: rendered.consoleErrors,
      failedRequests: rendered.failedRequests,
    };
  } finally {
    await session.close();
  }
}
