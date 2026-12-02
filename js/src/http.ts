/** Transport for the Proxy302 open API (/open_api/v3). Answers are HTTP 200 with {code, msg, data}; success is code 0. */

import { classify, Proxy302Error, type ErrorCode, type ErrorInfo, type Lang } from './errors.js';
import { VERSION } from './version.js';

export const CLIENT_ID = `proxy302-sdk-js/${VERSION}`;

export interface TransportOptions {
  /** "<key id>:<secret>", a "p302_" key (p302_ and 32 characters), or a ready "Basic ..." / "Bearer ..." value. */
  apiKey?: string | undefined;
  /** Use together with apiKey when apiKey holds only the key id. */
  apiSecret?: string | undefined;
  baseUrl?: string | undefined;
  /** Language of error messages. Default zh. */
  lang?: Lang | undefined;
  /** Timeout of queries. Default 20000. */
  timeoutMs?: number | undefined;
  /** Timeout of purchases and other changes. Default 60000. */
  writeTimeoutMs?: number | undefined;
  /** Extra attempts for queries after a network failure. Purchases and renewals are never repeated. Default 2. */
  queryRetries?: number | undefined;
  /** First wait between attempts; doubles each time. Default 300. */
  retryDelayMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
}

const BEARER_KEY = /^p302_[A-Za-z0-9_-]{32}$/;

export function buildAuthorization(apiKey: string | undefined, apiSecret?: string, lang?: Lang): string {
  const key = (apiKey ?? '').trim();
  if (!key) throw new Proxy302Error('no_key', { lang });
  const bearer = /^bearer\s+(.*)$/i.exec(key);
  if (bearer && !BEARER_KEY.test(bearer[1]!)) throw new Proxy302Error('invalid_key', { lang });
  if (bearer || /^basic\s+\S+$/i.test(key)) return key;
  if (/\s/.test(key)) throw new Proxy302Error('invalid_key', { lang });
  const secret = apiSecret?.trim();
  if (secret) return `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}`;
  if (key.startsWith('p302_')) {
    if (!BEARER_KEY.test(key)) throw new Proxy302Error('invalid_key', { lang });
    return `Bearer ${key}`;
  }
  if (key.includes(':')) return `Basic ${Buffer.from(key).toString('base64')}`;
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(key) && key.length >= 16) return `Basic ${key}`;
  throw new Proxy302Error('invalid_key', { lang });
}

export type Query = Record<string, string | number | undefined>;
export interface RequestOptions {
  query?: Query | undefined;
  body?: Record<string, unknown> | undefined;
  headers?: Record<string, string> | undefined;
  /** Attached to errors so that the caller can repeat the order safely. */
  idempotencyKey?: string | undefined;
}

const RETRIED = new Set<ErrorCode>(['network', 'timeout', 'rate_limited', 'service_unavailable']);

function parse(text: string): { code?: unknown; msg?: unknown; data?: unknown } | null {
  try { return JSON.parse(text) as ReturnType<typeof parse>; } catch { return null; }
}

export class Transport {
  readonly baseUrl: string;
  readonly lang: Lang;
  private readonly authorization: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly writeTimeoutMs: number;
  private readonly queryRetries: number;
  private readonly retryDelayMs: number;

  constructor(options: TransportOptions) {
    this.lang = options.lang ?? 'zh';
    this.baseUrl = (options.baseUrl ?? 'https://proxy302.com').replace(/\/+$/, '');
    // The key travels in a header: plain http is accepted for local tests only.
    if (!/^https:\/\//i.test(this.baseUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(this.baseUrl)) {
      throw this.error('bad_argument', { detail: 'baseUrl must start with https://' });
    }
    this.authorization = buildAuthorization(options.apiKey, options.apiSecret, this.lang);
    this.fetchImpl = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 20000;
    this.writeTimeoutMs = options.writeTimeoutMs ?? 60000;
    this.queryRetries = Math.max(0, options.queryRetries ?? 2);
    this.retryDelayMs = options.retryDelayMs ?? 300;
  }

  error(code: ErrorCode, info: ErrorInfo = {}): Proxy302Error {
    return new Proxy302Error(code, { ...info, lang: this.lang });
  }

  /** Only GET is repeated after a network failure. */
  async request<T>(method: 'GET' | 'POST' | 'PUT', path: string, options: RequestOptions = {}): Promise<T> {
    const attempts = method === 'GET' ? this.queryRetries + 1 : 1;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.once<T>(method, path, options);
      } catch (e) {
        if (!(e instanceof Proxy302Error) || attempt >= attempts || !RETRIED.has(e.code)) throw e;
        await new Promise(resolve => setTimeout(resolve, this.retryDelayMs * 2 ** (attempt - 1)));
      }
    }
  }

  private async once<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    const { idempotencyKey } = options;
    const url = new URL(`${this.baseUrl}/open_api/v3/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(options.query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    let status = 0;
    let text: string;
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: {
          authorization: this.authorization, accept: 'application/json', 'user-agent': CLIENT_ID, 'x-proxy302-client': CLIENT_ID,
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}), ...options.headers,
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(method === 'GET' ? this.timeoutMs : this.writeTimeoutMs),
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      });
      status = res.status;
      text = await res.text();
    } catch (e) {
      const name = (e as Error)?.name;
      const cause = (e as { cause?: { code?: string } })?.cause?.code;
      throw this.error(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network', { detail: cause, idempotencyKey });
    }
    if (status === 401) throw this.error('unauthorized', { httpStatus: status, idempotencyKey });
    if (status === 429) throw this.error('rate_limited', { httpStatus: status, idempotencyKey });
    const json = parse(text);
    if (!json || typeof json !== 'object' || typeof json.code !== 'number') {
      throw this.error(status >= 500 ? 'service_unavailable' : 'bad_response', { detail: `HTTP ${status}`, httpStatus: status, idempotencyKey });
    }
    if (json.code !== 0) {
      const apiMessage = typeof json.msg === 'string' ? json.msg : '';
      const code = classify(json.code, apiMessage);
      throw this.error(code, {
        // Validation texts name the wrong field; other texts stay in apiMessage.
        detail: code === 'invalid_request' ? apiMessage : undefined,
        apiCode: json.code, apiMessage, httpStatus: status, idempotencyKey,
      });
    }
    return json.data as T;
  }
}
