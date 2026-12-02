"""商品详情长图采集。

保留 legacy 已验证有效的流程：移动端 URL 优先（失败回退原链接）、滚动触发懒加载、
#prdDetail 容器取图、Referer 下载、尺寸/体积过滤、SHA-256 去重。

新增：
- 有限重试（page / image 各自）
- 请求限速
- 单图体积上限（防超大响应）
- 每图元数据（sha256/尺寸/格式/字节/来源/状态/错误）持久化
- 仅当商品未验证通过时才覆盖其目录；已验证商品由 runner 跳过，不会被清空
"""
from __future__ import annotations

import hashlib
import json
from io import BytesIO
from typing import TYPE_CHECKING
from urllib.parse import urljoin

from PIL import Image

from . import task_store
from .adapters.base import BaseAdapter, scroll_lazy_load
from .contract import CollectionOptions, ProductImage
from .jsonld_extractor import extract_jsonld_evidence
from .product_info_extractor import extract_product_info_text, save_product_info_evidence
from .security import RateLimiter, host_of

if TYPE_CHECKING:
    from playwright.sync_api import Page


def _ext_for(fmt: str | None) -> str:
    f = (fmt or "").upper()
    if f == "PNG":
        return ".png"
    if f == "WEBP":
        return ".webp"
    if f == "GIF":
        return ".gif"
    return ".jpg"


def collect_product_images(
    page: "Page",
    detail_url: str,
    adapter: BaseAdapter,
    opts: CollectionOptions,
    task_id: str,
    output_root: str,
    limiter: RateLimiter,
    product_key: str,
) -> tuple[list[ProductImage], list[str], Optional[str], Optional[str]]:
    """下载单个商品的详情长图 + JSON-LD 结构化证据 + 商品信息文字区证据。

    返回 (images, errors, html_structured_path, product_info_path)。
    html_structured_path / product_info_path 为 JSON 文件路径；无证据时为 None
    （不影响图片采集）。改动 6：两个证据都按商品隔离，写入商品自己的图片目录。
    """
    errors: list[str] = []
    results: list[dict] = []
    html_structured_path: Optional[str] = None
    product_info_path: Optional[str] = None

    targets: list[str] = []
    norm = adapter.normalize_product_url(detail_url)
    for t in (norm, detail_url):
        if t and t not in targets:
            targets.append(t)

    for target in targets:
        page_ok = False
        for attempt in range(opts.max_retries + 1):
            limiter.wait()
            try:
                page.goto(target, wait_until="domcontentloaded", timeout=opts.page_timeout_ms)
                page.wait_for_timeout(1000)
                page_ok = True
                break
            except Exception as e:
                errors.append(f"page[{attempt}] {str(e)[:120]}")
        if not page_ok:
            continue

        scroll_lazy_load(page)

        # --- JSON-LD 结构化证据提取（阶段 2.5 新增；改动 6：证据按商品隔离）---
        # 修复前：写到 img_dir.parent / "jsonld.json"（即 images/jsonld.json），
        # 所有商品互相覆盖，解析时每件读到的都是最后写入的那件（价格串扰根因）。
        # 修复后：写到商品自己的图片目录 img_dir / "jsonld.json"，随 manifest 的
        # html_evidence_path 被解析侧按商品读取，天然隔离。
        try:
            html = page.content()
            structured = extract_jsonld_evidence(html, target, product_key)
            if structured is not None:
                img_dir = task_store.product_image_dir(task_id, output_root, product_key)
                js_path = img_dir / "jsonld.json"
                js_path.parent.mkdir(parents=True, exist_ok=True)
                js_path.write_text(
                    json.dumps(structured, ensure_ascii=False, indent=2),
                    encoding="utf-8",
                )
                html_structured_path = str(js_path)
        except Exception as e:
            errors.append(f"jsonld {str(e)[:100]}")

        # --- 商品信息文字区提取（改动 6 缺陷二：材质/尺寸/重量/组成/选项）---
        # 这些字段在「상품정보」文字区，不在详情长图里；原流程漏采导致
        # material_size_spec AI 原值全空。提取后存到商品自己的目录。
        try:
            info = extract_product_info_text(page, target)
            if info is not None:
                img_dir = task_store.product_image_dir(task_id, output_root, product_key)
                product_info_path = save_product_info_evidence(info, img_dir)
        except Exception as e:
            errors.append(f"product_info {str(e)[:100]}")

        try:
            sources = adapter.extract_image_sources(page)
        except Exception as e:
            errors.append(f"sources {str(e)[:100]}")
            sources = []

        for src in sources:
            limiter.wait()
            data = None
            last_err = None
            for attempt in range(opts.max_retries + 1):
                try:
                    resp = page.request.get(
                        urljoin(target, src),
                        timeout=opts.image_timeout_ms,
                        headers={"Referer": target},
                    )
                    if not resp.ok:
                        last_err = f"http {resp.status}"
                        continue
                    ctype = resp.headers.get("content-type", "")
                    if "image/" not in ctype:
                        last_err = f"bad content-type {ctype}"
                        continue
                    data = resp.body()
                    break
                except Exception as e:
                    last_err = str(e)[:100]
                    continue
            if data is None:
                if last_err:
                    errors.append(f"image {last_err}")
                continue
            if len(data) < opts.min_image_bytes:
                continue
            if len(data) > opts.max_image_bytes:
                errors.append(f"image too large {len(data)} bytes (limit {opts.max_image_bytes})")
                continue
            try:
                im = Image.open(BytesIO(data))
                width, height = im.size
                fmt = im.format
            except Exception as e:
                errors.append(f"image decode {str(e)[:80]}")
                continue
            if width < opts.min_image_width or height < opts.min_image_height:
                continue
            if height / max(width, 1) < opts.min_aspect_ratio:
                continue
            digest = hashlib.sha256(data).hexdigest()
            results.append({
                "hash": digest, "data": data, "ext": _ext_for(fmt),
                "width": width, "height": height, "bytes": len(data),
                "format": fmt, "source": src, "page": target,
            })
        if results:
            break  # 第一个成功的 target 即可

    # 商品内按 hash 去重
    unique: dict[str, dict] = {}
    for r in results:
        unique.setdefault(r["hash"], r)

    images: list[ProductImage] = []
    if unique:
        img_dir = task_store.product_image_dir(task_id, output_root, product_key)
        # 本商品未验证通过才覆盖旧的未验证文件（已验证商品不会走到这里）
        # 注意：jsonld.json / product_info.json 是本商品的结构化证据，不能被清空逻辑删掉；
        # 它们在上方提取步骤重新写入（同一 target 页面），即便被删也会重建，
        # 但保留它们可以让「图片重采但证据已存在」的场景不丢证据。
        for old in img_dir.glob("*"):
            if old.name in ("jsonld.json", "product_info.json"):
                continue
            try:
                old.unlink()
            except OSError:
                pass
        for idx, r in enumerate(unique.values(), 1):
            fname = f"{idx:02d}{r['ext']}"
            (img_dir / fname).write_bytes(r["data"])
            images.append(ProductImage(
                index=idx,
                local_path=str(img_dir / fname),
                source_url=r["source"],
                sha256=r["hash"],
                width=r["width"],
                height=r["height"],
                bytes=r["bytes"],
                format=r["format"],
                status="downloaded",
            ))
    return images, errors, html_structured_path, product_info_path
