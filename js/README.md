# proxy302-sdk

Official [Proxy302](https://proxy302.com) SDK for Node.js: add residential proxies to your own product. For Node.js 18+, your backend, and the Electron main process. No dependencies, ESM and CommonJS, types included.

The API key is your wallet: keep it on your server. Never ship it in a client, a web page or an Electron renderer.

```bash
npm install proxy302-sdk
```

```js
import { Proxy302 } from 'proxy302-sdk';

const sdk = new Proxy302({ apiKey: process.env.PROXY302_API_KEY, lang: 'en' }); // "<key id>:<secret>"

console.log(await sdk.getBalance());
const proxy = await sdk.getDynamicProxy({ country: 'US' });
console.log(proxy.connection.url); // http://user:pass@host:port
```

## Methods

| Method | What it does |
| --- | --- |
| `getAccount()`, `getBalance()` | Account and wallet (PTC, 1 PTC = US$1) |
| `listCountries(name?)`, `listStates(country)`, `listCities(stateId)`, `listIsps(country)` | Places you can choose |
| `getPrices()` | Prices for this account: per GB, traffic packages, static IP plans |
| `getDynamicProxy({ country, ... })` | A ready connection: reuses a matching proxy of the account, or creates one |
| `createDynamicProxy({ country, idempotencyKey, ... })` | One proxy per end user: the same key returns the same proxy until it is deleted |
| `rotateIp(tokenIds)` | New IP for sticky dynamic proxies |
| `buyStaticIp({ country, days, ... })` | Buys one static IP (charges the wallet) |
| `renewStaticIp(tokenId, { days, ... })`, `setAutoRenew(tokenId, on)` | Renewal (charges the wallet), auto-renewal on or off |
| `listProxies({ kind, ... })`, `getProxy(tokenId)` | My proxies |
| `getTraffic()`, `getUsage({ days })`, `getProxyUsage(tokenId)` | Remaining traffic, usage per day, usage of one proxy |
| `request(method, path, { query, body })` | Any other open API call |

Dynamic options: `state`, `city`, `isp` (premium line), `line` (`budget`, `premium`), `protocol` (`http`, `socks5`), `session` (`sticky`, `rotating`), `sessionMinutes` (budget line), `billing` (`auto`, `package`, `wallet`).

## Orders are never placed twice

Purchases and renewals take an `idempotencyKey` (generated when left out; returned with the result and on the error). Queries are repeated after a network failure; purchases and renewals never are. If one ends without an answer, call again with the same key: you are not charged twice.

```js
import { newIdempotencyKey } from 'proxy302-sdk';

const idempotencyKey = newIdempotencyKey('order'); // save it with your order first
const ip = await sdk.buyStaticIp({ country: 'US', days: 30, idempotencyKey });
```

## Errors

Every failure is a `Proxy302Error` with `code` (for example `insufficient_balance`), `message`, `nextStep` (one sentence for the user), `retryable`, and for logs `apiCode` and `apiMessage`. Messages are Chinese by default; pass `lang: 'en'` for English.

## Your own domain

Point a CNAME at our entry domain, then connection strings carry your domain. Only the host name changes.

```js
new Proxy302({ apiKey, entryDomains: { 'proxy.proxy302.com': 'ip.your-domain.com' } });
```

## Not in this version

Top-ups, UI components, calls from a web page, sub-accounts, revenue accounting, read-only keys, and a traffic cap per proxy (not supported in this version).

MIT
