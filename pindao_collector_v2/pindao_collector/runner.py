"""采集主入口：run_collection(request) -> CollectionResult。

可被 FastAPI 服务层直接调用（标准 Python 函数 + Pydantic 入参/出参）。
阶段 1A 不接数据库、不接真实 AI 模型；状态持久化到本地 JSON manifest。
"""
from __future__ import annotations

import datetime as _dt
from pathlib import Path
from typing import Optional

from playwright.sync_api import sync_playwright

from . import task_store
from .adapters import get_adapter
from .contract import (
    CollectionRequest,
    CollectionResult,
    DiscoveredProduct,
    ProductImage,
)
from .discover import discover_products
from .image_collector import collect_product_images
from .parser import parse_product
from .security import SecurityConfig, RateLimiter, assert_safe_url

DEFAULT_OUTPUT_ROOT = str(Path(__file__).resolve().parent.parent / "output")


def _now_iso() -> str:
    return _dt.datetime.now(_dt.timezone.utc).isoformat()


def _aggregate_task_status(products: list[DiscoveredProduct], fatal: bool) -> str:
    if fatal or not products:
        return "failed"
    bad = [p for p in products if p.status in ("images_failed", "failed")]
    missing = [p for p in products if p.status == "images_missing"]
    if bad or missing:
        return "partial"
    if all(p.status == "images_ok" for p in products):
        return "completed"
    return "partial"


def _mark_suspected_shared(products: list[DiscoveredProduct]) -> int:
    """跨商品完全相同的图片标记为疑似公共素材，但保留（不删除）。返回被标记的图片数。"""
    hash_owners: dict[str, set[str]] = {}
    for p in products:
        for im in p.images:
            if im.status == "downloaded" and im.sha256:
                hash_owners.setdefault(im.sha256, set()).add(p.product_key)
    shared = {h for h, owners in hash_owners.items() if len(owners) >= 2}
    marked = 0
    if shared:
        for p in products:
            for im in p.images:
                if im.sha256 in shared and not im.suspected_shared:
                    im.suspected_shared = True
                    marked += 1
    return marked


def run_collection(
    request: CollectionRequest,
    output_root: Optional[str] = None,
    page=None,
) -> CollectionResult:
    """执行一次采集任务。page 可注入以便测试；否则内部启动 headless Chromium。"""
    if request.options is None:
        from .contract import CollectionOptions
        opts = CollectionOptions()
    else:
        opts = request.options

    out_root = output_root or DEFAULT_OUTPUT_ROOT
    sec_cfg = SecurityConfig(max_redirects=opts.max_redirects)
    limiter = RateLimiter(opts.request_interval_ms)

    started = _now_iso()
    result = CollectionResult(
        task_id=request.task_id,
        source_url=request.source_url,
        status="collecting",
        started_at=started,
        event_name=request.hints.event_name if request.hints else None,
        confirmed_category_url=request.confirmed_category_url,
        output_dir=str(task_store.task_dir(request.task_id, out_root)),
    )

    # ---- 恢复：加载已有 manifest ----
    existing = task_store.load_manifest(request.task_id, out_root) or {}
    existing_index = task_store.product_index(existing)

    stats = {
        "discovered": 0, "with_images": 0, "images_missing": 0, "images_failed": 0,
        "products_reused": 0, "images_downloaded_this_run": 0,
        "images_suspected_shared": 0, "parsed": 0,
        # 改动 5：活动范围过滤三档计数
        "kept": 0, "pending_confirmation": 0, "filtered": 0,
    }
    fatal_errors: list[str] = []

    def _persist() -> None:
        result.stats = stats
        task_store.save_manifest(request.task_id, out_root, result.model_dump())

    owns_browser = page is None
    pw = None
    try:
        if owns_browser:
            pw = sync_playwright().start()
            browser = pw.chromium.launch(headless=opts.headless)
            page = browser.new_page(viewport={"width": 1280, "height": 900})

        # 1) 发现商品
        discovered, notes, disc_errors = discover_products(page, request, sec_cfg, limiter)
        result.discovery_notes.extend(notes)
        result.errors.extend(disc_errors)
        stats["discovered"] = len(discovered)

        # 2) 与已有 manifest 合并（恢复）：已验证商品复用，不重新下载
        merged: dict[str, DiscoveredProduct] = {}
        # 先保留已有的（含未被本次重新发现的，避免数据丢失）
        for key, ep in existing_index.items():
            merged[key] = DiscoveredProduct(**ep)
        for p in discovered:
            merged[p.product_key] = p  # 新发现覆盖占位；已验证的会在下方被复用替换

        products = list(merged.values())
        fatal = len(products) == 0

        # 3) 逐商品采集（或复用）
        for p in products:
            # 改动 5：按活动关键词过滤——filtered / pending_confirmation 不下载图片
            # 但保留在 manifest 里（pending_confirmation 供管理员后续确认为 kept；
            # filtered 供展示被过滤清单）。无关键词时 filter_status 为 None，照常下载。
            fs = p.filter_status
            if fs == "filtered":
                stats["filtered"] += 1
                continue
            if fs == "pending_confirmation":
                stats["pending_confirmation"] += 1
                continue
            stats["kept"] += 1

            old = existing_index.get(p.product_key)
            if old and task_store.product_has_verified_images(old):
                # 中断恢复：复用已验证图片，不清空、不重下
                reuse = DiscoveredProduct(**old)
                merged[p.product_key] = reuse
                stats["products_reused"] += 1
                stats["with_images"] += 1
                # 解析 stub 仍跑一次（幂等，不消耗网络）
                fields, unable, ps = parse_product(reuse)
                reuse.parse_fields = fields
                reuse.fields_unable_to_confirm = unable
                reuse.parse_status = ps
                continue

            adapter = get_adapter(p.detail_page_url)
            if adapter is None:
                p.status = "failed"
                p.errors.append(f"no adapter for {p.detail_page_url}")
                stats["images_failed"] += 1
                continue
            try:
                images, errs, html_path, info_path = collect_product_images(
                    page, p.detail_page_url, adapter, opts,
                    request.task_id, out_root, limiter, p.product_key,
                )
            except Exception as e:
                images, errs, html_path, info_path = [], [f"collect exception: {str(e)[:140]}"], None, None
            p.images = images
            p.html_evidence_path = html_path
            p.product_info_path = info_path
            p.errors.extend(errs[:5])
            stats["images_downloaded_this_run"] += len(images)
            if images:
                p.status = "images_ok"
                stats["with_images"] += 1
            elif errs:
                p.status = "images_failed"
                stats["images_failed"] += 1
            else:
                p.status = "images_missing"
                stats["images_missing"] += 1
            # 详情页回填商品名：列表页锚文本可能为空，此时从详情 <title> 提取
            if not p.name:
                try:
                    nm = adapter.extract_product_name(page)
                    if nm:
                        p.name = nm[:200]
                except Exception:
                    pass
            # 4) 解析 stub（阶段 1A 不接模型，明确标记未解析）
            fields, unable, ps = parse_product(p)
            p.parse_fields = fields
            p.fields_unable_to_confirm = unable
            p.parse_status = ps
            _persist()  # 每商品后落盘，支持中断恢复

        products = list(merged.values())
        # 5) 跨商品疑似公共素材标记（保留不删）
        stats["images_suspected_shared"] = _mark_suspected_shared(products)
        stats["parsed"] = sum(1 for p in products if p.parse_status == "parse_not_run")

        result.products = products
        result.status = _aggregate_task_status(products, fatal)
    except Exception as e:
        fatal_errors.append(f"runner fatal: {str(e)[:200]}")
        result.errors.extend(fatal_errors)
        result.status = "failed"
    finally:
        if owns_browser and pw is not None:
            try:
                page.context.close() if page is not None else None
            except Exception:
                pass
            try:
                pw.stop()
            except Exception:
                pass
        result.finished_at = _now_iso()
        _persist()
    return result
