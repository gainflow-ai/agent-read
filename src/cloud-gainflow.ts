import { estimateTokens, tokenizeWords } from "./extract.js";
import type { ReadOptions, ReadResult } from "./types.js";

const DEFAULT_API_BASE = "https://api.gainflow.ai";

export async function scrapeViaGainflowCloud(
  url: string,
  options: ReadOptions = {},
): Promise<ReadResult> {
  const apiKey = process.env.GAINFLOW_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GAINFLOW_API_KEY is not set. Create a key at https://app.gainflow.ai/api-keys or run without --cloud to read locally.",
    );
  }

  const baseUrl = (process.env.GAINFLOW_API_BASE || DEFAULT_API_BASE).replace(/\/$/, "");
  const timeoutMs = options.timeoutMs ?? 30_000;
  const t0 = performance.now();

  const response = await fetch(`${baseUrl}/v1/scrape`, {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      url,
      formats: ["markdown"],
      only_main_content: !(options.full ?? false),
    }),
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => "");
    throw new Error(`Gainflow API HTTP ${response.status}: ${errBody.slice(0, 200)}`);
  }

  const payload = (await response.json()) as {
    data?: {
      markdown?: string;
      url?: string;
      title?: string;
      status_code?: number;
      metadata?: { title?: string; source_url?: string; status_code?: number };
    };
    markdown?: string;
  };

  const data = payload.data ?? {};
  const rawMd = data.markdown ?? payload.markdown ?? "";
  const { text: markdown, truncated } = applyMaxChars(rawMd, options.maxChars);
  const mdTokens = estimateTokens(markdown);

  return {
    url,
    finalUrl: data.metadata?.source_url || data.url || url,
    title: data.metadata?.title || data.title || "",
    status: data.metadata?.status_code ?? data.status_code ?? 200,
    contentType: "text/markdown",
    tier: "cloud",
    escalated: false,
    escalationReason: "explicit_cloud_flag",
    elapsedMs: Math.round(performance.now() - t0),
    stats: {
      rawChars: rawMd.length,
      rawTokens: estimateTokens(rawMd),
      mdChars: markdown.length,
      mdTokens,
      savedPct: 0,
      wordCount: tokenizeWords(markdown).size,
    },
    markdown,
    truncated,
  };
}

export function applyMaxChars(text: string, maxChars?: number): { text: string; truncated: boolean } {
  if (!maxChars || maxChars <= 0 || text.length <= maxChars) {
    return { text, truncated: false };
  }
  return {
    text: `${text.slice(0, maxChars).trimEnd()}\n\n...[truncated at ${maxChars} chars]`,
    truncated: true,
  };
}
