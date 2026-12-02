# 在你的产品里卖 Proxy302 住宅 IP

适合指纹浏览器、跨境 ERP、自动化工具。装 SDK，用你自己的界面，后面接 Proxy302 开放接口。

- Node.js 18+（后端、Electron 主进程）：`npm install proxy302-sdk`
- Python 3.9+（后端）：`pip install proxy302`

两个包能力一样。下面用 Node 写，Python 的方法名改成下划线写法，例如 `createDynamicProxy` 是 `create_dynamic_proxy`。

## 选哪种接法

| | A 你自己定价 | B 推广分成 |
| --- | --- | --- |
| 用谁的 Proxy302 账号 | 你的 | 用户自己的 |
| 钱从哪里出 | 你的钱包 | 用户自己的钱包 |
| 卖给用户的价格 | 你定 | 按 Proxy302 的价格 |
| 你的收入 | 售价减去你的买入价 | 推广分成 |
| 密钥放在哪里 | 只放你的后端 | 用户自己的设备上 |
| 你要做的 | 后端、收款、用户和代理的对应表 | 推广链接、贴密钥的界面 |

## A 你自己定价

你的后端用你自己的 Proxy302 密钥，从你的钱包买，再卖给你的用户。

**密钥只能放后端。** 密钥等于你的钱包：不要打进客户端、网页、手机应用或 Electron 安装包，不要提交到代码仓库。客户端只调你的后端，由后端调 SDK。

```js
import { Proxy302 } from 'proxy302-sdk';

const sdk = new Proxy302({ apiKey: process.env.PROXY302_API_KEY }); // "密钥 ID:密钥"
```

### 一个用户一条动态代理

```js
const proxy = await sdk.createDynamicProxy({
  country: 'US',
  billing: 'wallet',                  // 按量从钱包扣；用流量包就写 'package'
  session: 'sticky',                  // 或 'rotating'：每个新连接换一个 IP
  idempotencyKey: `user-${userId}-us`, // 同一个编号、同样的参数返回同一条代理
});
await db.saveProxy(userId, proxy.tokenId, proxy.connection);
```

- 创建免费，用了流量才计费。
- 给每个用户单独建时用 `createDynamicProxy`，不要用 `getDynamicProxy`：后者会复用你账号里同地区的代理，用量会记在一起。
- `billing` 写明 `wallet` 或 `package`。默认 `auto` 是先用流量包、没有流量包再从钱包扣；这两种情况是两条不同的代理，以后补买流量包，同一个编号可能返回另一条，也不报冲突。
- 同一个 `idempotencyKey` 再调一次，参数不变就返回同一条代理，不会多建。
- 那条代理删掉以后，用同一个 `idempotencyKey` 再调会新建一条，`tokenId`、账号和密码都是新的，不再是原来那条。要记得更新你的数据库。
- 同一个 `idempotencyKey` 换了参数（国家、协议、计费方式，州、城市、运营商代理的粘性或轮换），会报 `idempotency_conflict`。改回第一次的参数，或换一个新的编号。建议把参数写进编号，例如 `user-42-us-http-wallet`。
- 只按国家的代理，粘性和轮换只是用户名后缀不同，同一个编号可以来回切换，还是同一条。
- 把 `tokenId` 存进你的数据库，之后都按它查。
- 州、城市、运营商：`state`、`city`、`isp`（高级档 `line: 'premium'`）。

### 查用量

```js
const { usedBytes } = await sdk.getProxyUsage(tokenId);
```

返回这条代理的累计用量。你自己记下上次的数，两次相减就是这段时间的用量。用户很多时，用 `listProxies({ kind: 'dynamic', pageSize: 1000 })` 一次读一页，每条里有 `trafficUsedBytes`。

第一版不支持给单条代理设流量上限。要限量，就在你的后端定时查用量，到量后停止给这个用户发连接串。已经发出去的连接串仍然能用，请把额度留出余量。

### 卖静态 IP

```js
import { newIdempotencyKey } from 'proxy302-sdk';

const prices = await sdk.getPrices();       // 你的买入价，加价后给用户看
const idempotencyKey = newIdempotencyKey('order');
await db.saveOrder(orderId, idempotencyKey); // 先存编号，再下单
const ip = await sdk.buyStaticIp({ country: 'US', days: 30, idempotencyKey });

await sdk.renewStaticIp(ip.tokenId, { days: 30, idempotencyKey: newIdempotencyKey('renew') });
await sdk.setAutoRenew(ip.tokenId, false);   // 你的用户没付下一期时，记得关自动续费
```

自动续费从你的钱包扣款。开着还是关着，以列表里的 `is_auto_renew` 为准（SDK 里是 `listProxies`、`getProxy` 返回的 `autoRenew`），不要假设新买的默认是开或关；需要固定状态就买完调一次 `setAutoRenew`。`renewStaticIp` 续费时保持原来的自动续费开关，除非你传了 `autoRenew`（Python 里是 `auto_renew`）。

## B 推广分成

用户用自己的 Proxy302 账号和钱包，你从推广分成里获得收入。

1. 在 Proxy302 控制台的「推广」页拿到你的推广链接，形如 `https://proxy302.com/register?ref=你的推广码`。
2. 在你的客户端里放「注册 Proxy302」按钮，用系统浏览器打开这个链接。用户注册自己的 Proxy302 账号并充值。
3. 用户在控制台的「API 密钥」页创建密钥，贴进你的客户端。
4. 你的客户端用这个密钥调 SDK。价格按用户自己的账号算，钱从用户自己的钱包出。

```js
const sdk = new Proxy302({ apiKey: 用户贴进来的密钥 });
await sdk.getBalance();                                  // 顺便核对密钥
const proxy = await sdk.getDynamicProxy({ country: 'US' }); // 有就复用，没有就建
```

- 密钥只存在用户自己的设备上，用系统加密保存（Electron 用 `safeStorage`），不要传到你的服务器。
- 在客户端里写清楚：购买和续费从用户的 Proxy302 钱包扣款，删除密钥就断开。
- Electron 里 SDK 只在主进程调，渲染进程通过 IPC 拿结果。完整写法见 `examples/electron/`。
- 已经有 Proxy302 账号、还没绑定推广码的用户，可以在控制台的「推广」页绑定你的推广码。
- 分成规则以 Proxy302 控制台「推广」页为准。

## 两种接法都要看

### 不会重复下单

购买和续费都带 `idempotencyKey`（8 到 128 位字母、数字、`_`、`-`；动态代理最多 100 位）。网络出错时 SDK 只自动重试查询，不自动重试购买和续费。没收到结果时，用同一个编号再调用一次，不会重复扣款。所以先存编号再下单。

### 报错

```js
try {
  await sdk.buyStaticIp({ country: 'US', days: 30, idempotencyKey });
} catch (e) {
  // e.code            insufficient_balance
  // e.message         余额不足，请到 proxy302.com 充值。
  // e.retryable       能不能稍后再试
  // e.idempotencyKey  再试时用同一个
}
```

| code | 意思 |
| --- | --- |
| `insufficient_balance` | 余额不足 |
| `no_traffic_package` | 这个档位没有可用的流量包 |
| `ip_unavailable` | 这个地区暂时没有可用的 IP |
| `not_ready` | 连接还在准备，等 10 秒用同一个编号再调 |
| `unauthorized`、`no_key`、`invalid_key` | 密钥不对、没传、格式错（`p302_` 密钥是 `p302_` 加 32 位） |
| `account_not_linked` | 密钥没有关联 Proxy302 账号 |
| `bad_argument`、`invalid_request`、`not_found` | 参数或编号不对 |
| `idempotency_conflict` | 编号用过，这次参数和第一次不同：改回原参数或换新编号 |
| `network`、`timeout`、`bad_response`、`service_unavailable`、`rate_limited` | 网络或服务问题，稍后再试 |

接法 A 里，`insufficient_balance` 指你的钱包余额不足，不要原样显示给你的用户。报错默认中文，传 `lang: 'en'` 改成英文。

### 用你自己的域名

把你的域名 CNAME 到 Proxy302 的入口域名，再告诉 SDK：

```js
const sdk = new Proxy302({
  apiKey,
  entryDomains: {
    'proxy.proxy302.com': 'ip.你的域名.com',
    'us.proxy302.com': 'us-ip.你的域名.com',
    'proxy2.proxy302.com': 'dc-ip.你的域名.com',
  },
});
```

连接串里只换主机名，端口、账号、密码不变。没写进映射的入口保持原样。CNAME 用纯 DNS 解析，不要开 CDN 代理。

### 换 IP

- 动态、粘性：`rotateIp(tokenId)` 马上给一个新的连接串，用它连就是新 IP。
- 动态、轮换：每个新连接自动换，不用调。

## 第一版不含

充值、界面组件、网页前端直接调用、子账号、分成记账、只读密钥、给单条代理设流量上限。

## 用户问到时

问 IP 是不是独享：按单分配、可以放心用。接入问题联系 Telegram [@Proxy302_Support](https://t.me/Proxy302_Support)。
