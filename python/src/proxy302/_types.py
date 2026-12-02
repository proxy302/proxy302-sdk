from dataclasses import dataclass, field
from typing import Dict, List, Optional


@dataclass(frozen=True)
class Area:
    id: int
    name: str
    code: Optional[str] = None
    pid: Optional[int] = None


@dataclass(frozen=True)
class Isp:
    key: str
    name: str


@dataclass(frozen=True)
class Account:
    uid: str
    name: str
    email: str
    active: bool


@dataclass(frozen=True)
class Balance:
    balance_ptc: float
    currency: str


@dataclass(frozen=True)
class GbPrice:
    line: str
    per_gb_ptc: float


@dataclass(frozen=True)
class TrafficPackage:
    line: str
    gb: float
    per_gb_ptc: float
    total_ptc: float


@dataclass(frozen=True)
class StaticPlan:
    payway_id: int
    days: int
    price_ptc: float
    name: str


@dataclass(frozen=True)
class Prices:
    usd_per_ptc: float
    pay_as_you_go: List[GbPrice]
    packages: List[TrafficPackage]
    static_residential: List[StaticPlan]
    static_datacenter: List[StaticPlan]


@dataclass(frozen=True)
class Connection:
    """``host`` is your domain when entry_domains maps it. The password is left out of repr()."""

    protocol: str
    host: str
    port: int
    username: str
    password: str = field(repr=False)
    url: str = field(repr=False)


@dataclass(frozen=True)
class Proxy:
    token_id: int
    kind: str
    billing: str
    area: str
    ip: str
    line: Optional[str]
    datacenter: bool
    status: int
    active: bool
    expires_at: Optional[int]
    auto_renew: bool
    traffic_used_bytes: int
    remark: str
    protocol: str
    connection: Optional[Connection]


@dataclass(frozen=True)
class ProxyPage:
    total: int
    page: int
    has_more: bool
    next_cursor: Optional[str]
    proxies: List[Proxy]


@dataclass(frozen=True)
class DynamicProxy:
    """``connection`` is ready to use: the session is in the username. ``billed_from`` is set when this call created the proxy."""

    token_id: int
    reused: bool
    billed_from: Optional[str]
    area: str
    line: str
    session: str
    idempotency_key: Optional[str]
    connection: Connection


@dataclass(frozen=True)
class StaticPurchase:
    """``days`` and ``price_ptc`` are known when the plan was chosen with days."""

    token_id: int
    area: str
    days: Optional[int]
    price_ptc: Optional[float]
    idempotency_key: str
    connection: Connection


@dataclass(frozen=True)
class Renewal:
    token_id: int
    order_id: str
    expires_at: int
    days: int
    replayed: bool
    idempotency_key: str


@dataclass(frozen=True)
class AutoRenew:
    token_id: int
    auto_renew: bool
    changed: bool


@dataclass(frozen=True)
class RotateConnection:
    token_id: int
    connection: Connection


@dataclass(frozen=True)
class RotateOutcome:
    token_id: int
    rotated_sessions: int
    note: Optional[str] = None


@dataclass(frozen=True)
class RotateResult:
    """Use ``connections`` now; the plain username changes its sticky IP within ``apply_within_seconds``."""

    connections: List[RotateConnection]
    results: List[RotateOutcome]
    apply_within_seconds: int


@dataclass(frozen=True)
class Pool:
    id: object
    name: str
    used_bytes: int
    total_bytes: int
    expires_at: Optional[int]


@dataclass(frozen=True)
class Traffic:
    remaining_bytes: int
    pools: List[Pool]


@dataclass(frozen=True)
class Usage:
    """Bytes by category: ``total_bytes`` for the period, ``daily_bytes`` in the order of ``days``."""

    start_time: int
    end_time: int
    days: List[str]
    total_bytes: Dict[str, int]
    daily_bytes: Dict[str, List[int]]


@dataclass(frozen=True)
class ProxyUsage:
    token_id: int
    used_bytes: int
