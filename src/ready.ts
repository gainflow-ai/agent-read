import type { CdpClient } from "./cdp-client.js";
// A hint describes timing, never a previous answer. Pass data into the page as JSON.
export interface ReadyHint {
  minChars: number;
  resource: string | null;
}

export interface TextSnapshot {
  text: string;
  title: string;
  href: string;
  hint: ReadyHint;
  state: "observed" | "matched" | "changed" | "uncertain";
}

// Runs in Chrome. Keep all helpers local so no imported code enters the page.
async function observe(
  hint: ReadyHint | null,
  budget: number,
): Promise<TextSnapshot> {
  const started = performance.now();
  let changed = started;
  let previous = "";
  let resource: string | null = null;
  let matchedAt: number | null = null;
  const path = (r: PerformanceResourceTiming) =>
    new URL(r.name).pathname.replace(/\d+/g, ":n");
  for (;;) {
    const now = performance.now();
    const text = (document.body?.innerText || "").trim();
    const entries = (
      performance.getEntriesByType("resource") as PerformanceResourceTiming[]
    ).filter(
      (r) =>
        r.initiatorType === "fetch" || r.initiatorType === "xmlhttprequest",
    );
    if (text !== previous) {
      previous = text;
      changed = now;
      const recent = entries
        .filter((r) => now - r.responseEnd < 180)
        .sort((a, b) => b.responseEnd - a.responseEnd)[0];
      resource = recent ? path(recent).slice(0, 512) : null;
    }
    const enough =
      text.length > 0 &&
      !/^(loading|please wait|initializing)[.\s…]*$/i.test(text);
    const matches =
      hint &&
      enough &&
      text.length >= hint.minChars &&
      (hint.resource
        ? entries.some((r) => path(r) === hint.resource)
        : now - started >= 550);
    if (!matches) matchedAt = null;
    else if (matchedAt === null) matchedAt = now;
    const matched =
      matchedAt !== null && now - matchedAt >= 55 && now - changed >= 55;
    const stable =
      enough &&
      now - started >= (text.length < 90 ? 1100 : 600) &&
      now - changed >= 240;
    const expired = now - started >= budget;
    if (matched || (!hint && stable) || expired) {
      return {
        text,
        href: location.href,
        title: document.title,
        state: matched
          ? "matched"
          : !stable
            ? "uncertain"
            : hint
              ? "changed"
              : "observed",
        hint:
          matched && hint
            ? hint
            : {
                minChars: Math.max(1, Math.floor(text.length * 0.7)),
                resource,
              },
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 35));
  }
}

function observeExpression(hint: ReadyHint | null, budget: number): string {
  return `(${observe.toString()})(${JSON.stringify(hint)},${budget})`;
}

// A client-side redirect may replace the document while we wait for a stable value.
async function captureText(
  client: CdpClient,
  sessionId: string,
  hint: ReadyHint | null,
  budget: number,
): Promise<TextSnapshot> {
  const end = performance.now() + budget;
  for (let attempt = 0; ; attempt++) {
    const remaining = Math.max(0, end - performance.now());
    try {
      const response = await client.send(
        "Runtime.evaluate",
        {
          expression: observeExpression(hint, remaining),
          returnByValue: true,
          awaitPromise: true,
        },
        sessionId,
        Math.ceil(remaining) + 1500,
      );
      const snapshot = (response.result as { value?: TextSnapshot } | undefined)
        ?.value;
      if (!snapshot || typeof snapshot.text !== "string" || !snapshot.hint)
        throw new Error("Cannot read the rendered page");
      return snapshot;
    } catch (error) {
      if (
        attempt ||
        remaining < 150 ||
        !(error instanceof Error) ||
        !/target navigated|execution context was destroyed/i.test(error.message)
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
}

// A visible old price can already look stable while a fetch is still running.
// Give requests already in flight a chance to finish, without waiting forever on polls.
export async function settledText(
  client: CdpClient,
  session: string,
  hint: ReadyHint | null,
  budget: number,
  pending: () => boolean,
): Promise<TextSnapshot> {
  const end = performance.now() + budget;
  const first = await captureText(client, session, hint, budget);
  if (!pending()) return first;
  while (pending() && performance.now() < end - 160) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  const last = await captureText(
    client,
    session,
    hint,
    Math.max(0, end - performance.now()),
  );
  if (pending()) last.state = "uncertain";
  return last;
}
