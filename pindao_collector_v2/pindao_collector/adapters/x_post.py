"""官方 X (Twitter) 贴文适配器：提取贴文中的出站链接。

X 对无头浏览器有较强反爬（常返回 403）。本适配器只做「尽力提取 + 明确报告」：
若无法访问，记入 discovery_notes，由编排层回退到 confirmedCategoryUrl，
绝不伪造发现结果。本阶段不尝试绕过登录、验证码或访问限制。
"""
from __future__ import annotations

from typing import TYPE_CHECKING
from urllib.parse import urlparse

from ..security import host_of
from .base import BaseAdapter, DiscoveryItem, DiscoverContext

if TYPE_CHECKING:
    from playwright.sync_api import Page

_X_HOSTS = {"x.com", "twitter.com", "mobile.twitter.com", "www.x.com", "www.twitter.com"}


class XPostAdapter(BaseAdapter):
    domain = "x.com"

    def can_handle(self, url: str) -> bool:
        return host_of(url) in _X_HOSTS

    def discover(self, page: "Page", url: str, ctx: DiscoverContext) -> list[DiscoveryItem]:
        items: list[DiscoveryItem] = []
        try:
            resp = page.goto(url, wait_until="domcontentloaded", timeout=20000)
            status = resp.status if resp else 0
            if status and status >= 400:
                ctx.note(f"X post returned HTTP {status} for {url}; likely bot-blocked. "
                         "Needs manual supplement; falling back to confirmedCategoryUrl if provided.")
                return items
            page.wait_for_timeout(2000)
            hrefs = page.evaluate(
                "Array.from(document.querySelectorAll('a[href]')).map(a=>a.href)"
            ) or []
            cur_host = host_of(url)
            for href in hrefs:
                h = host_of(href)
                if not h or h == cur_host or h in _X_HOSTS:
                    continue
                if not href.startswith("http"):
                    continue
                items.append(DiscoveryItem(kind="intermediate", url=href, found_at=url))
            if not items:
                ctx.note(f"X post {url} parsed but no outbound product/store links found; "
                         "needs manual supplement.")
        except Exception as e:
            ctx.note(f"X post {url} inaccessible: {str(e)[:120]}; needs manual supplement.")
        return items

    def extract_image_sources(self, page: "Page") -> list[str]:
        return []
