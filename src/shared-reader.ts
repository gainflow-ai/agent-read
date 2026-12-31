import { mkdtemp, rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import {
  type ReaderPool,
  type PoolOptions,
  type PoolResult,
} from "./reader-pool.js";

// One read per connection. Only run this for trusted clients on the same account.
// The private directory is created by mkdtemp (0700). No network listener.
function accept(socket: Socket, pool: ReaderPool) {
  let input = "",
    started = false;
  socket.on("error", () => socket.destroy());
  socket.setTimeout(5000, () => socket.destroy());
  socket.setEncoding("utf8");
  socket.on("data", (data: string) => {
    if (started) return;
    input += data;
    if (input.length > 16384) {
      socket.destroy();
      return;
    }
    if (!input.includes("\n")) return;
    started = true;
    socket.pause();
    socket.setTimeout(60000);
    const url = input.slice(0, input.indexOf("\n"));
    void pool.read(url).then(
      (result) => socket.end(JSON.stringify({ result })),
      (err: unknown) =>
        socket.end(
          JSON.stringify({
            error: err instanceof Error ? err.message : "Read failed",
          }),
        ),
    );
  });
}

export async function shareReader(options: PoolOptions = {}) {
  if (process.platform === "win32")
    throw new Error("Use pool over standard input on Windows");
  const { ReaderPool } = await import("./reader-pool.js");
  const pool = new ReaderPool(options);
  const dir = await mkdtemp(join(tmpdir(), "agent-read-ipc-"));
  const path = join(dir, "s");
  const server = createServer((socket) => accept(socket, pool));
  server.maxConnections = 256;
  try {
    server.listen(path);
    await once(server, "listening");
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
  let closing: Promise<void> | undefined;
  async function close() {
    const stopped = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    await Promise.all([stopped, pool.close()]);
    await rm(dir, { recursive: true, force: true });
  }
  return { path, close: () => (closing ??= close()) };
}

export function readShared(path: string, url: string): Promise<PoolResult> {
  return new Promise((resolve, reject) => {
    if (/[\r\n]/.test(url)) throw new Error("Unexpected newline in URL");
    const client = createConnection(path);
    let response = "";
    client.setTimeout(65000, () =>
      client.destroy(new Error("Reader timed out")),
    );
    client.setEncoding("utf8");
    client.once("connect", () => client.write(url + "\n"));
    client.once("error", reject);
    client.on("data", (chunk) => {
      response += chunk;
    });
    client.once("end", () => {
      try {
        const message = JSON.parse(response) as {
          error?: string;
          result?: PoolResult;
        };
        if (!message.result)
          throw new Error(message.error || "Empty reader response");
        resolve(message.result);
      } catch (error) {
        reject(error);
      }
    });
  });
}
