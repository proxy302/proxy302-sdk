import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Proxy302, Proxy302Error, VERSION, newIdempotencyKey, proxyUrl } from 'proxy302-sdk';

const P302 = `p302_${'aB3_-xyz'.repeat(4)}`;
const COUNTRIES = [{ id: 14, name: 'Australia', code: 'AU' }, { id: 182, name: 'Russia', code: 'RU' }, { id: 233, name: 'United States', code: 'US' }, { id: 232, name: 'United Kingdom', code: 'GB' }];
const STATES = [{ id: 9, name: 'California', pid: 233 }, { id: 10, name: 'Texas', pid: 233 }];
const CITIES = [{ id: 77, name: 'Los Angeles', pid: 9 }];
const PRICES = {
  usd_per_ptc: 1, dynamic: { pay_as_you_go: [{ line: 'budget', per_gb_ptc: '1.5' }], packages: [{ line: 'budget', gb: 50, per_gb_ptc: '1.42', total_ptc: '71' }] },
  static: { residential: [{ payway_id: 83, days: 30, price_ptc: '7.99', name: '30 days' }, { payway_id: 81, days: 7, price_ptc: '3.5', name: '7 days' }], data_center: [{ payway_id: 41, days: 30, price_ptc: '3.99', name: '30 days' }] },
};
const CREATED = { token_id: 9, username: 'uu', password: 'p@p', host: 'proxy.proxy302.com', port: 2222, protocol: 'http' };
const row = (o) => ({ token_id: 7, username: 'uu', passwd: 'pp', host: 'proxy.proxy302.com', port: 2222, proxy_area: 'United States - - ', network: 'http', status: 5, s: 3, traffic_usage: '1024', ...o });
const reply = (data, code = 0, msg = 'success') => new Response(JSON.stringify({ code, msg, data }), { status: 200 });
const areas = (rows) => (u) => {
  const name = u.searchParams.get('name')?.toLowerCase();
  const pid = u.searchParams.get('pid');
  return { data: rows.filter(r => (!name || r.name.toLowerCase().includes(name)) && (!pid || String(r.pid) === pid)) };
};
class Fail { constructor(code, msg) { this.code = code; this.msg = msg; } }

/** Fake API: routes are "METHOD path" -> (url, body) => data, a Fail, or a Response. */
function setup(routes = {}, options = {}) {
  const calls = [];
  const all = {
    'GET proxy/area/country': areas(COUNTRIES), 'GET proxy/area/state': areas(STATES), 'GET proxy/area/city': areas(CITIES), 'GET proxy/prices': () => PRICES,
    'GET proxy/tokens/dynamic/traffic': () => ({ data: [], total: 0 }), 'GET proxy/tokens/static/ip': () => ({ data: [], total: 0 }), 'GET proxy/tokens/static/traffic': () => ({ data: [], total: 0 }),
    ...routes,
  };
  const fetchImpl = async (u, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const route = `${init.method} ${u.pathname.replace('/open_api/v3/', '')}`;
    calls.push({ route, url: String(u), headers: init.headers, body });
    if (!all[route]) return reply(null, 404, 'Not found');
    const out = await all[route](u, body, init);
    return out instanceof Response ? out : out instanceof Fail ? reply(null, out.code, out.msg) : reply(out);
  };
  const sdk = new Proxy302({ apiKey: 'a:b', fetchImpl, retryDelayMs: 1, ...options });
  return { sdk, calls, posts: () => calls.filter(c => !c.route.startsWith('GET')) };
}
const rejects = (p, code, check) => assert.rejects(p, (e) => {
  assert.ok(e instanceof Proxy302Error, String(e));
  assert.equal(e.code, code, e.message);
  check?.(e);
  return true;
});

describe('key and transport', () => {
  it('builds the authorization header', async () => {
    const basic = `Basic ${Buffer.from('a:b').toString('base64')}`;
    for (const [options, want] of [[{ apiKey: 'a:b' }, basic], [{ apiKey: 'a', apiSecret: 'b' }, basic], [{ apiKey: basic }, basic], [{ apiKey: P302 }, `Bearer ${P302}`], [{ apiKey: ` Bearer ${P302} ` }, `Bearer ${P302}`]]) {
      const { sdk, calls } = setup({ 'GET user/users/me': () => ({ uid: 1 }) }, options);
      await sdk.getAccount();
      assert.equal(calls[0].headers.authorization, want);
      assert.equal(calls[0].headers['x-proxy302-client'], `proxy302-sdk-js/${VERSION}`);
      assert.equal(calls[0].url, 'https://proxy302.com/open_api/v3/user/users/me');
    }
  });
  it('refuses missing or malformed keys, plain http and bad entry domains', () => {
    const code = (o) => { try { new Proxy302(o); return null; } catch (e) { return e.code; } };
    assert.equal(code({}), 'no_key');
    assert.equal(code({ apiKey: 'short' }), 'invalid_key');
    for (const apiKey of ['p302_', 'p302_abc', P302.slice(0, -1), `${P302}x`, `${P302.slice(0, -1)}.`, `${P302}:secret`, `Bearer ${P302}x`, 'Bearer abc', `P302_${P302.slice(5)}`]) assert.equal(code({ apiKey }), 'invalid_key', apiKey);
    try { new Proxy302({ apiKey: 'p302_topsecret' }); } catch (e) { assert.match(e.message, /API 密钥」页/); assert.doesNotMatch(e.message, /topsecret/); }
    assert.equal(code({ apiKey: 'a:b', baseUrl: 'http://proxy302.com' }), 'bad_argument');
    assert.equal(code({ apiKey: 'a:b', baseUrl: 'http://127.0.0.1:40001' }), null);
    for (const to of ['https://ip.tool.com', 'ip.tool.com:2222', '']) assert.equal(code({ apiKey: 'a:b', entryDomains: { 'proxy.proxy302.com': to } }), 'bad_argument');
  });
  it('repeats queries after a network failure', async () => {
    let n = 0;
    const { sdk } = setup({ 'GET user/users/wallet': () => { n += 1; if (n === 1) throw new TypeError('fetch failed'); if (n === 2) return new Response('bad gateway', { status: 502 }); return { balance: '12.345', currency: 'PTC' }; } });
    assert.deepEqual(await sdk.getBalance(), { balancePtc: 12.345, currency: 'PTC' });
    assert.equal(n, 3);
    const dead = setup({ 'GET user/users/wallet': () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); } });
    await rejects(dead.sdk.getBalance(), 'network', e => assert.match(e.message, /ECONNRESET/));
    assert.equal(dead.calls.length, 3);
  });
  it('does not repeat refused queries', async () => {
    const { sdk, calls } = setup({ 'GET user/users/wallet': () => new Fail(422, 'bad') });
    await rejects(sdk.getBalance(), 'invalid_request');
    assert.equal(calls.length, 1);
  });
  it('times out', async () => {
    const hang = (_u, _b, init) => new Promise((_, no) => { const t = setTimeout(() => {}, 1000); init.signal.addEventListener('abort', () => { clearTimeout(t); no(init.signal.reason); }); });
    const { sdk } = setup({ 'GET user/users/wallet': hang }, { timeoutMs: 20, queryRetries: 0 });
    await rejects(sdk.getBalance(), 'timeout');
  });
  it('maps refusals to codes with a next step', async () => {
    for (const [apiCode, msg, code] of [
      [401, 'invalid API credential', 'unauthorized'], [50301, 'Insufficient legacy balance', 'insufficient_balance'], [50301, 'Dynamic IP spendable balance insufficient', 'insufficient_balance'],
      [50301, 'proxy tokens requires a legacy MySQL identity', 'account_not_linked'], [50301, 'Requested static IP is unavailable', 'ip_unavailable'],
      [50301, 'Gateway bridge credential is not ready; retry the same generation key', 'not_ready'], [50301, 'Renewal idempotency conflict', 'idempotency_conflict'], [50301, 'Generation idempotency conflict', 'idempotency_conflict'],
      [50301, 'Legacy token lifecycle writes are not configured', 'feature_unavailable'], [404, 'Token not found', 'not_found'], [50301, 'something else', 'api_error'],
    ]) {
      const { sdk } = setup({ 'GET user/users/me': () => new Fail(apiCode, msg) });
      await rejects(sdk.getAccount(), code, (e) => { assert.equal(e.apiCode, apiCode); assert.equal(e.apiMessage, msg); assert.ok(e.nextStep); });
    }
    const low = setup({ 'GET user/users/me': () => new Fail(50301, 'Insufficient legacy balance') });
    await rejects(low.sdk.getAccount(), 'insufficient_balance', e => assert.equal(e.message, '余额不足，请到 proxy302.com 充值。'));
    const en = setup({ 'GET user/users/me': () => new Response('', { status: 401 }) }, { lang: 'en' });
    await rejects(en.sdk.getAccount(), 'unauthorized', e => assert.match(e.message, /API keys page/));
  });
  it('never puts the key into errors', async () => {
    const { sdk } = setup({ 'GET user/users/me': () => new Fail(401, 'no') }, { apiKey: 'keyid:topsecret' });
    await rejects(sdk.getAccount(), 'unauthorized', e => assert.doesNotMatch(`${e.stack}${JSON.stringify(e)}`, /topsecret/));
  });
});

describe('account, places and prices', () => {
  it('reads the account and the places', async () => {
    const { sdk } = setup({ 'GET user/users/me': () => ({ name: 'n', email: 'e', uid: 5, is_use: 1 }), 'GET proxy/isp/catalog': () => ({ data: [{ country_id: 233, key: 'comcast', label: 'Comcast' }] }) });
    assert.deepEqual(await sdk.getAccount(), { uid: '5', name: 'n', email: 'e', active: true });
    assert.equal((await sdk.listCountries('united')).length, 2);
    assert.deepEqual((await sdk.listStates('US')).map(s => s.name), ['California', 'Texas']);
    assert.deepEqual(await sdk.listCities(9), [{ id: 77, name: 'Los Angeles', pid: 9 }]);
    assert.deepEqual(await sdk.listIsps('US'), [{ key: 'comcast', name: 'Comcast' }]);
  });
  it('finds a country by name, code or id and explains ambiguity', async () => {
    const { sdk, calls } = setup();
    for (const c of ['US', 'united states', 233, '233']) { calls.length = 0; await sdk.listStates(c); assert.match(calls.at(-1).url, /pid=233/); }
    calls.length = 0; await sdk.listStates('uk'); assert.match(calls.at(-1).url, /pid=232/);
    await rejects(sdk.listStates('united'), 'bad_argument', e => assert.match(e.message, /United States \(233\)/));
    await rejects(sdk.listStates('zz'), 'bad_argument');
    await rejects(sdk.listStates(99999), 'bad_argument');
  });
  it('reads prices as numbers', async () => {
    const p = await setup().sdk.getPrices();
    assert.deepEqual(p.dynamic.payAsYouGo, [{ line: 'budget', perGbPtc: 1.5 }]);
    assert.deepEqual(p.static.datacenter, [{ paywayId: 41, days: 30, pricePtc: 3.99, name: '30 days' }]);
  });
});

describe('dynamic proxies', () => {
  it('reuses only the same line, place and protocol', async () => {
    const rows = [row({ token_id: 1, username: 'prem', s: '1' }), row({ token_id: 2, username: 'city', proxy_area: 'United States - California - Los Angeles' }),
      row({ token_id: 3, username: 'dead', status: 3 }), row({ token_id: 4, username: 'sock', network: 'socket', port: 3333 }), row({ token_id: 5, username: 'budg' })];
    const { sdk, posts } = setup({ 'GET proxy/tokens/dynamic/traffic': () => ({ data: rows }) });
    const sticky = await sdk.getDynamicProxy({ country: 'US' });
    assert.equal(sticky.reused, true); assert.equal(sticky.tokenId, 5);
    assert.match(sticky.connection.url, /^http:\/\/budg-session-[0-9a-f]{12}:pp@proxy\.proxy302\.com:2222$/);
    assert.equal((await sdk.getDynamicProxy({ country: 233, session: 'rotating' })).connection.username, 'budg-country-us');
    assert.match((await sdk.getDynamicProxy({ country: 'US', sessionMinutes: 60 })).connection.username, /^budg-session-[0-9a-f]{12}-sessTime-60$/);
    assert.equal((await sdk.getDynamicProxy({ country: 'US', line: 'premium' })).tokenId, 1);
    const socks = await sdk.getDynamicProxy({ country: 'US', protocol: 'socks5' });
    assert.equal(socks.tokenId, 4); assert.match(socks.connection.url, /^socks5:.*:3333$/);
    assert.equal(posts().length, 0);
    await rejects(sdk.getDynamicProxy({ country: 'GB', createIfMissing: false }), 'not_found');
  });
  it('looks through all pages, with cursor when there is one', async () => {
    const pages = { 1: { data: [row({ token_id: 1, s: 1 })], has_more: true, next_cursor: 'c2' }, c2: { data: [row({ token_id: 2 })], has_more: false } };
    const { sdk } = setup({ 'GET proxy/tokens/dynamic/traffic': u => pages[u.searchParams.get('cursor') ?? u.searchParams.get('page')] });
    assert.equal((await sdk.getDynamicProxy({ country: 'US' })).tokenId, 2);
  });
  it('creates one when there is none, on the wallet without a traffic package', async () => {
    const create = (_u, b) => (b.billing_mode === 'payg_wallet' ? CREATED : new Fail(50301, 'A matching prepaid traffic package is required for the bridge'));
    const { sdk, posts } = setup({ 'POST proxy/api/proxy/dynamic/traffic': create });
    const r = await sdk.getDynamicProxy({ country: 'US' });
    assert.equal(r.reused, false); assert.equal(r.billedFrom, 'wallet'); assert.equal(r.tokenId, 9);
    assert.match(r.connection.url, /^http:\/\/uu-session-[0-9a-f]{12}:p%40p@proxy\.proxy302\.com:2222$/);
    const base = { s: 3, protocol: 'http', country_id: 233, state_id: 0, city_id: 0 };
    assert.deepEqual(posts().map(p => p.body), [{ ...base, idempotency_key: 'sdk-233-0-0-http-budget' }, { ...base, billing_mode: 'payg_wallet', idempotency_key: 'sdk-233-0-0-http-budget-payg' }]);
    await rejects(sdk.getDynamicProxy({ country: 'US', billing: 'package' }), 'no_traffic_package');
  });
  it('gives each user an own proxy by key and never reuses others', async () => {
    const { sdk, calls, posts } = setup({ 'GET proxy/tokens/dynamic/traffic': () => ({ data: [row({})] }), 'POST proxy/api/proxy/dynamic/traffic': () => CREATED });
    const r = await sdk.createDynamicProxy({ country: 'US', session: 'rotating', idempotencyKey: 'user-42-us' });
    assert.equal(r.tokenId, 9); assert.equal(r.connection.username, 'uu-country-us');
    assert.equal(posts()[0].body.idempotency_key, 'user-42-us');
    assert.equal(calls.some(c => c.route.includes('tokens')), false);
    await rejects(sdk.createDynamicProxy({ country: 'US', idempotencyKey: 'short' }), 'bad_argument');
  });
  it('one key: same proxy, conflict with other parameters, a new proxy after deletion', async () => {
    // Like the backend: found by key among proxies that are not deleted; other parameters are refused.
    const byKey = new Map();
    let next = 100;
    const generate = (_u, { idempotency_key: key, ...params }) => {
      const want = JSON.stringify(params);
      if (byKey.has(key) && byKey.get(key).want !== want) return new Fail(50301, 'Generation idempotency conflict');
      if (!byKey.has(key)) byKey.set(key, { want, id: next++ });
      return { ...CREATED, token_id: byKey.get(key).id };
    };
    const { sdk, posts } = setup({ 'POST proxy/api/proxy/dynamic/traffic': generate });
    const base = { country: 'US', billing: 'wallet', idempotencyKey: 'user-42-us' };
    const first = await sdk.createDynamicProxy(base);
    assert.equal(posts()[0].body.idempotency_key, 'user-42-us'); assert.equal(posts()[0].body.billing_mode, 'payg_wallet');
    assert.equal((await sdk.createDynamicProxy(base)).tokenId, first.tokenId);
    assert.equal((await sdk.createDynamicProxy({ ...base, session: 'rotating' })).tokenId, first.tokenId);
    const before = posts().length;
    for (const other of [{ country: 'GB' }, { protocol: 'socks5' }, { billing: 'package' }]) {
      await rejects(sdk.createDynamicProxy({ ...base, ...other }), 'idempotency_conflict', (e) => {
        assert.equal(e.apiMessage, 'Generation idempotency conflict'); assert.equal(e.idempotencyKey, 'user-42-us'); assert.equal(e.retryable, false); assert.match(e.nextStep, /改回第一次的参数，或换一个新的 idempotencyKey/);
      });
    }
    assert.equal(posts().length, before + 3);
    const city = { ...base, state: 'California', idempotencyKey: 'user-42-ca' };
    await sdk.createDynamicProxy(city);
    await rejects(sdk.createDynamicProxy({ ...city, session: 'rotating' }), 'idempotency_conflict');
    byKey.delete('user-42-us');
    assert.notEqual((await sdk.createDynamicProxy(base)).tokenId, first.tokenId);
  });
  it('targets state, city and ISP on the premium line', async () => {
    const { sdk, posts } = setup({ 'POST proxy/api/proxy/dynamic/traffic': () => CREATED, 'GET proxy/isp/catalog': () => ({ data: [{ key: 'comcast', label: 'Comcast' }] }) });
    const r = await sdk.createDynamicProxy({ country: 'US', state: 'California', city: 'Los Angeles', session: 'rotating' });
    assert.equal(r.line, 'premium'); assert.equal(r.connection.username, 'uu');
    assert.deepEqual((({ idempotency_key, ...b }) => b)(posts()[0].body), { s: 1, protocol: 'http', country_id: 233, state_id: 9, city_id: 77, session_mode: 'rotating' });
    await sdk.getDynamicProxy({ country: 'US', isp: 'Comcast' });
    assert.deepEqual(posts()[1].body, { s: 1, protocol: 'http', country_id: 233, state_id: 0, city_id: 0, isp: 'comcast', idempotency_key: 'sdk-233-0-0-http-premium-comcast' });
    await rejects(sdk.getDynamicProxy({ country: 'US', isp: 'verizon' }), 'bad_argument', e => assert.match(e.message, /comcast/));
    for (const bad of [{ state: 'California', line: 'budget' }, { city: 'Los Angeles' }, { sessionMinutes: 10, line: 'premium' }, { sessionMinutes: 10, session: 'rotating' }, { sessionMinutes: 500 }, { protocol: 'ftp' }, { session: 'x' }, { billing: 'x' }]) await rejects(sdk.createDynamicProxy({ country: 'US', ...bad }), 'bad_argument');
  });
  it('does not repeat a creation by itself', async () => {
    const { sdk, posts } = setup({ 'POST proxy/api/proxy/dynamic/traffic': () => new Fail(50301, 'Gateway bridge credential is not ready; retry the same generation key') });
    await rejects(sdk.createDynamicProxy({ country: 'US', idempotencyKey: 'user-42-us' }), 'not_ready', (e) => { assert.equal(e.idempotencyKey, 'user-42-us'); assert.equal(e.retryable, true); });
    assert.equal(posts().length, 1);
  });
  it('rotates: fresh session at once, reset by override', async () => {
    const { sdk, posts } = setup({ 'GET proxy/tokens/dynamic/traffic': () => ({ data: [row({ network: 'socket' })] }), 'POST proxy/sessions': () => ({ results: [{ token_id: '7', rotated_sessions: 1 }], apply_within_seconds: 150 }) });
    const r = await sdk.rotateIp([7, 7]);
    assert.match(r.connections[0].connection.url, /^socks5:\/\/uu-session-[0-9a-f]{12}:pp@/);
    assert.deepEqual(r.results, [{ tokenId: 7, rotatedSessions: 1 }]); assert.equal(r.applyWithinSeconds, 150);
    assert.equal(posts()[0].headers['x-http-method-override'], 'DELETE'); assert.deepEqual(posts()[0].body, { token_ids: [7] });
  });
  it('rotates one by one when a rotating proxy is among them', async () => {
    const reset = (_u, b) => (b.token_ids.includes(8) ? new Fail(422, 'Token 8 has no sticky session segment to rotate') : { results: b.token_ids.map(id => ({ token_id: String(id), rotated_sessions: 1 })), apply_within_seconds: 150 });
    const { sdk } = setup({ 'GET proxy/tokens/dynamic/traffic': () => ({ data: [row({}), row({ token_id: 8 })] }), 'POST proxy/sessions': reset });
    const r = await sdk.rotateIp([7, 8]);
    assert.equal(r.connections.length, 2);
    assert.deepEqual(r.results.map(x => [x.tokenId, x.rotatedSessions]), [[7, 1], [8, 0]]); assert.match(r.results[1].note, /no sticky session/);
    await rejects(sdk.rotateIp([]), 'bad_argument');
  });
});

describe('static IPs', () => {
  it('buys by days with the given key', async () => {
    const { sdk, posts } = setup({ 'POST proxy/api/proxy/static/ip': () => ({ ...CREATED, port: 3333, protocol: 'socks5', is_static: true }) });
    const r = await sdk.buyStaticIp({ country: 'US', days: 30, protocol: 'socks5', entry: 'us', idempotencyKey: 'order-0001' });
    assert.deepEqual(posts()[0].body, { protocol: 'socks5', country_id: 233, state_id: 0, city_id: 0, payway_id: 83, is_data_center: false, entry: 'us', idempotency_key: 'order-0001' });
    assert.equal(r.pricePtc, 7.99); assert.equal(r.days, 30); assert.equal(r.idempotencyKey, 'order-0001');
    assert.equal(r.connection.url, 'socks5://uu:p%40p@proxy.proxy302.com:3333');
    await sdk.buyStaticIp({ country: 'US', days: 30, type: 'datacenter' });
    assert.equal(posts()[1].body.payway_id, 41); assert.match(posts()[1].body.idempotency_key, /^sdk-buy-[0-9a-f]{24}$/);
    await rejects(sdk.buyStaticIp({ country: 'US', days: 31 }), 'bad_argument', e => assert.match(e.message, /30, 7/));
    await rejects(sdk.buyStaticIp({ country: 'US' }), 'bad_argument');
    assert.equal(posts().length, 2);
  });
  it('never repeats a purchase or a renewal; the error carries the key', async () => {
    const drop = () => { throw new TypeError('fetch failed'); };
    const { sdk, posts } = setup({ 'POST proxy/api/proxy/static/ip': drop, 'POST proxy/token/renew/5': () => new Response('x', { status: 502 }) });
    await rejects(sdk.buyStaticIp({ country: 'US', paywayId: 83 }), 'network', (e) => { assert.match(e.idempotencyKey, /^sdk-buy-/); assert.match(e.message, /同一个 idempotencyKey/); });
    await rejects(sdk.renewStaticIp(5, { paywayId: 83, autoRenew: false, idempotencyKey: 'renew-0001' }), 'service_unavailable', e => assert.equal(e.idempotencyKey, 'renew-0001'));
    assert.equal(posts().length, 2);
  });
  it('renews with a plan of the right family', async () => {
    const list = { data: [row({ token_id: 5, status: 1, proxy_type: 'Staticdata center', network: 'http' }), row({ token_id: 6, status: 1, proxy_type: 'Staticresidential', is_auto_renew: 1 })] };
    const renewed = (id) => () => ({ token_id: id, order_id: '778812', expires_at: 1795132800, days: 30, replayed: false });
    const { sdk, posts } = setup({ 'GET proxy/tokens/static/ip': () => list, 'POST proxy/token/renew/5': renewed('5'), 'POST proxy/token/renew/6': renewed('6') });
    const r = await sdk.renewStaticIp(5, { days: 30, autoRenew: false, idempotencyKey: 'renew-0001' });
    assert.deepEqual(r, { tokenId: 5, orderId: '778812', expiresAt: 1795132800, days: 30, replayed: false, idempotencyKey: 'renew-0001' });
    assert.deepEqual(posts()[0].body, { payway_id: 41, idempotency_key: 'renew-0001', is_auto_renew: false });
    await sdk.renewStaticIp(6, { days: 30 });
    assert.equal(posts()[1].body.payway_id, 83);
    // Left out, the API would switch auto-renewal off; the SDK sends the current setting instead.
    assert.equal(posts()[1].body.is_auto_renew, true);
    await rejects(sdk.renewStaticIp(99, { days: 30 }), 'not_found');
  });
  it('turns auto-renewal on and off, toggling only when needed', async () => {
    let state = 1;
    const { sdk, posts } = setup({ 'GET proxy/tokens/static/ip': () => ({ data: [row({ token_id: 5, status: 1, is_auto_renew: state })] }), 'PUT proxy/token/renew/5': () => { state = state ? 0 : 1; return { token_id: '5', is_auto_renew: !!state }; } });
    assert.deepEqual(await sdk.setAutoRenew(5, true), { tokenId: 5, autoRenew: true, changed: false });
    assert.equal(posts().length, 0);
    assert.deepEqual(await sdk.setAutoRenew(5, false), { tokenId: 5, autoRenew: false, changed: true });
    assert.deepEqual(await sdk.setAutoRenew(5, true), { tokenId: 5, autoRenew: true, changed: true });
    const raced = setup({ 'GET proxy/tokens/static/ip': () => ({ data: [row({ token_id: 5, is_auto_renew: null })] }), 'PUT proxy/token/renew/5': () => ({ is_auto_renew: false }) });
    await rejects(raced.sdk.setAutoRenew(5, true), 'state_conflict');
  });
});

describe('my proxies, traffic, entry domains', () => {
  it('lists with the active state of each billing', async () => {
    const { sdk, calls } = setup({ 'GET proxy/tokens/static/ip': () => ({ data: [row({ token_id: 5, status: 1, ip_addr: '203.0.113.9', expired_on: 1795132800, is_auto_renew: 1 })], total: 1, page: 1, has_more: false, next_cursor: null }) });
    const r = await sdk.listProxies();
    assert.equal(r.total, 1); assert.equal(r.nextCursor, null);
    assert.equal(r.proxies[0].ip, '203.0.113.9'); assert.equal(r.proxies[0].expiresAt, 1795132800); assert.equal(r.proxies[0].autoRenew, true); assert.equal(r.proxies[0].line, null);
    await sdk.listProxies({ kind: 'dynamic' }); await sdk.listProxies({ kind: 'dynamic', activeOnly: false });
    assert.deepEqual(calls.map(c => new URL(c.url).searchParams.get('status')), ['1', '5', null]);
  });
  it('reads remaining traffic and usage', async () => {
    const { sdk, calls } = setup({
      'GET proxy/traffic/pool/remaining': () => ({ remaining_traffic: '1073741824', traffic_pools: [{ id: 1, en_name: 'Budget', current_cost_traffic: '10', total_traffic: '20', expired_on: null }] }),
      'GET proxy/traffic/consume/log/summary': () => ({ keys: ['2026-11-30'], summary: { dynamic: '5' }, values: { dynamic: ['5'] } }),
      'GET proxy/tokens/dynamic/traffic': u => ({ data: u.searchParams.get('text') === 'uu' ? [row({})] : [] }),
    });
    assert.deepEqual(await sdk.getTraffic(), { remainingBytes: 1073741824, pools: [{ id: 1, name: 'Budget', usedBytes: 10, totalBytes: 20, expiresAt: null }] });
    const u = await sdk.getUsage({ startTime: 1000, endTime: 2000 });
    assert.deepEqual(u, { startTime: 1000, endTime: 2000, days: ['2026-11-30'], totalBytes: { dynamic: 5 }, dailyBytes: { dynamic: [5] } });
    assert.match(calls[1].url, /start_time=1000&end_time=2000/);
    await rejects(sdk.getUsage({ days: 32 }), 'bad_argument');
    assert.deepEqual(await sdk.getProxyUsage(7, { username: 'uu' }), { tokenId: 7, usedBytes: 1024 });
    await rejects(sdk.getProxyUsage(7, { username: 'nobody' }), 'not_found');
  });
  it('replaces only the host name, everywhere', async () => {
    const { sdk } = setup({
      'GET proxy/tokens/dynamic/traffic': () => ({ data: [row({ host: 'Proxy.Proxy302.com' })] }), 'GET proxy/tokens/static/ip': () => ({ data: [row({ token_id: 5, status: 1, host: 'us.proxy302.com' })] }),
      'POST proxy/api/proxy/static/ip': () => CREATED, 'POST proxy/api/proxy/dynamic/traffic': () => CREATED, 'POST proxy/sessions': () => ({ results: [], apply_within_seconds: 1 }),
    }, { entryDomains: { 'proxy.proxy302.com': 'ip.tool.example' } });
    const got = [
      (await sdk.getDynamicProxy({ country: 'US' })).connection, (await sdk.createDynamicProxy({ country: 'US' })).connection, (await sdk.buyStaticIp({ country: 'US', days: 7 })).connection,
      (await sdk.rotateIp(7)).connections[0].connection, (await sdk.getProxy(7)).connection, (await sdk.listProxies({ kind: 'dynamic' })).proxies[0].connection,
    ];
    for (const c of got) { assert.equal(c.host, 'ip.tool.example'); assert.equal(c.port, 2222); assert.match(c.url, /@ip\.tool\.example:2222$/); }
    assert.equal(got[2].url, 'http://uu:p%40p@ip.tool.example:2222');
    assert.equal((await sdk.getProxy(5)).connection.host, 'us.proxy302.com');
  });
  it('helpers', () => {
    assert.equal(proxyUrl('http', 'u', 'p@ss', 'h', 2222), 'http://u:p%40ss@h:2222');
    assert.match(newIdempotencyKey('order'), /^order-[0-9a-f]{24}$/);
  });
});
