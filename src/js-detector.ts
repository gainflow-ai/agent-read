import { parseHTML } from "linkedom";
import { tokenizeWords } from "./extract.js";

export interface EscalationDecision {
  needsBrowser: boolean;
  reason: string | null;
}

const NOSCRIPT_JS_PATTERNS = [
  /enable javascript/i,
  /requires? javascript/i,
  /javascript (?:is )?(?:disabled|required|needed)/i,
  /turn on javascript/i,
  /without javascript enabled/i,
];

const LOADING_PLACEHOLDER_PATTERNS = [
  /^\s*(?:loading|please wait|initializing|redirecting)\b[\s.…!]*$/i,
  /just a moment/i,
];

const SPA_ROOT_SELECTORS = [
  "#root",
  "#app",
  "#__next",
  "#__nuxt",
  "#swagger-ui",
  "app-root",
  ".ember-application",
  "[data-reactroot]",
];

/**
 * Five transparent, public heuristics for deciding when plain HTTP HTML did not
 * render the page's actual content and needs a local browser pass.
 */
export function detectJsNeeded(input: {
  status: number | null;
  contentType: string;
  rawHtml: string;
  extractedMarkdown: string;
  extractedWords: number;
}): EscalationDecision {
  const { status, contentType, rawHtml, extractedMarkdown, extractedWords } = input;

  // Non-HTML payloads (JSON, Markdown, plain text, XML) never need a browser.
  const ct = contentType.toLowerCase();
  if (ct && !ct.includes("html") && !ct.includes("xhtml")) {
    return { needsBrowser: false, reason: null };
  }

  // Rule 1: HTTP status indicates empty/rejected response worth retrying in browser.
  if (status === null || status === 403 || status === 429 || status === 503 || rawHtml.trim().length === 0) {
    return { needsBrowser: true, reason: `http_status_${status ?? "error"}` };
  }

  const { document } = parseHTML(rawHtml);
  const scriptCount = document.querySelectorAll("script").length;

  // Rule 2: <noscript> or visible text explicitly asks for JavaScript on a thin page.
  const noscriptText = [...document.querySelectorAll("noscript")]
    .map((n) => n.textContent ?? "")
    .join(" ");
  if (
    extractedWords < 90 &&
    (NOSCRIPT_JS_PATTERNS.some((re) => re.test(noscriptText)) ||
      NOSCRIPT_JS_PATTERNS.some((re) => re.test(extractedMarkdown)))
  ) {
    return { needsBrowser: true, reason: "noscript_js_required" };
  }

  // Rule 3: Known SPA mount root exists with minimal rendered text and scripts present.
  if (scriptCount > 0 && extractedWords < 75) {
    for (const sel of SPA_ROOT_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) {
        const elWords = tokenizeWords(el.textContent ?? "").size;
        if (elWords < 25) {
          return { needsBrowser: true, reason: `spa_empty_shell:${sel}` };
        }
      }
    }
  }

  // Rule 4: Loading/interstitial placeholder text with almost no real content.
  if (
    extractedWords < 60 &&
    LOADING_PLACEHOLDER_PATTERNS.some((re) => re.test(extractedMarkdown.trim()))
  ) {
    return { needsBrowser: true, reason: "loading_placeholder" };
  }

  // Rule 5: Very low extracted word count on a script-bearing HTML document.
  // On our 30-page public benchmark corpus, CSR SPAs yielded 0-15 words over HTTP
  // whereas SSR/static pages yielded >= 122 words.
  const totalWords = extractedMarkdown.trim() ? extractedMarkdown.trim().split(/\s+/).length : 0;
  if (scriptCount > 0 && extractedWords < 40 && totalWords < 60) {
    return { needsBrowser: true, reason: `low_content_script_heavy:${extractedWords}w` };
  }

  return { needsBrowser: false, reason: null };
}
