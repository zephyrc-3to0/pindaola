"""URL 规范化与任务去重键。

- 保留原始 URL（DB source_url），规范化 URL 仅用于去重比较（normalized_url）。
- 去除 fragment 与追踪参数（utm_*/fbclid/gclid 等），**保留有业务意义的查询参数**
  （如 SMTOWN 分类页 cate_no=3150：cate_no 不同 -> 不同任务）。
- 查询参数按键排序，使参数顺序不同但语义相同的 URL 归并为同一任务。
"""
from __future__ import annotations

import hashlib
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

TRACKING_PARAMS = {
    "fbclid", "gclid", "gclsrc", "dclid", "msclkid", "mc_cid", "mc_eid",
    "_ga", "_gl", "igshid", "ref_src", "spm", "scm",
}


def normalize_url(url: str) -> str:
    url = (url or "").strip()
    if not url:
        return ""
    p = urlparse(url)
    scheme = (p.scheme or "https").lower()
    host = (p.hostname or "").lower()
    port = p.port
    netloc = host
    if port and not ((scheme == "https" and port == 443) or (scheme == "http" and port == 80)):
        netloc = f"{host}:{port}"
    # 过滤追踪参数 + 排序，保留其余业务参数（cate_no 等）
    pairs = [(k, v) for k, v in parse_qsl(p.query, keep_blank_values=True)
             if not (k.lower().startswith("utm_") or k.lower() in TRACKING_PARAMS)]
    query = urlencode(sorted(pairs))
    path = p.path or "/"
    return urlunparse((scheme, netloc, path, "", query, ""))  # fragment 丢弃


def dedup_key(source_url: str, source_type: str) -> str:
    """同一官方链接（规范化后）+ 来源类型 -> 稳定去重键。"""
    return hashlib.sha256(f"{source_type}|{normalize_url(source_url)}".encode("utf-8")).hexdigest()
