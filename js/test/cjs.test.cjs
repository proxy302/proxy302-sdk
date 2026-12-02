const assert = require('node:assert/strict');
const http = require('node:http');
const { it } = require('node:test');
const { Proxy302, Proxy302Error } = require('proxy302-sdk');

it('works from CommonJS with the built-in fetch over a real socket', async () => {
  const seen = [];
  const server = http.createServer((req, res) => { seen.push([req.method, req.url, req.headers.authorization]); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ code: 0, msg: 'success', data: { balance: '3', currency: 'PTC' } })); });
  let port = 40100;
  await new Promise((ok, no) => { server.on('error', e => (e.code === 'EADDRINUSE' && port < 40120 ? server.listen(++port, '127.0.0.1') : no(e))); server.listen(port, '127.0.0.1', ok); });
  try {
    const sdk = new Proxy302({ apiKey: 'a:b', baseUrl: `http://127.0.0.1:${port}` });
    assert.equal((await sdk.getBalance()).balancePtc, 3);
    assert.deepEqual(seen, [['GET', '/open_api/v3/user/users/wallet', 'Basic YTpi']]);
  } finally { server.closeAllConnections(); server.close(); }
  assert.throws(() => new Proxy302({}), Proxy302Error);
});
