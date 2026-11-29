/**
 * JSON-RPC 2.0 over newline-delimited JSON, as the Agent Client Protocol carries it on stdio: one
 * message per line, no batches, requests in both directions.
 *
 * Small on purpose. The editor is the client; COMU answers its requests, sends it notifications
 * (`session/update`) and makes requests of its own (`session/request_permission`) in the middle of
 * answering one. So a request handler must never block the reading of the next line: a prompt's
 * handler is still running when the editor's answer to a permission request arrives.
 */

export type JsonRpcId = string | number | null;

/** The error codes ACP uses, JSON-RPC's own and its additions. */
export const RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  requestCancelled: -32800,
  authRequired: -32000,
  resourceNotFound: -32002
} as const;

/** Thrown by a handler to answer with this code and message instead of an internal error. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message);
  }
}

export interface RpcHandlers {
  request(method: string, params: unknown): Promise<unknown>;
  notification(method: string, params: unknown): void;
}

interface Pending {
  resolve(result: unknown): void;
  reject(error: Error): void;
}

export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, Pending>();
  private closed = false;

  constructor(
    private readonly write: (line: string) => void,
    private readonly handlers: RpcHandlers,
    private readonly log: (message: string) => void = () => {}
  ) {}

  /** One line from the other side. Never throws: a bad line is answered, or logged. */
  receive(line: string): void {
    const text = line.trim();
    if (!text) return;
    let message: any;
    try {
      message = JSON.parse(text);
    } catch {
      this.send({ jsonrpc: "2.0", id: null, error: { code: RPC.parseError, message: "Parse error: the line is not JSON." } });
      return;
    }
    if (Array.isArray(message) || !message || typeof message !== "object") {
      this.send({ jsonrpc: "2.0", id: null, error: { code: RPC.invalidRequest, message: "Invalid request: one JSON-RPC object per line, and no batches." } });
      return;
    }

    // A response to one of ours.
    if (typeof message.method !== "string") {
      const waiting = this.pending.get(message.id);
      if (!waiting) return this.log(`a response to no request of ours (id ${JSON.stringify(message.id)})`);
      this.pending.delete(message.id);
      if (message.error) waiting.reject(new RpcError(Number(message.error.code) || RPC.internalError, String(message.error.message ?? "error"), message.error.data));
      else waiting.resolve(message.result);
      return;
    }

    // A notification: nothing is answered, whatever happens.
    if (!("id" in message)) {
      try {
        this.handlers.notification(message.method, message.params);
      } catch (e: any) {
        this.log(`notification ${message.method} failed: ${e?.message || e}`);
      }
      return;
    }

    // A request: answered when its handler settles, while later lines keep being read.
    const id: JsonRpcId = message.id;
    void Promise.resolve()
      .then(() => this.handlers.request(message.method, message.params))
      .then(
        result => this.send({ jsonrpc: "2.0", id, result: result ?? null }),
        error => {
          const code = error instanceof RpcError ? error.code : RPC.internalError;
          const data = error instanceof RpcError && error.data !== undefined ? { data: error.data } : {};
          this.send({ jsonrpc: "2.0", id, error: { code, message: String(error?.message || error), ...data } });
        }
      );
  }

  /** Asks the other side; resolves with its result, rejects with its error. */
  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new RpcError(RPC.internalError, "The connection is closed."));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: unknown) => void, reject });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** The other side went away: everything still waiting on it fails. */
  close(reason = "The connection closed."): void {
    this.closed = true;
    for (const [id, waiting] of this.pending) {
      this.pending.delete(id);
      waiting.reject(new RpcError(RPC.internalError, reason));
    }
  }

  private send(message: unknown): void {
    if (this.closed) return;
    // JSON.stringify never emits a raw newline, so one message is always one line.
    this.write(`${JSON.stringify(message)}\n`);
  }
}

/** Splits a byte stream into lines, however it arrives in chunks. */
export class LineSplitter {
  private buffer = "";
  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: string): void {
    this.buffer += chunk;
    let at = this.buffer.indexOf("\n");
    while (at !== -1) {
      const line = this.buffer.slice(0, at).replace(/\r$/, "");
      this.buffer = this.buffer.slice(at + 1);
      this.onLine(line);
      at = this.buffer.indexOf("\n");
    }
  }

  end(): void {
    if (this.buffer.trim()) this.onLine(this.buffer);
    this.buffer = "";
  }
}
