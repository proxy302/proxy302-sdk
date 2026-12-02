"""Errors carry a stable code and one plain-language next step."""

import re
from typing import Dict, Optional, Tuple

_ZH: Dict[str, Tuple[str, str]] = {
    "no_key": ("没有传 API 密钥", "请到 proxy302.com 的「API 密钥」页创建密钥，再用 api_key 传入"),
    "invalid_key": ("API 密钥格式不对", "格式是「密钥 ID:密钥」，或 p302_ 加 32 位字母、数字、_、-。请到 proxy302.com 的「API 密钥」页重新复制或新建密钥"),
    "bad_argument": ("参数不对", "请按提示改正参数"),
    "unauthorized": ("API 密钥无效或已删除", "请到 proxy302.com 的「API 密钥」页核对或新建密钥"),
    "account_not_linked": ("这个密钥还没有关联 Proxy302 账号", "请用 Proxy302 账号登录控制台重新创建密钥，仍不行请联系 Proxy302 客服"),
    "not_found": ("没有找到这条记录", "请核对编号，并确认它属于当前账号"),
    "invalid_request": ("请求参数没有通过校验", "请按接口返回的说明改正参数"),
    "conflict": ("与现有设置冲突", "请刷新数据后再试"),
    "rate_limited": ("请求太频繁", "请等一分钟再试"),
    "insufficient_balance": ("余额不足", "请到 proxy302.com 充值"),
    "no_traffic_package": ("这个档位没有可用的流量包", "请到 proxy302.com 购买流量包，或改用钱包按量计费"),
    "ip_unavailable": ("这个地区暂时没有可用的 IP", "请换一个国家、州或城市，或稍后再试"),
    "not_ready": ("连接还在准备", "请等 10 秒，用同一个 idempotency_key 再调用一次"),
    "idempotency_conflict": ("这个防重复编号已经用过，这次的参数和第一次不同", "请改回第一次的参数，或换一个新的 idempotency_key"),
    "feature_unavailable": ("这个功能暂未开放", "请联系 Proxy302 客服"),
    "service_unavailable": ("服务暂时不可用", "请稍后再试，持续出现请联系 Proxy302 客服"),
    "state_conflict": ("状态刚刚被别处改动", "请再调用一次"),
    "network": ("连不上 Proxy302", "请检查网络后再试"),
    "timeout": ("Proxy302 没有在限定时间内回应", "请稍后再试"),
    "bad_response": ("Proxy302 返回了无法识别的内容", "请稍后再试，持续出现请联系 Proxy302 客服"),
    "api_error": ("请求没有成功", "请看 api_message，或联系 Proxy302 客服"),
}
_EN: Dict[str, Tuple[str, str]] = {
    "no_key": ("No API key", "Create a key on the API keys page of proxy302.com and pass it as api_key"),
    "invalid_key": ("The API key is malformed", "It is <key id>:<secret>, or p302_ followed by 32 letters, digits, _ or -. Copy it again or create a new one on the API keys page of proxy302.com"),
    "bad_argument": ("Invalid argument", "Fix the argument named above"),
    "unauthorized": ("The API key is wrong or was deleted", "Check it or create a new one on the API keys page of proxy302.com"),
    "account_not_linked": ("This key is not linked to a Proxy302 account yet", "Sign in to the Proxy302 console and create a new key, or contact Proxy302 support"),
    "not_found": ("Not found", "Check the id and that it belongs to this account"),
    "invalid_request": ("The request was refused", "Fix the field named in the message"),
    "conflict": ("This conflicts with the current settings", "Refresh and try again"),
    "rate_limited": ("Too many requests", "Wait a minute and try again"),
    "insufficient_balance": ("Insufficient balance", "Top up at proxy302.com"),
    "no_traffic_package": ("No traffic package for this line", "Buy one at proxy302.com or bill the wallet as you go"),
    "ip_unavailable": ("No IP is available for this place right now", "Choose another country, state or city, or try later"),
    "not_ready": ("The connection is still being prepared", "Wait 10 seconds and call again with the same idempotency_key"),
    "idempotency_conflict": ("This idempotency key was already used with different parameters", "Use the parameters of the first call, or a new idempotency_key"),
    "feature_unavailable": ("This feature is not available", "Contact Proxy302 support"),
    "service_unavailable": ("The service is temporarily unavailable", "Try again later; contact Proxy302 support if it persists"),
    "state_conflict": ("The state was changed elsewhere a moment ago", "Call again"),
    "network": ("Could not reach Proxy302", "Check the network and try again"),
    "timeout": ("Proxy302 did not answer in time", "Try again later"),
    "bad_response": ("Proxy302 returned an unexpected answer", "Try again later; contact Proxy302 support if it persists"),
    "api_error": ("The request failed", "See api_message, or contact Proxy302 support"),
}

# After a purchase or renewal without an answer the order may have gone through.
_UNSURE = {
    "zh": "订单可能已经成功：请用同一个 idempotency_key 再调用一次，不会重复扣款",
    "en": "The order may have gone through: call again with the same idempotency_key, you are not charged twice",
}
_UNSURE_CODES = frozenset(("network", "timeout", "bad_response", "service_unavailable"))
_RETRYABLE = _UNSURE_CODES | {"rate_limited", "not_ready", "state_conflict"}


class Proxy302Error(Exception):
    """``code`` is stable; ``next_step`` is one sentence for the user; ``api_code`` and ``api_message`` are for logs.

    ``idempotency_key`` is set on purchases and renewals: call again with it and the order is not placed twice.
    """

    def __init__(self, code: str, detail: Optional[str] = None, *, api_code: Optional[int] = None, api_message: Optional[str] = None,
                 http_status: Optional[int] = None, idempotency_key: Optional[str] = None, lang: str = "zh") -> None:
        what, following = (_EN if lang == "en" else _ZH)[code]
        if idempotency_key and code in _UNSURE_CODES:
            following = _UNSURE["en" if lang == "en" else "zh"]
        if lang == "en":
            self.message = "%s%s. %s." % (what, " (%s)" % detail if detail else "", following)
        else:
            self.message = "%s%s，%s。" % (what, "（%s）" % detail if detail else "", following)
        super().__init__(self.message)
        self.code = code
        self.next_step = following
        self.api_code = api_code
        self.api_message = api_message
        self.http_status = http_status
        self.idempotency_key = idempotency_key

    @property
    def retryable(self) -> bool:
        """True when the same call can succeed later (purchases: with the same idempotency_key)."""
        return self.code in _RETRYABLE


_TEXTS = (
    ("account_not_linked", re.compile(r"legacy MySQL identity", re.I)),
    ("no_traffic_package", re.compile(r"^A matching prepaid traffic package is required|^No matching traffic package|^No unexpired traffic pool", re.I)),
    ("insufficient_balance", re.compile(r"insufficient\b.*\bbalance|balance insufficient", re.I)),
    ("ip_unavailable", re.compile(r"^Requested (static )?IP is unavailable|^No dynamic IP is available|^No fixed static traffic IP", re.I)),
    ("not_ready", re.compile(r"credential is not ready", re.I)),
    ("idempotency_conflict", re.compile(r"idempotency conflict", re.I)),
    ("feature_unavailable", re.compile(r"writes are not configured", re.I)),
)
_CODES = {404: "not_found", 400: "invalid_request", 422: "invalid_request", 409: "conflict", 429: "rate_limited", 503: "service_unavailable"}


def classify(api_code: Optional[int], msg: str) -> str:
    """Maps an API envelope (code, msg) to an error code. Business refusals share one envelope code, so the text decides."""
    if api_code == 401:
        return "unauthorized"
    for code, pattern in _TEXTS:
        if pattern.search(msg):
            return code
    return _CODES.get(api_code or 0, "api_error")
