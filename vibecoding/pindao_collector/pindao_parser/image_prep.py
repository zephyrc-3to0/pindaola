"""图片分段裁切：把超长高图切成模型可读的 tiles。

原始长图（720×4000+）压扁后规格文字不可读。本模块保持原始宽度，
仅做 720~1600 之间的内存缩放，再按 tile_height 切块，重叠区域避免
跨块文字断裂。

绝不静默丢弃——预算超限时登记 uncovered + complete=False。
"""
from __future__ import annotations

import base64
import hashlib
import io
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import Optional

from PIL import Image


@dataclass
class Tile:
    """一个裁切块及其追溯元数据。"""
    index: int                          # 本商品内全局序号 (1-based)
    source_image_index: int             # 所属原图序号 (1-based)
    source_image_path: str              # 原图路径（用于日志）
    x: int                              # 裁切起点 x
    y: int                              # 裁切起点 y
    w: int                              # 裁切宽度
    h: int                              # 裁切高度
    original_width: int                 # 原图宽度
    original_height: int                # 原图高度
    data_url: str                       # base64 data URL（供模型输入）
    sha256: str                         # 像素哈希（用于追溯）
    label: str                          # 人可读标签，如 "图1 块2 (y=1100-2200)"


@dataclass
class Coverage:
    """预算与覆盖报告。"""
    complete: bool = True               # 是否完整覆盖所有原图
    total_tiles: int = 0
    max_tiles_budget: int = 0
    tile_height: int = 0
    overlap: int = 0
    uncovered_regions: list[dict] = field(default_factory=list)  # 没被覆盖的区段
    warnings: list[str] = field(default_factory=list)


def _plan_segments(total_height: int, tile_height: int, overlap: int) -> list[tuple[int, int]]:
    """计算一张图的所有 (y_start, y_end) 段。

    最后一块永远贴到底部。返回区间均为闭区间 [start, end)。
    """
    if total_height <= tile_height:
        return [(0, total_height)]
    stride = tile_height - overlap
    segments = []
    y = 0
    while y < total_height:
        end = min(y + tile_height, total_height)
        segments.append((y, end))
        if end >= total_height:
            break
        y += stride
    # 确保最后一块贴底
    if segments and segments[-1][1] < total_height:
        segments[-1] = (segments[-1][0], total_height)
    return segments


def _encode_png(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _sha256_pixels(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return hashlib.sha256(buf.getvalue()).hexdigest()


def _load_image(path: str | Path) -> Image.Image:
    img = Image.open(path)
    img.load()
    return img


def _resize_in_memory(img: Image.Image, min_width: int, max_width: int) -> Image.Image:
    """只在宽度超出 [min_width, max_width] 时做缩放，保持宽高比。"""
    w, h = img.size
    if min_width <= w <= max_width:
        return img
    target = min(max(w, min_width), max_width)
    if target == w:
        return img
    ratio = target / w
    new_h = max(1, round(h * ratio))
    return img.resize((target, new_h), Image.LANCZOS)


def prepare_tiles(
    image_paths: list[str | Path],
    *,
    max_tiles: int = 10,
    tile_height: int = 1100,
    overlap: int = 120,
    tile_max_width: int = 1600,
    tile_min_width: int = 720,
    tile_max_height: int = 1800,
) -> tuple[list[Tile], Coverage]:
    """把一组原图切成 tiles。

    参数：
        image_paths: 原图路径列表
        max_tiles:  总块数预算（超出时先增大 tile_height 合并，仍超则登记 uncovered）
        tile_height: 目标块高
        overlap:     相邻块重叠像素
        tile_max_width/tile_min_width: 宽度上下限
        tile_max_height: 单块最大高度（合并时不超过此值）

    返回：
        (tiles, coverage) — tiles 是 Tile 列表，coverage 是完整/截断/告警信息。
    """
    tiles: list[Tile] = []
    coverage = Coverage(
        complete=True,
        max_tiles_budget=max_tiles,
        tile_height=tile_height,
        overlap=overlap,
    )

    effective_height = tile_height
    effective_overlap = overlap

    # 第一轮：只估总块数，**不存 PIL 对象**（避免 close 后不可用）
    # 存 (path, height_or_None_on_error, segments) 三元组
    final_plan: list[tuple[str, int | None, list[tuple[int, int]]]] = []
    while True:
        est_total = 0
        trial: list[tuple[str, int | None, list[tuple[int, int]]]] = []
        for p in image_paths:
            try:
                im = _load_image(p)
            except Exception as e:
                coverage.warnings.append(f"load_fail {p}: {e}")
                trial.append((str(p), None, []))
                continue
            segments = _plan_segments(im.height, effective_height, effective_overlap)
            trial.append((str(p), im.height, segments))
            est_total += len(segments)
            im.close()
        if est_total <= max_tiles or effective_height >= tile_max_height:
            final_plan = trial
            break
        # 预算不够：增大块高，减少重叠
        effective_height = min(effective_height + 200, tile_max_height)
        effective_overlap = max(effective_overlap - 30, 60)

    # 第二轮：按最终方案重新加载图片、缩放、裁切
    for src_idx, (p, h, segments) in enumerate(final_plan, start=1):
        if h is None:
            continue
        try:
            im = _load_image(p)
        except Exception as e:
            coverage.warnings.append(f"reload_fail {p}: {e}")
            continue
        # 内存缩放
        im = _resize_in_memory(im, tile_min_width, tile_max_width)
        orig_w, orig_h = im.size
        for y0, y1 in segments:
            if len(tiles) >= max_tiles:
                # 预算耗尽，剩余区域记 uncovered
                coverage.complete = False
                coverage.uncovered_regions.append({
                    "source_image_index": src_idx,
                    "y_start": y0,
                    "y_end": orig_h,
                    "reason": "budget_exceeded",
                })
                coverage.warnings.append(
                    f"budget exhausted at src#{src_idx} y={y0}-{orig_h}"
                )
                break
            crop_box = (0, y0, orig_w, y1)
            tile_img = im.crop(crop_box)
            data_url = _encode_png(tile_img)
            h_global = len(tiles) + 1
            label = f"图{src_idx} 块{h_global} (y={y0}-{y1})"
            tiles.append(Tile(
                index=h_global,
                source_image_index=src_idx,
                source_image_path=str(p),
                x=0, y=y0, w=orig_w, h=y1 - y0,
                original_width=orig_w, original_height=orig_h,
                data_url=data_url,
                sha256=_sha256_pixels(tile_img),
                label=label,
            ))
        im.close()

    coverage.total_tiles = len(tiles)
    if coverage.complete and coverage.total_tiles >= max_tiles:
        coverage.warnings.append(f"hit exactly tile budget ({max_tiles})")

    return tiles, coverage


def tile_manifest(tiles: list[Tile]) -> list[dict]:
    """把 Tile 列表转成 JSON 可序列化的 manifest，用于持久化追溯。"""
    return [
        {
            "index": t.index,
            "source_image_index": t.source_image_index,
            "source_image_path": t.source_image_path,
            "crop": {
                "x": t.x, "y": t.y, "w": t.w, "h": t.h,
                "original_width": t.original_width,
                "original_height": t.original_height,
            },
            "sha256": t.sha256,
            "label": t.label,
        }
        for t in tiles
    ]


def coverage_dict(c: Coverage) -> dict:
    return {
        "complete": c.complete,
        "total_tiles": c.total_tiles,
        "max_tiles_budget": c.max_tiles_budget,
        "tile_height": c.tile_height,
        "overlap": c.overlap,
        "uncovered_regions": c.uncovered_regions,
    }
