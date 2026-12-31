export { detectAvailableBrowsers, resolveBrowser } from "./browser-discovery.js";
export { LocalBrowserSession, type BrowserRenderResult } from "./browser-session.js";
export { CdpClient } from "./cdp-client.js";
export { scrapeViaGainflowCloud } from "./cloud-gainflow.js";
export {
  computeRecall,
  estimateTokens,
  extractMarkdownFromHtml,
  extractPlainDocument,
  tokenizeWords,
  type ExtractedPage,
} from "./extract.js";
export { fetchHttp, type HttpFetchResponse } from "./http-fetch.js";
export { detectJsNeeded, type EscalationDecision } from "./js-detector.js";
export { auditUrls, loadAuditUrls } from "./audit.js";
export { inspectUrl, readMany, readUrl } from "./pipeline.js";
export type {
  AuditReport,
  AuditRow,
  BrowserEngine,
  ConsoleEntry,
  DetectedBrowser,
  EnginePreference,
  ExecutionTier,
  FailedRequest,
  InspectResult,
  ReadOptions,
  ReadResult,
  TokenStats,
} from "./types.js";

export { ReaderPool, type PoolOptions, type PoolResult } from "./reader-pool.js";
export { shareReader, readShared } from "./shared-reader.js";
