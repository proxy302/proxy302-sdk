// Electron 写法：SDK 只在主进程调，渲染进程只拿结果，拿不到密钥。
// 用在「用户在客户端里贴自己的 Proxy302 密钥」的接法；工具商自己的密钥不能放进客户端。
const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Proxy302, Proxy302Error } = require('proxy302-sdk');

const INDEX = path.join(__dirname, 'index.html');
const keyFile = () => path.join(app.getPath('userData'), 'proxy302.key');
let sdk = null;

function client() {
  if (sdk) return sdk;
  // 没存过密钥时 apiKey 为空，SDK 报 no_key，界面提示用户去贴密钥。
  const apiKey = fs.existsSync(keyFile()) ? safeStorage.decryptString(fs.readFileSync(keyFile())) : undefined;
  sdk = new Proxy302({ apiKey });
  return sdk;
}

async function saveKey(apiKey) {
  const candidate = new Proxy302({ apiKey });
  await candidate.getBalance(); // 密钥不对会在这里报错，不落盘
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，不保存密钥');
  fs.writeFileSync(keyFile(), safeStorage.encryptString(apiKey), { mode: 0o600 });
  sdk = candidate;
}

/** 只放行列出的方法，只接受自己页面发来的调用。 */
function expose(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!event.senderFrame || !event.senderFrame.url.startsWith('file://')) return { ok: false, code: 'forbidden', message: '不允许的来源' };
    try { return { ok: true, data: await fn(...args) }; } catch (e) {
      return e instanceof Proxy302Error
        ? { ok: false, code: e.code, message: e.message, idempotencyKey: e.idempotencyKey }
        : { ok: false, code: 'internal', message: '操作失败' };
    }
  });
}

expose('proxy302:save-key', apiKey => saveKey(String(apiKey)));
expose('proxy302:countries', () => client().listCountries());
expose('proxy302:prices', () => client().getPrices());
expose('proxy302:balance', () => client().getBalance());
expose('proxy302:dynamic', country => client().getDynamicProxy({ country: String(country) }));
// 购买：idempotencyKey 由界面在用户点「确认购买」时生成并保存，重试时传同一个。
expose('proxy302:buy', order => client().buyStaticIp({ country: String(order.country), days: Number(order.days), idempotencyKey: String(order.idempotencyKey) }));

app.whenReady().then(() => {
  const win = new BrowserWindow({ webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.loadFile(INDEX);
});
