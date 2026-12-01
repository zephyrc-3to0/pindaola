"""发现编排：从官方活动源 URL 出发，经中间跳转（X/Linktree）到商城，发现商品详情页。

- BFS + 最大深度，避免无限跳转
- 每个 URL 先过安全校验（HTTPS / 白名单 / SSRF）
- 未知站点明确记入 notes（需人工补充），不伪造发现
- confirmedCategoryUrl 作为贴文不可达时的回退入口
- hints.known_detail_urls 作为人工确认线索直接并入（标记来源，不计入自动发现统计）
"""
from __future__ import annotations

from typing import TYPE_CHECKING

from .adapters import get_adapter
from .adapters.base import DiscoverContext
from .contract import CollectionRequest, DiscoveredProduct
from .security import (
    SecurityConfig,
    RateLimiter,
    assert_safe_url,
    extract_product_id,
    host_of,
)

if TYPE_CHECKING:
    from playwright.sync_api import Page


def product_key(domain: str, product_id: str | None, url: str = "") -> str:
    if product_id:
        return f"{domain}|{product_id}"
    return f"{domain}|{url}"


def discover_products(
    page: "Page",
    request: CollectionRequest,
    sec_cfg: SecurityConfig,
    limiter: RateLimiter,
) -> tuple[list[DiscoveredProduct], list[str], list[str]]:
    hints = request.hints
    opts = request.options
    ctx = DiscoverContext(
        event_keyword=hints.event_name if hints else None,
        max_products=opts.max_products if opts else 200,
        max_depth=opts.max_redirects if opts else 5,  # 跳转深度与 redirects 对齐
    )

    products: dict[str, DiscoveredProduct] = {}
    visited: set[str] = set()
    queue: list[tuple[str, int]] = []

    def enqueue(url: str, depth: int) -> None:
        if url and url not in visited:
            queue.append((url, depth))

    enqueue(request.source_url, 0)
    if request.confirmed_category_url and request.confirmed_category_url != request.source_url:
        enqueue(request.confirmed_category_url, 0)
        ctx.note(f"using confirmedCategoryUrl as fallback entry: {request.confirmed_category_url}")

    # 人工确认线索：直接并入，但不计入「自动发现」（标记 discovered_from）
    if hints and hints.known_detail_urls:
        for name, u in (hints.known_detail_urls or {}).items():
            ok, reason = assert_safe_url(u, sec_cfg)
            if not ok:
                ctx.note(f"known_detail_url blocked ({name}): {reason}")
                continue
            pid = extract_product_id(u)
            domain = host_of(u)
            key = product_key(domain, pid, u)
            if key in products:
                continue
            products[key] = DiscoveredProduct(
                product_key=key,
                source_domain=domain,
                official_product_id=pid,
                name=name,
                detail_page_url=u,
                discovered_from="hint:known_detail_urls",
                discovery_depth=0,
            )

    errors: list[str] = []
    while queue:
        if len(products) >= ctx.max_products:
            break
        url, depth = queue.pop(0)
        if url in visited:
            continue
        visited.add(url)
        if depth > ctx.max_depth:
            ctx.note(f"max discovery depth exceeded for {url}")
            continue
        ok, reason = assert_safe_url(url, sec_cfg)
        if not ok:
            ctx.note(f"blocked url {url}: {reason}")
            continue
        adapter = get_adapter(url)
        if adapter is None:
            ctx.note(f"no site adapter for {url}; needs manual supplement")
            continue
        limiter.wait()
        try:
            items = adapter.discover(page, url, ctx)
        except Exception as e:
            msg = f"discover error on {url}: {str(e)[:140]}"
            ctx.note(msg)
            errors.append(msg)
            continue
        for it in items:
            ok2, reason2 = assert_safe_url(it.url, sec_cfg)
            if not ok2:
                ctx.note(f"blocked discovered url {it.url}: {reason2}")
                continue
            if it.kind == "product":
                domain = host_of(it.url)
                key = product_key(domain, it.product_id, it.url)
                if key in products:
                    continue
                products[key] = DiscoveredProduct(
                    product_key=key,
                    source_domain=domain,
                    official_product_id=it.product_id,
                    name=it.name,
                    detail_page_url=it.url,
                    discovered_from=it.found_at or url,
                    discovery_depth=depth,
                )
                if len(products) >= ctx.max_products:
                    break
            elif it.kind == "intermediate":
                enqueue(it.url, depth + 1)

    return list(products.values()), ctx.notes, errors
