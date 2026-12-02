import re
import secrets
import time
from typing import Any, Dict, Iterator, List, Mapping, NamedTuple, Optional, Sequence, Set, Union
from urllib.parse import quote

from ._errors import Proxy302Error
from ._http import Sender, Transport
from ._types import (
    Account, Area, AutoRenew, Balance, Connection, DynamicProxy, GbPrice, Isp, Pool, Prices, Proxy, ProxyPage, ProxyUsage, Renewal,
    RotateConnection, RotateOutcome, RotateResult, StaticPlan, StaticPurchase, Traffic, TrafficPackage, Usage,
)

Place = Union[str, int]

_DAY = 86400
_PAGE_SIZE = 200
_MAX_PAGES = 500
_LABEL = r"[a-z0-9]([a-z0-9-]*[a-z0-9])?"
_HOST = re.compile(r"(?=.{1,253}\Z)%s(\.%s)*\Z" % (_LABEL, _LABEL), re.I)


def _num(value: Any) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def _int(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return int(_num(value))


def _str(value: Any) -> str:
    return "" if value is None else str(value)


def _bool(value: Any) -> bool:
    return value is True or value in (1, "1", "true")


def _protocol_of(value: Any) -> str:
    return "socks5" if _str(value).lower().startswith("sock") else "http"  # rows say "socket" for SOCKS5


def _line_of(value: Any) -> Optional[str]:
    """s 1/2 = premium line, 3/4 = budget line."""
    return {1: "premium", 2: "premium", 3: "budget", 4: "budget"}.get(_int(value))


def _same_area(area: str, label: str) -> bool:
    parts = [p.strip().lower() for p in area.split(" - ")]
    return " - ".join(p for p in parts if p and p != "-") == label.lower()


def _session_id() -> str:
    return secrets.token_hex(6)


def proxy_url(protocol: str, username: str, password: str, host: str, port: int) -> str:
    return "%s://%s:%s@%s:%d" % (protocol, quote(username, safe="!'()*-._~"), quote(password, safe="!'()*-._~"), host, port)


def new_idempotency_key(prefix: str = "sdk") -> str:
    """A new key for one order. Save it before you place the order."""
    return "%s-%s" % (prefix, secrets.token_hex(12))


class _Place(NamedTuple):
    country: Area
    state: Optional[Area]
    city: Optional[Area]
    isp: Optional[Isp]
    line: str
    label: str


class _Plan(NamedTuple):
    payway_id: int
    days: Optional[int]
    price_ptc: Optional[float]


class Proxy302:
    """Proxy302 client. Keep the API key on your server: it is your wallet.

    ``api_key`` is "<key id>:<secret>" (or the key id, with ``api_secret``). ``entry_domains`` maps our entry domain to
    yours (CNAME to ours): only the host name changes; port, username and password stay. ``lang`` is "zh" or "en".
    Queries are repeated after a network failure; purchases and renewals never are.
    """

    def __init__(self, api_key: Optional[str] = None, *, api_secret: Optional[str] = None, base_url: str = "https://proxy302.com", lang: str = "zh",
                 timeout: float = 20.0, write_timeout: float = 60.0, query_retries: int = 2, retry_delay: float = 0.3,
                 entry_domains: Optional[Mapping[str, str]] = None, sender: Optional[Sender] = None) -> None:
        self._http = Transport(api_key, api_secret, base_url, lang, timeout, write_timeout, query_retries, retry_delay, sender)
        self._domains: Dict[str, str] = {}
        for source, target in (entry_domains or {}).items():
            if not _HOST.match(source) or not _HOST.match(target):
                raise self._bad('entry_domains: "%s" -> "%s" must be host names without protocol or port' % (source, target))
            self._domains[source.lower()] = target

    def request(self, method: str, path: str, query: Optional[Mapping[str, Any]] = None, body: Optional[Mapping[str, Any]] = None,
                headers: Optional[Mapping[str, str]] = None, idempotency_key: Optional[str] = None) -> Any:
        """Any open API call with your key. Only GET is repeated after a network failure."""
        return self._http.request(method, path, query, body, headers, idempotency_key)

    # ---------- account, places, prices ----------

    def get_account(self) -> Account:
        r = self._get("user/users/me")
        return Account(_str(r.get("uid")), _str(r.get("name")), _str(r.get("email")), _int(r.get("is_use")) == 1)

    def get_balance(self) -> Balance:
        r = self._get("user/users/wallet")
        return Balance(_num(r.get("balance")), _str(r.get("currency")) or "PTC")

    def list_countries(self, name: Optional[str] = None) -> List[Area]:
        return self._areas("country", None, name)

    def list_states(self, country: Place, name: Optional[str] = None) -> List[Area]:
        return self._areas("state", self._resolve("country", country).id, name)

    def list_cities(self, state_id: int, name: Optional[str] = None) -> List[Area]:
        return self._areas("city", self._id(state_id, "state_id"), name)

    def list_isps(self, country: Place) -> List[Isp]:
        """ISPs the premium line can target in a country."""
        return self._isps(self._resolve("country", country).id)

    def get_prices(self) -> Prices:
        """Prices for this account."""
        p = self._get("proxy/prices")
        dynamic, static = p.get("dynamic") or {}, p.get("static") or {}

        def plans(rows: Any) -> List[StaticPlan]:
            return [StaticPlan(_int(r.get("payway_id")), _int(r.get("days")), _num(r.get("price_ptc")), _str(r.get("name"))) for r in rows or []]

        return Prices(
            _num(p.get("usd_per_ptc", 1)),
            [GbPrice(_str(r.get("line")), _num(r.get("per_gb_ptc"))) for r in dynamic.get("pay_as_you_go") or []],
            [TrafficPackage(_str(r.get("line")), _num(r.get("gb")), _num(r.get("per_gb_ptc")), _num(r.get("total_ptc"))) for r in dynamic.get("packages") or []],
            plans(static.get("residential")), plans(static.get("data_center")))

    # ---------- dynamic proxies ----------

    def create_dynamic_proxy(self, country: Place, *, state: Optional[Place] = None, city: Optional[Place] = None, isp: Optional[str] = None,
                             line: Optional[str] = None, protocol: str = "http", session: str = "sticky", session_minutes: Optional[int] = None,
                             billing: str = "auto", idempotency_key: Optional[str] = None) -> DynamicProxy:
        """Creates a dynamic proxy (free; traffic is billed when used). For one proxy per end user, pass a key made from
        your user id: the same key returns that user's proxy until it is deleted (then a new one is created); with other
        parameters it is refused with idempotency_conflict."""
        place = self._place(country, state, city, isp, line, protocol, session, session_minutes, billing)
        key = self._key(idempotency_key, "dyn", 100)
        # The plain key also for the wallet: the same key with another billing is then refused instead of making a second proxy.
        return self._generate(place, protocol, session, session_minutes, billing, key, key if billing == "wallet" else None)

    def get_dynamic_proxy(self, country: Place, *, state: Optional[Place] = None, city: Optional[Place] = None, isp: Optional[str] = None,
                          line: Optional[str] = None, protocol: str = "http", session: str = "sticky", session_minutes: Optional[int] = None,
                          billing: str = "auto", create_if_missing: bool = True) -> DynamicProxy:
        """A ready connection for a place: reuses a proxy of this account of the same line, place and protocol, or creates
        one. Do not use it to give each of your users an own proxy; use create_dynamic_proxy for that."""
        place = self._place(country, state, city, isp, line, protocol, session, session_minutes, billing)
        # ISP proxies, and rotating ones below country level, are found again by their idempotency key.
        if not place.isp and not self._own_rotation(place, session):
            for proxy in self._iterate("dynamic", "traffic"):
                if proxy.active and proxy.line == place.line and proxy.protocol == protocol and proxy.connection and _same_area(proxy.area, place.label):
                    return DynamicProxy(proxy.token_id, True, None, place.label, place.line, session, None,
                                        self._with_session(proxy.connection, place, session, session_minutes))
        if not create_if_missing:
            raise self._http.error("not_found", "%s %s %s" % (protocol, place.line, place.label))
        key = "sdk-%d-%d-%d-%s-%s%s%s" % (
            place.country.id, place.state.id if place.state else 0, place.city.id if place.city else 0, protocol, place.line,
            "-" + place.isp.key if place.isp else "", "-rotating" if self._own_rotation(place, session) else "")
        return self._generate(place, protocol, session, session_minutes, billing, key)

    def rotate_ip(self, token_ids: Union[int, Sequence[int]]) -> RotateResult:
        """New IP for sticky dynamic proxies (1-100). Free."""
        given = [token_ids] if isinstance(token_ids, int) else list(token_ids)
        ids = list(dict.fromkeys(self._id(i, "token_ids") for i in given))
        if not 1 <= len(ids) <= 100:
            raise self._bad("token_ids: 1-100 ids")
        connections: List[RotateConnection] = []
        wanted: Set[int] = set(ids)
        for proxy in self._iterate("dynamic", "traffic"):
            if proxy.token_id not in wanted:
                continue
            wanted.remove(proxy.token_id)
            if proxy.connection:
                connections.append(RotateConnection(proxy.token_id, self._rename(proxy.connection, "%s-session-%s" % (proxy.connection.username, _session_id()))))
            if not wanted:
                break
        results: List[RotateOutcome] = []
        apply_within = [0]

        def reset(some: List[int]) -> None:
            out = self.request("POST", "proxy/sessions", body={"token_ids": some}, headers={"X-HTTP-Method-Override": "DELETE"})
            apply_within.append(_int(out.get("apply_within_seconds")))
            results.extend(RotateOutcome(_int(r.get("token_id")), _int(r.get("rotated_sessions"))) for r in out.get("results") or [])

        try:
            reset(ids)
        except Proxy302Error as e:
            # All or nothing, and a rotating proxy has no sticky session to reset: on a refusal reset one by one.
            refused = e.api_code is not None and e.code != "unauthorized"
            if not refused or (len(ids) == 1 and "no sticky session" not in (e.api_message or "").lower()):
                raise
            for i in ids:
                try:
                    reset([i])
                except Proxy302Error as each:
                    results.append(RotateOutcome(i, 0, each.api_message or each.message))
        return RotateResult(connections, results, max(apply_within))

    # ---------- static IPs ----------

    def buy_static_ip(self, country: Place, *, days: Optional[int] = None, payway_id: Optional[int] = None, state: Optional[Place] = None,
                      city: Optional[Place] = None, type: str = "residential", protocol: str = "http", entry: Optional[str] = None,
                      idempotency_key: Optional[str] = None) -> StaticPurchase:
        """Buys one static IP and charges the wallet. Never repeated automatically; repeat it yourself with the same idempotency_key."""
        key = self._key(idempotency_key, "buy", 128)
        if type not in ("residential", "datacenter"):
            raise self._bad("type: residential or datacenter")
        datacenter = type == "datacenter"
        if datacenter and entry:
            raise self._bad("entry is for residential static IPs")
        if city is not None and state is None:
            raise self._bad("city needs state")
        c = self._resolve("country", country)
        s = self._resolve("state", state, c.id) if state is not None else None
        ci = self._resolve("city", city, s.id) if city is not None and s else None
        plan = self._choose_plan(days, payway_id, datacenter)
        body: Dict[str, Any] = {"protocol": protocol, "country_id": c.id, "state_id": s.id if s else 0, "city_id": ci.id if ci else 0,
                                "payway_id": plan.payway_id, "is_data_center": datacenter}
        if entry:
            body["entry"] = entry
        body["idempotency_key"] = key
        out = self.request("POST", "proxy/api/proxy/static/ip", body=body, idempotency_key=key)
        connection = self._created(out, protocol, key)
        return StaticPurchase(_int(out.get("token_id")), " - ".join(a.name for a in (c, s, ci) if a), plan.days, plan.price_ptc, key, connection)

    def renew_static_ip(self, token_id: int, *, days: Optional[int] = None, payway_id: Optional[int] = None, auto_renew: Optional[bool] = None,
                        idempotency_key: Optional[str] = None) -> Renewal:
        """Renews a static IP and charges the wallet. Never repeated automatically."""
        i = self._id(token_id, "token_id")
        key = self._key(idempotency_key, "renew", 128)
        # The API turns auto-renewal off when is_auto_renew is left out, so the current setting is sent unless the caller sets one.
        row = self._static_row(i) if payway_id is None or auto_renew is None else None
        plan = self._choose_plan(days, payway_id, row.datacenter if payway_id is None and row is not None else False)
        keep = auto_renew if auto_renew is not None else (row.auto_renew if row is not None else False)
        body: Dict[str, Any] = {"payway_id": plan.payway_id, "idempotency_key": key, "is_auto_renew": keep}
        out = self.request("POST", "proxy/token/renew/%d" % i, body=body, idempotency_key=key)
        return Renewal(_int(out.get("token_id", i)), _str(out.get("order_id")), _int(out.get("expires_at")), _int(out.get("days")), _bool(out.get("replayed")), key)

    def set_auto_renew(self, token_id: int, enabled: bool) -> AutoRenew:
        """Turns auto-renewal of a static IP on or off. The API only toggles, so the current state is read first."""
        i = self._id(token_id, "token_id")
        if not isinstance(enabled, bool):
            raise self._bad("enabled must be True or False")
        if self._static_row(i).auto_renew == enabled:
            return AutoRenew(i, enabled, False)
        out = self.request("PUT", "proxy/token/renew/%d" % i)
        if _bool(out.get("is_auto_renew")) != enabled:
            raise self._http.error("state_conflict")
        return AutoRenew(i, enabled, True)

    # ---------- my proxies ----------

    def list_proxies(self, *, kind: str = "static", billing: Optional[str] = None, active_only: bool = True, page: int = 1, page_size: int = 20,
                     cursor: Optional[str] = None, username: Optional[str] = None) -> ProxyPage:
        if kind not in ("dynamic", "static"):
            raise self._bad("kind: dynamic or static")
        billing = billing or ("traffic" if kind == "dynamic" else "ip")
        query: Dict[str, Any] = {"page": None if cursor else page, "page_size": page_size, "cursor": cursor}
        # The active state is 5 for traffic-billed proxies and 1 for IP-billed ones.
        if active_only:
            query["status"] = 5 if billing == "traffic" else 1
        if username:
            query.update(text=username, filter_type="username")
        r = self._get("proxy/tokens/%s/%s" % (kind, billing), query)
        return ProxyPage(_int(r.get("total")), _int(r.get("page")), _bool(r.get("has_more")), _str(r.get("next_cursor")) or None,
                         [self._to_proxy(row, kind, billing) for row in r.get("data") or []])

    def get_proxy(self, token_id: int, *, kind: Optional[str] = None, username: Optional[str] = None) -> Proxy:
        """One of my proxies by id. Pass username (without session part) when you know it: far fewer rows to read."""
        i = self._id(token_id, "token_id")
        for a_kind, billing in (("dynamic", "traffic"), ("static", "ip"), ("static", "traffic")):
            if kind in (None, a_kind):
                for proxy in self._iterate(a_kind, billing, username):
                    if proxy.token_id == i:
                        return proxy
        raise self._http.error("not_found", "proxy %d" % i)

    # ---------- traffic ----------

    def get_traffic(self) -> Traffic:
        """Remaining prepaid traffic."""
        r = self._get("proxy/traffic/pool/remaining")
        return Traffic(_int(r.get("remaining_traffic")), [
            Pool(p.get("id"), _str(p.get("en_name") or p.get("name")), _int(p.get("current_cost_traffic")), _int(p.get("total_traffic")), _int(p.get("expired_on")) or None)
            for p in r.get("traffic_pools") or []])

    def get_usage(self, *, days: int = 7, start_time: Optional[int] = None, end_time: Optional[int] = None) -> Usage:
        """Traffic used by the account, by day. Pass days, or start_time and end_time in Unix seconds; at most 31 days."""
        end = int(time.time()) if end_time is None else end_time
        start = end - days * _DAY if start_time is None else start_time
        if not isinstance(start, int) or not isinstance(end, int) or not 0 < end - start <= 31 * _DAY:
            raise self._bad("usage period: 1 second to 31 days")
        r = self._get("proxy/traffic/consume/log/summary", {"start_time": start, "end_time": end})
        return Usage(start, end, list(r.get("keys") or []), {k: _int(v) for k, v in (r.get("summary") or {}).items()},
                     {k: [_int(x) for x in v] for k, v in (r.get("values") or {}).items()})

    def get_proxy_usage(self, token_id: int, *, username: Optional[str] = None) -> ProxyUsage:
        """Total traffic one proxy has used."""
        proxy = self.get_proxy(token_id, username=username)
        return ProxyUsage(proxy.token_id, proxy.traffic_used_bytes)

    # ---------- internals ----------

    def _get(self, path: str, query: Optional[Mapping[str, Any]] = None) -> Any:
        return self._http.request("GET", path, query) or {}

    def _bad(self, detail: str) -> Proxy302Error:
        return self._http.error("bad_argument", detail)

    def _id(self, value: Any, name: str) -> int:
        if isinstance(value, bool) or not re.match(r"[1-9]\d{0,14}\Z", str(value)):
            raise self._bad("%s: %s" % (name, value))
        return int(value)

    def _key(self, given: Optional[str], prefix: str, limit: int) -> str:
        key = new_idempotency_key("sdk-" + prefix) if given is None else given
        if not re.match(r"[A-Za-z0-9_-]+\Z", key) or not 8 <= len(key) <= limit:
            raise self._bad("idempotency_key: 8-%d letters, digits, _ or -" % limit)
        return key

    def _areas(self, kind: str, pid: Optional[int] = None, name: Optional[str] = None) -> List[Area]:
        rows = self._get("proxy/area/" + kind, {"pid": pid, "name": name}).get("data") or []
        return [Area(_int(a.get("id")), _str(a.get("name")), a.get("code") or None, None if a.get("pid") is None else _int(a.get("pid"))) for a in rows]

    def _isps(self, country_id: int) -> List[Isp]:
        return [Isp(_str(o.get("key")), _str(o.get("label"))) for o in self._get("proxy/isp/catalog", {"country_id": country_id}).get("data") or []]

    def _resolve(self, kind: str, given: Place, pid: Optional[int] = None) -> Area:
        text = _str(given).strip()
        if not text:
            raise self._bad(kind)
        if re.match(r"[0-9]+\Z", text):
            # The name is needed to recognise proxies of this place.
            for area in self._areas(kind, pid):
                if area.id == int(text):
                    return area
            raise self._bad("%s %s" % (kind, text))
        q = text.lower()
        code = "gb" if kind == "country" and q == "uk" else q
        rows = self._areas(kind, pid, text)
        pick = [a for a in rows if a.name.lower() == q or (a.code or "").lower() == code]
        # The API filters on the name, so "US" finds Australia and Russia but not United States: look codes up in the full list.
        if not pick and re.match(r"[a-z]{2,3}\Z", code):
            pick = [a for a in self._areas(kind, pid) if (a.code or "").lower() == code]
        if not pick and len(rows) == 1:
            pick = rows
        if len(pick) == 1:
            return pick[0]
        options = ", ".join("%s (%d)" % (a.name, a.id) for a in (pick or rows)[:10])
        raise self._bad('%s "%s"%s' % (kind, text, ": " + options if options else ""))

    def _place(self, country: Place, state: Optional[Place], city: Optional[Place], isp: Optional[str], line: Optional[str], protocol: str,
               session: str, minutes: Optional[int], billing: str) -> _Place:
        targeted = state is not None or city is not None or isp is not None
        line = line or ("premium" if targeted else "budget")
        if line not in ("budget", "premium"):
            raise self._bad("line: budget or premium")
        if targeted and line != "premium":
            raise self._bad("state, city and isp need line premium")
        if city is not None and state is None:
            raise self._bad("city needs state")
        if session not in ("sticky", "rotating"):
            raise self._bad("session: sticky or rotating")
        if protocol not in ("http", "socks5"):
            raise self._bad("protocol: http or socks5")
        if billing not in ("auto", "package", "wallet"):
            raise self._bad("billing: auto, package or wallet")
        if minutes is not None:
            if session == "rotating":
                raise self._bad("session_minutes is for sticky sessions")
            if line != "budget":
                raise self._bad("session_minutes is for line budget")
            if isinstance(minutes, bool) or not isinstance(minutes, int) or not 1 <= minutes <= 120:
                raise self._bad("session_minutes: 1-120")
        c = self._resolve("country", country)
        chosen: Optional[Isp] = None
        if isp is not None:
            isps = self._isps(c.id)
            chosen = next((i for i in isps if i.key == isp.strip().lower()), None)
            if not chosen:
                raise self._bad('isp "%s": %s' % (isp, ", ".join(i.key for i in isps) or c.name))
        s = self._resolve("state", state, c.id) if state is not None else None
        ci = self._resolve("city", city, s.id) if city is not None and s else None
        return _Place(c, s, ci, chosen, line, " - ".join(a.name for a in (c, s, ci) if a))

    @staticmethod
    def _own_rotation(place: _Place, session: str) -> bool:
        """"-country-xx" would widen a state, city or ISP proxy to the country: those rotate by session_mode at creation."""
        return session == "rotating" and bool(place.isp or place.state)

    def _generate(self, place: _Place, protocol: str, session: str, minutes: Optional[int], billing: str, key: str,
                  wallet_key: Optional[str] = None) -> DynamicProxy:
        own = self._own_rotation(place, session)
        body: Dict[str, Any] = {"s": 1 if place.line == "premium" else 3, "protocol": protocol, "country_id": place.country.id,
                                "state_id": place.state.id if place.state else 0, "city_id": place.city.id if place.city else 0}
        if place.isp:
            body["isp"] = place.isp.key
        if own:
            body["session_mode"] = "rotating"

        def create(**extra: Any) -> Any:
            return self.request("POST", "proxy/api/proxy/dynamic/traffic", body={**body, **extra}, idempotency_key=key)

        billed_from, out = "traffic_package", None
        if billing != "wallet":
            try:
                out = create(idempotency_key=key)
            except Proxy302Error as e:
                # Like the Proxy302 console: with no traffic package for this line the wallet pays per GB.
                if billing == "package" or e.code != "no_traffic_package":
                    raise
        if out is None:
            billed_from = "wallet"
            out = create(billing_mode="payg_wallet", idempotency_key=wallet_key or key + "-payg")
        plain = self._created(out, protocol, key)
        return DynamicProxy(_int(out.get("token_id")), False, billed_from, " - ".join(x for x in (place.label, place.isp.name if place.isp else "") if x),
                            place.line, session, key, plain if own else self._with_session(plain, place, session, minutes))

    def _with_session(self, c: Connection, place: _Place, session: str, minutes: Optional[int]) -> Connection:
        """Username parameters: -country-<cc> without a session = new IP per connection; -session-<id> keeps one IP."""
        if session != "rotating":
            return self._rename(c, "%s-session-%s%s" % (c.username, _session_id(), "-sessTime-%d" % minutes if minutes else ""))
        code = place.country.code or next((a.code for a in self._areas("country") if a.id == place.country.id), None)
        if not code or not re.match(r"[A-Za-z]{2}\Z", code):
            raise self._bad("country code of " + place.country.name)
        return self._rename(c, "%s-country-%s" % (c.username, code.lower()))

    def _connection(self, protocol: str, host: str, port: int, username: str, password: str) -> Connection:
        mapped = self._domains.get(host.lower(), host)
        return Connection(protocol, mapped, port, username, password, proxy_url(protocol, username, password, mapped, port))

    @staticmethod
    def _rename(c: Connection, username: str) -> Connection:
        return Connection(c.protocol, c.host, c.port, username, c.password, proxy_url(c.protocol, username, c.password, c.host, c.port))

    def _created(self, raw: Any, protocol: str, key: str) -> Connection:
        if not isinstance(raw, dict) or not all(raw.get(k) for k in ("host", "port", "username", "password")):
            raise self._http.error("bad_response", idempotency_key=key)
        return self._connection(_protocol_of(raw["protocol"]) if raw.get("protocol") else protocol, str(raw["host"]), _int(raw["port"]), str(raw["username"]), str(raw["password"]))

    def _to_proxy(self, row: Mapping[str, Any], kind: str, billing: str) -> Proxy:
        protocol, status = _protocol_of(row.get("network")), _int(row.get("status"))
        complete = all(row.get(k) for k in ("username", "passwd", "host", "port"))
        return Proxy(
            token_id=_int(row.get("token_id") if row.get("token_id") is not None else row.get("id")), kind=kind, billing=billing, area=_str(row.get("proxy_area")),
            ip=_str(row.get("ip_addr")), line=_line_of(row.get("s")) if kind == "dynamic" else None,
            datacenter=_bool(row.get("is_data_center")) or bool(re.search(r"data ?center", _str(row.get("proxy_type")), re.I)),
            status=status, active=status in (1, 5), expires_at=_int(row.get("expired_on")) or None, auto_renew=_bool(row.get("is_auto_renew")),
            traffic_used_bytes=_int(row.get("traffic_usage")), remark=_str(row.get("remark")), protocol=protocol,
            connection=self._connection(protocol, str(row["host"]), _int(row["port"]), str(row["username"]), str(row["passwd"])) if complete else None)

    def _iterate(self, kind: str, billing: str, username: Optional[str] = None) -> Iterator[Proxy]:
        cursor: Optional[str] = None
        for page in range(1, _MAX_PAGES + 1):
            r = self.list_proxies(kind=kind, billing=billing, active_only=False, page=page, page_size=_PAGE_SIZE, cursor=cursor, username=username)
            yield from r.proxies
            if not r.has_more or not r.proxies:
                return
            cursor = r.next_cursor

    def _static_row(self, token_id: int) -> Proxy:
        for proxy in self._iterate("static", "ip"):
            if proxy.token_id == token_id:
                return proxy
        raise self._http.error("not_found", "static IP %d" % token_id)

    def _choose_plan(self, days: Optional[int], payway_id: Optional[int], datacenter: bool) -> _Plan:
        if payway_id is not None:
            return _Plan(self._id(payway_id, "payway_id"), None, None)
        if days is None:
            raise self._bad("days or payway_id")
        prices = self.get_prices()
        plans = prices.static_datacenter if datacenter else prices.static_residential
        fitting = sorted((p for p in plans if p.days == days and p.payway_id > 0), key=lambda p: p.price_ptc)
        if not fitting:
            raise self._bad("days %s: %s" % (days, ", ".join(dict.fromkeys(str(p.days) for p in plans))))
        return _Plan(fitting[0].payway_id, fitting[0].days, fitting[0].price_ptc)
