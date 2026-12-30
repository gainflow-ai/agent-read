export type BrowserEngine = "chrome" | "lightpanda" | "moli";
export type EnginePreference = "auto" | BrowserEngine;
export type ExecutionTier = "http" | BrowserEngine | "cloud";

export interface ReadOptions {
  engine?: EnginePreference;
  httpOnly?: boolean;
  browser?: boolean;
  cloud?: boolean;
  full?: boolean;
  timeoutMs?: number;
  waitMs?: number;
  waitFor?: string;
  maxChars?: number;
  userAgent?: string;
}

export interface TokenStats {
  rawChars: number;
  rawTokens: number;
  mdChars: number;
  mdTokens: number;
  savedPct: number;
  wordCount: number;
}

export interface ConsoleEntry {
  level: "error" | "warning";
  text: string;
  url?: string;
  line?: number;
}

export interface FailedRequest {
  url: string;
  method: string;
  status?: number;
  errorText?: string;
  resourceType?: string;
}

export interface ReadResult {
  url: string;
  finalUrl: string;
  title: string;
  status: number | null;
  contentType: string;
  tier: ExecutionTier;
  escalated: boolean;
  escalationReason: string | null;
  elapsedMs: number;
  stats: TokenStats;
  markdown: string;
  truncated: boolean;
  error?: string;
}

export interface InspectResult extends ReadResult {
  consoleErrors: ConsoleEntry[];
  failedRequests: FailedRequest[];
}

export interface AuditRow {
  url: string;
  httpStatus: number | null;
  httpMs: number;
  httpWords: number;
  browserMs: number | null;
  browserWords: number | null;
  recall: number | null;
  needsBrowser: boolean;
  reason: string;
  rawTokens: number;
  mdTokens: number;
  error?: string;
}

export interface AuditReport {
  engine: BrowserEngine;
  totalUrls: number;
  httpSufficient: number;
  needsBrowser: number;
  failed: number;
  medianHttpMs: number | null;
  medianBrowserMs: number | null;
  rows: AuditRow[];
}

export interface DetectedBrowser {
  engine: BrowserEngine;
  binaryPath: string;
  label: string;
}
