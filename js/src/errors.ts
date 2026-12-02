/** Errors carry a stable code and one plain-language next step. */

export type Lang = 'zh' | 'en';

export type ErrorCode =
  | 'no_key' | 'invalid_key' | 'bad_argument' | 'unauthorized' | 'account_not_linked' | 'not_found' | 'invalid_request' | 'conflict'
  | 'rate_limited' | 'insufficient_balance' | 'no_traffic_package' | 'ip_unavailable' | 'not_ready' | 'idempotency_conflict'
  | 'feature_unavailable' | 'service_unavailable' | 'state_conflict' | 'network' | 'timeout' | 'bad_response' | 'api_error';

type Text = { what: string; next: string };

const ZH: Record<ErrorCode, Text> = {
  no_key: { what: '没有传 API 密钥', next: '请到 proxy302.com 的「API 密钥」页创建密钥，再用 apiKey 传入' },
  invalid_key: { what: 'API 密钥格式不对', next: '格式是「密钥 ID:密钥」，或 p302_ 加 32 位字母、数字、_、-。请到 proxy302.com 的「API 密钥」页重新复制或新建密钥' },
  bad_argument: { what: '参数不对', next: '请按提示改正参数' },
  unauthorized: { what: 'API 密钥无效或已删除', next: '请到 proxy302.com 的「API 密钥」页核对或新建密钥' },
  account_not_linked: { what: '这个密钥还没有关联 Proxy302 账号', next: '请用 Proxy302 账号登录控制台重新创建密钥，仍不行请联系 Proxy302 客服' },
  not_found: { what: '没有找到这条记录', next: '请核对编号，并确认它属于当前账号' },
  invalid_request: { what: '请求参数没有通过校验', next: '请按接口返回的说明改正参数' },
  conflict: { what: '与现有设置冲突', next: '请刷新数据后再试' },
  rate_limited: { what: '请求太频繁', next: '请等一分钟再试' },
  insufficient_balance: { what: '余额不足', next: '请到 proxy302.com 充值' },
  no_traffic_package: { what: '这个档位没有可用的流量包', next: '请到 proxy302.com 购买流量包，或改用钱包按量计费' },
  ip_unavailable: { what: '这个地区暂时没有可用的 IP', next: '请换一个国家、州或城市，或稍后再试' },
  not_ready: { what: '连接还在准备', next: '请等 10 秒，用同一个 idempotencyKey 再调用一次' },
  idempotency_conflict: { what: '这个防重复编号已经用过，这次的参数和第一次不同', next: '请改回第一次的参数，或换一个新的 idempotencyKey' },
  feature_unavailable: { what: '这个功能暂未开放', next: '请联系 Proxy302 客服' },
  service_unavailable: { what: '服务暂时不可用', next: '请稍后再试，持续出现请联系 Proxy302 客服' },
  state_conflict: { what: '状态刚刚被别处改动', next: '请再调用一次' },
  network: { what: '连不上 Proxy302', next: '请检查网络后再试' },
  timeout: { what: 'Proxy302 没有在限定时间内回应', next: '请稍后再试' },
  bad_response: { what: 'Proxy302 返回了无法识别的内容', next: '请稍后再试，持续出现请联系 Proxy302 客服' },
  api_error: { what: '请求没有成功', next: '请看 apiMessage，或联系 Proxy302 客服' },
};

const EN: Record<ErrorCode, Text> = {
  no_key: { what: 'No API key', next: 'Create a key on the API keys page of proxy302.com and pass it as apiKey' },
  invalid_key: { what: 'The API key is malformed', next: 'It is <key id>:<secret>, or p302_ followed by 32 letters, digits, _ or -. Copy it again or create a new one on the API keys page of proxy302.com' },
  bad_argument: { what: 'Invalid argument', next: 'Fix the argument named above' },
  unauthorized: { what: 'The API key is wrong or was deleted', next: 'Check it or create a new one on the API keys page of proxy302.com' },
  account_not_linked: { what: 'This key is not linked to a Proxy302 account yet', next: 'Sign in to the Proxy302 console and create a new key, or contact Proxy302 support' },
  not_found: { what: 'Not found', next: 'Check the id and that it belongs to this account' },
  invalid_request: { what: 'The request was refused', next: 'Fix the field named in the message' },
  conflict: { what: 'This conflicts with the current settings', next: 'Refresh and try again' },
  rate_limited: { what: 'Too many requests', next: 'Wait a minute and try again' },
  insufficient_balance: { what: 'Insufficient balance', next: 'Top up at proxy302.com' },
  no_traffic_package: { what: 'No traffic package for this line', next: 'Buy one at proxy302.com or bill the wallet as you go' },
  ip_unavailable: { what: 'No IP is available for this place right now', next: 'Choose another country, state or city, or try later' },
  not_ready: { what: 'The connection is still being prepared', next: 'Wait 10 seconds and call again with the same idempotencyKey' },
  idempotency_conflict: { what: 'This idempotency key was already used with different parameters', next: 'Use the parameters of the first call, or a new idempotencyKey' },
  feature_unavailable: { what: 'This feature is not available', next: 'Contact Proxy302 support' },
  service_unavailable: { what: 'The service is temporarily unavailable', next: 'Try again later; contact Proxy302 support if it persists' },
  state_conflict: { what: 'The state was changed elsewhere a moment ago', next: 'Call again' },
  network: { what: 'Could not reach Proxy302', next: 'Check the network and try again' },
  timeout: { what: 'Proxy302 did not answer in time', next: 'Try again later' },
  bad_response: { what: 'Proxy302 returned an unexpected answer', next: 'Try again later; contact Proxy302 support if it persists' },
  api_error: { what: 'The request failed', next: 'See apiMessage, or contact Proxy302 support' },
};

/** After a purchase or renewal without an answer the order may have gone through. */
const UNSURE = {
  zh: '订单可能已经成功：请用同一个 idempotencyKey 再调用一次，不会重复扣款',
  en: 'The order may have gone through: call again with the same idempotencyKey, you are not charged twice',
};

export interface ErrorInfo {
  detail?: string | undefined;
  apiCode?: number | undefined;
  apiMessage?: string | undefined;
  httpStatus?: number | undefined;
  idempotencyKey?: string | undefined;
  lang?: Lang | undefined;
}

export class Proxy302Error extends Error {
  readonly code: ErrorCode;
  /** One sentence for the user: what to do next. */
  readonly nextStep: string;
  /** Envelope code and text of the API, for logs. */
  readonly apiCode: number | undefined;
  readonly apiMessage: string | undefined;
  readonly httpStatus: number | undefined;
  /** Set on purchases and renewals: call again with it and the order is not placed twice. */
  readonly idempotencyKey: string | undefined;

  constructor(code: ErrorCode, info: ErrorInfo = {}) {
    const lang = info.lang ?? 'zh';
    const text = (lang === 'en' ? EN : ZH)[code];
    const unsure = info.idempotencyKey && ['network', 'timeout', 'bad_response', 'service_unavailable'].includes(code);
    const next = unsure ? UNSURE[lang] : text.next;
    super(lang === 'en'
      ? `${text.what}${info.detail ? ` (${info.detail})` : ''}. ${next}.`
      : `${text.what}${info.detail ? `（${info.detail}）` : ''}，${next}。`);
    this.name = 'Proxy302Error';
    this.code = code;
    this.nextStep = next;
    this.apiCode = info.apiCode;
    this.apiMessage = info.apiMessage;
    this.httpStatus = info.httpStatus;
    this.idempotencyKey = info.idempotencyKey;
  }

  /** True when the same call can succeed later (purchases: with the same idempotencyKey). */
  get retryable(): boolean {
    return ['network', 'timeout', 'bad_response', 'service_unavailable', 'rate_limited', 'not_ready', 'state_conflict'].includes(this.code);
  }
}

/** Maps an API envelope (code, msg) to an error code. Business refusals share one envelope code, so the text decides. */
export function classify(apiCode: number | undefined, msg: string): ErrorCode {
  if (apiCode === 401) return 'unauthorized';
  if (/legacy MySQL identity/i.test(msg)) return 'account_not_linked';
  if (/^A matching prepaid traffic package is required|^No matching traffic package|^No unexpired traffic pool/i.test(msg)) return 'no_traffic_package';
  if (/insufficient\b.*\bbalance|balance insufficient/i.test(msg)) return 'insufficient_balance';
  if (/^Requested (static )?IP is unavailable|^No dynamic IP is available|^No fixed static traffic IP/i.test(msg)) return 'ip_unavailable';
  if (/credential is not ready/i.test(msg)) return 'not_ready';
  if (/idempotency conflict/i.test(msg)) return 'idempotency_conflict';
  if (/writes are not configured/i.test(msg)) return 'feature_unavailable';
  if (apiCode === 404) return 'not_found';
  if (apiCode === 400 || apiCode === 422) return 'invalid_request';
  if (apiCode === 409) return 'conflict';
  if (apiCode === 429) return 'rate_limited';
  if (apiCode === 503) return 'service_unavailable';
  return 'api_error';
}
