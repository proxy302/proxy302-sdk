// 选国家 → 看价格 → 建动态代理（免费创建，用流量才计费）或买 1 个静态 IP → 打印连接串
// PROXY302_API_KEY="<key id>:<secret>" node index.mjs US          建动态代理
// PROXY302_API_KEY="<key id>:<secret>" node index.mjs US --buy    买 1 个静态 IP（从钱包扣款）
import { Proxy302, Proxy302Error, newIdempotencyKey } from 'proxy302-sdk';

const country = process.argv[2] ?? 'US';
const buy = process.argv.includes('--buy');
const DAYS = 30;

try {
  const sdk = new Proxy302({
    apiKey: process.env.PROXY302_API_KEY,
    ...(process.env.PROXY302_BASE_URL ? { baseUrl: process.env.PROXY302_BASE_URL } : {}),
    // entryDomains: { 'proxy.proxy302.com': 'ip.your-domain.com' },
  });

  const countries = await sdk.listCountries();
  console.log(`${countries.length} 个国家和地区，例如 ${countries.slice(0, 3).map(c => `${c.name} (${c.code})`).join('、')}`);

  const prices = await sdk.getPrices();
  console.log('动态（PTC/GB）：', prices.dynamic.payAsYouGo.map(p => `${p.line} ${p.perGbPtc}`).join('、'));
  console.log('静态住宅（PTC）：', prices.static.residential.map(p => `${p.days} 天 ${p.pricePtc}`).join('、'));
  console.log('钱包余额（PTC）：', (await sdk.getBalance()).balancePtc);

  if (buy) {
    const idempotencyKey = newIdempotencyKey('order'); // 正式接入时先把它和订单一起存库，再下单
    const ip = await sdk.buyStaticIp({ country, days: DAYS, idempotencyKey });
    console.log(`已购买静态 IP ${ip.tokenId}：`, ip.connection.url);
  } else {
    const proxy = await sdk.createDynamicProxy({ country, billing: 'wallet', idempotencyKey: `demo-user-1-${country.toLowerCase()}` });
    console.log(`动态代理 ${proxy.tokenId}：`, proxy.connection.url);
  }
} catch (e) {
  if (!(e instanceof Proxy302Error)) throw e;
  console.error(`[${e.code}] ${e.message}`, e.idempotencyKey ? `idempotencyKey: ${e.idempotencyKey}` : '');
  process.exitCode = 1;
}
