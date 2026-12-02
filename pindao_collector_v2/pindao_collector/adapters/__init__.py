"""站点适配器注册中心。新增站点：实现 BaseAdapter 子类并加入 ADAPTERS。"""
from __future__ import annotations

from typing import Optional

from .base import BaseAdapter, DiscoveryItem, DiscoverContext
from .cafe24 import Cafe24Adapter
from .linktree import LinktreeAdapter
from .smtown import SmtownAdapter
from .x_post import XPostAdapter

ADAPTERS: list[BaseAdapter] = [
    XPostAdapter(),
    LinktreeAdapter(),
    SmtownAdapter(),
    Cafe24Adapter(),
]


def get_adapter(url: str) -> Optional[BaseAdapter]:
    for adapter in ADAPTERS:
        if adapter.can_handle(url):
            return adapter
    return None


__all__ = ["ADAPTERS", "get_adapter", "BaseAdapter", "DiscoveryItem", "DiscoverContext"]
