// 本机模拟接口，只给示例自测用：node mock-server.mjs（127.0.0.1:40300）
import http from 'node:http';

const proxy = { token_id: 9, username: 'demo', password: 'p@ss', host: 'proxy.proxy302.com', port: 2222, protocol: 'http' };
const routes = {
  'GET proxy/area/country': { data: [{ id: 233, name: 'United States', code: 'US' }, { id: 82, name: 'Germany', code: 'DE' }] },
  'GET user/users/me': { uid: 1, name: 'demo', email: '', is_use: 1 },
  'GET user/users/wallet': { balance: '20', currency: 'PTC' },
  'GET proxy/prices': { usd_per_ptc: 1, dynamic: { pay_as_you_go: [{ line: 'budget', per_gb_ptc: '1.5' }], packages: [] }, static: { residential: [{ payway_id: 83, days: 30, price_ptc: '7.99', name: '30 days' }], data_center: [] } },
  'GET proxy/tokens/dynamic/traffic': { data: [], total: 0, has_more: false },
  'POST proxy/api/proxy/dynamic/traffic': proxy,
  'POST proxy/api/proxy/static/ip': proxy,
};
http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  const data = routes[`${req.method} ${pathname.replace('/open_api/v3/', '')}`];
  res.setHeader('content-type', 'application/json');
  req.resume().on('end', () => res.end(JSON.stringify(data ? { code: 0, msg: 'success', data } : { code: 404, msg: 'Not found', data: null })));
}).listen(40300, '127.0.0.1', () => console.log('http://127.0.0.1:40300'));
