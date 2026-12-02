"""安全与资源限制：HTTPS、SSRF、跳转校验、域名白名单、体积/超时/限速。

阶段 1A 为本地模块，SSRF 防护采用「解析 host -> 校验 IP 非公网保留段」的最佳努力方案；
生产部署应在服务层网关侧再做一次 egress 控制。不绕过登录、验证码或访问限制。
"""
from __future__ import annotations

import ipaddress
import re
import socket
import time
from dataclasses import dataclass, field
from urllib.parse import urlparse

# 默认允许的目标域名（官方来源）。可通过 SecurityConfig.allowed_domains 覆盖。
# 2026-12-02 扩容：YG/JYP/HYBE/STARSHIP/CUBE/FNC/RBW/KQ/PLAVE 等 K-pop 官方商店。
# domain_allowed 支持子域匹配（host.endswith("." + d)），故主域即可覆盖 m/en/cn/jp 等子域。
DEFAULT_ALLOWED_DOMAINS = frozenset({
    # SM
    "smtownandstore.com",
    "smtown.com",
    "nct-jp.net",
    # X / Twitter / Linktree（活动入口）
    "x.com",
    "twitter.com",
    "linktr.ee",
    # HYBE 系
    "weverse.io",
    "shop.weverse.io",
    # YG SELECT
    "ygselect.com",
    # JYP SHOP
    "thejypshop.com",
    # STARSHIP SQUARE
    "starship-square.com",
    # CUBEE（CUBE）
    "cubee.co.kr",
    # FNC STORE
    "fncstore.com",
    # BIZENT（RBW）
    "bizent.co.kr",
    # KQ SHOP
    "kqshop.kr",
    # VLAST（PLAVE）
    "vlast.com",
})

_PRIVATE_NETS = [
    ipaddress.ip_network(n)
    for n in (
        "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
        "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
        "192.88.99.0/24", "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24",
        "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "255.255.255.255/32",
        "::1/128", "fc00::/7", "fe80::/10", "::ffff:0:0/96",
    )
]


@dataclass
class SecurityConfig:
    allowed_domains: frozenset[str] = field(default_factory=lambda: DEFAULT_ALLOWED_DOMAINS)
    max_redirects: int = 5
    https_only: bool = True
    enable_ssrf_check: bool = True


def normalize_url(url: str) -> str:
    url = (url or "").strip()
    if not url:
        return ""
    # 去除尾部空白与常见追踪参数（保留路径语义），小写 scheme/host 仅用于比较，不改原值
    return url


def host_of(url: str) -> str:
    try:
        return (urlparse(url).hostname or "").lower()
    except Exception:
        return ""


def is_https(url: str) -> bool:
    try:
        return urlparse(url).scheme.lower() == "https"
    except Exception:
        return False


def _is_private_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str)
    except ValueError:
        return True  # 无法解析视为不安全
    return any(ip in net for net in _PRIVATE_NETS)


def host_resolves_to_private(host: str) -> bool:
    """解析 host 所有 A/AAAA 记录，任一命中保留段即判定为 SSRF 风险。"""
    if not host:
        return True
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return True  # 无法解析 -> 拒绝
    except Exception:
        return True
    for info in infos:
        ip_str = info[4][0]
        if _is_private_ip(ip_str):
            return True
    return False


def domain_allowed(host: str, allowed: frozenset[str]) -> bool:
    if not host:
        return False
    if host in allowed:
        return True
    # 允许子域：host 以 .allowed_domain 结尾
    return any(host.endswith("." + d) for d in allowed)


def is_literal_private_host(host: str) -> bool:
    """不做 DNS 解析的快速校验：localhost / 字面量私有 IP。普通域名返回 False。"""
    if not host:
        return True
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False  # 普通域名，留待 DNS 解析校验
    return any(ip in net for net in _PRIVATE_NETS)


def assert_safe_url(url: str, cfg: SecurityConfig, resolve_dns: bool = True) -> tuple[bool, str]:
    """校验单个 URL 是否可访问。返回 (ok, reason)。

    resolve_dns=True：完整 SSRF 校验（DNS 解析，采集/worker 侧使用）。
    resolve_dns=False：提交期快速校验（HTTPS + 白名单 + 字面量私有地址），
    DNS 级 SSRF 由 worker 在真实采集前再次执行，避免 API 提交被网络环境阻塞。
    """
    if not url:
        return False, "empty url"
    if cfg.https_only and not is_https(url):
        return False, "scheme must be https"
    host = host_of(url)
    if not domain_allowed(host, cfg.allowed_domains):
        return False, f"domain not in whitelist: {host}"
    if cfg.enable_ssrf_check:
        if resolve_dns:
            if host_resolves_to_private(host):
                return False, f"host resolves to private/reserved ip (SSRF): {host}"
        elif is_literal_private_host(host):
            return False, f"literal private/loopback host (SSRF): {host}"
    return True, ""


def assert_safe_redirect(from_url: str, to_url: str, cfg: SecurityConfig) -> tuple[bool, str]:
    """校验跳转目标。"""
    ok, reason = assert_safe_url(to_url, cfg)
    if not ok:
        return False, f"redirect blocked: {reason}"
    return True, ""


# ---------------------------------------------------------------------------
# 限速器
# ---------------------------------------------------------------------------
class RateLimiter:
    """简单的请求间隔限速（线程不安全，阶段 1A 默认串行足够）。"""

    def __init__(self, interval_ms: int):
        self.interval = interval_ms / 1000.0
        self._last = 0.0

    def wait(self) -> None:
        if self.interval <= 0:
            return
        now = time.monotonic()
        delta = now - self._last
        if delta < self.interval:
            time.sleep(self.interval - delta)
        self._last = time.monotonic()


# ---------------------------------------------------------------------------
# 商品 URL / ID 解析（站点无关的小工具）
# ---------------------------------------------------------------------------
_PRODUCT_ID_RE = re.compile(r"/product/[^/]+?/(\d+)(?:/|$)")


def extract_product_id(url: str) -> str | None:
    if not url:
        return None
    m = _PRODUCT_ID_RE.search(url)
    return m.group(1) if m else None
