"""解析编排：准备图块 -> 调模型 -> 解析 JSON -> 确定性校验 -> ParsedProduct。

不直接访问数据库；worker 负责读取采集结果、调用本模块、回写持久化。

图片预处理使用分段裁切（image_prep.prepare_tiles），避免把超长详情图整体压缩到
最长边 1024 导致规格文字不可读。每个图块记录原图 ID 与裁切位置，随解析结果一并持久化。

阶段 2.5 新增：自动读取 DiscoveredProduct.html_evidence_path 指向的 JSON-LD 文件，
在 validator 返回后做 conflict-aware 注入，不影响原有调用方签名。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Optional

from .html_injection import apply_html_structured
from .image_prep import (
    DEFAULT_MAX_SOURCE_IMAGES,
    DEFAULT_MAX_TILES,
    DEFAULT_TILE_HEIGHT,
    DEFAULT_TILE_MAX_HEIGHT,
    DEFAULT_TILE_MAX_WIDTH,
    DEFAULT_TILE_MIN_WIDTH,
    DEFAULT_TILE_OVERLAP,
    prepare_tiles,
)
from .model_client import (
    ImageInput,
    ModelClient,
    ModelCallError,
    encode_image_file,
)
from .prompt import PROMPT_VERSION, build_system_prompt, build_user_prompt
from .validator import validate_product


class InvalidModelOutput(Exception):
    """模型返回了内容但不是合法 JSON / 顶层结构缺失。"""


def prepare_images(
    product,
    max_images: int = 2,
    max_long_side: int = 1024,
) -> tuple[list[ImageInput], list[str]]:
    """（旧路径，保留兼容）整图等比缩放编码。

    新流程请使用 prepare_tiles（分段裁切），本函数仅供历史测试/对比使用。
    """
    warnings: list[str] = []
    prepared: list[ImageInput] = []
    images = getattr(product, "images", None)
    if images is None and isinstance(product, dict):
        images = product.get("images") or []
    downloaded = [
        im for im in (images or [])
        if (im.get("status") if isinstance(im, dict) else getattr(im, "status", None)) == "downloaded"
        and (im.get("local_path") if isinstance(im, dict) else getattr(im, "local_path", None))
        and (im.get("sha256") if isinstance(im, dict) else getattr(im, "sha256", None))
    ]
    for idx, im in enumerate(downloaded[:max_images], start=1):
        local_path = im.get("local_path") if isinstance(im, dict) else getattr(im, "local_path", None)
        source_url = im.get("source_url") if isinstance(im, dict) else getattr(im, "source_url", None)
        sha = im.get("sha256") if isinstance(im, dict) else getattr(im, "sha256", None)
        try:
            data_url = encode_image_file(local_path, max_long_side)
        except Exception as e:  # 图片损坏/不可读
            warnings.append(f"image unreadable (index {idx}): {type(e).__name__}: {e}")
            continue
        prepared.append(ImageInput(
            index=idx, data_url=data_url, source_url=source_url, sha256=sha,
            source_image_index=idx))
    return prepared, warnings


def _tile_manifest(tiles: list[ImageInput]) -> list[dict]:
    return [
        {
            "tile_index": t.index,
            "source_image_index": t.source_image_index,
            "source_url": t.source_url,
            "sha256": t.sha256,
            "crop": t.crop,
            "label": t.label,
        }
        for t in tiles
    ]


def _load_product_info_text(product) -> Optional[str]:
    """读取商品的 product_info.json，返回可加入 prompt 的韩文原文段。

    改动 6 缺陷二：材质/尺寸/重量/组成/选项在「상품정보」文字区。
    读取失败（无文件/损坏）返回 None，不阻断解析。
    """
    path = product.get("product_info_path") if isinstance(product, dict) else getattr(product, "product_info_path", None)
    if not path:
        return None
    try:
        p = Path(path)
        if not p.exists():
            return None
        data = json.loads(p.read_text(encoding="utf-8"))
        fields = data.get("fields") or {}
        if not fields:
            return None
        # 拼成「字段: 原文」多行，保留韩文原文；模型负责翻译与字段归属
        lines = [f"{k}: {v}" for k, v in fields.items() if v]
        return "\n".join(lines)[:4000]
    except Exception:
        return None


def parse_product(
    product,
    model_client: ModelClient,
    *,
    task_id: str,
    model_name: str = "",
    prompt_version: str = PROMPT_VERSION,
    # 新：分段裁切参数
    max_source_images: int = DEFAULT_MAX_SOURCE_IMAGES,
    max_tiles: int = DEFAULT_MAX_TILES,
    tile_height: int = DEFAULT_TILE_HEIGHT,
    tile_overlap: int = DEFAULT_TILE_OVERLAP,
    tile_max_width: int = DEFAULT_TILE_MAX_WIDTH,
    tile_min_width: int = DEFAULT_TILE_MIN_WIDTH,
    tile_max_height: int = DEFAULT_TILE_MAX_HEIGHT,
) -> object:
    """解析单商品，返回 ParsedProduct。

    可能抛：ModelCallError（调用失败）、InvalidModelOutput（输出非合法 JSON）。
    校验失败（字段错误）不抛异常，而是在 ParsedProduct 内标记 conflict/pending。
    """
    full_name = product.get("name") if isinstance(product, dict) else getattr(product, "name", None)
    detail_url = (product.get("detail_page_url") if isinstance(product, dict)
                  else getattr(product, "detail_page_url", None))

    tiles, warnings, coverage = prepare_tiles(
        product,
        max_source_images=max_source_images,
        max_tiles=max_tiles,
        tile_height=tile_height,
        overlap=tile_overlap,
        tile_max_width=tile_max_width,
        tile_min_width=tile_min_width,
        tile_max_height=tile_max_height,
    )
    tile_labels = [t.label or f"image:{t.index}" for t in tiles]
    src_count = len({t.source_image_index for t in tiles if t.source_image_index})
    system = build_system_prompt()

    # --- 改动 6：商品信息文字区证据（상품정보）作为文本段加入 prompt ---
    # 材质/尺寸/重量/组成/选项在文字区而非长图；读取 product_info.json，
    # 把韩文原文作为证据段传给模型；material_size_spec / package_contents /
    # shown_variants 优先从文本提取，source 标 'page_text'。
    info_text = _load_product_info_text(product)
    user = build_user_prompt(full_name, detail_url, len(tiles),
                             tile_labels=tile_labels or None,
                             source_image_count=src_count,
                             product_info_text=info_text)

    resp = model_client.complete(
        system=system, user_text=user, images=tiles)

    text = resp.text or ""
    try:
        data = json.loads(text)
    except Exception as e:
        raise InvalidModelOutput(
            f"model response is not valid JSON: {e}; excerpt={text[:200]!r}")

    parsed = validate_product(
        data, product, tiles,
        task_id=task_id,
        model_name=resp.model or model_name,
        prompt_version=prompt_version,
        input_tokens=resp.input_tokens,
        output_tokens=resp.output_tokens,
        cost_estimate=resp.cost_estimate,
        raw_excerpt=text[:500],
        warnings=warnings,
        tile_manifest=_tile_manifest(tiles),
        image_coverage=coverage,
    )

    # --- 阶段 2.5：HTML 结构化证据自动注入 ---
    # 从 product.html_evidence_path 自动加载 JSON-LD 文件，无需 worker 额外传递
    _g = lambda k: product.get(k) if isinstance(product, dict) else getattr(product, k, None)
    html_path = _g("html_evidence_path")
    if html_path:
        try:
            p = Path(html_path)
            if p.exists():
                html = json.loads(p.read_text(encoding="utf-8"))
                parsed = apply_html_structured(parsed, html)
        except Exception as e:
            # JSON-LD 加载失败不阻断解析；只记 warning
            parsed.image_warnings.append(f"html_structured_load_failed: {type(e).__name__}: {str(e)[:120]}")

    # --- 改动 6：商品信息文字区证据挂到 parsed（供审核台区分文本证据 vs 图片证据）---
    info_path = _g("product_info_path")
    if info_path:
        try:
            p = Path(info_path)
            if p.exists():
                info = json.loads(p.read_text(encoding="utf-8"))
                parsed.product_info_evidence = info
                # --- 复核修复：随机属性程序直填（不依赖模型输出）---
                # product_info 的 hints.random_hint=true（상품 行含「랜덤」）时，
                # random_attribute 直接程序填充「随机」，evidence 引用文字原文行；
                # 模型已填且一致则保留；模型填了非随机则以程序值为准并记 conflict 供审核。
                hints = info.get("hints") or {}
                if hints.get("random_hint") is True:
                    product_line = ""
                    fields = info.get("fields") or {}
                    if "product_name" in fields:
                        product_line = f"상품: {fields['product_name']}"
                    elif info.get("raw_text"):
                        product_line = info["raw_text"].split("\n")[0][:120]
                    model_val = parsed.random_attribute.value
                    # 归一化：模型输出 RANDOM/랜덤/随机 等一律归为「随机」
                    def _norm_random(v) -> bool:
                        if v is None:
                            return False
                        s = str(v).lower()
                        return "랜덤" in s or "random" in s or "随机" in s
                    if model_val is None:
                        parsed.random_attribute.value = "随机"
                        parsed.random_attribute.source = "page_text"
                        parsed.random_attribute.evidence = product_line or "random_hint from product_info"
                    elif not _norm_random(model_val):
                        # 模型填了非随机，但文本证据显示随机 → 冲突，程序值为准
                        parsed.conflicts.append({
                            "field": "random_attribute",
                            "model_value": model_val,
                            "html_value": "随机",
                            "resolution": "text_evidence_wins",
                            "reason": "product_info_contains_랜덤_keyword",
                        })
                        parsed.random_attribute.value = "随机"
                        parsed.random_attribute.source = "page_text"
                        parsed.random_attribute.evidence = product_line or "random_hint from product_info"
                        parsed.needs_review = True
                    else:
                        # 模型已填随机类 → 归一为「随机」保持统一
                        parsed.random_attribute.value = "随机"
        except Exception as e:
            parsed.image_warnings.append(f"product_info_load_failed: {type(e).__name__}: {str(e)[:120]}")

    return parsed
