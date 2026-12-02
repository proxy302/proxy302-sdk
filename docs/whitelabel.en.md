# Sell Proxy302 residential IPs inside your product

For antidetect browsers, e-commerce ERPs and automation tools. Install the SDK, keep your own interface; it calls the Proxy302 open API.

- Node.js 18+ (backend, Electron main process): `npm install proxy302-sdk`
- Python 3.9+ (backend): `pip install proxy302`

Both packages do the same. The examples use Node; in Python the names are snake_case, for example `createDynamicProxy` is `create_dynamic_proxy`.

## Which way

| | A Your own prices | B Referral rewards |
| --- | --- | --- |
| Whose Proxy302 account | Yours | The user's own |
| Who pays Proxy302 | Your wallet | The user's own wallet |
| Price for the user | You set it | Proxy302 prices |
| Your income | Your price minus your cost | Referral rewards |
| Where the key lives | Your backend only | The user's own device |
| What you build | Backend, payments, a user-to-proxy table | A referral link and a field for the key |

## A Your own prices

Your backend uses your own Proxy302 key, buys from your wallet, and you sell to your users.

**Keep the key on your backend only.** The key is your wallet: never put it in a client, a web page, a mobile app or an Electron build, and never commit it. Your client calls your backend; your backend calls the SDK.

```js
import { Proxy302 } from 'proxy302-sdk';

const sdk = new Proxy302({ apiKey: process.env.PROXY302_API_KEY, lang: 'en' }); // "<key id>:<secret>"
```

### One dynamic proxy per user

```js
const proxy = await sdk.createDynamicProxy({
  country: 'US',
  billing: 'wallet',                   // pay as you go from the wallet; 'package' for a traffic package
  session: 'sticky',                   // or 'rotating': a new IP on every new connection
  idempotencyKey: `user-${userId}-us`, // same key and parameters: same proxy
});
await db.saveProxy(userId, proxy.tokenId, proxy.connection);
```

- Creating is free; traffic is billed when used.
- Use `createDynamicProxy` for a proxy per user, not `getDynamicProxy`: that one reuses any proxy of your account in the same place, so usage would be counted together.
- Set `billing` to `wallet` or `package`. The default `auto` uses a traffic package first and the wallet when there is none; those are two different proxies, so after you buy a package the same key can return another one, without a conflict.
- Calling again with the same `idempotencyKey` and the same parameters returns the same proxy; no second one is made.
- After that proxy is deleted, the same `idempotencyKey` creates a new one with a new `tokenId`, username and password. It is not the old proxy: update your database.
- The same `idempotencyKey` with other parameters (country, protocol, billing, or sticky/rotating of a state, city or ISP proxy) is refused with `idempotency_conflict`. Use the first parameters again, or a new key. Putting the parameters into the key helps, for example `user-42-us-http-wallet`.
- For a proxy by country only, sticky and rotating differ just in the username suffix: the same key can switch between them and it stays the same proxy.
- Store `tokenId` in your database and use it from then on.
- State, city, ISP: `state`, `city`, `isp` (`line: 'premium'`).

### Usage

```js
const { usedBytes } = await sdk.getProxyUsage(tokenId);
```

This is the total of that proxy. Keep the previous figure and subtract to get the usage of a period. With many users, read pages with `listProxies({ kind: 'dynamic', pageSize: 1000 })`; every row has `trafficUsedBytes`.

A traffic cap per proxy is not supported in this version. To limit a user, check the usage from your backend and stop handing out the connection at the limit. A connection string already handed out keeps working, so leave a margin.

### Static IPs

```js
import { newIdempotencyKey } from 'proxy302-sdk';

const prices = await sdk.getPrices();        // your cost; show your own price
const idempotencyKey = newIdempotencyKey('order');
await db.saveOrder(orderId, idempotencyKey); // save the key first, then order
const ip = await sdk.buyStaticIp({ country: 'US', days: 30, idempotencyKey });

await sdk.renewStaticIp(ip.tokenId, { days: 30, idempotencyKey: newIdempotencyKey('renew') });
await sdk.setAutoRenew(ip.tokenId, false);   // when your user has not paid for the next term
```

Auto-renewal charges your wallet. Whether it is on is what `is_auto_renew` in the list says (`autoRenew` from `listProxies` and `getProxy` in the SDK); do not assume a default for new purchases. To be sure, call `setAutoRenew` after buying. `renewStaticIp` keeps the current auto-renewal setting unless you pass `autoRenew` (`auto_renew` in Python).

## B Referral rewards

Users have their own Proxy302 account and wallet; you earn referral rewards.

1. Get your referral link on the affiliate page of the Proxy302 console. It looks like `https://proxy302.com/register?ref=YOUR_CODE`.
2. Put a "Sign up for Proxy302" button in your client that opens this link in the system browser. The user signs up and tops up.
3. The user creates a key on the API keys page of the console and pastes it into your client.
4. Your client calls the SDK with that key. Prices are those of the user's account and the user's own wallet pays.

```js
const sdk = new Proxy302({ apiKey: keyPastedByTheUser, lang: 'en' });
await sdk.getBalance();                                     // also checks the key
const proxy = await sdk.getDynamicProxy({ country: 'US' }); // reuse, or create
```

- Keep the key on the user's own device, encrypted by the system (`safeStorage` in Electron). Do not send it to your servers.
- Say clearly that purchases and renewals are charged to the user's Proxy302 wallet, and that deleting the key disconnects it.
- In Electron call the SDK in the main process only; the renderer gets results over IPC. See `examples/electron/`.
- A user who already has a Proxy302 account without a referral code can bind yours on the affiliate page of the console.
- The affiliate page of the Proxy302 console has the terms that apply.

## Both ways

### Orders are never placed twice

Purchases and renewals take an `idempotencyKey` (8-128 letters, digits, `_` or `-`; at most 100 for dynamic proxies). After a network failure the SDK repeats queries only, never purchases or renewals. When no answer arrived, call again with the same key: you are not charged twice. So save the key before you order.

### Errors

```js
try {
  await sdk.buyStaticIp({ country: 'US', days: 30, idempotencyKey });
} catch (e) {
  // e.code            insufficient_balance
  // e.message         Insufficient balance. Top up at proxy302.com.
  // e.retryable       whether it can work later
  // e.idempotencyKey  use the same one when you try again
}
```

| code | Meaning |
| --- | --- |
| `insufficient_balance` | The wallet balance is too low |
| `no_traffic_package` | No traffic package for this line |
| `ip_unavailable` | No IP is available for this place right now |
| `not_ready` | Still being prepared: wait 10 seconds, call again with the same key |
| `unauthorized`, `no_key`, `invalid_key` | Wrong, missing or malformed API key (a `p302_` key is `p302_` and 32 characters) |
| `account_not_linked` | The key is not linked to a Proxy302 account |
| `bad_argument`, `invalid_request`, `not_found` | Wrong argument or id |
| `idempotency_conflict` | The key was used with other parameters: use those again or a new key |
| `network`, `timeout`, `bad_response`, `service_unavailable`, `rate_limited` | Network or service trouble: try later |

With way A, `insufficient_balance` means your wallet: do not show it to your users as is. Messages are Chinese by default; `lang: 'en'` switches to English.

### Your own domain

Point a CNAME from your domain to the Proxy302 entry domain and tell the SDK:

```js
const sdk = new Proxy302({
  apiKey,
  entryDomains: {
    'proxy.proxy302.com': 'ip.your-domain.com',
    'us.proxy302.com': 'us-ip.your-domain.com',
    'proxy2.proxy302.com': 'dc-ip.your-domain.com',
  },
});
```

Only the host name in the connection changes; port, username and password stay. Entries you do not map stay as they are. Use a plain DNS CNAME, without a CDN in front.

### New IP

- Dynamic, sticky: `rotateIp(tokenId)` returns a new connection string at once; connect with it and you have a new IP.
- Dynamic, rotating: every new connection has a new IP by itself.

## Not in this version

Top-ups, UI components, calls from a web page, sub-accounts, revenue accounting, read-only keys, a traffic cap per proxy.

## When users ask

Are the IPs dedicated? They are assigned per order and you can use them with confidence. Integration questions: Telegram [@Proxy302_Support](https://t.me/Proxy302_Support).
