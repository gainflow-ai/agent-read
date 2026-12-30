import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { BrowserEngine, DetectedBrowser, EnginePreference } from "./types.js";

const CHROME_CANDIDATES: Record<NodeJS.Platform, Array<{ path: string; label: string }>> = {
  darwin: [
    { path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", label: "Google Chrome" },
    { path: "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary", label: "Chrome Canary" },
    { path: "/Applications/Chromium.app/Contents/MacOS/Chromium", label: "Chromium" },
    { path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", label: "Brave" },
    { path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", label: "Microsoft Edge" },
  ],
  linux: [
    { path: "/usr/bin/google-chrome", label: "Google Chrome" },
    { path: "/usr/bin/google-chrome-stable", label: "Google Chrome" },
    { path: "/usr/bin/chromium", label: "Chromium" },
    { path: "/usr/bin/chromium-browser", label: "Chromium" },
    { path: "/usr/bin/brave-browser", label: "Brave" },
    { path: "/usr/bin/microsoft-edge", label: "Microsoft Edge" },
  ],
  win32: [
    { path: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", label: "Google Chrome" },
    { path: "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe", label: "Google Chrome" },
    { path: "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe", label: "Brave" },
    { path: "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", label: "Microsoft Edge" },
  ],
  aix: [],
  android: [],
  freebsd: [],
  haiku: [],
  netbsd: [],
  openbsd: [],
  sunos: [],
  cygwin: [],
};

function findOnPath(cmd: string): string | null {
  try {
    const tool = process.platform === "win32" ? "where" : "which";
    const out = execFileSync(tool, [cmd], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first && fs.existsSync(first) ? first : null;
  } catch {
    return null;
  }
}

function isExecutable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return fs.existsSync(filePath);
  }
}

function findChromeBinary(): DetectedBrowser | null {
  const envPath = process.env.AGENT_READ_CHROME_PATH?.trim();
  if (envPath && isExecutable(envPath)) {
    return { engine: "chrome", binaryPath: envPath, label: path.basename(envPath) };
  }

  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    const localChrome = path.join(
      process.env.LOCALAPPDATA,
      "Google",
      "Chrome",
      "Application",
      "chrome.exe",
    );
    if (isExecutable(localChrome)) {
      return { engine: "chrome", binaryPath: localChrome, label: "Google Chrome" };
    }
  }

  for (const candidate of CHROME_CANDIDATES[process.platform] ?? []) {
    if (isExecutable(candidate.path)) {
      return { engine: "chrome", binaryPath: candidate.path, label: candidate.label };
    }
  }

  for (const cmd of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "brave-browser", "microsoft-edge"]) {
    const found = findOnPath(cmd);
    if (found) {
      return { engine: "chrome", binaryPath: found, label: cmd };
    }
  }
  return null;
}

function findOptionalBinary(
  engine: Exclude<BrowserEngine, "chrome">,
  envKey: string,
  commands: string[],
  label: string,
): DetectedBrowser | null {
  const envPath = process.env[envKey]?.trim();
  if (envPath && isExecutable(envPath)) {
    return { engine, binaryPath: envPath, label };
  }
  for (const cmd of commands) {
    const found = findOnPath(cmd);
    if (found) {
      return { engine, binaryPath: found, label };
    }
  }
  return null;
}

export function detectAvailableBrowsers(): DetectedBrowser[] {
  const found: DetectedBrowser[] = [];
  const chrome = findChromeBinary();
  if (chrome) found.push(chrome);
  const lightpanda = findOptionalBinary(
    "lightpanda",
    "AGENT_READ_LIGHTPANDA_PATH",
    ["lightpanda"],
    "Lightpanda",
  );
  if (lightpanda) found.push(lightpanda);
  const moli = findOptionalBinary("moli", "AGENT_READ_MOLI_PATH", ["moli"], "Moli");
  if (moli) found.push(moli);
  return found;
}

export function resolveBrowser(
  preference: EnginePreference = "auto",
  purpose: "read" | "inspect" = "read",
): DetectedBrowser | null {
  const envPref = process.env.AGENT_READ_ENGINE?.trim() as EnginePreference | undefined;
  const effective = preference === "auto" && envPref ? envPref : preference;
  const available = detectAvailableBrowsers();

  if (effective !== "auto") {
    return available.find((b) => b.engine === effective) ?? null;
  }

  // `inspect` always prefers Chrome/Chromium for complete console and network telemetry.
  if (purpose === "inspect") {
    return (
      available.find((b) => b.engine === "chrome") ??
      available.find((b) => b.engine === "moli") ??
      available.find((b) => b.engine === "lightpanda") ??
      null
    );
  }

  // `read` uses Chrome first (universal compatibility), falling back to Lightpanda or Moli
  // when Chrome is absent (e.g., slim containers). Pass --engine lightpanda to prefer Lightpanda.
  return (
    available.find((b) => b.engine === "chrome") ??
    available.find((b) => b.engine === "lightpanda") ??
    available.find((b) => b.engine === "moli") ??
    null
  );
}
