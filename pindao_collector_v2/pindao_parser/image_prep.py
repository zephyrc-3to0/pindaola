"""图片预处理：把超长商品详情图分段裁切成可读图块（tiling）。

背景：阶段 1B 采集到的详情长图为 720 宽、最高可达 4000+ 像素（长宽比可达 5.7）。
若按 `最长边压到 1024` 的做法整体缩放，宽度会被压到约 178px，规格文字完全不可读。
因此改为：**保留原始图片文件不动**，在内存中按纵向切片成若干图块送给模型。

约束（与阶段 2 补充验收要求对齐）：
- 保留原始图片：不修改、不覆盖采集到的原图。
- 图块尺寸满足模型输入：单块最长边受 tile_max_width / tile_max_height 控制。
- 尽量保留规格文字可读性：切片时宽度尽量维持原始宽度，不做整体长边压缩。
- 每个图块记录原图 ID（source_image_index）与裁切位置（crop，原图像素坐标）。
- 控制图片数量与成本：全局图块预算 max_tiles；超预算时先通过增大切片高度合并，
  仍超预算则**显式记录未被送入的图块区域**并标记 coverage.complete=False，绝不静默丢弃。
"""
from __future__ import annotations

import base64
import io
from typing import Any, Optional

from .model_client import ImageInput

DEFAULT_TILE_HEIGHT = 1100
DEFAULT_TILE_OVERLAP = 120
DEFAULT_MAX_TILES = 10
DEFAULT_MAX_SOURCE_IMAGES = 4
DEFAULT_TILE_MAX_WIDTH = 1600
DEFAULT_TILE_MIN_WIDTH = 720
DEFAULT_TILE_MAX_HEIGHT = 1800
_MIN_SEGMENT = 240


def _load_rgb(path: str):
    from PIL import Image
    img = Image.open(path)
    img.load()
    if img.mode != "RGB":
        img = img.convert("RGB")
    return img


def _encode_pil(img, quality: int = 85) -> str:
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=quality)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


def plan_segments(height: int, tile_height: int, overlap: int,
                  min_segment: int = _MIN_SEGMENT) -> list[tuple[int, int]]:
    """把高度 height 切成 [y0,y1) 段，带 overlap 重叠；末尾过短的片并入上一片。"""
    if height <= tile_height:
        return [(0, height)]
    overlap = max(0, min(overlap, tile_height // 3))
    segs: list[tuple[int, int]] = []
    y = 0
    while y < height:
        y2 = min(y + tile_height, height)
        segs.append((y, y2))
        if y2 >= height:
            break
        nxt = y2 - overlap
        # 保证前进，避免 overlap >= tile_height 时死循环
        if nxt <= y:
            nxt = y + max(1, tile_height - overlap)
        y = nxt
    # 末尾碎片并入上一片，减少无意义的小图块
    if len(segs) > 1 and (segs[-1][1] - segs[-1][0]) < min_segment:
        _, last_y1 = segs.pop()
        prev_y0, _ = segs[-1]
        segs[-1] = (prev_y0, last_y1)
    return segs


def _downloaded_images(product) -> list[dict]:
    images = getattr(product, "images", None)
    if images is None and isinstance(product, dict):
        images = product.get("images") or []
    out = []
    for im in (images or []):
        if not isinstance(im, dict):
            continue
        if im.get("status") != "downloaded":
            continue
        if not im.get("local_path") or not im.get("sha256"):
            continue
        out.append(im)
    return out


def _seg_count(height: int, tile_height: int, overlap: int) -> int:
    return len(plan_segments(height, tile_height, overlap))


def prepare_tiles(
    product,
    *,
    max_source_images: int = DEFAULT_MAX_SOURCE_IMAGES,
    max_tiles: int = DEFAULT_MAX_TILES,
    tile_height: int = DEFAULT_TILE_HEIGHT,
    overlap: int = DEFAULT_TILE_OVERLAP,
    tile_max_width: int = DEFAULT_TILE_MAX_WIDTH,
    tile_min_width: int = DEFAULT_TILE_MIN_WIDTH,
    tile_max_height: int = DEFAULT_TILE_MAX_HEIGHT,
    quality: int = 85,
) -> tuple[list[ImageInput], list[str], dict[str, Any]]:
    """把商品详情长图切片为图块列表。

    返回 (tiles, warnings, coverage)。tiles 的 index 为全局图块序号（模型看到的 image:N），
    每个 tile 记录 source_image_index（原图 ID）与 crop（原图像素坐标裁切位置）。
    """
    warnings: list[str] = []
    downloaded = _downloaded_images(product)
    if not downloaded:
        return [], ["no downloaded images available"], {
            "complete": True, "sent_tiles": 0, "planned_tiles": 0,
            "uncovered": [], "skipped_source_images": [],
        }

    selected = downloaded[:max_source_images]
    skipped_src = downloaded[max_source_images:]
    skipped_src_idx = [im.get("index") for im in skipped_src]
    if skipped_src:
        warnings.append(
            f"{len(skipped_src)} 张原图未送入（max_source_images={max_source_images}），"
            f"原图索引={skipped_src_idx}")

    # 载入并按宽度归一（不改原文件；仅在内存副本上缩放）
    loaded: list[dict] = []
    for im in selected:
        path = im.get("local_path")
        src_idx = im.get("index")
        try:
            img = _load_rgb(path)
        except Exception as e:  # 损坏/不可读
            warnings.append(f"image unreadable (index {src_idx}): "
                            f"{type(e).__name__}: {e}")
            continue
        orig_w, orig_h = img.size
        scale = 1.0
        if orig_w > tile_max_width:
            scale = tile_max_width / orig_w
        elif orig_w < tile_min_width:
            scale = tile_min_width / orig_w
        if scale != 1.0:
            from PIL import Image as _Image
            img = img.resize((max(1, round(orig_w * scale)),
                              max(1, round(orig_h * scale))), _Image.LANCZOS)
        loaded.append({
            "src_idx": src_idx, "img": img, "scale": scale,
            "orig_w": orig_w, "orig_h": orig_h,
            "scaled_w": img.size[0], "scaled_h": img.size[1],
            "source_url": im.get("source_url"), "sha256": im.get("sha256"),
        })

    if not loaded:
        return [], warnings or ["no readable images"], {
            "complete": False, "sent_tiles": 0, "planned_tiles": 0,
            "uncovered": [], "skipped_source_images": skipped_src_idx,
        }

    # 预算：先按首选切片高度统计图块数；超预算则逐步增大切片高度（合并），最多到可读上限
    th = max(200, tile_height)
    total = sum(_seg_count(e["scaled_h"], th, overlap) for e in loaded)
    while total > max_tiles and th < tile_max_height:
        th = min(tile_max_height, int(th * 1.3) + 50)
        total = sum(_seg_count(e["scaled_h"], th, overlap) for e in loaded)

    # 生成图块（受 max_tiles 硬预算约束；超出部分显式登记，不静默丢弃）
    tiles: list[ImageInput] = []
    uncovered: list[dict] = []
    planned_total = 0
    for e in loaded:
        segs = plan_segments(e["scaled_h"], th, overlap)
        planned_total += len(segs)
        for j, (y0, y1) in enumerate(segs, start=1):
            # 原图坐标（用于追溯）
            oy0 = round(y0 / e["scale"])
            oy1 = round(y1 / e["scale"])
            label = (f"原图{e['src_idx']} 图块{j}/{len(segs)} "
                     f"(y={oy0}-{oy1})")
            if len(tiles) >= max_tiles:
                uncovered.append({"source_image_index": e["src_idx"],
                                  "crop_y0": oy0, "crop_y1": oy1,
                                  "label": label})
                continue
            crop_img = e["img"].crop((0, y0, e["scaled_w"], y1))
            tiles.append(ImageInput(
                index=len(tiles) + 1,
                data_url=_encode_pil(crop_img, quality),
                source_url=e["source_url"],
                sha256=e["sha256"],
                source_image_index=e["src_idx"],
                crop={
                    "x": 0, "y": oy0, "w": e["orig_w"], "h": max(1, oy1 - oy0),
                    "original_width": e["orig_w"], "original_height": e["orig_h"],
                },
                label=label,
            ))

    complete = (not uncovered) and (not skipped_src)
    if uncovered:
        warnings.append(
            f"图块超出预算 max_tiles={max_tiles}，{len(uncovered)} 个区域未送入模型"
            f"（原图/裁切位置见 coverage.uncovered），结果可能缺失规格，需人工复核")
    coverage = {
        "complete": complete,
        "sent_tiles": len(tiles),
        "planned_tiles": planned_total,
        "tile_height_used": th,
        "uncovered": uncovered,
        "skipped_source_images": skipped_src_idx,
    }
    return tiles, warnings, coverage
