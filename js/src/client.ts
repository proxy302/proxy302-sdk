import { randomBytes } from 'node:crypto';
import { Proxy302Error } from './errors.js';
import { Transport, type Query, type RequestOptions, type TransportOptions } from './http.js';
import type {
  Account, Area, Balance, BuyStaticOptions, Connection, CreateDynamicOptions, DynamicOptions, DynamicProxy, GetDynamicOptions, Isp, Line,
  Prices, Protocol, Proxy, ProxyPage, Renewal, RenewOptions, RotateResult, StaticPlan, StaticPurchase, Traffic, Usage,
} from './types.js';

export interface Proxy302Options extends TransportOptions {
  /** Our entry domain -> your domain (CNAME to ours). Only the host name changes; port, username and password stay. */
  entryDomains?: Record<string, string> | undefined;
}

type Row = Record<string, unknown>;
type Kind = 'dynamic' | 'static';
type Billing = 'traffic' | 'ip';
type Raw = { token_id: number | string; username: string; password: string; host: string; port: number | string; protocol?: string };
type Plan = { days: number | null; pricePtc: number | null; paywayId: number };
type Place = { country: Area; state: Area | undefined; city: Area | undefined; isp: Isp | undefined; line: Line; label: string };

const DAY = 86400;
const PAGE_SIZE = 200;
const MAX_PAGES = 500;

const num = (v: unknown): number => { const n = Number(v ?? 0); return Number.isFinite(n) ? n : 0; };
const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const bool = (v: unknown): boolean => v === true || v === 1 || v === '1' || v === 'true';
const protocolOf = (v: unknown): Protocol => (/^sock/i.test(str(v)) ? 'socks5' : 'http'); // rows say "socket" for SOCKS5
const newSessionId = (): string => randomBytes(6).toString('hex');
const sameArea = (area: string, label: string): boolean =>
  area.split(' - ').map(part => part.trim().toLowerCase()).filter(part => part && part !== '-').join(' - ') === label.toLowerCase();

/** s 1/2 = premium line, 3/4 = budget line. */
function lineOf(s: unknown): Line | null {
  const n = Number(s);
  return n === 1 || n === 2 ? 'premium' : n === 3 || n === 4 ? 'budget' : null;
}

export function proxyUrl(protocol: Protocol, username: string, password: string, host: string, port: number): string {
  return `${protocol}://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
}

/** A new key for one order. Save it before you place the order. */
export function newIdempotencyKey(prefix = 'sdk'): string {
  return `${prefix}-${randomBytes(12).toString('hex')}`;
}

export class Proxy302 {
  private readonly http: Transport;
  private readonly domains = new Map<string, string>();

  constructor(options: Proxy302Options) {
    this.http = new Transport(options);
    const host = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
    for (const [from, to] of Object.entries(options.entryDomains ?? {})) {
      if (!host.test(from) || !host.test(to)) throw this.bad(`entryDomains: "${from}" -> "${to}" must be host names without protocol or port`);
      this.domains.set(from.toLowerCase(), to);
    }
  }

  /** Any open API call with your key. Only GET is repeated after a network failure. */
  request<T = unknown>(method: 'GET' | 'POST' | 'PUT', path: string, options: RequestOptions = {}): Promise<T> {
    return this.http.request<T>(method, path, options);
  }

  // ---------- account, places, prices ----------

  async getAccount(): Promise<Account> {
    const r = await this.get<Row>('user/users/me');
    return { uid: str(r.uid), name: str(r.name), email: str(r.email), active: num(r.is_use) === 1 };
  }

  async getBalance(): Promise<Balance> {
    const r = await this.get<Row>('user/users/wallet');
    return { balancePtc: num(r.balance), currency: str(r.currency) || 'PTC' };
  }

  listCountries(name?: string): Promise<Area[]> { return this.areas('country', undefined, name); }

  async listStates(country: string | number, name?: string): Promise<Area[]> {
    const c = await this.resolveArea('country', country);
    return this.areas('state', c.id, name);
  }

  listCities(stateId: number, name?: string): Promise<Area[]> { return this.areas('city', this.id(stateId, 'stateId'), name); }

  /** ISPs the premium line can target in a country. */
  async listIsps(country: string | number): Promise<Isp[]> {
    const c = await this.resolveArea('country', country);
    return this.isps(c.id);
  }

  /** Prices for this account. */
  async getPrices(): Promise<Prices> {
    const p = await this.get<{ usd_per_ptc?: unknown; dynamic?: { pay_as_you_go?: Row[]; packages?: Row[] }; static?: { residential?: Row[]; data_center?: Row[] } }>('proxy/prices');
    const plans = (rows: Row[] | undefined): StaticPlan[] => (rows ?? []).map(r => ({ paywayId: num(r.payway_id), days: num(r.days), pricePtc: num(r.price_ptc), name: str(r.name) }));
    return {
      usdPerPtc: num(p.usd_per_ptc ?? 1),
      dynamic: {
        payAsYouGo: (p.dynamic?.pay_as_you_go ?? []).map(r => ({ line: str(r.line), perGbPtc: num(r.per_gb_ptc) })),
        packages: (p.dynamic?.packages ?? []).map(r => ({ line: str(r.line), gb: num(r.gb), perGbPtc: num(r.per_gb_ptc), totalPtc: num(r.total_ptc) })),
      },
      static: { residential: plans(p.static?.residential), datacenter: plans(p.static?.data_center) },
    };
  }

  // ---------- dynamic proxies ----------

  /**
   * Creates a dynamic proxy (free; traffic is billed when used). For one proxy per end user, pass a key made from your
   * user id: the same key returns that user's proxy until it is deleted (then a new one is created); with other
   * parameters it is refused with idempotency_conflict.
   */
  async createDynamicProxy(options: CreateDynamicOptions): Promise<DynamicProxy> {
    const place = await this.resolvePlace(options);
    const key = this.key(options.idempotencyKey, 'dyn', 100);
    // The plain key also for the wallet: the same key with another billing is then refused instead of making a second proxy.
    return this.generate(options, place, key, options.billing === 'wallet' ? key : undefined);
  }

  /**
   * A ready connection for a place: reuses a proxy of this account of the same line, place and protocol, or creates one.
   * Do not use it to give each of your users an own proxy; use createDynamicProxy for that.
   */
  async getDynamicProxy(options: GetDynamicOptions): Promise<DynamicProxy> {
    const place = await this.resolvePlace(options);
    const protocol = options.protocol ?? 'http';
    // ISP proxies, and rotating ones below country level, are found again by their idempotency key.
    if (!this.needsOwnCredential(options, place)) {
      for await (const proxy of this.iterateProxies('dynamic', 'traffic')) {
        if (!proxy.active || proxy.line !== place.line || proxy.protocol !== protocol || !proxy.connection || !sameArea(proxy.area, place.label)) continue;
        return {
          tokenId: proxy.tokenId, reused: true, billedFrom: null, area: place.label, line: place.line, session: options.session ?? 'sticky',
          idempotencyKey: null, connection: await this.withSession(proxy.connection, options, place),
        };
      }
    }
    if (options.createIfMissing === false) throw this.http.error('not_found', { detail: `${protocol} ${place.line} ${place.label}` });
    const rotating = this.needsOwnCredential(options, place) && options.session === 'rotating' ? '-rotating' : '';
    const key = `sdk-${place.country.id}-${place.state?.id ?? 0}-${place.city?.id ?? 0}-${protocol}-${place.line}${place.isp ? `-${place.isp.key}` : ''}${rotating}`;
    return this.generate(options, place, key);
  }

  /** New IP for sticky dynamic proxies (1-100). Free. */
  async rotateIp(tokenIds: number | readonly number[]): Promise<RotateResult> {
    const ids = [...new Set((typeof tokenIds === 'number' ? [tokenIds] : tokenIds).map(i => this.id(i, 'tokenIds')))];
    if (!ids.length || ids.length > 100) throw this.bad('tokenIds: 1-100 ids');
    const connections: RotateResult['connections'] = [];
    const wanted = new Set(ids);
    for await (const proxy of this.iterateProxies('dynamic', 'traffic')) {
      if (!wanted.delete(proxy.tokenId)) continue;
      if (proxy.connection) connections.push({ tokenId: proxy.tokenId, connection: this.rename(proxy.connection, `${proxy.connection.username}-session-${newSessionId()}`) });
      if (!wanted.size) break;
    }
    type Out = { results: Array<{ token_id: string | number; rotated_sessions: number }>; apply_within_seconds: number };
    const reset = (list: number[]) => this.request<Out>('POST', 'proxy/sessions', { body: { token_ids: list }, headers: { 'x-http-method-override': 'DELETE' } });
    const results: RotateResult['results'] = [];
    let applyWithinSeconds = 0;
    const add = (out: Out) => {
      applyWithinSeconds = Math.max(applyWithinSeconds, num(out.apply_within_seconds));
      for (const r of out.results ?? []) results.push({ tokenId: num(r.token_id), rotatedSessions: num(r.rotated_sessions) });
    };
    try {
      add(await reset(ids));
    } catch (e) {
      // All or nothing, and a rotating proxy has no sticky session to reset: on a refusal reset one by one.
      const refused = e instanceof Proxy302Error && e.apiCode !== undefined && e.code !== 'unauthorized';
      if (!refused || (ids.length === 1 && !/no sticky session/i.test(e.apiMessage ?? ''))) throw e;
      for (const id of ids) {
        try { add(await reset([id])); } catch (each) {
          if (!(each instanceof Proxy302Error)) throw each;
          results.push({ tokenId: id, rotatedSessions: 0, note: each.apiMessage || each.message });
        }
      }
    }
    return { connections, results, applyWithinSeconds };
  }

  // ---------- static IPs ----------

  /** Buys one static IP and charges the wallet. Never repeated automatically; repeat it yourself with the same idempotencyKey. */
  async buyStaticIp(options: BuyStaticOptions): Promise<StaticPurchase> {
    const idempotencyKey = this.key(options.idempotencyKey, 'buy', 128);
    const datacenter = options.type === 'datacenter';
    if (datacenter && options.entry) throw this.bad('entry is for residential static IPs');
    if (options.city !== undefined && options.state === undefined) throw this.bad('city needs state');
    const country = await this.resolveArea('country', options.country);
    const state = options.state !== undefined ? await this.resolveArea('state', options.state, country.id) : undefined;
    const city = options.city !== undefined ? await this.resolveArea('city', options.city, state!.id) : undefined;
    const plan = await this.choosePlan(options, datacenter);
    const protocol = options.protocol ?? 'http';
    const out = await this.request<Raw>('POST', 'proxy/api/proxy/static/ip', {
      idempotencyKey,
      body: {
        protocol, country_id: country.id, state_id: state?.id ?? 0, city_id: city?.id ?? 0, payway_id: plan.paywayId, is_data_center: datacenter,
        ...(options.entry ? { entry: options.entry } : {}), idempotency_key: idempotencyKey,
      },
    });
    return {
      tokenId: num(out.token_id), area: [country.name, state?.name, city?.name].filter(Boolean).join(' - '), days: plan.days, pricePtc: plan.pricePtc,
      idempotencyKey, connection: this.created(out, protocol, idempotencyKey),
    };
  }

  /** Renews a static IP and charges the wallet. Never repeated automatically. */
  async renewStaticIp(tokenId: number, options: RenewOptions): Promise<Renewal> {
    const id = this.id(tokenId, 'tokenId');
    const idempotencyKey = this.key(options.idempotencyKey, 'renew', 128);
    // The API turns auto-renewal off when is_auto_renew is left out, so the current setting is sent unless the caller sets one.
    const row = options.paywayId === undefined || options.autoRenew === undefined ? await this.staticRow(id) : undefined;
    const plan: Plan = await this.choosePlan(options, options.paywayId !== undefined ? false : row!.datacenter);
    const autoRenew = options.autoRenew ?? row!.autoRenew;
    const out = await this.request<Row>('POST', `proxy/token/renew/${id}`, {
      idempotencyKey,
      body: { payway_id: plan.paywayId, idempotency_key: idempotencyKey, is_auto_renew: autoRenew },
    });
    return { tokenId: num(out.token_id ?? id), orderId: str(out.order_id), expiresAt: num(out.expires_at), days: num(out.days), replayed: bool(out.replayed), idempotencyKey };
  }

  /** Turns auto-renewal of a static IP on or off. The API only toggles, so the current state is read first. */
  async setAutoRenew(tokenId: number, enabled: boolean): Promise<{ tokenId: number; autoRenew: boolean; changed: boolean }> {
    const id = this.id(tokenId, 'tokenId');
    if (typeof enabled !== 'boolean') throw this.bad('enabled must be true or false');
    if ((await this.staticRow(id)).autoRenew === enabled) return { tokenId: id, autoRenew: enabled, changed: false };
    const out = await this.request<Row>('PUT', `proxy/token/renew/${id}`);
    if (bool(out.is_auto_renew) !== enabled) throw this.http.error('state_conflict');
    return { tokenId: id, autoRenew: enabled, changed: true };
  }

  // ---------- my proxies ----------

  async listProxies(options: { kind?: Kind | undefined; billing?: Billing | undefined; activeOnly?: boolean | undefined; page?: number | undefined; pageSize?: number | undefined; cursor?: string | undefined; username?: string | undefined } = {}): Promise<ProxyPage> {
    const kind = options.kind ?? 'static';
    const billing = options.billing ?? (kind === 'dynamic' ? 'traffic' : 'ip');
    const query: Query = { page: options.cursor ? undefined : options.page ?? 1, page_size: options.pageSize ?? 20, cursor: options.cursor };
    // The active state is 5 for traffic-billed proxies and 1 for IP-billed ones.
    if (options.activeOnly ?? true) query.status = billing === 'traffic' ? 5 : 1;
    if (options.username) { query.text = options.username; query.filter_type = 'username'; }
    const r = await this.get<{ data?: Row[]; total?: unknown; page?: unknown; has_more?: unknown; next_cursor?: unknown }>(`proxy/tokens/${kind}/${billing}`, query);
    return {
      total: num(r.total), page: num(r.page), hasMore: bool(r.has_more), nextCursor: str(r.next_cursor) || null,
      proxies: (r.data ?? []).map(row => this.toProxy(row, kind, billing)),
    };
  }

  /** One of my proxies by id. Pass username (without session part) when you know it: far fewer rows to read. */
  async getProxy(tokenId: number, options: { kind?: Kind | undefined; username?: string | undefined } = {}): Promise<Proxy> {
    const id = this.id(tokenId, 'tokenId');
    const lists: Array<[Kind, Billing]> = [['dynamic', 'traffic'], ['static', 'ip'], ['static', 'traffic']];
    for (const [kind, billing] of lists) {
      if (options.kind && options.kind !== kind) continue;
      for await (const proxy of this.iterateProxies(kind, billing, options.username)) if (proxy.tokenId === id) return proxy;
    }
    throw this.http.error('not_found', { detail: `proxy ${id}` });
  }

  // ---------- traffic ----------

  /** Remaining prepaid traffic. */
  async getTraffic(): Promise<Traffic> {
    const r = await this.get<{ remaining_traffic?: unknown; traffic_pools?: Row[] }>('proxy/traffic/pool/remaining');
    return {
      remainingBytes: num(r.remaining_traffic),
      pools: (r.traffic_pools ?? []).map(p => ({
        id: p.id as number | string, name: str(p.en_name ?? p.name), usedBytes: num(p.current_cost_traffic), totalBytes: num(p.total_traffic), expiresAt: num(p.expired_on) || null,
      })),
    };
  }

  /** Traffic used by the account, by day. Pass days (default 7), or startTime and endTime in Unix seconds; at most 31 days. */
  async getUsage(options: { days?: number | undefined; startTime?: number | undefined; endTime?: number | undefined } = {}): Promise<Usage> {
    const endTime = options.endTime ?? Math.floor(Date.now() / 1000);
    const startTime = options.startTime ?? endTime - (options.days ?? 7) * DAY;
    if (!Number.isInteger(startTime) || !Number.isInteger(endTime) || startTime >= endTime || endTime - startTime > 31 * DAY) throw this.bad('usage period: 1 second to 31 days');
    const r = await this.get<{ keys?: string[]; summary?: Row; values?: Record<string, unknown[]> }>('proxy/traffic/consume/log/summary', { start_time: startTime, end_time: endTime });
    return {
      startTime, endTime, days: r.keys ?? [],
      totalBytes: Object.fromEntries(Object.entries(r.summary ?? {}).map(([k, v]) => [k, num(v)])),
      dailyBytes: Object.fromEntries(Object.entries(r.values ?? {}).map(([k, v]) => [k, v.map(num)])),
    };
  }

  /** Total traffic one proxy has used. */
  async getProxyUsage(tokenId: number, options: { username?: string | undefined } = {}): Promise<{ tokenId: number; usedBytes: number }> {
    const proxy = await this.getProxy(tokenId, options);
    return { tokenId: proxy.tokenId, usedBytes: proxy.trafficUsedBytes };
  }

  // ---------- internals ----------

  private get<T>(path: string, query?: Query): Promise<T> { return this.http.request<T>('GET', path, { query }); }
  private bad(detail: string): Proxy302Error { return this.http.error('bad_argument', { detail }); }

  private id(value: unknown, name: string): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n <= 0) throw this.bad(`${name}: ${str(value)}`);
    return n;
  }

  private key(given: string | undefined, prefix: string, max: number): string {
    const key = given ?? newIdempotencyKey(`sdk-${prefix}`);
    if (!/^[A-Za-z0-9_-]+$/.test(key) || key.length < 8 || key.length > max) throw this.bad(`idempotencyKey: 8-${max} letters, digits, _ or -`);
    return key;
  }

  private async areas(type: 'country' | 'state' | 'city', pid?: number, name?: string): Promise<Area[]> {
    const r = await this.get<{ data?: Row[] }>(`proxy/area/${type}`, { pid, name });
    return (r.data ?? []).map(a => ({
      id: num(a.id), name: str(a.name), ...(a.code ? { code: str(a.code) } : {}), ...(a.pid !== undefined && a.pid !== null ? { pid: num(a.pid) } : {}),
    }));
  }

  private async isps(countryId: number): Promise<Isp[]> {
    const r = await this.get<{ data?: Row[] }>('proxy/isp/catalog', { country_id: countryId });
    return (r.data ?? []).map(o => ({ key: str(o.key), name: str(o.label) }));
  }

  private async resolveArea(type: 'country' | 'state' | 'city', input: string | number, pid?: number): Promise<Area> {
    const text = str(input).trim();
    if (!text) throw this.bad(type);
    if (/^\d+$/.test(text)) {
      // The name is needed to recognise proxies of this place.
      const found = (await this.areas(type, pid)).find(a => a.id === Number(text));
      if (!found) throw this.bad(`${type} ${text}`);
      return found;
    }
    const q = text.toLowerCase();
    const code = type === 'country' && q === 'uk' ? 'gb' : q;
    const rows = await this.areas(type, pid, text);
    let pick = rows.filter(a => a.name.toLowerCase() === q || a.code?.toLowerCase() === code);
    // The API filters on the name, so "US" finds Australia and Russia but not United States: look codes up in the full list.
    if (!pick.length && /^[a-z]{2,3}$/.test(code)) pick = (await this.areas(type, pid)).filter(a => a.code?.toLowerCase() === code);
    if (!pick.length && rows.length === 1) pick = rows;
    if (pick.length === 1) return pick[0]!;
    const options = (pick.length ? pick : rows).slice(0, 10).map(a => `${a.name} (${a.id})`).join(', ');
    throw this.bad(options ? `${type} "${text}": ${options}` : `${type} "${text}"`);
  }

  private async resolvePlace(o: DynamicOptions): Promise<Place> {
    const targeted = o.state !== undefined || o.city !== undefined || o.isp !== undefined;
    const line = o.line ?? (targeted ? 'premium' : 'budget');
    if (line !== 'budget' && line !== 'premium') throw this.bad('line: budget or premium');
    if (targeted && line !== 'premium') throw this.bad('state, city and isp need line premium');
    if (o.city !== undefined && o.state === undefined) throw this.bad('city needs state');
    if (o.session !== undefined && o.session !== 'sticky' && o.session !== 'rotating') throw this.bad('session: sticky or rotating');
    if (o.protocol !== undefined && o.protocol !== 'http' && o.protocol !== 'socks5') throw this.bad('protocol: http or socks5');
    if (o.billing !== undefined && !['auto', 'package', 'wallet'].includes(o.billing)) throw this.bad('billing: auto, package or wallet');
    if (o.sessionMinutes !== undefined) {
      if (o.session === 'rotating') throw this.bad('sessionMinutes is for sticky sessions');
      if (line !== 'budget') throw this.bad('sessionMinutes is for line budget');
      if (!Number.isInteger(o.sessionMinutes) || o.sessionMinutes < 1 || o.sessionMinutes > 120) throw this.bad('sessionMinutes: 1-120');
    }
    const country = await this.resolveArea('country', o.country);
    let isp: Isp | undefined;
    if (o.isp !== undefined) {
      const isps = await this.isps(country.id);
      isp = isps.find(i => i.key === o.isp!.trim().toLowerCase());
      if (!isp) throw this.bad(`isp "${o.isp}": ${isps.map(i => i.key).join(', ') || country.name}`);
    }
    const state = o.state !== undefined ? await this.resolveArea('state', o.state, country.id) : undefined;
    const city = o.city !== undefined ? await this.resolveArea('city', o.city, state!.id) : undefined;
    return { country, state, city, isp, line, label: [country.name, state?.name, city?.name].filter(Boolean).join(' - ') };
  }

  /** "-country-xx" would widen a state, city or ISP proxy to the country: those rotate by session_mode at creation. */
  private needsOwnCredential(o: DynamicOptions, place: Place): boolean {
    return !!place.isp || (o.session === 'rotating' && !!place.state);
  }

  private async generate(o: DynamicOptions, place: Place, key: string, walletKey = `${key}-payg`): Promise<DynamicProxy> {
    const protocol = o.protocol ?? 'http';
    const rotating = o.session === 'rotating';
    const ownRotation = rotating && (!!place.isp || !!place.state);
    const body = {
      s: place.line === 'premium' ? 1 : 3, protocol, country_id: place.country.id, state_id: place.state?.id ?? 0, city_id: place.city?.id ?? 0,
      ...(place.isp ? { isp: place.isp.key } : {}), ...(ownRotation ? { session_mode: 'rotating' } : {}),
    };
    const create = (idempotencyKey: string, extra: Record<string, unknown>) =>
      this.request<Raw>('POST', 'proxy/api/proxy/dynamic/traffic', { idempotencyKey: key, body: { ...body, ...extra, idempotency_key: idempotencyKey } });
    const fromWallet = () => create(walletKey, { billing_mode: 'payg_wallet' });
    let billedFrom: 'traffic_package' | 'wallet' = 'traffic_package';
    let out: Raw;
    if (o.billing === 'wallet') {
      billedFrom = 'wallet';
      out = await fromWallet();
    } else {
      try {
        out = await create(key, {});
      } catch (e) {
        // Like the Proxy302 console: with no traffic package for this line the wallet pays per GB.
        if (o.billing === 'package' || !(e instanceof Proxy302Error) || e.code !== 'no_traffic_package') throw e;
        billedFrom = 'wallet';
        out = await fromWallet();
      }
    }
    const plain = this.created(out, protocol, key);
    return {
      tokenId: num(out.token_id), reused: false, billedFrom, area: [place.label, place.isp?.name].filter(Boolean).join(' - '), line: place.line,
      session: rotating ? 'rotating' : 'sticky', idempotencyKey: key, connection: ownRotation ? plain : await this.withSession(plain, o, place),
    };
  }

  /** Username parameters: -country-<cc> without a session = new IP per connection; -session-<id> keeps one IP. */
  private async withSession(c: Connection, o: DynamicOptions, place: Place): Promise<Connection> {
    if (o.session !== 'rotating') return this.rename(c, `${c.username}-session-${newSessionId()}${o.sessionMinutes ? `-sessTime-${o.sessionMinutes}` : ''}`);
    const code = place.country.code ?? (await this.areas('country')).find(a => a.id === place.country.id)?.code;
    if (!code || !/^[A-Za-z]{2}$/.test(code)) throw this.bad(`country code of ${place.country.name}`);
    return this.rename(c, `${c.username}-country-${code.toLowerCase()}`);
  }

  private connection(protocol: Protocol, host: string, port: number, username: string, password: string): Connection {
    const mapped = this.domains.get(host.toLowerCase()) ?? host;
    return { protocol, host: mapped, port, username, password, url: proxyUrl(protocol, username, password, mapped, port) };
  }

  private rename(c: Connection, username: string): Connection {
    return { ...c, username, url: proxyUrl(c.protocol, username, c.password, c.host, c.port) };
  }

  private created(raw: Raw, protocol: Protocol, idempotencyKey: string): Connection {
    if (!raw?.host || !raw.port || !raw.username || !raw.password) throw this.http.error('bad_response', { idempotencyKey });
    return this.connection(raw.protocol ? protocolOf(raw.protocol) : protocol, str(raw.host), num(raw.port), str(raw.username), str(raw.password));
  }

  private toProxy(row: Row, kind: Kind, billing: Billing): Proxy {
    const protocol = protocolOf(row.network);
    const status = num(row.status);
    return {
      tokenId: num(row.token_id ?? row.id), kind, billing, area: str(row.proxy_area), ip: str(row.ip_addr), line: kind === 'dynamic' ? lineOf(row.s) : null,
      datacenter: bool(row.is_data_center) || /data ?center/i.test(str(row.proxy_type)), status, active: status === 1 || status === 5,
      expiresAt: num(row.expired_on) || null, autoRenew: bool(row.is_auto_renew), trafficUsedBytes: num(row.traffic_usage), remark: str(row.remark), protocol,
      connection: row.username && row.passwd && row.host && row.port ? this.connection(protocol, str(row.host), num(row.port), str(row.username), str(row.passwd)) : null,
    };
  }

  private async *iterateProxies(kind: Kind, billing: Billing, username?: string): AsyncGenerator<Proxy> {
    let cursor: string | undefined;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const r = await this.listProxies({ kind, billing, activeOnly: false, page, pageSize: PAGE_SIZE, cursor, username });
      yield* r.proxies;
      if (!r.hasMore || !r.proxies.length) return;
      cursor = r.nextCursor ?? undefined;
    }
  }

  private async staticRow(id: number): Promise<Proxy> {
    for await (const proxy of this.iterateProxies('static', 'ip')) if (proxy.tokenId === id) return proxy;
    throw this.http.error('not_found', { detail: `static IP ${id}` });
  }

  private async choosePlan(o: { days?: number | undefined; paywayId?: number | undefined }, datacenter: boolean): Promise<Plan> {
    if (o.paywayId !== undefined) return { paywayId: this.id(o.paywayId, 'paywayId'), days: null, pricePtc: null };
    if (o.days === undefined) throw this.bad('days or paywayId');
    const prices = await this.getPrices();
    const plans = datacenter ? prices.static.datacenter : prices.static.residential;
    const plan = plans.filter(p => p.days === o.days && p.paywayId > 0).sort((a, b) => a.pricePtc - b.pricePtc)[0];
    if (!plan) throw this.bad(`days ${o.days}: ${[...new Set(plans.map(p => p.days))].join(', ')}`);
    return plan;
  }
}
