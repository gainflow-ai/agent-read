import { createInterface } from "node:readline";
import { once } from "node:events";
import { ReaderPool, type PoolOptions } from "./reader-pool.js";

function parseJob(line: string) {
  const request: unknown = JSON.parse(line);
  if (
    !request ||
    typeof request !== "object" ||
    !("id" in request) ||
    !["string", "number"].includes(typeof request.id) ||
    !("url" in request) ||
    typeof request.url !== "string"
  ) {
    throw new Error("Expected an object with a string or number id and a URL");
  }
  return { id: request.id, url: request.url };
}

export async function servePool(options: PoolOptions) {
  const pool = new ReaderPool(options);
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const running = new Set<Promise<void>>();
  const stop = () => input.close();
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  async function handle(line: string) {
    let id: unknown = null;
    let message: unknown;
    try {
      const job = parseJob(line);
      id = job.id;
      const result = await pool.read(job.url);
      message = { id, result };
    } catch (error) {
      message = {
        id,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    process.stdout.write(JSON.stringify(message) + "\n");
  }
  try {
    for await (const line of input) {
      if (!line.trim()) continue;
      if (running.size >= 64) await Promise.race(running);
      if (process.stdout.writableNeedDrain) await once(process.stdout, "drain");
      const job = handle(line).finally(() => running.delete(job));
      running.add(job);
    }
  } finally {
    await Promise.allSettled(running);
    await pool.close();
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}
