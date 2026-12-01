"""阶段 2 准确率评估（严格版）。

与补充验收要求对齐：
- 套装组成必须**组件名称 + 数量逐项匹配**，不允许"组件数量相差不超过 1"就算正确。
- 准确率分母**只使用已经人工核实的参考字段**（参考值为空/未标注的字段不计入分母）。
- 每个字段输出四类判定：完全正确 / 部分正确 / 错误 / 无法判断。
- **准确率（precision on verified）与字段覆盖率（model attempted）分别统计，不混为一个指标**。
- 不依赖模型自评 confidence；以 official_product_id 为确定性关联键。

注意：本模块只评估"提取准确性"，不评估 business_type 等业务推断（不在提取范围）。
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Optional

# ---------------------------------------------------------------------------
# 归一化
# ---------------------------------------------------------------------------
# 保留：字母数字 + 韩文 + 中文；其余标点/符号作为分隔
_KEEP = re.compile(r"[a-z0-9\uac00-\ud7af\u4e00-\u9fff]+")


def _norm(s: Any) -> str:
    if s is None:
        return ""
    return "".join(_KEEP.findall(str(s).lower()))


def _tokens(s: Any) -> set[str]:
    if s is None:
        return set()
    return set(_KEEP.findall(str(s).lower()))


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


_PREFIX_TOKENS = {
    "nct", "dream", "dreamers", "welcome", "pop", "up", "pre", "order",
    "smtown", "store", "official", "md", "goods",
}


def _norm_name(s: Any) -> set[str]:
    toks = _tokens(s)
    return {t for t in toks if t not in _PREFIX_TOKENS and len(t) > 1}


_QTY_RE = re.compile(r"^(.*?)(\d+)\s*(张|个|件|套|袋|枚|pcs?|ea|pc)?$", re.IGNORECASE)


def parse_ref_components(text: Any) -> list[tuple[str, Optional[int]]]:
    """把参考文本拆成 [(组件名归一化, 数量或None), ...]。

    例："明信片8张＋折叠海报1张＋拍立得卡1张" -> [("明信片",8),("折叠海报",1),("拍立得卡",1)]
    """
    if text is None or str(text).strip() == "":
        return []
    parts = re.split(r"[+＋、,，/／&＆\n]+", str(text))
    comps: list[tuple[str, Optional[int]]] = []
    for p in parts:
        p = p.strip()
        if not p:
            continue
        m = _QTY_RE.match(p)
        if m:
            name = _norm(m.group(1))
            qty = int(m.group(2))
            if name:
                comps.append((name, qty))
        else:
            n = _norm(p)
            if n:
                comps.append((n, None))
    return comps


def _parsed_components(value: Any) -> list[tuple[str, Optional[int]]]:
    if not isinstance(value, list):
        return []
    out: list[tuple[str, Optional[int]]] = []
    for c in value:
        if not isinstance(c, dict) or not c.get("item"):
            continue
        name = _norm(c.get("item"))
        qty = c.get("quantity")
        qty = int(qty) if isinstance(qty, int) and not isinstance(qty, bool) else None
        if name:
            out.append((name, qty))
    return out


def _is_random_reference(ref: dict) -> bool:
    name = str(ref.get("name", "") or "")
    rule = str(ref.get("selection_rule", "") or "")
    return ("RANDOM" in name.upper()) or ("随机" in rule) or ("랜덤" in rule) \
        or ("random" in rule.lower())


# ---------------------------------------------------------------------------
# 参考数据加载 / 字段是否已人工核实
# ---------------------------------------------------------------------------
def load_reference(path: str | Path) -> dict[str, dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if isinstance(data, dict) and "products" in data:
        data = data["products"]
    indexed: dict[str, dict] = {}
    for p in data:
        key = str(p.get("product_id") or p.get("official_product_id") or "").strip()
        if key:
            indexed[key] = p
    return indexed


def ref_field_verified(ref: dict, field: str) -> bool:
    """该参考字段是否已人工核实（有明确值）。

    支持参考数据显式给 verified_fields 列表；否则非空值即视为已核实。
    """
    verified_fields = ref.get("verified_fields")
    if isinstance(verified_fields, list) and verified_fields:
        if field not in verified_fields:
            return False
    if field == "random_attribute":
        # 有选择规则或名称含 RANDOM 即可判定
        return bool(str(ref.get("selection_rule") or "").strip()
                    or ref.get("name"))
    v = ref.get(field)
    if field == "package_contents":
        return bool(v and str(v).strip())
    return v is not None and str(v).strip() != ""


# ---------------------------------------------------------------------------
# 单字段判定：返回 (category, detail)
# category ∈ exact / partial / wrong / unknown
# ---------------------------------------------------------------------------
def _judge_name(parsed: dict, ref: dict) -> tuple[str, str]:
    pv = (parsed.get("name") or {}).get("value")
    rv = ref.get("name")
    if pv is None or str(pv).strip() == "":
        return "wrong", f"未提取 (ref={str(rv)[:40]!r})"
    a, b = _norm_name(pv), _norm_name(rv)
    if (a == b and a) or _jaccard(a, b) >= 0.8:
        return "exact", ""
    return "wrong", f"parsed={str(pv)[:40]!r} ref={str(rv)[:40]!r}"


def _judge_price(parsed: dict, ref: dict) -> tuple[str, str]:
    pv = (parsed.get("price_krw") or {}).get("value")
    rv = ref.get("price_krw")
    if pv is None:
        return "wrong", f"未提取价格 (ref={rv})"
    try:
        return ("exact", "") if int(pv) == int(rv) else (
            "wrong", f"parsed={pv} ref={rv}")
    except (TypeError, ValueError):
        return "wrong", f"parsed={pv!r} ref={rv!r}"


def _match_components(pc: list[tuple[str, Optional[int]]],
                      rc: list[tuple[str, Optional[int]]]) -> int:
    used: set[int] = set()
    matched = 0
    for rn, rq in rc:
        for i, (pn, pq) in enumerate(pc):
            if i in used:
                continue
            name_ok = (pn == rn) or (pn in rn) or (rn in pn)
            if not name_ok:
                continue
            if rq is not None:
                # 参考给了数量：解析出的数量必须相等（缺失=不算匹配）
                if pq is None or pq != rq:
                    continue
            used.add(i)
            matched += 1
            break
    return matched


def _judge_package(parsed: dict, ref: dict) -> tuple[str, str]:
    pv = (parsed.get("package_contents") or {}).get("value")
    rv = ref.get("package_contents")
    pc = _parsed_components(pv)
    rc = parse_ref_components(rv)
    if not rc:
        return "unknown", f"参考无套装组成 (ref={rv!r})"
    if not pc:
        return "wrong", f"未提取套装 (ref={rv!r})"
    matched = _match_components(pc, rc)
    exact = (matched == len(rc) and len(pc) == len(rc))
    if exact:
        return "exact", ""
    if matched > 0:
        return "partial", f"parsed={pc} ref={rc} matched={matched}/{len(rc)}"
    return "wrong", f"parsed={pc} ref={rc}"


def _judge_variants(parsed: dict, ref: dict) -> tuple[str, str]:
    pv = (parsed.get("shown_variants") or {}).get("value")
    rv = ref.get("shown_variants")
    if pv is None or str(pv).strip() == "":
        return "wrong", f"未提取展示版本 (ref={str(rv)[:40]!r})"
    if _norm(pv) == _norm(rv) or _jaccard(_tokens(pv), _tokens(rv)) >= 0.7:
        return "exact", ""
    return "wrong", f"parsed={str(pv)[:40]!r} ref={str(rv)[:40]!r}"


def _judge_random(parsed: dict, ref: dict) -> tuple[str, str]:
    pv = (parsed.get("random_attribute") or {}).get("value")
    parsed_random = bool(pv and str(pv).strip())
    ref_random = _is_random_reference(ref)
    if parsed_random == ref_random:
        return "exact", ""
    # 参考为随机而模型未标注 → 错误（漏标）；反之 → 错误（误标）
    return "wrong", f"parsed_random={parsed_random} ref_random={ref_random}"


_JUDGES = {
    "name": _judge_name,
    "price_krw": _judge_price,
    "package_contents": _judge_package,
    "shown_variants": _judge_variants,
    "random_attribute": _judge_random,
}


def _judge_detail_images(parsed: dict) -> tuple[str, str]:
    """详情图片关联：解析出的图块引用必须存在、无校验错误、且能追溯到真实采集文件。"""
    field = parsed.get("detail_image_refs") or {}
    val = field.get("value")
    if not val:
        return "wrong", "未关联详情图片"
    if field.get("field_errors"):
        return "wrong", f"图片引用校验错误: {field['field_errors']}"
    manifest = {int(t.get("tile_index")): t
                for t in (parsed.get("tile_manifest") or [])
                if t.get("tile_index") is not None}
    if manifest:
        for idx in val:
            t = manifest.get(int(idx))
            if not t or t.get("source_image_index") is None or not t.get("sha256"):
                return "wrong", f"图块 {idx} 无法追溯到真实采集文件"
    return "exact", ""


# ---------------------------------------------------------------------------
# 总评估
# ---------------------------------------------------------------------------
def evaluate(parsed_products: list[dict], reference: dict[str, dict]) -> dict:
    fields = list(_JUDGES.keys())
    per_field: dict[str, dict] = {
        f: {"exact": 0, "partial": 0, "wrong": 0, "unknown": 0,
            "denominator": 0, "attempted": 0, "mismatches": []}
        for f in fields
    }
    detail = {"exact": 0, "partial": 0, "wrong": 0, "unknown": 0,
              "denominator": 0, "attempted": 0, "mismatches": []}

    matched_pairs = 0
    missing_in_ref = 0
    parsed_ids = {str(p.get("official_product_id") or "") for p in parsed_products}
    missing_in_parsed = sum(1 for rid in reference if rid not in parsed_ids)

    for p in parsed_products:
        oid = str(p.get("official_product_id") or "").strip()
        ref = reference.get(oid)
        if not ref:
            missing_in_ref += 1
            continue
        matched_pairs += 1

        for f in fields:
            if not ref_field_verified(ref, f):
                per_field[f]["unknown"] += 1
                continue
            per_field[f]["denominator"] += 1
            pv = (p.get(f) or {}).get("value")
            if pv is not None and not (isinstance(pv, list) and not pv) \
                    and str(pv).strip() not in ("", "[]"):
                per_field[f]["attempted"] += 1
            cat, d = _JUDGES[f](p, ref)
            if cat == "unknown":
                per_field[f]["unknown"] += 1
                continue
            per_field[f][cat] += 1
            if cat != "exact":
                per_field[f]["mismatches"].append(
                    {"official_product_id": oid, "category": cat, "detail": d})

        # detail_image_refs（无独立参考字段，按解析是否可追溯真实文件评估）
        detail["denominator"] += 1
        df = p.get("detail_image_refs") or {}
        if df.get("value"):
            detail["attempted"] += 1
        dcat, dd = _judge_detail_images(p)
        detail[dcat] += 1
        if dcat != "exact":
            detail["mismatches"].append(
                {"official_product_id": oid, "category": dcat, "detail": dd})

    def _finalize(d: dict) -> dict:
        denom = d["denominator"]
        d["accuracy"] = (d["exact"] / denom) if denom else None
        d["partial_rate"] = (d["partial"] / denom) if denom else None
        d["coverage"] = (d["attempted"] / denom) if denom else None
        return d

    report = {
        "matched_pairs": matched_pairs,
        "reference_total": len(reference),
        "parsed_total": len(parsed_products),
        "missing_in_reference": missing_in_ref,
        "missing_in_parsed": missing_in_parsed,
        "fields": {f: _finalize(per_field[f]) for f in fields},
        "detail_image_refs": _finalize(detail),
    }
    return report


def format_report(report: dict) -> str:
    def pct(x: Optional[float]) -> str:
        return f"{x*100:.1f}%" if isinstance(x, (int, float)) else "N/A"

    lines = ["=== AI 解析准确率报告（严格版：人工核实分母 + 四分类）==="]
    lines.append(
        f"参考商品数={report['reference_total']}  "
        f"成功关联(同 official_product_id)={report['matched_pairs']}  "
        f"解析总数={report['parsed_total']}  "
        f"解析缺失={report['missing_in_parsed']}  无参考={report['missing_in_reference']}")
    lines.append("")
    header = f"{'字段':<20}{'完全正确':>8}{'部分正确':>8}{'错误':>6}{'无法判断':>8}{'分母':>6}{'准确率':>9}{'覆盖率':>9}"
    lines.append(header)
    for name, d in list(report["fields"].items()) + \
            [("detail_image_refs", report["detail_image_refs"])]:
        lines.append(
            f"{name:<20}{d['exact']:>8}{d['partial']:>8}{d['wrong']:>6}"
            f"{d['unknown']:>8}{d['denominator']:>6}"
            f"{pct(d['accuracy']):>9}{pct(d['coverage']):>9}")
    lines.append("")
    lines.append("说明：准确率 = 完全正确 / 人工核实分母；覆盖率 = 模型给出值 / 人工核实分母。")
    lines.append("")
    lines.append("--- 错误/部分正确案例 ---")
    any_case = False
    for name, d in list(report["fields"].items()) + \
            [("detail_image_refs", report["detail_image_refs"])]:
        for m in d["mismatches"]:
            any_case = True
            lines.append(f"[{name}][{m['category']}] {m['official_product_id']}: {m['detail']}")
    if not any_case:
        lines.append("（无）")
    return "\n".join(lines)


def diagnose_error(field: str, category: str, detail: str,
                   parsed: dict) -> str:
    """启发式归因：判断错误最可能来自 图片预处理 / 提示词 / 模型能力。

    仅为排查辅助，不是定论；真实归因仍需人工查看图块与原始输出。
    """
    coverage = parsed.get("image_coverage") or {}
    if coverage and not coverage.get("complete", True):
        return "image_preprocessing(coverage incomplete)"
    if field in ("price_krw", "package_contents", "material_size_spec", "shown_variants"):
        if category == "wrong" and ("未提取" in detail or "未关联" in detail):
            return "image_preprocessing(可能图块不可读或规格被裁掉)"
    if category in ("partial", "wrong") and any(
            k in detail for k in ("parsed=", "matched=")):
        return "prompt(输出结构/粒度不符)"
    return "model_capability"
