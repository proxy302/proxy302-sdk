import http.server
import json
import threading
import unittest
import urllib.error
from urllib.parse import parse_qs, urlsplit

from proxy302 import Proxy302, Proxy302Error, __version__, new_idempotency_key, proxy_url

P302 = "p302_" + "aB3_-xyz" * 4
COUNTRIES = [{"id": 14, "name": "Australia", "code": "AU"}, {"id": 182, "name": "Russia", "code": "RU"}, {"id": 233, "name": "United States", "code": "US"},
             {"id": 232, "name": "United Kingdom", "code": "GB"}]
STATES = [{"id": 9, "name": "California", "pid": 233}, {"id": 10, "name": "Texas", "pid": 233}]
CITIES = [{"id": 77, "name": "Los Angeles", "pid": 9}]
PRICES = {
    "usd_per_ptc": 1, "dynamic": {"pay_as_you_go": [{"line": "budget", "per_gb_ptc": "1.5"}], "packages": [{"line": "budget", "gb": 50, "per_gb_ptc": "1.42", "total_ptc": "71"}]},
    "static": {"residential": [{"payway_id": 83, "days": 30, "price_ptc": "7.99", "name": "30 days"}, {"payway_id": 81, "days": 7, "price_ptc": "3.5", "name": "7 days"}],
               "data_center": [{"payway_id": 41, "days": 30, "price_ptc": "3.99", "name": "30 days"}]},
}
CREATED = {"token_id": 9, "username": "uu", "password": "p@p", "host": "proxy.proxy302.com", "port": 2222, "protocol": "http"}
NO_PACKAGE = "A matching prepaid traffic package is required for the bridge"


def row(**o):
    return {**{"token_id": 7, "username": "uu", "passwd": "pp", "host": "proxy.proxy302.com", "port": 2222, "proxy_area": "United States - - ", "network": "http",
               "status": 5, "s": 3, "traffic_usage": "1024"}, **o}


class Fail:
    def __init__(self, code, msg):
        self.code, self.msg = code, msg


class Raw:
    def __init__(self, status, text):
        self.status, self.text = status, text


def areas(rows):
    def answer(q, _body):
        return {"data": [r for r in rows if q.get("name", "").lower() in r["name"].lower() and q.get("pid", str(r.get("pid"))) == str(r.get("pid"))]}
    return answer


class Api:
    """Fake API: routes are "METHOD path" -> (query, body) => data, a Fail, a Raw, or an exception to raise."""

    def __init__(self, routes=None, **options):
        empty = lambda q, b: {"data": [], "total": 0}  # noqa: E731
        self.routes = {"GET proxy/area/country": areas(COUNTRIES), "GET proxy/area/state": areas(STATES), "GET proxy/area/city": areas(CITIES),
                       "GET proxy/prices": lambda q, b: PRICES, "GET proxy/tokens/dynamic/traffic": empty, "GET proxy/tokens/static/ip": empty,
                       "GET proxy/tokens/static/traffic": empty, **(routes or {})}
        self.calls = []
        self.sdk = Proxy302(**{"api_key": "a:b", "sender": self.send, "retry_delay": 0.001, **options})

    def send(self, method, url, headers, body, timeout):
        parts = urlsplit(url)
        query = {k: v[0] for k, v in parse_qs(parts.query).items()}
        data = json.loads(body) if body else None
        route = "%s %s" % (method, parts.path.replace("/open_api/v3/", ""))
        self.calls.append({"route": route, "url": url, "query": query, "headers": headers, "body": data})
        if route not in self.routes:
            return 200, json.dumps({"code": 404, "msg": "Not found", "data": None}).encode()
        out = self.routes[route](query, data)
        if isinstance(out, Exception):
            raise out
        if isinstance(out, Raw):
            return out.status, out.text.encode()
        if isinstance(out, Fail):
            return 200, json.dumps({"code": out.code, "msg": out.msg, "data": None}).encode()
        return 200, json.dumps({"code": 0, "msg": "success", "data": out}).encode()

    @property
    def posts(self):
        return [c for c in self.calls if not c["route"].startswith("GET")]


class Case(unittest.TestCase):
    def fails(self, code, fn, *args, **kwargs):
        with self.assertRaises(Proxy302Error) as caught:
            fn(*args, **kwargs)
        self.assertEqual(caught.exception.code, code, str(caught.exception))
        return caught.exception


class TransportTest(Case):
    def test_authorization(self):
        for options, want in (({"api_key": "a:b"}, "Basic YTpi"), ({"api_key": "a", "api_secret": "b"}, "Basic YTpi"), ({"api_key": "Basic YTpi"}, "Basic YTpi"),
                              ({"api_key": P302}, "Bearer " + P302), ({"api_key": " Bearer %s " % P302}, "Bearer " + P302)):
            api = Api({"GET user/users/me": lambda q, b: {"uid": 1}}, **options)
            api.sdk.get_account()
            self.assertEqual(api.calls[0]["headers"]["Authorization"], want)
            self.assertEqual(api.calls[0]["headers"]["X-Proxy302-Client"], "proxy302-sdk-python/" + __version__)
            self.assertEqual(api.calls[0]["url"], "https://proxy302.com/open_api/v3/user/users/me")

    def test_refuses_bad_options(self):
        self.fails("no_key", Proxy302)
        self.fails("invalid_key", Proxy302, "short")
        for key in ("p302_", "p302_abc", P302[:-1], P302 + "x", P302[:-1] + ".", P302 + ":secret", "Bearer %sx" % P302, "Bearer abc", "P302_" + P302[5:]):
            self.fails("invalid_key", Proxy302, key)
        e = self.fails("invalid_key", Proxy302, "p302_topsecret")
        self.assertIn("API 密钥」页", str(e))
        self.assertNotIn("topsecret", str(e))
        self.fails("bad_argument", Proxy302, "a:b", base_url="http://proxy302.com")
        Proxy302("a:b", base_url="http://127.0.0.1:40001")
        for target in ("https://ip.tool.com", "ip.tool.com:2222", "", "ip.tool.com\n"):
            self.fails("bad_argument", Proxy302, "a:b", entry_domains={"proxy.proxy302.com": target})

    def test_queries_are_repeated(self):
        answers = [urllib.error.URLError("down"), Raw(502, "bad gateway"), {"balance": "12.345", "currency": "PTC"}]
        api = Api({"GET user/users/wallet": lambda q, b: answers.pop(0)})
        self.assertEqual(api.sdk.get_balance().balance_ptc, 12.345)
        dead = Api({"GET user/users/wallet": lambda q, b: ConnectionResetError()})
        self.assertIn("ConnectionResetError", str(self.fails("network", dead.sdk.get_balance)))
        self.assertEqual(len(dead.calls), 3)
        refused = Api({"GET user/users/wallet": lambda q, b: Fail(422, "bad")})
        self.fails("invalid_request", refused.sdk.get_balance)
        self.assertEqual(len(refused.calls), 1)

    def test_timeout(self):
        for e in (TimeoutError(), urllib.error.URLError(TimeoutError())):
            self.fails("timeout", Api({"GET user/users/wallet": lambda q, b, e=e: e}, query_retries=0).sdk.get_balance)

    def test_refusals_get_codes(self):
        for api_code, msg, code in (
                (401, "invalid API credential", "unauthorized"), (50301, "Insufficient legacy balance", "insufficient_balance"),
                (50301, "Dynamic IP spendable balance insufficient", "insufficient_balance"), (50301, "proxy tokens requires a legacy MySQL identity", "account_not_linked"),
                (50301, "Requested static IP is unavailable", "ip_unavailable"), (50301, "Gateway bridge credential is not ready; retry the same generation key", "not_ready"),
                (50301, "Renewal idempotency conflict", "idempotency_conflict"), (50301, "Generation idempotency conflict", "idempotency_conflict"), (50301, "Legacy token lifecycle writes are not configured", "feature_unavailable"),
                (404, "Token not found", "not_found"), (50301, "something else", "api_error")):
            e = self.fails(code, Api({"GET user/users/me": lambda q, b, f=Fail(api_code, msg): f}).sdk.get_account)
            self.assertEqual((e.api_code, e.api_message), (api_code, msg))
            self.assertTrue(e.next_step)
        low = Api({"GET user/users/me": lambda q, b: Fail(50301, "Insufficient legacy balance")})
        self.assertEqual(str(self.fails("insufficient_balance", low.sdk.get_account)), "余额不足，请到 proxy302.com 充值。")
        en = Api({"GET user/users/me": lambda q, b: Raw(401, "")}, lang="en", api_key="keyid:topsecret")
        e = self.fails("unauthorized", en.sdk.get_account)
        self.assertIn("API keys page", str(e))
        self.assertNotIn("topsecret", repr(e) + str(e.__dict__))

    def test_real_socket_and_no_redirects(self):
        seen = []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                seen.append((self.path, self.headers["Authorization"]))
                if self.path.endswith("/users/me"):
                    self.send_response(302)
                    self.send_header("Location", "/elsewhere")
                    self.end_headers()
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"code": 0, "msg": "success", "data": {"balance": "3"}}).encode())

            def log_message(self, *args):
                pass

        server = None
        for port in range(40200, 40220):
            try:
                server = http.server.HTTPServer(("127.0.0.1", port), Handler)
                break
            except OSError:
                continue
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            sdk = Proxy302("a:b", base_url="http://127.0.0.1:%d" % server.server_port)
            self.assertEqual(sdk.get_balance().balance_ptc, 3)
            self.fails("bad_response", sdk.get_account)
            self.assertEqual(seen, [("/open_api/v3/user/users/wallet", "Basic YTpi"), ("/open_api/v3/user/users/me", "Basic YTpi")])
        finally:
            server.shutdown()
            server.server_close()


class PlacesTest(Case):
    def test_account_and_places(self):
        api = Api({"GET user/users/me": lambda q, b: {"name": "n", "email": "e", "uid": 5, "is_use": 1},
                   "GET proxy/isp/catalog": lambda q, b: {"data": [{"country_id": 233, "key": "comcast", "label": "Comcast"}]}})
        a = api.sdk.get_account()
        self.assertEqual((a.uid, a.active), ("5", True))
        self.assertEqual(len(api.sdk.list_countries("united")), 2)
        self.assertEqual([s.name for s in api.sdk.list_states("US")], ["California", "Texas"])
        self.assertEqual(api.sdk.list_cities(9)[0].id, 77)
        self.assertEqual(api.sdk.list_isps("US")[0].key, "comcast")

    def test_finds_countries(self):
        api = Api()
        for c in ("US", "united states", 233, "233"):
            api.sdk.list_states(c)
            self.assertEqual(api.calls[-1]["query"]["pid"], "233")
        api.sdk.list_states("uk")
        self.assertEqual(api.calls[-1]["query"]["pid"], "232")
        self.assertIn("United States (233)", str(self.fails("bad_argument", api.sdk.list_states, "united")))
        self.fails("bad_argument", api.sdk.list_states, "zz")
        self.fails("bad_argument", api.sdk.list_states, 99999)

    def test_prices(self):
        p = Api().sdk.get_prices()
        self.assertEqual(p.pay_as_you_go[0].per_gb_ptc, 1.5)
        self.assertEqual((p.static_datacenter[0].payway_id, p.static_datacenter[0].price_ptc), (41, 3.99))


class DynamicTest(Case):
    def test_reuses_same_line_place_protocol(self):
        rows = [row(token_id=1, username="prem", s="1"), row(token_id=2, username="city", proxy_area="United States - California - Los Angeles"),
                row(token_id=3, status=3), row(token_id=4, username="sock", network="socket", port=3333), row(token_id=5, username="budg")]
        api = Api({"GET proxy/tokens/dynamic/traffic": lambda q, b: {"data": rows}})
        sticky = api.sdk.get_dynamic_proxy("US")
        self.assertEqual((sticky.reused, sticky.token_id), (True, 5))
        self.assertRegex(sticky.connection.url, r"^http://budg-session-[0-9a-f]{12}:pp@proxy\.proxy302\.com:2222$")
        self.assertEqual(api.sdk.get_dynamic_proxy(233, session="rotating").connection.username, "budg-country-us")
        self.assertRegex(api.sdk.get_dynamic_proxy("US", session_minutes=60).connection.username, r"^budg-session-[0-9a-f]{12}-sessTime-60$")
        self.assertEqual(api.sdk.get_dynamic_proxy("US", line="premium").token_id, 1)
        socks = api.sdk.get_dynamic_proxy("US", protocol="socks5")
        self.assertEqual(socks.token_id, 4)
        self.assertRegex(socks.connection.url, r"^socks5:.*:3333$")
        self.assertEqual(api.posts, [])
        self.fails("not_found", api.sdk.get_dynamic_proxy, "GB", create_if_missing=False)

    def test_all_pages(self):
        pages = {"1": {"data": [row(token_id=1, s=1)], "has_more": True, "next_cursor": "c2"}, "c2": {"data": [row(token_id=2)], "has_more": False}}
        api = Api({"GET proxy/tokens/dynamic/traffic": lambda q, b: pages[q.get("cursor") or q["page"]]})
        self.assertEqual(api.sdk.get_dynamic_proxy("US").token_id, 2)

    def test_creates_on_wallet_without_package(self):
        api = Api({"POST proxy/api/proxy/dynamic/traffic": lambda q, b: CREATED if b.get("billing_mode") == "payg_wallet" else Fail(50301, NO_PACKAGE)})
        r = api.sdk.get_dynamic_proxy("US")
        self.assertEqual((r.reused, r.billed_from, r.token_id), (False, "wallet", 9))
        self.assertRegex(r.connection.url, r"^http://uu-session-[0-9a-f]{12}:p%40p@proxy\.proxy302\.com:2222$")
        base = {"s": 3, "protocol": "http", "country_id": 233, "state_id": 0, "city_id": 0}
        self.assertEqual([p["body"] for p in api.posts], [{**base, "idempotency_key": "sdk-233-0-0-http-budget"},
                                                          {**base, "billing_mode": "payg_wallet", "idempotency_key": "sdk-233-0-0-http-budget-payg"}])
        self.fails("no_traffic_package", api.sdk.get_dynamic_proxy, "US", billing="package")

    def test_one_proxy_per_user(self):
        api = Api({"GET proxy/tokens/dynamic/traffic": lambda q, b: {"data": [row()]}, "POST proxy/api/proxy/dynamic/traffic": lambda q, b: CREATED})
        r = api.sdk.create_dynamic_proxy("US", session="rotating", idempotency_key="user-42-us")
        self.assertEqual((r.token_id, r.connection.username), (9, "uu-country-us"))
        self.assertEqual(api.posts[0]["body"]["idempotency_key"], "user-42-us")
        self.assertFalse(any("tokens" in c["route"] for c in api.calls))
        self.fails("bad_argument", api.sdk.create_dynamic_proxy, "US", idempotency_key="short")
        self.assertNotIn("p@p", repr(r))
        self.assertNotIn("p%40p", repr(r))

    def test_one_key(self):
        """Like the backend: found by key among proxies that are not deleted; other parameters are refused."""
        by_key = {}
        ids = iter(range(100, 200))

        def generate(q, b):
            want = {k: v for k, v in b.items() if k != "idempotency_key"}
            kept = by_key.get(b["idempotency_key"])
            if kept and kept[0] != want:
                return Fail(50301, "Generation idempotency conflict")
            if not kept:
                kept = by_key[b["idempotency_key"]] = (want, next(ids))
            return {**CREATED, "token_id": kept[1]}

        api = Api({"POST proxy/api/proxy/dynamic/traffic": generate})
        base = {"country": "US", "billing": "wallet", "idempotency_key": "user-42-us"}
        first = api.sdk.create_dynamic_proxy(**base)
        self.assertEqual((api.posts[0]["body"]["idempotency_key"], api.posts[0]["body"]["billing_mode"]), ("user-42-us", "payg_wallet"))
        self.assertEqual(api.sdk.create_dynamic_proxy(**base).token_id, first.token_id)
        self.assertEqual(api.sdk.create_dynamic_proxy(**{**base, "session": "rotating"}).token_id, first.token_id)
        before = len(api.posts)
        for other in ({"country": "GB"}, {"protocol": "socks5"}, {"billing": "package"}):
            e = self.fails("idempotency_conflict", api.sdk.create_dynamic_proxy, **{**base, **other})
            self.assertEqual((e.api_message, e.idempotency_key, e.retryable), ("Generation idempotency conflict", "user-42-us", False))
            self.assertIn("改回第一次的参数，或换一个新的 idempotency_key", e.next_step)
        self.assertEqual(len(api.posts), before + 3)
        state = {**base, "state": "California", "idempotency_key": "user-42-ca"}
        api.sdk.create_dynamic_proxy(**state)
        self.fails("idempotency_conflict", api.sdk.create_dynamic_proxy, **{**state, "session": "rotating"})
        del by_key["user-42-us"]
        self.assertNotEqual(api.sdk.create_dynamic_proxy(**base).token_id, first.token_id)

    def test_premium_targets(self):
        api = Api({"POST proxy/api/proxy/dynamic/traffic": lambda q, b: CREATED, "GET proxy/isp/catalog": lambda q, b: {"data": [{"key": "comcast", "label": "Comcast"}]}})
        r = api.sdk.create_dynamic_proxy("US", state="California", city="Los Angeles", session="rotating", idempotency_key="user-0001")
        self.assertEqual((r.line, r.connection.username), ("premium", "uu"))
        self.assertEqual(api.posts[0]["body"], {"s": 1, "protocol": "http", "country_id": 233, "state_id": 9, "city_id": 77, "session_mode": "rotating", "idempotency_key": "user-0001"})
        api.sdk.get_dynamic_proxy("US", isp="Comcast")
        self.assertEqual(api.posts[1]["body"], {"s": 1, "protocol": "http", "country_id": 233, "state_id": 0, "city_id": 0, "isp": "comcast", "idempotency_key": "sdk-233-0-0-http-premium-comcast"})
        self.assertIn("comcast", str(self.fails("bad_argument", api.sdk.get_dynamic_proxy, "US", isp="verizon")))
        for bad in ({"state": "California", "line": "budget"}, {"city": "Los Angeles"}, {"session_minutes": 10, "line": "premium"}, {"session_minutes": 10, "session": "rotating"},
                    {"session_minutes": 500}, {"protocol": "ftp"}, {"session": "x"}, {"billing": "x"}):
            self.fails("bad_argument", api.sdk.create_dynamic_proxy, "US", **bad)

    def test_creation_is_not_repeated(self):
        api = Api({"POST proxy/api/proxy/dynamic/traffic": lambda q, b: Fail(50301, "Gateway bridge credential is not ready; retry the same generation key")})
        e = self.fails("not_ready", api.sdk.create_dynamic_proxy, "US", idempotency_key="user-42-us")
        self.assertEqual((e.idempotency_key, e.retryable, len(api.posts)), ("user-42-us", True, 1))

    def test_rotate(self):
        api = Api({"GET proxy/tokens/dynamic/traffic": lambda q, b: {"data": [row(network="socket")]},
                   "POST proxy/sessions": lambda q, b: {"results": [{"token_id": "7", "rotated_sessions": 1}], "apply_within_seconds": 150}})
        r = api.sdk.rotate_ip([7, 7])
        self.assertRegex(r.connections[0].connection.url, r"^socks5://uu-session-[0-9a-f]{12}:pp@")
        self.assertEqual((r.results[0].token_id, r.results[0].rotated_sessions, r.apply_within_seconds), (7, 1, 150))
        self.assertEqual(api.posts[0]["headers"]["X-HTTP-Method-Override"], "DELETE")
        self.assertEqual(api.posts[0]["body"], {"token_ids": [7]})

    def test_rotate_one_by_one(self):
        def reset(q, b):
            if 8 in b["token_ids"]:
                return Fail(422, "Token 8 has no sticky session segment to rotate")
            return {"results": [{"token_id": str(i), "rotated_sessions": 1} for i in b["token_ids"]], "apply_within_seconds": 150}
        api = Api({"GET proxy/tokens/dynamic/traffic": lambda q, b: {"data": [row(), row(token_id=8)]}, "POST proxy/sessions": reset})
        r = api.sdk.rotate_ip([7, 8])
        self.assertEqual([(x.token_id, x.rotated_sessions) for x in r.results], [(7, 1), (8, 0)])
        self.assertIn("no sticky session", r.results[1].note)
        self.fails("bad_argument", api.sdk.rotate_ip, [])


class StaticTest(Case):
    def test_buy(self):
        api = Api({"POST proxy/api/proxy/static/ip": lambda q, b: {**CREATED, "port": 3333, "protocol": "socks5"}})
        r = api.sdk.buy_static_ip("US", days=30, protocol="socks5", entry="us", idempotency_key="order-0001")
        self.assertEqual(api.posts[0]["body"], {"protocol": "socks5", "country_id": 233, "state_id": 0, "city_id": 0, "payway_id": 83, "is_data_center": False, "entry": "us", "idempotency_key": "order-0001"})
        self.assertEqual((r.price_ptc, r.days, r.idempotency_key, r.connection.url), (7.99, 30, "order-0001", "socks5://uu:p%40p@proxy.proxy302.com:3333"))
        api.sdk.buy_static_ip("US", days=30, type="datacenter")
        self.assertEqual(api.posts[1]["body"]["payway_id"], 41)
        self.assertRegex(api.posts[1]["body"]["idempotency_key"], r"^sdk-buy-[0-9a-f]{24}$")
        self.assertIn("30, 7", str(self.fails("bad_argument", api.sdk.buy_static_ip, "US", days=31)))
        self.fails("bad_argument", api.sdk.buy_static_ip, "US")
        self.assertEqual(len(api.posts), 2)

    def test_orders_are_never_repeated(self):
        api = Api({"POST proxy/api/proxy/static/ip": lambda q, b: urllib.error.URLError("down"), "POST proxy/token/renew/5": lambda q, b: Raw(502, "x")})
        e = self.fails("network", api.sdk.buy_static_ip, "US", payway_id=83)
        self.assertRegex(e.idempotency_key, r"^sdk-buy-")
        self.assertIn("同一个 idempotency_key", str(e))
        e = self.fails("service_unavailable", api.sdk.renew_static_ip, 5, payway_id=83, auto_renew=False, idempotency_key="renew-0001")
        self.assertEqual((e.idempotency_key, len(api.posts)), ("renew-0001", 2))

    def test_renew(self):
        renewed = lambda q, b: {"token_id": "5", "order_id": "778812", "expires_at": 1795132800, "days": 30, "replayed": False}  # noqa: E731
        rows = {"data": [row(token_id=5, status=1, proxy_type="Staticdata center"), row(token_id=6, status=1, proxy_type="Staticresidential", is_auto_renew=1)]}
        api = Api({"GET proxy/tokens/static/ip": lambda q, b: rows, "POST proxy/token/renew/5": renewed, "POST proxy/token/renew/6": renewed})
        r = api.sdk.renew_static_ip(5, days=30, auto_renew=False, idempotency_key="renew-0001")
        self.assertEqual((r.token_id, r.order_id, r.expires_at, r.days, r.replayed), (5, "778812", 1795132800, 30, False))
        self.assertEqual(api.posts[0]["body"], {"payway_id": 41, "idempotency_key": "renew-0001", "is_auto_renew": False})
        api.sdk.renew_static_ip(6, days=30)
        self.assertEqual(api.posts[1]["body"]["payway_id"], 83)
        # Left out, the API would switch auto-renewal off; the SDK sends the current setting instead.
        self.assertIs(api.posts[1]["body"]["is_auto_renew"], True)
        self.fails("not_found", api.sdk.renew_static_ip, 99, days=30)

    def test_auto_renew(self):
        state = {"on": 1}

        def toggle(q, b):
            state["on"] = 1 - state["on"]
            return {"token_id": "5", "is_auto_renew": bool(state["on"])}
        api = Api({"GET proxy/tokens/static/ip": lambda q, b: {"data": [row(token_id=5, status=1, is_auto_renew=state["on"])]}, "PUT proxy/token/renew/5": toggle})
        self.assertFalse(api.sdk.set_auto_renew(5, True).changed)
        self.assertEqual(api.posts, [])
        self.assertEqual((api.sdk.set_auto_renew(5, False).auto_renew, api.sdk.set_auto_renew(5, True).auto_renew), (False, True))
        raced = Api({"GET proxy/tokens/static/ip": lambda q, b: {"data": [row(token_id=5, is_auto_renew=None)]}, "PUT proxy/token/renew/5": lambda q, b: {"is_auto_renew": False}})
        self.fails("state_conflict", raced.sdk.set_auto_renew, 5, True)


class AssetsTest(Case):
    def test_list(self):
        api = Api({"GET proxy/tokens/static/ip": lambda q, b: {"data": [row(token_id=5, status=1, ip_addr="203.0.113.9", expired_on=1795132800, is_auto_renew=1)], "total": 1, "page": 1, "has_more": False, "next_cursor": None}})
        r = api.sdk.list_proxies()
        p = r.proxies[0]
        self.assertEqual((r.total, r.next_cursor, p.ip, p.expires_at, p.auto_renew, p.line), (1, None, "203.0.113.9", 1795132800, True, None))
        api.sdk.list_proxies(kind="dynamic")
        api.sdk.list_proxies(kind="dynamic", active_only=False)
        self.assertEqual([c["query"].get("status") for c in api.calls], ["1", "5", None])

    def test_traffic_and_usage(self):
        api = Api({"GET proxy/traffic/pool/remaining": lambda q, b: {"remaining_traffic": "1073741824", "traffic_pools": [{"id": 1, "en_name": "Budget", "current_cost_traffic": "10", "total_traffic": "20", "expired_on": None}]},
                   "GET proxy/traffic/consume/log/summary": lambda q, b: {"keys": ["2026-11-30"], "summary": {"dynamic": "5"}, "values": {"dynamic": ["5"]}},
                   "GET proxy/tokens/dynamic/traffic": lambda q, b: {"data": [row()] if q.get("text") == "uu" else []}})
        t = api.sdk.get_traffic()
        self.assertEqual((t.remaining_bytes, t.pools[0].name, t.pools[0].total_bytes, t.pools[0].expires_at), (1073741824, "Budget", 20, None))
        u = api.sdk.get_usage(start_time=1000, end_time=2000)
        self.assertEqual((u.total_bytes, u.daily_bytes, u.days), ({"dynamic": 5}, {"dynamic": [5]}, ["2026-11-30"]))
        self.assertEqual(api.calls[1]["query"], {"start_time": "1000", "end_time": "2000"})
        self.fails("bad_argument", api.sdk.get_usage, days=32)
        self.assertEqual(api.sdk.get_proxy_usage(7, username="uu").used_bytes, 1024)
        self.fails("not_found", api.sdk.get_proxy_usage, 7, username="nobody")

    def test_entry_domains(self):
        api = Api({"GET proxy/tokens/dynamic/traffic": lambda q, b: {"data": [row(host="Proxy.Proxy302.com")]}, "GET proxy/tokens/static/ip": lambda q, b: {"data": [row(token_id=5, status=1, host="us.proxy302.com")]},
                   "POST proxy/api/proxy/static/ip": lambda q, b: CREATED, "POST proxy/api/proxy/dynamic/traffic": lambda q, b: CREATED,
                   "POST proxy/sessions": lambda q, b: {"results": [], "apply_within_seconds": 1}}, entry_domains={"proxy.proxy302.com": "ip.tool.example"})
        s = api.sdk
        got = [s.get_dynamic_proxy("US").connection, s.create_dynamic_proxy("US").connection, s.buy_static_ip("US", days=7).connection,
               s.rotate_ip(7).connections[0].connection, s.get_proxy(7).connection, s.list_proxies(kind="dynamic").proxies[0].connection]
        for c in got:
            self.assertEqual((c.host, c.port), ("ip.tool.example", 2222))
            self.assertTrue(c.url.endswith("@ip.tool.example:2222"))
        self.assertEqual(got[2].url, "http://uu:p%40p@ip.tool.example:2222")
        self.assertEqual(s.get_proxy(5).connection.host, "us.proxy302.com")

    def test_helpers(self):
        self.assertEqual(proxy_url("http", "u", "p@ss/é", "h", 2222), "http://u:p%40ss%2F%C3%A9@h:2222")
        self.assertRegex(new_idempotency_key("order"), r"^order-[0-9a-f]{24}$")


if __name__ == "__main__":
    unittest.main()
