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

const CODE_BLOCK_TAGS = new Set(["DIV", "P", "LI", "TR", "OL", "UL", "TABLE", "TBODY"]);
const CODE_LINE_CLASS_RE = /(?:^|\s)(?:line|token-line|ec-line|code-line)(?:\s|$)/;
const LINE_NUMBER_CLASS_RE = /(?:^|\s)(?:lineno|linenos|line-number|linenumber)(?:\s|$)/;
const CODE_LANGUAGE_RE = /(?:^|\s)(?:language|lang)-([\w+#-]+)/;

/**
 * Reads the text of a highlighted code block the way a browser lays it out.
 * Many highlighters wrap each line in its own element and leave out the newline.
 */
function readCodeText(pre: Element): string {
  let out = "";
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const className = el.getAttribute("class") ?? "";
    if (el.nodeName === "BUTTON" || LINE_NUMBER_CLASS_RE.test(className)) return;
    if (el.nodeName === "BR") {
      out += "\n";
      return;
    }
    const isLine = CODE_BLOCK_TAGS.has(el.nodeName) || CODE_LINE_CLASS_RE.test(className);
    if (isLine && out && !out.endsWith("\n")) out += "\n";
    const before = out.length;
    for (const child of el.childNodes) visit(child);
    // An empty line element is a blank line, unless the markup already has its newline.
    if (isLine && out.length === before && !(el.nextSibling?.textContent ?? "").startsWith("\n")) {
      out += "\n";
    }
  };
  for (const child of pre.childNodes) visit(child);
  return out.replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ").replace(/^\n+|\s+$/g, "");
}

/** Rewrites every <pre> to a plain <pre><code> so Turndown always emits a fenced block. */
function normalizeCodeBlocks(document: Document): void {
  // Type popups (Twoslash) sit inside <pre>, sometimes with a <pre> of their own.
  removeMatching(document, ["pre [aria-hidden='true']"]);
  for (const pre of document.querySelectorAll("pre")) {
    if (pre.querySelector("pre")) continue;
    const text = readCodeText(pre);
    if (!text) continue;
    const inner = pre.querySelector("code");
    const language =
      pre.getAttribute("data-language") ??
      inner?.getAttribute("data-language") ??
      CODE_LANGUAGE_RE.exec(
        [pre, inner, pre.parentElement].map((el) => el?.getAttribute("class") ?? "").join(" "),
      )?.[1];
    const code = document.createElement("code");
    if (language) code.setAttribute("class", `language-${language}`);
    code.textContent = text;
    pre.replaceChildren(code);
  }
}

/** Drops asides that are mostly links (tables of contents, menus) and keeps notes, warnings and code. */
function removeLinkAsides(root: ParentNode): void {
  const textLength = (el: Element): number => (el.textContent ?? "").replace(/\s+/g, " ").trim().length;
  for (const aside of root.querySelectorAll("aside")) {
    let linkLength = 0;
    for (const link of aside.querySelectorAll("a")) linkLength += textLength(link);
    if (linkLength * 2 >= textLength(aside)) aside.remove();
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
  normalizeCodeBlocks(document);

  const root = chooseContentRoot(document, full);
  if (root && !full) {
    removeMatching(root, BOILERPLATE_SELECTORS);
    removeLinkAsides(root);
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
    rawTokens > 0
      ? Math.min(mdTokens > 0 ? 99 : 100, Math.max(0, Math.round(((rawTokens - mdTokens) / rawTokens) * 100)))
      : 0;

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
