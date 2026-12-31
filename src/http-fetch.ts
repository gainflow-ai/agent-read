const DEFAULT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

export interface HttpFetchResponse {
  url: string;
  finalUrl: string;
  status: number | null;
  contentType: string;
  body: string;
  elapsedMs: number;
  error?: string;
}

export async function fetchHttp(
  url: string,
  options: { timeoutMs?: number; userAgent?: string; preferHtml?: boolean } = {},
): Promise<HttpFetchResponse> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const userAgent = options.userAgent ?? DEFAULT_UA;
  const t0 = performance.now();

  try {
    const response = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        "User-Agent": userAgent,
        Accept: options.preferHtml
          ? "text/html, application/xhtml+xml;q=0.9, */*;q=0.5"
          : "text/markdown, text/html;q=0.95, application/xhtml+xml;q=0.9, application/json;q=0.8, text/plain;q=0.8, */*;q=0.5",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    const body = await response.text();
    const contentType = response.headers.get("content-type") ?? "text/html";
    return {
      url,
      finalUrl: response.url || url,
      status: response.status,
      contentType,
      body,
      elapsedMs: Math.round(performance.now() - t0),
    };
  } catch (err) {
    return {
      url,
      finalUrl: url,
      status: null,
      contentType: "",
      body: "",
      elapsedMs: Math.round(performance.now() - t0),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
