import fs from "node:fs";
import path from "node:path";
import type { AuditReport, InspectResult, ReadResult } from "./types.js";

export function formatReadMetaLine(res: ReadResult): string {
  const saved =
    res.stats.savedPct > 0
      ? ` (from ~${res.stats.rawTokens.toLocaleString()} raw, -${res.stats.savedPct}%)`
      : "";
  const esc = res.escalated && res.escalationReason ? ` | escalated: ${res.escalationReason}` : "";
  return `[agent-read] tier=${res.tier} status=${res.status ?? "err"} ${res.elapsedMs}ms | ~${res.stats.mdTokens.toLocaleString()} tokens${saved}${esc}`;
}

export function formatReadWithHeader(res: ReadResult): string {
  const lines = [
    `---`,
    `url: ${res.finalUrl}`,
    `title: ${res.title || "(none)"}`,
    `tier: ${res.tier}`,
    `status: ${res.status ?? "error"}`,
    `elapsed_ms: ${res.elapsedMs}`,
    `tokens: ${res.stats.mdTokens}`,
    `raw_tokens: ${res.stats.rawTokens}`,
    `saved_pct: ${res.stats.savedPct}`,
  ];
  if (res.escalationReason) lines.push(`reason: ${res.escalationReason}`);
  lines.push(`---`, "", res.markdown);
  return lines.join("\n");
}

export function formatInspectReport(res: InspectResult): string {
  const saved =
    res.stats.savedPct > 0
      ? ` (from ~${res.stats.rawTokens.toLocaleString()} raw HTML, -${res.stats.savedPct}%)`
      : "";

  const parts: string[] = [
    `# Inspect: ${res.finalUrl}`,
    `- Status: ${res.status ?? "unknown"} | Engine: ${res.tier} (CDP) | Load: ${res.elapsedMs} ms | Tokens: ~${res.stats.mdTokens.toLocaleString()}${saved}`,
    `- Title: ${res.title || "(empty)"}`,
    `- Console errors: ${res.consoleErrors.length} | Failed requests: ${res.failedRequests.length}`,
  ];

  if (res.consoleErrors.length > 0) {
    parts.push("", "## Console Errors");
    for (const e of res.consoleErrors) {
      const loc = e.url ? ` (${e.url}${e.line ? `:${e.line}` : ""})` : "";
      parts.push(`- [${e.level}] ${e.text}${loc}`);
    }
  }

  if (res.failedRequests.length > 0) {
    parts.push("", "## Failed Requests");
    for (const r of res.failedRequests) {
      const detail = r.status ? `HTTP ${r.status}` : r.errorText ?? "failed";
      const rtype = r.resourceType ? ` [${r.resourceType}]` : "";
      parts.push(`- ${detail} ${r.method} ${r.url}${rtype}`);
    }
  }

  parts.push("", "## Rendered Content", "", res.markdown || "(empty rendered body)");
  return parts.join("\n");
}

export function formatAuditReport(report: AuditReport): string {
  const pct =
    report.totalUrls > 0
      ? Math.round((report.httpSufficient / report.totalUrls) * 100)
      : 0;
  const speedNote =
    report.medianHttpMs !== null && report.medianBrowserMs !== null && report.medianHttpMs > 0
      ? ` | Median: HTTP ${report.medianHttpMs} ms vs ${report.engine} ${report.medianBrowserMs} ms (${(report.medianBrowserMs / report.medianHttpMs).toFixed(1)}x faster)`
      : "";

  const lines: string[] = [
    `# HTTP vs Browser Audit (${report.engine})`,
    `- **${report.httpSufficient} / ${report.totalUrls} pages (${pct}%) did not need a browser.**`,
    `- Needs JS/browser: ${report.needsBrowser} | Failed: ${report.failed}${speedNote}`,
    "",
    "| Verdict | HTTP | Browser | Recall | Tokens | URL | Reason |",
    "| --- | ---: | ---: | ---: | ---: | --- | --- |",
  ];

  for (const row of report.rows) {
    const verdict = row.error ? "ERROR" : row.needsBrowser ? "BROWSER" : "HTTP";
    const bMs = row.browserMs !== null ? `${row.browserMs} ms` : "-";
    const recall = row.recall !== null ? `${Math.round(row.recall * 100)}%` : "-";
    const reason = row.error ? row.error.slice(0, 60) : row.reason;
    lines.push(
      `| ${verdict} | ${row.httpMs} ms | ${bMs} | ${recall} | ~${row.mdTokens} | ${row.url} | ${reason} |`,
    );
  }
  return lines.join("\n");
}

export function urlToSlug(url: string, index: number): string {
  try {
    const u = new URL(url);
    const raw = `${u.hostname}${u.pathname}`.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "");
    const clipped = raw.slice(0, 64) || `page-${index + 1}`;
    return `${String(index + 1).padStart(2, "0")}-${clipped}.md`;
  } catch {
    return `${String(index + 1).padStart(2, "0")}-page.md`;
  }
}

export function writeBatchToDir(results: ReadResult[], outDir: string): string {
  fs.mkdirSync(outDir, { recursive: true });
  const lines = [
    `Saved ${results.length} page(s) to ${outDir}:`,
    "",
    "| Tier | Status | Time | Tokens | Saved | File | URL |",
    "| --- | ---: | ---: | ---: | ---: | --- | --- |",
  ];

  results.forEach((res, idx) => {
    const fileName = urlToSlug(res.finalUrl || res.url, idx);
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, formatReadWithHeader(res), "utf8");
    lines.push(
      `| ${res.tier} | ${res.status ?? "err"} | ${res.elapsedMs} ms | ~${res.stats.mdTokens} | ${res.stats.savedPct > 0 ? `-${res.stats.savedPct}%` : "0%"} | ${filePath} | ${res.url} |`,
    );
  });
  return lines.join("\n");
}
