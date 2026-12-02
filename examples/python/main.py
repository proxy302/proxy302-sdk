"""选国家 → 看价格 → 建动态代理（免费创建，用流量才计费）或买 1 个静态 IP → 打印连接串

PROXY302_API_KEY="<key id>:<secret>" python main.py US          建动态代理
PROXY302_API_KEY="<key id>:<secret>" python main.py US --buy    买 1 个静态 IP（从钱包扣款）
"""

import os
import sys

from proxy302 import Proxy302, Proxy302Error, new_idempotency_key

DAYS = 30


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    country = args[0] if args else "US"
    try:
        sdk = Proxy302(
            os.environ.get("PROXY302_API_KEY"),
            base_url=os.environ.get("PROXY302_BASE_URL") or "https://proxy302.com",
            # entry_domains={"proxy.proxy302.com": "ip.your-domain.com"},
        )

        countries = sdk.list_countries()
        print("%d 个国家和地区，例如 %s" % (len(countries), "、".join("%s (%s)" % (c.name, c.code) for c in countries[:3])))

        prices = sdk.get_prices()
        print("动态（PTC/GB）：", "、".join("%s %s" % (p.line, p.per_gb_ptc) for p in prices.pay_as_you_go))
        print("静态住宅（PTC）：", "、".join("%d 天 %s" % (p.days, p.price_ptc) for p in prices.static_residential))
        print("钱包余额（PTC）：", sdk.get_balance().balance_ptc)

        if "--buy" in sys.argv:
            key = new_idempotency_key("order")  # 正式接入时先把它和订单一起存库，再下单
            ip = sdk.buy_static_ip(country, days=DAYS, idempotency_key=key)
            print("已购买静态 IP %d：" % ip.token_id, ip.connection.url)
        else:
            proxy = sdk.create_dynamic_proxy(country, billing="wallet", idempotency_key="demo-user-1-%s" % country.lower())
            print("动态代理 %d：" % proxy.token_id, proxy.connection.url)
    except Proxy302Error as e:
        print("[%s] %s" % (e.code, e), "idempotency_key: %s" % e.idempotency_key if e.idempotency_key else "", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
