export type Protocol = 'http' | 'socks5';
/** budget = lower price per GB, by country; premium = by country, state, city and ISP. */
export type Line = 'budget' | 'premium';
export type SessionMode = 'sticky' | 'rotating';

export interface Area { id: number; name: string; code?: string | undefined; pid?: number | undefined }
export interface Isp { key: string; name: string }

export interface Account { uid: string; name: string; email: string; active: boolean }
export interface Balance { balancePtc: number; currency: string }

export interface StaticPlan { paywayId: number; days: number; pricePtc: number; name: string }
export interface Prices {
  usdPerPtc: number;
  dynamic: {
    payAsYouGo: Array<{ line: string; perGbPtc: number }>;
    packages: Array<{ line: string; gb: number; perGbPtc: number; totalPtc: number }>;
  };
  static: { residential: StaticPlan[]; datacenter: StaticPlan[] };
}

export interface Connection {
  protocol: Protocol;
  /** Your domain when entryDomains maps it. */
  host: string;
  port: number;
  username: string;
  password: string;
  /** protocol://username:password@host:port */
  url: string;
}

export interface Proxy {
  tokenId: number;
  kind: 'dynamic' | 'static';
  billing: 'traffic' | 'ip';
  /** "Country - State - City" */
  area: string;
  ip: string;
  line: Line | null;
  datacenter: boolean;
  status: number;
  active: boolean;
  /** Unix seconds; null = no end date. */
  expiresAt: number | null;
  autoRenew: boolean;
  trafficUsedBytes: number;
  remark: string;
  protocol: Protocol;
  connection: Connection | null;
}

export interface ProxyPage { total: number; page: number; hasMore: boolean; nextCursor: string | null; proxies: Proxy[] }

export interface DynamicOptions {
  /** Country name, two-letter code or id. */
  country: string | number;
  /** Premium line only. */
  state?: string | number | undefined;
  /** Premium line only; needs state. */
  city?: string | number | undefined;
  /** Premium line only: a key from listIsps. */
  isp?: string | undefined;
  /** Default: premium when state, city or isp is given, else budget. */
  line?: Line | undefined;
  protocol?: Protocol | undefined;
  /** sticky (default) keeps one IP; rotating gives a new IP on every new connection. */
  session?: SessionMode | undefined;
  /** Budget line, sticky only: minutes to keep one IP, 1-120. */
  sessionMinutes?: number | undefined;
  /** auto (default): traffic package first, wallet when there is none. */
  billing?: 'auto' | 'package' | 'wallet' | undefined;
}
export interface CreateDynamicOptions extends DynamicOptions {
  /** 8-100 letters, digits, _ or -. The same key returns the same proxy until it is deleted; generated when left out. */
  idempotencyKey?: string | undefined;
}
export interface GetDynamicOptions extends DynamicOptions {
  /** Default true. */
  createIfMissing?: boolean | undefined;
}
export interface DynamicProxy {
  tokenId: number;
  reused: boolean;
  /** Set when the proxy was created by this call. */
  billedFrom: 'traffic_package' | 'wallet' | null;
  area: string;
  line: Line;
  session: SessionMode;
  idempotencyKey: string | null;
  /** Ready to use: the session is in the username. */
  connection: Connection;
}

export interface BuyStaticOptions {
  country: string | number;
  state?: string | number | undefined;
  city?: string | number | undefined;
  /** Lease in days (a plan of getPrices), or pass paywayId. */
  days?: number | undefined;
  paywayId?: number | undefined;
  /** Default residential (static ISP). */
  type?: 'residential' | 'datacenter' | undefined;
  protocol?: Protocol | undefined;
  /** asia or us connection address; left out = automatic. Residential only. */
  entry?: 'asia' | 'us' | undefined;
  /** 8-128 letters, digits, _ or -. Generated when left out; save your own to repeat an order safely. */
  idempotencyKey?: string | undefined;
}
export interface StaticPurchase {
  tokenId: number;
  area: string;
  /** Known when the plan was chosen with days. */
  days: number | null;
  pricePtc: number | null;
  idempotencyKey: string;
  connection: Connection;
}

export interface RenewOptions {
  days?: number | undefined;
  paywayId?: number | undefined;
  autoRenew?: boolean | undefined;
  idempotencyKey?: string | undefined;
}
export interface Renewal { tokenId: number; orderId: string; expiresAt: number; days: number; replayed: boolean; idempotencyKey: string }

export interface RotateResult {
  /** Use these now: the next connection exits through a new IP. */
  connections: Array<{ tokenId: number; connection: Connection }>;
  results: Array<{ tokenId: number; rotatedSessions: number; note?: string | undefined }>;
  /** The plain username changes its sticky IP within this time. */
  applyWithinSeconds: number;
}

export interface Traffic {
  remainingBytes: number;
  pools: Array<{ id: number | string; name: string; usedBytes: number; totalBytes: number; expiresAt: number | null }>;
}
export interface Usage {
  startTime: number;
  endTime: number;
  days: string[];
  /** Bytes by category over the whole period. */
  totalBytes: Record<string, number>;
  /** Bytes by category and day, in the order of days. */
  dailyBytes: Record<string, number[]>;
}
