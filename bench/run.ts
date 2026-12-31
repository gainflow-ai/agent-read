// Reads the same 30 public pages with curl, the Playwright MCP snapshot and agent-read,
// and counts what each one would put in an agent's context. Tokens are characters / 4.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
// Build the CLI first: `npm install` in the repository root.
import { readMany, type ReadResult } from "../dist/index.js";

interface Page {
  id: string;
  category: string;
  url: string;
  must_contain: string[];
}

interface Row {
  id: string;
  category: string;
  url: string;
  curlTokens: number;
  playwrightMcpTokens: number;
  agentReadTokens: number;
  agentReadTier: string;
  agentReadMs: number[];
  agentReadPassed: number;
}

const ROUNDS = 3;
const here = (file: string) => new URL(file, import.meta.url);
const pages = JSON.parse(fs.readFileSync(here("corpus.json"), "utf8")) as Page[];
const tokens = (text: string) => Math.ceil(text.length / 4);
const isDelayed = (page: Page) => page.url.includes("js-delayed");

const hasExpectedText = (page: Page, markdown: string) =>
  page.must_contain.every((text) => markdown.toLowerCase().includes(text.toLowerCase()));

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const client = new Client({ name: "agent-read-bench", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: "node",
    args: ["node_modules/@playwright/mcp/cli.js", "--headless", "--isolated", "--output-dir", "./out"],
    cwd: here(".").pathname,
    stderr: "ignore",
  }),
);

async function callMcp(name: string, args: Record<string, unknown>): Promise<string> {
  const result = (await client.callTool({ name, arguments: args })) as { content: Array<{ text?: string }> };
  return result.content.map((part) => part.text ?? "").join("\n");
}

// Whole rounds, so no page is read twice in a row over a warm connection.
const reads = new Map<string, ReadResult[]>(pages.map((page) => [page.id, []]));
for (let round = 0; round < ROUNDS; round++) {
  for (const page of pages) {
    const [read] = await readMany([page.url], isDelayed(page) ? { waitFor: ".quote", waitMs: 12_000 } : {});
    reads.get(page.id)!.push(read!);
  }
}

const rows: Row[] = [];
for (const page of pages) {
  const html = execFileSync("curl", ["-sL", "--compressed", "-m", "30", page.url], { maxBuffer: 5e7 }).toString();

  await callMcp("browser_navigate", { url: page.url });
  await callMcp("browser_wait_for", { time: isDelayed(page) ? 11 : 2 });
  const snapshot = await callMcp("browser_snapshot", {});

  const pageReads = reads.get(page.id)!;
  const row: Row = {
    id: page.id,
    category: page.category,
    url: page.url,
    curlTokens: tokens(html),
    playwrightMcpTokens: tokens(snapshot),
    agentReadTokens: median(pageReads.map((read) => read.stats.mdTokens)),
    agentReadTier: pageReads[0]!.tier,
    agentReadMs: pageReads.map((read) => read.elapsedMs),
    agentReadPassed: pageReads.filter((read) => hasExpectedText(page, read.markdown)).length,
  };
  rows.push(row);
  console.log(row.id.padEnd(24), row.curlTokens, row.playwrightMcpTokens, row.agentReadTokens);
}
await client.close();

const http = rows.filter((row) => row.agentReadTier === "http");
const browser = rows.filter((row) => row.agentReadTier !== "http");
const summary = {
  date: new Date().toISOString().slice(0, 10),
  pages: rows.length,
  rounds: ROUNDS,
  passedReads: rows.reduce((sum, row) => sum + row.agentReadPassed, 0),
  totalReads: rows.length * ROUNDS,
  httpPages: http.length,
  browserPages: browser.length,
  medianTokens: {
    curl: median(rows.map((row) => row.curlTokens)),
    playwrightMcpSnapshot: median(rows.map((row) => row.playwrightMcpTokens)),
    agentRead: median(rows.map((row) => row.agentReadTokens)),
  },
  agentReadSmallerThanSnapshotOn: rows.filter((row) => row.agentReadTokens < row.playwrightMcpTokens).length,
  medianMs: {
    httpPages: median(http.flatMap((row) => row.agentReadMs)),
    browserPages: median(browser.flatMap((row) => row.agentReadMs)),
    allPages: median(rows.flatMap((row) => row.agentReadMs)),
  },
};
console.log(summary);
fs.writeFileSync(here(`results-${summary.date}.json`), `${JSON.stringify({ summary, rows }, null, 2)}\n`);
