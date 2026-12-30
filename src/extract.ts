import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import * as gfmPlugin from "turndown-plugin-gfm";
import type { TokenStats } from "./types.js";

const ALWAYS_STRIP_SELECTORS = [
  "script",
  "style",
  "noscript",
  "svg",
  "iframe",
  "canvas",
  "template",
  "object",
  "embed",
];

const BOILERPLATE_SELECTORS = [
  "nav",
  "footer",
  "aside",
  "[role='navigation']",
  "[role='contentinfo']",
  "[role='complementary']",
  "[aria-label*='cookie' i]",
  "[id*='cookie' i]",
  "[class*='cookie-banner' i]",
  "[class*='cookie-consent' i]",
  "[hidden]",
];

const WORD_RE = /[a-z0-9]{2,}/g;

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function tokenizeWords(text: string): Set<string> {
  const matches = text.toLowerCase().match(WORD_RE);
  return new Set(matches ?? []);
}

export function computeRecall(referenceText: string, candidateText: string): number {
  const refTokens = tokenizeWords(referenceText);
  if (refTokens.size === 0) return 1;
  const candTokens = tokenizeWords(candidateText);
  let overlap = 0;
  for (const token of refTokens) {
    if (candTokens.has(token)) overlap += 1;
  }
  return Math.round((overlap / refTokens.size) * 1000) / 1000;
}

function createTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
  });
  const pluginRecord = gfmPlugin as unknown as {
    gfm?: TurndownService.Plugin;
    default?: { gfm?: TurndownService.Plugin };
  };
  const gfm = pluginRecord.gfm ?? pluginRecord.default?.gfm;
  if (gfm) {
    td.use(gfm);
  }
  td.addRule("removeEmptyLinks", {
    filter: (node) =>
      node.nodeName === "A" && (node.textContent ?? "").trim().length === 0,
    replacement: () => "",
  });
  td.addRule("inputPlaceholder", {
    filter: (node) =>
      node.nodeName === "INPUT" &&
      (node as Element).getAttribute("type") !== "hidden" &&
      Boolean((node as Element).getAttribute("placeholder")?.trim()),
    replacement: (_content, node) => {
      const placeholder = (node as Element).getAttribute("placeholder")?.trim();
      return placeholder ? `\n[input: ${placeholder}]\n` : "";
    },
  });
  return td;
}

function cleanMarkdown(md: string): string {
  return md
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function resolveRelativeLinks(root: ParentNode, baseUrl?: string): void {
  if (!baseUrl) return;
  const anchors = root.querySelectorAll("a[href]");
  for (const a of anchors) {
    const href = a.getAttribute("href");
    if (!href || href.startsWith("#") || href.startsWith("javascript:") || href.startsWith("mailto:")) {
      continue;
    }
    try {
      a.setAttribute("href", new URL(href, baseUrl).toString());
    } catch {
      // Keep original href when malformed.
    }
  }
}

function removeMatching(root: ParentNode, selectors: string[]): void {
  for (const sel of selectors) {
    try {
      for (const node of root.querySelectorAll(sel)) {
        node.remove();
      }
    } catch {
      // Ignore selector syntax issues on uncommon DOM trees.
    }
  }
}

function chooseContentRoot(document: Document, full: boolean): Element {
  const body = document.body ?? document.documentElement;
  if (full || !body) return body;

  const bodyWords = tokenizeWords(body.textContent ?? "").size;
  const candidates = [
    document.querySelector("main"),
    document.querySelector("[role='main']"),
    document.querySelector("article"),
  ].filter((el): el is Element => el !== null);

  let best: Element | null = null;
  let bestWords = 0;
  for (const candidate of candidates) {
    const words = tokenizeWords(candidate.textContent ?? "").size;
    if (words > bestWords) {
      bestWords = words;
      best = candidate;
    }
  }

  // Only narrow to <main>/<article> when it holds a real share of the page;
  // this keeps pricing sections, catalogs, and SPAs intact.
  if (best && (bestWords >= 120 || (bodyWords > 0 && bestWords / bodyWords >= 0.45))) {
    return best;
  }
  return body;
}

export interface ExtractedPage {
  title: string;
  markdown: string;
  plainText: string;
  stats: TokenStats;
}

export function extractMarkdownFromHtml(
  rawHtml: string,
  options: { baseUrl?: string; full?: boolean } = {},
): ExtractedPage {
  const full = options.full ?? false;
  const { document } = parseHTML(rawHtml);
  const title = (document.querySelector("title")?.textContent ?? "").trim();

  removeMatching(document, ALWAYS_STRIP_SELECTORS);

  const root = chooseContentRoot(document, full);
  if (root && !full) {
    removeMatching(root, BOILERPLATE_SELECTORS);
    for (const banner of root.querySelectorAll("[role='banner']")) {
      if (!banner.querySelector("h1")) {
        banner.remove();
      }
    }
  }

  if (root) {
    resolveRelativeLinks(root, options.baseUrl);
  }

  const td = createTurndown();
  const targetHtml = root ? root.innerHTML : rawHtml;
  const rawMd = td.turndown(targetHtml);
  const markdown = cleanMarkdown(rawMd);
  const plainText = (root?.textContent ?? "").replace(/\s+/g, " ").trim();

  const rawChars = rawHtml.length;
  const rawTokens = estimateTokens(rawHtml);
  const mdChars = markdown.length;
  const mdTokens = estimateTokens(markdown);
  const savedPct =
    rawTokens > 0 ? Math.max(0, Math.round(((rawTokens - mdTokens) / rawTokens) * 100)) : 0;

  return {
    title,
    markdown,
    plainText,
    stats: {
      rawChars,
      rawTokens,
      mdChars,
      mdTokens,
      savedPct,
      wordCount: tokenizeWords(markdown).size,
    },
  };
}

export function extractPlainDocument(
  rawText: string,
  contentType: string,
): ExtractedPage {
  let markdown = rawText.trim();
  if (contentType.includes("json")) {
    try {
      const pretty = JSON.stringify(JSON.parse(rawText), null, 2);
      markdown = `\`\`\`json\n${pretty}\n\`\`\``;
    } catch {
      markdown = `\`\`\`json\n${rawText.trim()}\n\`\`\``;
    }
  }
  const rawTokens = estimateTokens(rawText);
  const mdTokens = estimateTokens(markdown);
  return {
    title: "",
    markdown,
    plainText: rawText.trim(),
    stats: {
      rawChars: rawText.length,
      rawTokens,
      mdChars: markdown.length,
      mdTokens,
      savedPct: 0,
      wordCount: tokenizeWords(markdown).size,
    },
  };
}
