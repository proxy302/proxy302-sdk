"""Transport for the Proxy302 open API (/open_api/v3). Answers are HTTP 200 with {code, msg, data}; success is code 0."""

import base64
import http.client
import json
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable, Dict, Mapping, Optional, Tuple

from ._errors import Proxy302Error, classify
from ._version import __version__

CLIENT_ID = "proxy302-sdk-python/" + __version__
#: (method, url, headers, body, timeout) -> (status, body)
Sender = Callable[[str, str, Dict[str, str], Optional[bytes], float], Tuple[int, bytes]]

_BEARER_KEY = re.compile(r"p302_[A-Za-z0-9_-]{32}")
_RETRIED = frozenset(("network", "timeout", "rate_limited", "service_unavailable"))


def build_authorization(api_key: Optional[str], api_secret: Optional[str] = None, lang: str = "zh") -> str:
    key = (api_key or "").strip()
    secret = (api_secret or "").strip()
    if not key:
        raise Proxy302Error("no_key", lang=lang)
    bearer = re.match(r"bearer\s+(.*)", key, re.I)
    if bearer and not _BEARER_KEY.fullmatch(bearer.group(1)):
        raise Proxy302Error("invalid_key", lang=lang)
    if bearer or re.match(r"basic\s+\S+$", key, re.I):
        return key
    if re.search(r"\s", key):
        raise Proxy302Error("invalid_key", lang=lang)
    if secret:
        return "Basic " + base64.b64encode(("%s:%s" % (key, secret)).encode()).decode()
    if key.startswith("p302_"):
        if not _BEARER_KEY.fullmatch(key):
            raise Proxy302Error("invalid_key", lang=lang)
        return "Bearer " + key
    if ":" in key:
        return "Basic " + base64.b64encode(key.encode()).decode()
    if len(key) >= 16 and re.match(r"[A-Za-z0-9+/]+={0,2}$", key):
        return "Basic " + key
    raise Proxy302Error("invalid_key", lang=lang)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None  # the key must not travel to another address


def _send(method: str, url: str, headers: Dict[str, str], body: Optional[bytes], timeout: float) -> Tuple[int, bytes]:
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.build_opener(_NoRedirect).open(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as e:
        with e:
            return e.code, e.read()


class Transport:
    def __init__(self, api_key: Optional[str], api_secret: Optional[str], base_url: str, lang: str, timeout: float, write_timeout: float,
                 query_retries: int, retry_delay: float, sender: Optional[Sender]) -> None:
        self.lang = lang
        self.base_url = base_url.rstrip("/")
        # The key travels in a header: plain http is accepted for local tests only.
        if not re.match(r"https://", self.base_url, re.I) and not re.match(r"http://(127\.0\.0\.1|localhost)(:\d+)?$", self.base_url, re.I):
            raise self.error("bad_argument", "base_url must start with https://")
        self._authorization = build_authorization(api_key, api_secret, lang)
        self._timeout = timeout
        self._write_timeout = write_timeout
        self._query_retries = max(0, query_retries)
        self._retry_delay = retry_delay
        self._sender = sender or _send

    def error(self, code: str, detail: Optional[str] = None, **info: Any) -> Proxy302Error:
        return Proxy302Error(code, detail, lang=self.lang, **info)

    def request(self, method: str, path: str, query: Optional[Mapping[str, Any]] = None, body: Optional[Mapping[str, Any]] = None,
                headers: Optional[Mapping[str, str]] = None, idempotency_key: Optional[str] = None) -> Any:
        """Only GET is repeated after a network failure."""
        attempts = self._query_retries + 1 if method == "GET" else 1
        attempt = 1
        while True:
            try:
                return self._once(method, path, query, body, headers, idempotency_key)
            except Proxy302Error as e:
                if attempt >= attempts or e.code not in _RETRIED:
                    raise
            time.sleep(self._retry_delay * 2 ** (attempt - 1))
            attempt += 1

    def _once(self, method: str, path: str, query: Optional[Mapping[str, Any]], body: Optional[Mapping[str, Any]],
              headers: Optional[Mapping[str, str]], key: Optional[str]) -> Any:
        url = "%s/open_api/v3/%s" % (self.base_url, path.lstrip("/"))
        params = {k: str(v) for k, v in (query or {}).items() if v is not None and v != ""}
        if params:
            url += "?" + urllib.parse.urlencode(params)
        sent = {"Authorization": self._authorization, "Accept": "application/json", "User-Agent": CLIENT_ID, "X-Proxy302-Client": CLIENT_ID}
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            sent["Content-Type"] = "application/json"
        sent.update(headers or {})
        failure: Optional[Proxy302Error] = None
        status, raw = 0, b""
        try:
            status, raw = self._sender(method, url, sent, data, self._timeout if method == "GET" else self._write_timeout)
        except (OSError, http.client.HTTPException) as e:
            reason = getattr(e, "reason", e)
            timed_out = isinstance(reason, (socket.timeout, TimeoutError))
            failure = self.error("timeout" if timed_out else "network", None if timed_out else type(reason).__name__, idempotency_key=key)
        if failure:
            raise failure  # outside the except block: tracebacks stay short and carry no request data
        if status == 401:
            raise self.error("unauthorized", http_status=status, idempotency_key=key)
        if status == 429:
            raise self.error("rate_limited", http_status=status, idempotency_key=key)
        try:
            answer = json.loads(raw.decode("utf-8"))
        except ValueError:
            answer = None
        if not isinstance(answer, dict) or not isinstance(answer.get("code"), int):
            raise self.error("service_unavailable" if status >= 500 else "bad_response", "HTTP %d" % status, http_status=status, idempotency_key=key)
        if answer["code"] != 0:
            msg = answer["msg"] if isinstance(answer.get("msg"), str) else ""
            code = classify(answer["code"], msg)
            # Validation texts name the wrong field; other texts stay in api_message.
            raise self.error(code, msg if code == "invalid_request" else None, api_code=answer["code"], api_message=msg, http_status=status, idempotency_key=key)
        return answer.get("data")
