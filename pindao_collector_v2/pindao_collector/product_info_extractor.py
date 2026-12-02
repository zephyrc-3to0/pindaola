"""商品信息文字区提取（改动 6 修复 · 文本块兜底）。

背景：材质/尺寸/重量（소재/사이즈/중량）与套装组成（구성）、款式选项（옵션）
位于官方详情页「상품정보」文字区，不在详情长图里。

真实 SM 详情页「상품정보」是纯文本逐行结构（不是 table/dl）：
    상품정보
    [상품정보]
    상품 : 랜덤 인형 뱃지 (1pc)
    소재 : POLYESTER, METAL
    사이즈 : 6.5 X 6.8 (CM)
    판매원 : SM ENTERTAINMENT
    제조국 : 중국
    중량 : 15g
    ...
    [주의사항] / 배송 / 교환 等模板区块标题后停止

提取策略（确定性、不推断）：
- 第一层：现有 table/dl/内联 label:value 结构（兼容其他站点）
- 第二层（新增兜底）：定位含「상품정보」的容器或全文 innerText，按行匹配
  「韩文标签 : 值」，标签命中键表即收录；遇到 [주의사항]/배송/교환 等模板标题即停止
- 随机判定：상품 行含「랜덤」记 random_hint=true；(1pc) 类数量记 quantity_hint
- 保留原文（韩文），不翻译；翻译交给解析 prompt 阶段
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
    "제조사": "manufacturer", "판매원": "manufacturer",
    "제조국": "origin", "원산지": "origin",
    "제조일": "manufactured_at", "제조 연월": "manufactured_at",
    "사용연령": "age_rating", "권장연령": "age_rating",
    "상품": "product_name",
}

# 模板区块标题（遇到即停止收集 상품정보 行）
_SECTION_STOP = re.compile(
    r"^\s*[\[\(【]?\s*("
    r"주의사항|주의|배송|교환|반품|환불|A\s*S|as\s*센터|"
    r"이용안내|안내|약관|개인정보|고객센터|Q\s*&?\s*A|문의"
    r")\s*[\]\)】]?\s*[:：]?\s*$",
    re.IGNORECASE,
)

# 「标签 : 值」行模式（纯文本兜底，SM 的「라벨 : 값」格式）
_LINE_KV = re.compile(r"^\s*([가-힣A-Za-z()\s/·]{1,20}?)\s*[:：]\s*(.+?)\s*$")

# Cafe24/YG 的「[标签]」分节模式（[사이즈]/[구성]/[재질] 后跟值行）
_BRACKET_HEADER = re.compile(r"^\s*[\[【]([^\]】]{1,20})[\]】]\s*$")
# 多语种重复块标题（한글/ENGLISH/中文/日本語 分节，只取第一块韩文）
_LANG_BLOCK = re.compile(r"^\s*(한글|韩文|ENGLISH|English|中文|日本語|日本어)\s*$", re.IGNORECASE)

# 「랜덤」随机判定
_RANDOM_RE = re.compile(r"랜덤|random", re.IGNORECASE)
# 「(1pc)」数量标注
_QTY_RE = re.compile(r"\((\d+)\s*pc\)", re.IGNORECASE)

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


def _parse_kv_line(line: str) -> Optional[tuple[str, str]]:
    """解析一行「标签 : 值」，返回 (标签原文, 值)；不匹配返回 None。"""
    m = _LINE_KV.match(line)
    if not m:
        return None
    k = m.group(1).strip()
    v = m.group(2).strip()
    if not k or not v:
        return None
    return (k, v)


def _extract_from_plain_text(text: str) -> tuple[dict[str, str], list[str], dict[str, bool | str]]:
    """从纯文本中提取 상품정보 键值对。

    返回 (fields, raw_lines, hints)。hints 含 random_hint / quantity_hint。
    支持两种格式：
    - SM 的「라벨 : 값」逐行键值
    - Cafe24/YG 的「[标签] 后跟值行」分节（[사이즈]/[구성]/[재질]）
    只取「상품정보」区块；遇模板标题或多语种第二块即停止，避免重复污染。
    """
    fields: dict[str, str] = {}
    raw_lines: list[str] = []
    hints: dict[str, bool | str] = {}

    lines = text.splitlines()
    in_info_block = False
    current_bracket_key: Optional[str] = None  # [사이즈] 分节的当前标签
    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue

        # 进入 상품정보 区块
        if not in_info_block:
            if re.search(r"상품\s*정보|상품정보", stripped, re.IGNORECASE):
                in_info_block = True
            continue

        # 已在区块内：遇模板标题即停止
        if _SECTION_STOP.match(stripped):
            break

        # 多语种重复块（ENGLISH/中文/日本語）→ 只取第一块韩文，停止
        if _LANG_BLOCK.match(stripped) and in_info_block:
            # 第一块若是韩文标题（한글/韩文）则继续，其他语种则停
            if not re.match(r"^\s*(한글|韩文)\s*$", stripped, re.IGNORECASE):
                break
            current_bracket_key = None
            continue

        # Cafe24/YG「[标签]」分节头
        bm = _BRACKET_HEADER.match(stripped)
        if bm:
            bracket_label = bm.group(1).strip()
            current_bracket_key = _norm_key(bracket_label)
            if current_bracket_key is None:
                current_bracket_key = None
            continue

        # 解析「标签 : 值」行（SM 格式）
        kv = _parse_kv_line(stripped)
        if kv is not None:
            k, v = kv
            std = _norm_key(k)
            if std is None:
                continue
        elif current_bracket_key:
            # Cafe24/YG「[标签] 后跟值行」格式
            k = current_bracket_key
            v = stripped
            std = current_bracket_key
        else:
            continue

        # 随机判定：상품 行含「랜덤」
        if std == "product_name":
            if _RANDOM_RE.search(v):
                hints["random_hint"] = True
            qty = _QTY_RE.search(v)
            if qty:
                hints["quantity_hint"] = f"{qty.group(1)}pc"
            # product_name 不作为材质字段收录，但用于随机判定
            continue

        v_clean = re.sub(r"\s+", " ", v).strip()
        if not v_clean:
            continue
        if std in fields:
            fields[std] = fields[std] + " / " + v_clean
        else:
            fields[std] = v_clean
        raw_lines.append(f"{k}: {v_clean}")

    return fields, raw_lines, hints


def extract_product_info_text(page: "Page", url: str) -> Optional[dict]:
    """从详情页 DOM 提取商品信息文字区键值对。

    返回结构化证据 dict；无可用键值时返回 None。
    结构：{ source, collected_at, fields: { material: "...", size: "...", ... },
           raw_text, hints: { random_hint, quantity_hint } }
    """
    fields: dict[str, str] = {}
    raw_lines: list[str] = []
    hints: dict[str, bool | str] = {}

    # --- 第一层：table/dl/内联 label:value（兼容其他站点结构）---
    try:
        rows = page.evaluate(r"""() => {
            const out = [];
            const push = (k, v) => {
                k = (k||'').trim(); v = (v||'').trim();
                if (k && v) out.push([k, v]);
            };
            document.querySelectorAll('table tr').forEach(tr => {
                const cells = [...tr.querySelectorAll('th,td')].map(c => c.innerText.trim()).filter(Boolean);
                for (let i=0; i+1<cells.length; i+=2) push(cells[i], cells[i+1]);
            });
            document.querySelectorAll('dl').forEach(dl => {
                let dt = null;
                dl.childNodes.forEach(node => {
                    if (node.tagName === 'DT' || node.tagName === 'dt') dt = node.innerText.trim();
                    else if ((node.tagName === 'DD' || node.tagName === 'dd') && dt) { push(dt, node.innerText.trim()); dt = null; }
                });
            });
            return out;
        }""")
    except Exception:
        rows = []

    for k, v in (rows or []):
        std = _norm_key(k)
        if std is None:
            continue
        v_clean = re.sub(r"\s+", " ", v).strip()
        if not v_clean:
            continue
        if std == "product_name":
            if _RANDOM_RE.search(v_clean):
                hints["random_hint"] = True
            qty = _QTY_RE.search(v_clean)
            if qty:
                hints["quantity_hint"] = f"{qty.group(1)}pc"
            continue
        if std in fields:
            fields[std] = fields[std] + " / " + v_clean
        else:
            fields[std] = v_clean
        raw_lines.append(f"{k}: {v_clean}")

    # --- 第二层（新增兜底）：纯文本块提取（真实 SM 详情页结构）---
    # 若第一层未命中关键材质/尺寸字段，则从全文 innerText 提取
    if not any(k in fields for k in ("material", "size", "weight")):
        try:
            full_text = page.evaluate("() => document.body ? document.body.innerText : ''") or ""
        except Exception:
            full_text = ""
        if full_text:
            p_fields, p_lines, p_hints = _extract_from_plain_text(full_text)
            # 合并（纯文本结果优先补充缺失字段）
            for k, v in p_fields.items():
                if k not in fields:
                    fields[k] = v
                    raw_lines.append(v)
            for hk, hv in p_hints.items():
                if hk not in hints:
                    hints[hk] = hv

    if not fields:
        return None

    raw_text = "\n".join(raw_lines)[:_MAX_TEXT_CHARS]
    result: dict = {
        "source": url,
        "collected_at": datetime.now(timezone.utc).isoformat(),
        "fields": fields,
        "raw_text": raw_text,
    }
    if hints:
        result["hints"] = hints
    return result


def save_product_info_evidence(evidence: dict, dir_path) -> str:
    """把商品信息证据写入 dir_path / product_info.json，返回路径字符串。"""
    dir_path.mkdir(parents=True, exist_ok=True)
    p = dir_path / "product_info.json"
    p.write_text(json.dumps(evidence, ensure_ascii=False, indent=2), encoding="utf-8")
    return str(p)
