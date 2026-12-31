#!/usr/bin/env node
import { detectAvailableBrowsers } from "./browser-discovery.js";
import type { EnginePreference, ReadOptions } from "./types.js";

const VERSION = "0.1.0";

const HELP = `agent-read v${VERSION}: read web pages as Markdown and check localhost from a coding agent

Usage:
  agent-read <url> [url2 ...] [options]         Read page(s) as clean Markdown (HTTP-first, auto-CDP fallback)
  agent-read read <url> [url2 ...] [options]    Explicit alias for reading page(s)
  agent-read inspect <url> [options]            Render via local CDP and report Markdown + console & network errors
  agent-read audit <url|sitemap.xml|file> ...   Compare plain HTTP with a browser to see which URLs need JS
  agent-read pool [-j N] [-d] [-b]            Stream JSON lines through one bounded reader. -d joins concurrent duplicates, -b forces Chrome.
  agent-read share [-j N] [-d] [-b]           Serve trusted local readers on a private Unix socket
  agent-read via <socket> <url>               Fetch text from a running share process
  agent-read engines                            List local Chrome/Brave/Edge/Lightpanda/Moli binaries found

Options:
  --engine <auto|chrome|lightpanda|moli>        Browser engine for JS fallback/inspect (default: auto)
  --http-only                                   Never launch a browser; return HTTP extraction only
  --browser                                     Skip HTTP check and render directly in local browser
  --cloud                                       Use Gainflow cloud API (requires GAINFLOW_API_KEY)
  --full                                        Keep nav/header/footer instead of narrowing to main content
  --wait <ms>                                   Max wait after load for API calls to finish (default: 5000)
  --wait-for <selector>                         Wait until a CSS selector appears in the DOM (with --wait)
  --timeout <ms>                                Per-page timeout in ms (default: 15000 HTTP / 20000 browser)
  --max-chars <n>                               Truncate Markdown output after N characters
  --limit <n>                                   Max URLs to test in audit mode (default: 30)
  --out <dir>                                   Save page(s) as .md files in <dir> and print a compact summary
  --meta                                        Include YAML metadata header on stdout
  --json                                        Output structured JSON
  -h, --help                                    Show this help
  -v, --version                                 Show version
`;

interface ParsedArgs {
  command: "read" | "inspect" | "audit" | "engines" | "help" | "version";
  positionals: string[];
  engine: EnginePreference;
  httpOnly: boolean;
  browser: boolean;
  cloud: boolean;
  full: boolean;
  waitMs?: number;
  waitFor?: string;
  timeoutMs?: number;
  maxChars?: number;
  limit: number;
  outDir?: string;
  meta: boolean;
  json: boolean;
}

function parseNumber(val: string | undefined, flag: string): number {
  const n = Number(val);
  if (!val || !Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid numeric value for ${flag}: ${val ?? "(missing)"}`);
  }
  return Math.round(n);
}

function parseArgs(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    command: "read",
    positionals: [],
    engine: "auto",
    httpOnly: false,
    browser: false,
    cloud: false,
    full: false,
    limit: 30,
    meta: false,
    json: false,
  };

  if (argv.length === 0) {
    parsed.command = "help";
    return parsed;
  }

  let i = 0;
  const first = argv[0];
  if (first === "read" || first === "inspect" || first === "audit" || first === "engines") {
    parsed.command = first;
    i = 1;
  }

  for (; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      parsed.command = "help";
      return parsed;
    }
    if (arg === "-v" || arg === "--version") {
      parsed.command = "version";
      return parsed;
    }
    if (arg === "--http-only") parsed.httpOnly = true;
    else if (arg === "--browser") parsed.browser = true;
    else if (arg === "--cloud") parsed.cloud = true;
    else if (arg === "--full") parsed.full = true;
    else if (arg === "--meta") parsed.meta = true;
    else if (arg === "--json") parsed.json = true;
    else if (arg === "--engine") {
      const val = argv[++i] as EnginePreference | undefined;
      if (!val || !["auto", "chrome", "lightpanda", "moli"].includes(val)) {
        throw new Error(`Invalid --engine value: ${val ?? "(missing)"}`);
      }
      parsed.engine = val;
    } else if (arg === "--wait") parsed.waitMs = parseNumber(argv[++i], "--wait");
    else if (arg === "--wait-for") {
      const sel = argv[++i];
      if (!sel) throw new Error("Missing CSS selector for --wait-for");
      parsed.waitFor = sel;
    } else if (arg === "--timeout") parsed.timeoutMs = parseNumber(argv[++i], "--timeout");
    else if (arg === "--max-chars") parsed.maxChars = parseNumber(argv[++i], "--max-chars");
    else if (arg === "--limit") parsed.limit = parseNumber(argv[++i], "--limit");
    else if (arg === "--out") {
      const dir = argv[++i];
      if (!dir) throw new Error("Missing directory for --out");
      parsed.outDir = dir;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      parsed.positionals.push(arg);
    }
  }
  return parsed;
}

function normalizeUrl(raw: string): string {
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?/i.test(raw)) return `http://${raw}`;
  return `https://${raw}`;
}

async function main(): Promise<void> {
  if (process.argv[2] === "via") {
    const { readShared } = await import("./shared-reader.js");
    if (process.argv.length !== 5)
      throw new Error("Use agent-read via <socket> <url>");
    const result = await readShared(
      process.argv[3]!,
      normalizeUrl(process.argv[4]!),
    );
    if (
      !result.status ||
      result.status >= 400 ||
      result.state === "uncertain"
    ) {
      process.stderr.write(
        `Read incomplete (HTTP ${result.status}, ${result.state})\n`,
      );
      process.exitCode = 1;
    }
    process.stdout.write(result.text + "\n");
    return;
  }
  if (process.argv[2] === "pool" || process.argv[2] === "share") {
    const { servePool } = await import("./pool-stdio.js");
    const options: import("./reader-pool.js").PoolOptions = {};
    const args = process.argv.slice(3);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "-j") options.concurrency = Number(args[++i]);
      else if (arg === "-d") options.coalesce = true;
      else if (arg === "-b") options.browser = true;
      else if (arg === "-h") {
        process.stdout.write(HELP);
        return;
      } else throw new Error("Use agent-read pool [-j N] [-d] [-b]");
    }
    if (process.argv[2] === "share") {
      const { shareReader } = await import("./shared-reader.js");
      const server = await shareReader(options);
      const stop = () => {
        void server.close().catch((err: unknown) => {
          console.error(err);
          process.exitCode = 1;
        });
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      process.stdout.write(server.path + "\n");
      return;
    }
    await servePool(options);
    return;
  }
  const args = parseArgs(process.argv.slice(2));

  if (args.command === "help") {
    process.stdout.write(HELP);
    return;
  }
  if (args.command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (args.command === "engines") {
    const found = detectAvailableBrowsers();
    if (args.json) {
      process.stdout.write(`${JSON.stringify(found, null, 2)}\n`);
      return;
    }
    if (found.length === 0) {
      process.stdout.write(
        "No local browsers found. Install Chrome/Chromium/Brave/Edge/Lightpanda or pass --cloud with GAINFLOW_API_KEY.\n",
      );
      return;
    }
    for (const b of found) {
      process.stdout.write(`${b.engine.padEnd(11)} ${b.label.padEnd(16)} ${b.binaryPath}\n`);
    }
    return;
  }

  if (args.positionals.length === 0) {
    process.stderr.write(`Missing URL or input file.\n\n${HELP}`);
    process.exitCode = 1;
    return;
  }

  const { auditUrls, loadAuditUrls } = await import("./audit.js");
  const { inspectUrl, readMany, readUrl } = await import("./pipeline.js");
  const {
    formatAuditReport,
    formatInspectReport,
    formatReadMetaLine,
    formatReadWithHeader,
    writeBatchToDir,
  } = await import("./format.js");
  const opts: ReadOptions = {
    engine: args.engine,
    httpOnly: args.httpOnly,
    browser: args.browser,
    cloud: args.cloud,
    full: args.full,
    waitMs: args.waitMs,
    waitFor: args.waitFor,
    timeoutMs: args.timeoutMs,
    maxChars: args.maxChars,
  };

  if (args.command === "inspect") {
    const url = normalizeUrl(args.positionals[0]!);
    const res = await inspectUrl(url, opts);
    if (args.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatInspectReport(res)}\n`);
    }
    return;
  }

  if (args.command === "audit") {
    const urls = (await loadAuditUrls(args.positionals, args.limit)).map(normalizeUrl);
    if (urls.length === 0) {
      throw new Error("No URLs found in the provided input.");
    }
    const report = await auditUrls(urls, {
      engine: args.engine,
      timeoutMs: args.timeoutMs,
      waitMs: args.waitMs,
    });
    if (args.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatAuditReport(report)}\n`);
    }
    return;
  }

  // `read` command (default)
  const urls = args.positionals.map(normalizeUrl);
  if (args.outDir) {
    const results = await readMany(urls, opts);
    const summary = writeBatchToDir(results, args.outDir);
    process.stdout.write(args.json ? `${JSON.stringify(results, null, 2)}\n` : `${summary}\n`);
    return;
  }

  if (urls.length === 1) {
    const res = await readUrl(urls[0]!, opts);
    if (args.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    } else if (args.meta) {
      process.stdout.write(`${formatReadWithHeader(res)}\n`);
    } else {
      process.stderr.write(`${formatReadMetaLine(res)}\n`);
      process.stdout.write(`${res.markdown}\n`);
    }
    return;
  }

  const results = await readMany(urls, opts);
  if (args.json) {
    process.stdout.write(`${JSON.stringify(results, null, 2)}\n`);
    return;
  }
  const combined = results.map((r) => formatReadWithHeader(r)).join("\n\n");
  process.stdout.write(`${combined}\n`);
}

main().catch((err) => {
  process.stderr.write(`agent-read error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
