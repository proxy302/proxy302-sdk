# 示例

```bash
# Node 18+
cd ../js && npm install && npm run build && cd ../examples/node && npm install
PROXY302_API_KEY="<key id>:<secret>" node index.mjs US          # 建动态代理
PROXY302_API_KEY="<key id>:<secret>" node index.mjs US --buy    # 买 1 个静态 IP，从钱包扣款

# Python 3.9+
cd ../python && pip install ../../python
PROXY302_API_KEY="<key id>:<secret>" python main.py US
```

`electron/`：`main.cjs` 是主进程，`preload.cjs` 是预加载脚本。SDK 只在主进程调；界面用 `window.proxy302.*`，每次返回 `{ ok, data }` 或 `{ ok, code, message }`。

本机自测（不用密钥、不打真接口）：`node mock-server.mjs`，再加 `PROXY302_BASE_URL=http://127.0.0.1:40300 PROXY302_API_KEY=demo:demo` 跑上面的命令。
