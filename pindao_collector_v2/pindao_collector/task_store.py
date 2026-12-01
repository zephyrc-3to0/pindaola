"""任务状态持久化：本地 JSON manifest（阶段 1A，不接数据库）。

布局：
    <output_root>/<task_id>/
        manifest.json          # 任务与商品状态（可恢复）
        images/<product_key>/01.jpg 02.jpg ...
        raw/                    # 可选原始候选（暂未启用，保留目录）

重新运行时读取已有 manifest，已验证成功的商品图片不会被清空或重新下载。
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

MANIFEST_NAME = "manifest.json"
IMAGES_DIR = "images"
RAW_DIR = "raw"


def safe_name(s: str) -> str:
    s = re.sub(r"[^\w\-. ]+", "_", s or "").strip().replace(" ", "_")
    return (s[:90] or "item").rstrip(".")


def task_dir(task_id: str, output_root: str | Path) -> Path:
    root = Path(output_root)
    d = root / safe_name(task_id)
    d.mkdir(parents=True, exist_ok=True)
    (d / IMAGES_DIR).mkdir(parents=True, exist_ok=True)
    (d / RAW_DIR).mkdir(parents=True, exist_ok=True)
    return d


def manifest_path(task_id: str, output_root: str | Path) -> Path:
    return task_dir(task_id, output_root) / MANIFEST_NAME


def product_image_dir(task_id: str, output_root: str | Path, product_key: str) -> Path:
    d = task_dir(task_id, output_root) / IMAGES_DIR / safe_name(product_key)
    d.mkdir(parents=True, exist_ok=True)
    return d


def load_manifest(task_id: str, output_root: str | Path) -> Optional[dict[str, Any]]:
    p = manifest_path(task_id, output_root)
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


def save_manifest(task_id: str, output_root: str | Path, manifest: dict[str, Any]) -> Path:
    p = manifest_path(task_id, output_root)
    p.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return p


def product_index(manifest: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """manifest.products (list) -> dict keyed by product_key，便于恢复查找。"""
    out: dict[str, dict[str, Any]] = {}
    for prod in manifest.get("products", []) or []:
        key = prod.get("product_key")
        if key:
            out[key] = prod
    return out


def product_has_verified_images(prod: dict[str, Any]) -> bool:
    """判断该商品是否已有验证成功（可复用）的图片，用于中断恢复时跳过下载。"""
    if prod.get("status") not in ("images_ok", "parse_not_run"):
        return False
    imgs = prod.get("images") or []
    ok = [i for i in imgs if i.get("status") == "downloaded" and i.get("sha256")]
    return len(ok) >= 1
