import https from 'node:https';
import http from 'node:http';
import { WebSocket } from 'ws';
import type { LcuCredentials } from './discover.ts';

/**
 * Read-only client for the League client's local API (LCU).
 *
 * Riot policy: this app never changes client state. Only GET requests and WAMP subscriptions are
 * possible here; every other HTTP method is rejected before a socket is opened, and the WebSocket
 * helper only ever sends WAMP SUBSCRIBE (5) / UNSUBSCRIBE (6) frames, never CALL (2).
 */

export const ALLOWED_METHODS: ReadonlySet<string> = new Set(['GET']);

export class LcuMethodNotAllowedError extends Error {
  readonly method: string;
  constructor(method: string) {
    super(`LCU client is read-only: ${method} is not allowed`);
    this.name = 'LcuMethodNotAllowedError';
    this.method = method;
  }
}

export class LcuHttpError extends Error {
  readonly status: number;
  readonly path: string;
  constructor(status: number, path: string) {
    super(`LCU ${status} for GET ${path}`);
    this.name = 'LcuHttpError';
    this.status = status;
    this.path = path;
  }
}

/** Throws unless `method` is a read-only method this module may issue. */
export function assertReadOnly(method: string): void {
  if (typeof method !== 'string' || !ALLOWED_METHODS.has(method.toUpperCase())) {
    throw new LcuMethodNotAllowedError(String(method));
  }
}

/** One event from the LCU WebSocket (`[8, name, payload]`). */
export interface LcuEvent {
  name: string;
  uri: string;
  eventType: 'Create' | 'Update' | 'Delete' | string;
  data: any;
}

export interface LcuSubscription {
  close(): void;
}

export interface SubscribeOptions {
  onOpen?: () => void;
  /** Fired once when the socket closes for any reason (client exit, error, close()). */
  onClose?: () => void;
}

/** Minimal read interface, so callers (history, service) can be tested with fakes. */
export interface LcuReader {
  get<T>(path: string): Promise<T>;
}

const EVENT_NAME = /^OnJsonApiEvent[A-Za-z0-9_\-]*$/;

export class LcuClient implements LcuReader {
  readonly port: number;
  readonly protocol: 'https' | 'http';
  readonly timeoutMs: number;
  #auth: string;
  #agent: https.Agent | http.Agent;
  #sockets = new Set<WebSocket>();
  #closed = false;

  constructor(creds: LcuCredentials, opts: { timeoutMs?: number } = {}) {
    this.port = creds.port;
    this.protocol = creds.protocol === 'http' ? 'http' : 'https';
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.#auth = 'Basic ' + Buffer.from(`riot:${creds.password}`).toString('base64');
    // Riot's client uses a self-signed certificate. The exception is scoped to this agent, which only
    // ever connects to 127.0.0.1 on the client's port. NODE_TLS_REJECT_UNAUTHORIZED is never touched.
    this.#agent = this.protocol === 'https'
      ? new https.Agent({ rejectUnauthorized: false, keepAlive: true, maxSockets: 4 })
      : new http.Agent({ keepAlive: true, maxSockets: 4 });
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>('GET', path);
  }

  /** Low-level request. Only GET is permitted; anything else rejects without touching the network. */
  request<T>(method: string, path: string): Promise<T> {
    try {
      assertReadOnly(method);
    } catch (err) {
      return Promise.reject(err);
    }
    if (this.#closed) return Promise.reject(new Error('LCU client closed'));
    if (typeof path !== 'string' || !path.startsWith('/')) return Promise.reject(new Error(`Bad LCU path: ${path}`));
    const mod = this.protocol === 'https' ? https : http;
    return new Promise<T>((resolve, reject) => {
      const req = mod.request(
        {
          host: '127.0.0.1',
          port: this.port,
          path,
          method: 'GET',
          agent: this.#agent,
          headers: { Authorization: this.#auth, Accept: 'application/json' },
          timeout: this.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('error', reject);
          res.on('end', () => {
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) return reject(new LcuHttpError(status, path));
            const text = Buffer.concat(chunks).toString('utf8');
            if (!text) return resolve(null as T);
            try {
              resolve(JSON.parse(text) as T);
            } catch {
              resolve(text as unknown as T);
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error(`LCU timeout for GET ${path}`)));
      req.on('error', reject);
      req.end();
    });
  }

  /**
   * Opens a WAMP 1.0 WebSocket and subscribes to the given events
   * (e.g. "OnJsonApiEvent_lol-gameflow_v1_gameflow-phase"). Returns a handle whose close() ends it.
   */
  subscribe(eventNames: string[], onEvent: (e: LcuEvent) => void, opts: SubscribeOptions = {}): LcuSubscription {
    const names = eventNames.filter((n) => typeof n === 'string' && EVENT_NAME.test(n));
    let closedFired = false;
    const fireClose = () => {
      if (closedFired) return;
      closedFired = true;
      try { opts.onClose?.(); } catch { /* listener errors must not crash the socket loop */ }
    };
    if (this.#closed) {
      queueMicrotask(fireClose);
      return { close() {} };
    }
    const scheme = this.protocol === 'https' ? 'wss' : 'ws';
    const ws = new WebSocket(`${scheme}://127.0.0.1:${this.port}/`, 'wamp', {
      headers: { Authorization: this.#auth },
      // Same scoped exception as the HTTP agent: this one loopback connection only.
      rejectUnauthorized: false,
      handshakeTimeout: this.timeoutMs,
    });
    this.#sockets.add(ws);
    ws.on('open', () => {
      for (const name of names) ws.send(JSON.stringify([5, name]));
      try { opts.onOpen?.(); } catch { /* ignore */ }
    });
    ws.on('message', (raw) => {
      let msg: unknown;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!Array.isArray(msg) || msg[0] !== 8 || typeof msg[1] !== 'string') return;
      const payload = (msg[2] ?? {}) as any;
      try {
        onEvent({ name: msg[1], uri: String(payload?.uri ?? ''), eventType: String(payload?.eventType ?? ''), data: payload?.data ?? null });
      } catch { /* listener errors must not kill the socket */ }
    });
    ws.on('error', () => { /* 'close' follows */ });
    ws.on('close', () => {
      this.#sockets.delete(ws);
      fireClose();
    });
    return {
      close: () => {
        try { ws.terminate(); } catch { /* ignore */ }
      },
    };
  }

  /** Closes sockets and the keep-alive agent. The instance is unusable afterwards. */
  close(): void {
    this.#closed = true;
    for (const ws of this.#sockets) {
      try { ws.terminate(); } catch { /* ignore */ }
    }
    this.#sockets.clear();
    this.#agent.destroy();
  }

  /** Never expose the password via inspection/logging. */
  toJSON() {
    return { port: this.port, protocol: this.protocol };
  }
}
