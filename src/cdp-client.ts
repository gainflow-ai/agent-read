import WebSocket from "ws";

interface PendingCall {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

type EventHandler = (params: Record<string, unknown>, sessionId?: string) => void;

export class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private handlers = new Map<string, Set<EventHandler>>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.on("message", (raw) => this.handleMessage(raw.toString("utf8")));
    ws.on("close", () => this.rejectAll(new Error("CDP WebSocket closed")));
    ws.on("error", (err) => this.rejectAll(err instanceof Error ? err : new Error(String(err))));
  }

  static connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl, { perMessageDeflate: false });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`Timed out connecting to CDP at ${wsUrl}`));
      }, timeoutMs);

      ws.once("open", () => {
        clearTimeout(timer);
        resolve(new CdpClient(ws));
      });
      ws.once("error", (err) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  }

  on(method: string, handler: EventHandler): () => void {
    let set = this.handlers.get(method);
    if (!set) {
      set = new Set();
      this.handlers.set(method, set);
    }
    set.add(handler);
    return () => set?.delete(handler);
  }

  send(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 15_000,
  ): Promise<Record<string, unknown>> {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP socket not open for ${method}`));
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out (${timeoutMs}ms): ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(payload), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectAll(new Error("CDP client closed"));
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
      this.ws.terminate();
    }
  }

  private handleMessage(text: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const call = this.pending.get(msg.id);
      if (!call) return;
      this.pending.delete(msg.id);
      clearTimeout(call.timer);
      const errObj = msg.error as { message?: string; code?: number } | undefined;
      if (errObj) {
        call.reject(new Error(`CDP error ${errObj.code ?? ""}: ${errObj.message ?? "unknown"}`));
      } else {
        call.resolve((msg.result as Record<string, unknown>) ?? {});
      }
      return;
    }

    if (typeof msg.method === "string") {
      const set = this.handlers.get(msg.method);
      if (!set) return;
      const params = (msg.params as Record<string, unknown>) ?? {};
      const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : undefined;
      for (const handler of set) {
        try {
          handler(params, sessionId);
        } catch {
          // Never let a listener exception break the socket loop.
        }
      }
    }
  }

  private rejectAll(err: Error): void {
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(err);
    }
    this.pending.clear();
  }
}
