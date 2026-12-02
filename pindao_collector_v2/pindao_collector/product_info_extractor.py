"""商品信息文字区提取（改动 6 · 缺陷二）。

背景：材质/尺寸/重量（소재/사이즈/중량）与套装组成（구성）、款式选项（옵션）
位于官方详情页「상품정보」文字区，不在详情长图里；原流程只取 #prdDetail 的长图，
导致 material_size_spec / package_contents / shown_variants 的文字线索全部漏采。

本模块在采集时从详情页 DOM 提取该文字区，存为商品级结构化证据
（product_info.json，与 jsonld.json 同目录，按商品隔离）。

提取策略（确定性、不推断）：
- 遍历页面表格 / 定义列表 / dl-dd / tr-td / li 等键值结构
- 识别韩文/英文标签：소재(재질)、사이즈(크기)、중량(무게)、구성(세트구성)、
  옵션(선택)、제조사、제조국、사용연령 등
- 保留原文（韩文），不翻译；翻译交给解析 prompt 阶段
- 无匹配键值时返回 None（不影响图片采集主流程）
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Optional

if TYPE_CHECKING:
    from playwright.sync_api import Page

# 韩文键标签 -> 标准化字段名（材质/尺寸/重量/组成/选项）
_KR_KEY_MAP = {
    "소재": "material", "재질": "material", "원단": "material",
    "사이즈": "size", "크기": "size", "규격": "size",
    "중량": "weight", "무게": "weight",
    "구성": "package_contents", "세트구성": "package_contents", "품목구성": "package_contents",
    "옵션": "options", "선택": "options", "버전": "options", "ver.": "options",
    "제조사": "manufacturer", "제조국": "origin", "제조일": "manufactured_at",
    "사용연령": "age_rating", "권장연령": "age_rating",
}

# 一次提取的总字符上限（防止整页文本被塞入）
_MAX_TEXT_CHARS = 4000


def _norm_key(text: str) -> Optional[str]:
    """把页面键文本归一化为标准字段名；不匹配返回 None。"""
    t = re.sub(r"\s+", " ", (text or "")).strip().lower()
    if not t:
        return None
    for kr, std in _KR_KEY_MAP.items():
        if kr.lower() in t:
            return std
    return None


def extract_product_info_text(page: "Page", url: str) -> Optional[dict]:
    """从详情页 DOM 提取商品信息文字区键值对。

    返回结构化证据 dict；无可用键值时返回 None。
    结构：{ source, collected_at, fields: { material: "...", size: "...", ... }, raw_text }
    """
    try:
        # 用 page.evaluate 在浏览器内遍历表格/定义列表/列表，收集「标签: 值」行
        rows = page.evaluate(r"""() => {
            const out = [];
            const push = (k, v) => {
                k = (k||'').trim(); v = (v||'').trim();
                if (k && v) out.push([k, v]);
            };
            // 1) table tr: th/td 配对
            document.querySelectorAll('table tr').forEach(tr => {
                const cells = [...tr.querySelectorAll('th,td')].map(c => c.innerText.trim()).filter(Boolean);
                for (let i=0; i+1<cells.length; i+=2) push(cells[i], cells[i+1]);
            });
            // 2) dl: dt -> dd
            document.querySelectorAll('dl').forEach(dl => {
                let dt = null;
                dl.childNodes.forEach(node => {
                    if (node.tagName === 'DT' || node.tagName === 'dt') dt = node.innerText.trim();
                    else if ((node.tagName === 'DD' || node.tagName === 'dd') && dt) { push(dt, node.innerText.trim()); dt = null; }
                });
            });
            // 3) 常见「label: value」内联结构（span/div/p）
            document.querySelectorAll('div, p, li, span').forEach(el => {
                const t = el.innerText || '';
                const m = t.match(/^\s*([가-힣A-Za-z()\s/]{1,20})\s*[:：]\s*(.+)$/);
                if (m && m[1].length <= 20) push(m[1], m[2]);
            });
            return out;
        }""")
    except Exception:
        return None

    if not rows:
        return None

    fields: dict[str, str] = {}
    raw_lines: list[str] = []
    for k, v in rows:
        std = _norm_key(k)
        if std is None:
            continue
        v_clean = re.sub(r"\s+", " ", v).strip()
        if not v_clean:
            continue
        # 同一字段多行合并（如 여러 소재 혼용）
        if std in fields:
            fields[std] = fields[std] + " / " + v_clean
        else:
            fields[std] = v_clean
        raw_lines.append(f"{k}: {v_clean}")

    if not fields:
        return None

    raw_text = "\n".join(raw_lines)[:_MAX_TEXT_CHARS]
    return {
        "source": url,
        "collected_at": datetime.now(timezone.utc).isoformat(),
        "fields": fields,
        "raw_text": raw_text,
    }


def save_product_info_evidence(evidence: dict, dir_path) -> str:
    """把商品信息证据写入 dir_path / product_info.json，返回路径字符串。"""
    dir_path.mkdir(parents=True, exist_ok=True)
    p = dir_path / "product_info.json"
    p.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(p)
