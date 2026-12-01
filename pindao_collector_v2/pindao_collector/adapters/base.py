"""站点适配器基类与发现项。

适配器按目标域名注册，实现：
  - can_handle(url): 是否由本站点适配器处理
  - discover(page, url, ctx): 从该 URL 发现「商品详情页链接」或「中间跳转链接」
  - extract_image_sources(page): 从商品详情页提取候选详情图 URL

新增站点只需新增一个适配器并在 registry 注册，不必改动编排逻辑。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Optional

from ..security import host_of

if TYPE_CHECKING:
    from playwright.sync_api import Page


@dataclass
class DiscoveryItem:
    kind: str                       # "product" | "intermediate"
    url: str
    name: Optional[str] = None
    product_id: Optional[str] = None
    found_at: Optional[str] = None


@dataclass
class DiscoverContext:
    event_keyword: Optional[str] = None
    notes: list[str] = field(default_factory=list)
    max_products: int = 200
    max_depth: int = 3

    def note(self, msg: str) -> None:
        self.notes.append(msg)


class BaseAdapter:
    """子类覆盖 domain 与 can_handle；可选覆盖 discover / extract_image_sources / normalize_product_url。"""

    domain: str = ""

    def can_handle(self, url: str) -> bool:
        host = host_of(url)
        return host == self.domain or host.endswith("." + self.domain)

    def discover(self, page: "Page", url: str, ctx: DiscoverContext) -> list[DiscoveryItem]:
        raise NotImplementedError

    def extract_image_sources(self, page: "Page") -> list[str]:
        return []

    def normalize_product_url(self, url: str) -> str:
        return url

    def extract_product_name(self, page: "Page") -> Optional[str]:
        """从详情页提取商品名（默认取 <title> 去通用站点后缀）。子类可覆盖。"""
        try:
            title = (page.title() or "").strip()
        except Exception:
            return None
        if not title:
            return None
        for suffix in (" - SMTOWN &STORE", " | SMTOWN &STORE", " - SMTOWN", " | SMTOWN"):
            if title.endswith(suffix):
                title = title[: -len(suffix)].strip()
                break
        return title or None


# ---------------------------------------------------------------------------
# 共享：懒加载滚动（长图详情页常见）
# ---------------------------------------------------------------------------
def scroll_lazy_load(page: "Page", max_height: int = 40000, step: int = 900,
                     step_wait_ms: int = 80, tail_wait_ms: int = 600) -> None:
    try:
        height = page.evaluate("document.body.scrollHeight")
    except Exception:
        height = max_height
    try:
        for y in range(0, min(int(height), max_height), step):
            page.evaluate("(y)=>window.scrollTo(0,y)", y)
            page.wait_for_timeout(step_wait_ms)
    except Exception:
        pass
    page.wait_for_timeout(tail_wait_ms)
