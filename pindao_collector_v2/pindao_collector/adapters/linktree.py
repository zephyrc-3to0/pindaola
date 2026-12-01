"""Linktree 中间跳转适配器：提取 linktr.ee 页面上的出站链接。"""
from __future__ import annotations

from typing import TYPE_CHECKING
from urllib.parse import urlparse

from ..security import host_of
from .base import BaseAdapter, DiscoveryItem, DiscoverContext

if TYPE_CHECKING:
    from playwright.sync_api import Page


class LinktreeAdapter(BaseAdapter):
    domain = "linktr.ee"

    def can_handle(self, url: str) -> bool:
        host = host_of(url)
        return host == "linktr.ee" or host.endswith(".linktr.ee")

    def discover(self, page: "Page", url: str, ctx: DiscoverContext) -> list[DiscoveryItem]:
        items: list[DiscoveryItem] = []
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=25000)
            page.wait_for_timeout(2500)
            hrefs = page.evaluate(
                "Array.from(document.querySelectorAll('a[href]')).map(a=>a.href)"
            ) or []
            for href in hrefs:
                h = host_of(href)
                if not h or h == "linktr.ee" or h.endswith(".linktr.ee"):
                    continue
                if not href.startswith("http"):
                    continue
                items.append(DiscoveryItem(kind="intermediate", url=href, found_at=url))
            if not items:
                ctx.note(f"Linktree {url} parsed but no outbound links found.")
        except Exception as e:
            ctx.note(f"Linktree {url} inaccessible: {str(e)[:120]}")
        return items

    def extract_image_sources(self, page: "Page") -> list[str]:
        return []
