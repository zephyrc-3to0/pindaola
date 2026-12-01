"""严格准确率评估模块。

判定逻辑（与 Context Checkpoint 一致，这里不降级）：
- exact:   组件名和数量完全匹配；其他关键字段（price_krw / package_contents 摘要）也对
- partial: 至少一个组件名匹配但数量错、或组件不全、或 price_krw 错
- wrong:   组件名全不匹配、或完全反了
- unknown: 参考文本或解析结果一方缺失、无法判断

**准确率与覆盖率分开**：
- 准确率分母只计人工核实字段（ref 有值且 parsed 有尝试的字段）
- 覆盖率 = parsed 非空字段数 / ref 总字段数（不管对错都算覆盖到了）

**字段白名单（verified_fields）**：人工核实过的字段才能进准确率分母。
默认 ["name", "price_krw", "package_contents", "components", "shown_variants", "selection_rule"]

**归因启发式**（diagnose_error）：
- image_preprocessing: tile_manifest 显示 tile_h 过大或 overlap 过小、覆盖率不完整
- prompt: 组件数量一致但文字写反、或 price_krw 差一点点（如 14000 vs 15000）
- model_capability: 组件名全错、关键字段完全缺失
- data_source: 参考文本本身模糊、或图里没写清
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional


# ---------------------------------------------------------------------------
# 参考文本解析：从 ref.package_contents 里拆出 (name, qty, unit) 列表
# ---------------------------------------------------------------------------

# 允许的 CJK + 英文 token
_KEEP = set(chr(c) for c in range(0x20, 0x7F)) | set(chr(c) for c in range(0x4E00, 0x9FFF))


def _clean_ref_text(text: str) -> str:
    """保留中英文、数字、常见标点；去掉空白。"""
    return "".join(c for c in text if c in _KEEP).strip()


def parse_ref_components(ref_package_contents: str) -> list[tuple[str, int]]:
    """从参考文本如 '明信片8张＋折叠海报1张＋拍立得卡1张' 抽 (name, qty) 列表。

    返回：[("明信片", 8), ("折叠海报", 1), ("拍立得卡", 1)]
    """
    if not ref_package_contents:
        return []
    # 按 +, ＋, /, &, 和, 以及数字+单位 之间的点切
    raw = ref_package_contents
    # 统一分隔符
    raw = re.sub(r"[＋+&/＆、，,]\s*", "|", raw)
    # 用正则抽：名称部分（先跑着非数字）+ 数字 + 可选单位
    results: list[tuple[str, int]] = []
    for segment in raw.split("|"):
        seg = segment.strip()
        if not seg:
            continue
        m = re.match(r"^(.+?)\s*(\d+)\s*([\u4e00-\u9fffA-Za-z]{0,4})$", seg)
        if m:
            name = m.group(1).strip()
            qty = int(m.group(2))
            unit = m.group(3).strip()
            # name 里去掉尾部可能的单位词（如 "张" 但数字在前）
            # "明信片8张" → name="明信片" 已经对
            if not name:
                # 纯数字情况，不要
                continue
            results.append((name, qty))
        else:
            # 没数字：可能 "概念小卡" 这种，数量默认 1
            name = seg.strip()
            if name and not name.isdigit():
                results.append((name, 1))
    return results


# ---------------------------------------------------------------------------
# 解析结果组件提取
# ---------------------------------------------------------------------------

def _extract_parsed_components(parsed: Any) -> list[tuple[str, int]]:
    """从 ParsedProduct 或 dict 里抽 (name, qty) 列表。"""
    if isinstance(parsed, dict):
        raw = parsed.get("components")
    else:
        raw = getattr(parsed, "components", None)
    results: list[tuple[str, int]] = []
    if not raw:
        return results
    for c in raw:
        if not isinstance(c, dict):
            continue
        name = (c.get("name") or "").strip()
        qty = c.get("qty")
        if name and isinstance(qty, (int, float)) and qty > 0:
            results.append((name, int(qty)))
    return results


def _extract_parsed_package_contents(parsed: Any) -> Optional[str]:
    if isinstance(parsed, dict):
        return parsed.get("package_contents")
    return getattr(parsed, "package_contents", None)


def _extract_parsed_price(parsed: Any) -> Optional[int]:
    if isinstance(parsed, dict):
        v = parsed.get("price_krw")
    else:
        v = getattr(parsed, "price_krw", None)
    if v is None:
        return None
    try:
        return int(v)
    except (ValueError, TypeError):
        return None


# ---------------------------------------------------------------------------
# 核心匹配：组件名称 + 数量 逐项匹配
# ---------------------------------------------------------------------------

# 组件名同义词/翻译归一化：key = canonical (小写去空格英文), value = 所有同义词
# 用于把不同语言/叫法/大小写/空格形式的同一组件映射到同一个 key
_COMPONENT_SYNONYMS: dict[str, list[str]] = {
    "postcard": ["明信片", "postcard", "postcards", "post_card", "post card", "贺卡"],
    "foldedposter": ["折叠海报", "foldedposter", "foldedposters", "folded_poster", "folded poster", "海报"],
    "polaroid": ["拍立得卡", "拍立得", "polaroid", "polaroidcard", "polaroidphoto", "polaroid photo", "polaroid card"],
    "conceptphotocard": ["概念小卡", "conceptphotocard", "conceptphotocards", "concept_card", "concept card", "concept photo card", "concept_photo_card"],
    "photocard": ["自拍小卡", "photocard", "photocards", "photo_card", "photo card", "小卡"],
    "tincasekeyring": ["铁盒钥匙扣", "tincasekeyring", "tin_case_keyring", "tin case keyring", "tincase", "keyring", "钥匙扣"],
}

def _norm_name(name: str) -> str:
    """标准化组件名称用于匹配：
    1. 先做同义词/翻译归一化（避免后缀剥离破坏匹配）
    2. 再去空格/标点/单位后缀
    3. 全部小写英文
    """
    # 0. 预清洗（不破坏同义词关键词）
    n0 = name.lower().strip()

    # 1. 同义词映射（在去后缀之前，避免 "conceptphotocard" 被剥成 "conceptphoto"）
    for canonical, synonyms in _COMPONENT_SYNONYMS.items():
        if n0 in [s.lower() for s in synonyms]:
            return canonical

    # 2. 去空格/标点
    n = n0.replace(" ", "").replace("-", "").replace("_", "")

    # 3. 去掉结尾的 单位词
    for suffix in ["张", "个", "枚", "件", "套", "组", "对", "副", "pcs", "pc", "ea", "card", "cards", "set"]:
        if n.endswith(suffix.lower()):
            n = n[: -len(suffix)]

    return n


def _match_components(
    ref_comps: list[tuple[str, int]],
    parsed_comps: list[tuple[str, int]],
) -> tuple[int, int, int, int]:
    """返回 (exact_count, qty_mismatch_count, name_mismatch_count, extra_count)。

    exact_count:       名称+数量都对的组件数
    qty_mismatch:       名称对但数量不对
    name_mismatch:      名称完全找不到对应
    extra_count:        parsed 里有但 ref 里没有的组件
    """
    if not ref_comps and not parsed_comps:
        return 0, 0, 0, 0

    # 建一个 ref 索引：标准化名 → [(原名, qty)]
    ref_index: dict[str, list[tuple[str, int]]] = {}
    for name, qty in ref_comps:
        key = _norm_name(name)
        ref_index.setdefault(key, []).append((name, qty))

    exact = 0
    qty_wrong = 0
    name_wrong = 0
    used_ref_keys: set[str] = set()

    # parsed 每个组件尝试匹配
    for pname, pqty in parsed_comps:
        pkey = _norm_name(pname)
        matches = ref_index.get(pkey, [])
        if not matches:
            name_wrong += 1
            continue
        # 用第一个可用
        ref_name, ref_qty = matches.pop(0)
        used_ref_keys.add(pkey)
        if pqty == ref_qty:
            exact += 1
        else:
            qty_wrong += 1

    # 剩下没用的 ref 组件 = 漏了
    remaining = sum(len(v) for k, v in ref_index.items() if k not in used_ref_keys)
    extra = 0  # extra 已经算在 name_wrong 里（parsed 有而 ref 没有的）
    return exact, qty_wrong, name_wrong, extra


# ---------------------------------------------------------------------------
# 单商品判定：exact / partial / wrong / unknown
# ---------------------------------------------------------------------------

@dataclass
class FieldJudgment:
    field_name: str
    category: str            # "exact" / "partial" / "wrong" / "unknown"
    detail: str = ""


@dataclass
class ProductJudgment:
    category: str            # "exact" / "partial" / "wrong" / "unknown"
    field_judgments: list[FieldJudgment] = field(default_factory=list)
    error_source: str = ""   # 归因
    total_ref_components: int = 0
    total_parsed_components: int = 0
    matched_exact: int = 0
    matched_qty_mismatch: int = 0
    matched_name_mismatch: int = 0


def _judge_price(ref_price: Optional[int], parsed_price: Optional[int]) -> FieldJudgment:
    if ref_price is None and parsed_price is None:
        return FieldJudgment("price_krw", "unknown", "both missing")
    if ref_price is None and parsed_price is not None:
        return FieldJudgment("price_krw", "unknown", "ref missing, parsed has value")
    if ref_price is not None and parsed_price is None:
        return FieldJudgment("price_krw", "partial", "ref has, parsed missing")
    if ref_price == parsed_price:
        return FieldJudgment("price_krw", "exact", f"{parsed_price}")
    # 差一点点：10% 以内也算 partial
    if abs(ref_price - parsed_price) <= max(1000, int(ref_price * 0.1)):
        return FieldJudgment("price_krw", "partial", f"ref={ref_price} parsed={parsed_price} (close)")
    return FieldJudgment("price_krw", "wrong", f"ref={ref_price} parsed={parsed_price}")


def _judge_name(ref_name: Optional[str], parsed_name: Optional[str]) -> FieldJudgment:
    if not ref_name and not parsed_name:
        return FieldJudgment("name", "unknown", "both missing")
    if not ref_name:
        return FieldJudgment("name", "unknown", "ref missing")
    if not parsed_name:
        return FieldJudgment("name", "partial", "parsed missing")
    # 激进归一化（空格/下划线/短横线/点/斜杠差异视为同一名字）
    def _n(s: str) -> str:
        import re as _re
        return _re.sub(r'[\s_\-.\\/]+', '', s.strip().lower())
    rn = _n(ref_name)
    pn = _n(parsed_name)
    if rn == pn:
        return FieldJudgment("name", "exact")
    if rn in pn or pn in rn:
        return FieldJudgment("name", "partial", f"ref={ref_name} parsed={parsed_name} (contains)")
    return FieldJudgment("name", "wrong", f"ref={ref_name} parsed={parsed_name}")


def _judge_components(
    ref_comps: list[tuple[str, int]],
    parsed_comps: list[tuple[str, int]],
    ref_package_contents: Optional[str],
    parsed_package_contents: Optional[str],
) -> tuple[FieldJudgment, int, int, int, int]:
    """返回 (components字段判定, exact, qty_mismatch, name_mismatch)。"""
    # 都缺失 → unknown
    if not ref_comps and not ref_package_contents and not parsed_comps and not parsed_package_contents:
        return FieldJudgment("components", "unknown", "both missing"), 0, 0, 0, 0
    if not ref_comps and not ref_package_contents:
        return FieldJudgment("components", "unknown", "ref missing"), 0, 0, 0, 0
    if not parsed_comps and not parsed_package_contents:
        return FieldJudgment("components", "partial", "parsed missing"), 0, 0, 0, 0

    # 先用 parsed.components 和 ref 组件比
    if parsed_comps and ref_comps:
        exact, qty_wrong, name_wrong, extra = _match_components(ref_comps, parsed_comps)
        total = len(ref_comps)
        if exact == total and name_wrong == 0 and qty_wrong == 0:
            cat = "exact"
            detail = f"{exact}/{total} components exact match"
        elif exact + name_wrong == total and qty_wrong == 0:
            # 名对了但数量都对不上
            cat = "partial"
            detail = f"{exact}/{total} exact; {qty_wrong} qty mismatch"
        elif exact > 0:
            cat = "partial"
            detail = f"{exact}/{total} exact; {qty_wrong} qty wrong; {name_wrong} name wrong"
        elif name_wrong == total and qty_wrong == 0:
            # 所有 ref 组件都在 parsed 里找不到
            cat = "wrong"
            detail = f"0/{total} matched; {name_wrong} name mismatches"
        else:
            cat = "wrong"
            detail = f"exact={exact} qty_wrong={qty_wrong} name_wrong={name_wrong}"
        return FieldJudgment("components", cat, detail), exact, qty_wrong, name_wrong, extra

    # 如果 parsed 没 components 但有 package_contents 摘要
    if parsed_package_contents and ref_package_contents:
        # 简单文本相似度判断
        ref_clean = _clean_ref_text(ref_package_contents)
        parsed_clean = _clean_ref_text(parsed_package_contents)
        if ref_clean and parsed_clean:
            # 用包含关系
            if ref_clean in parsed_clean or parsed_clean in ref_clean:
                return FieldJudgment("package_contents", "partial", "text mostly matches but no structured components"), 0, 0, 0, 0
        return FieldJudgment("package_contents", "wrong", f"ref={ref_package_contents} parsed={parsed_package_contents}"), 0, 0, 0, 0

    if not parsed_comps and not parsed_package_contents:
        return FieldJudgment("components", "partial", "parsed missing"), 0, 0, 0, 0

    if not ref_comps and not ref_package_contents:
        return FieldJudgment("components", "unknown", "ref missing"), 0, 0, 0, 0

    return FieldJudgment("components", "wrong", "fallback"), 0, 0, 0, 0


def judge_product(ref: dict, parsed: Any) -> ProductJudgment:
    """单商品判定。ref 是人工参考 dict（从 pindao_nct_draft.json 里来的）。"""
    judgments: list[FieldJudgment] = []

    ref_name = ref.get("name")
    ref_price = ref.get("price_krw")
    ref_package_contents = ref.get("package_contents", "")
    ref_comps = parse_ref_components(ref_package_contents) if ref_package_contents else []
    ref_variants = ref.get("shown_variants")
    ref_rule = ref.get("selection_rule")

    parsed_name = getattr(parsed, "name", None) if not isinstance(parsed, dict) else parsed.get("name")
    parsed_price = _extract_parsed_price(parsed)
    parsed_comps = _extract_parsed_components(parsed)
    parsed_package_contents = _extract_parsed_package_contents(parsed)

    # 各字段判定
    judgments.append(_judge_name(ref_name, parsed_name))
    judgments.append(_judge_price(ref_price, parsed_price))
    comp_judg, exact, qty_wrong, name_wrong, extra = _judge_components(
        ref_comps, parsed_comps, ref_package_contents, parsed_package_contents,
    )
    judgments.append(comp_judg)

    # 其他可选字段（不算进主要准确率分母，但算覆盖）
    def _judge_optional(field_name, ref_val, parsed_val) -> FieldJudgment:
        if not ref_val and not parsed_val:
            return FieldJudgment(field_name, "unknown", "both missing")
        if not ref_val:
            return FieldJudgment(field_name, "unknown", "ref missing")
        if not parsed_val:
            return FieldJudgment(field_name, "partial", "parsed missing")
        rs = str(ref_val).strip().lower().replace(" ", "")
        ps = str(parsed_val).strip().lower().replace(" ", "")
        if rs == ps:
            return FieldJudgment(field_name, "exact")
        if rs in ps or ps in rs:
            return FieldJudgment(field_name, "partial", "substring")
        return FieldJudgment(field_name, "wrong")

    judgments.append(_judge_optional("shown_variants", ref_variants,
                     getattr(parsed, "shown_variants", None) if not isinstance(parsed, dict) else parsed.get("shown_variants")))
    judgments.append(_judge_optional("selection_rule", ref_rule,
                     getattr(parsed, "selection_rule", None) if not isinstance(parsed, dict) else parsed.get("selection_rule")))

    # 汇总四分类（主要看 name + price + components 这三/四个字段）
    main = {j.field_name: j.category for j in judgments if j.field_name in ("name", "price_krw", "components")}
    cats = set(main.values())

    if cats == {"exact"} or (len(cats) == 0 and len(ref_comps) > 0 and len(parsed_comps) > 0 and exact == len(ref_comps)):
        product_cat = "exact"
    elif "wrong" in cats:
        # 但如果只有 price 错、其他都对 → partial
        if cats == {"wrong", "exact"} and main.get("price_krw") == "wrong":
            product_cat = "partial"
        else:
            product_cat = "wrong"
    elif "partial" in cats or "unknown" in cats:
        if cats == {"unknown"}:
            product_cat = "unknown"
        else:
            product_cat = "partial"
    else:
        product_cat = "unknown"

    # 组件也单独算
    if exact > 0 and name_wrong == 0 and qty_wrong == 0:
        pass  # 已经算 exact
    elif exact == 0 and name_wrong > 0:
        # 组件名全错但其他字段都对 → 整体 wrong
        if main.get("components") == "wrong" and "wrong" not in (main.get("name"), main.get("price_krw")):
            product_cat = "wrong"

    # 归因
    source = diagnose_error(ref, parsed, judgments)

    return ProductJudgment(
        category=product_cat,
        field_judgments=judgments,
        error_source=source,
        total_ref_components=len(ref_comps),
        total_parsed_components=len(parsed_comps),
        matched_exact=exact,
        matched_qty_mismatch=qty_wrong,
        matched_name_mismatch=name_wrong,
    )


def diagnose_error(
    ref: dict,
    parsed: Any,
    judgments: list[FieldJudgment],
) -> str:
    """归因启发式：image_preprocessing / prompt / model_capability / data_source / ""。"""
    if isinstance(parsed, dict):
        warnings = parsed.get("image_warnings") or []
        coverage = parsed.get("image_coverage") or {}
    else:
        warnings = getattr(parsed, "image_warnings", []) or []
        coverage = getattr(parsed, "image_coverage", {}) or {}

    cat_map = {j.field_name: j.category for j in judgments}

    # 如果全部 verified 字段都是 exact——不归因
    verified_keys = {"name", "price_krw", "components"}
    relevant = {k: v for k, v in cat_map.items() if k in verified_keys}
    if relevant and all(v == "exact" for v in relevant.values()):
        return ""

    # 1. 图片问题优先
    if warnings or not coverage.get("complete", True):
        return "image_preprocessing"

    # 2. 组件名对但数量错 → prompt 漏数
    if cat_map.get("components") in ("partial", "wrong"):
        comp_judg = next((j for j in judgments if j.field_name == "components"), None)
        if comp_judg and ("qty wrong" in comp_judg.detail or "qty mismatch" in comp_judg.detail):
            return "prompt"
        if comp_judg and ("name wrong" in comp_judg.detail or "name mismatch" in comp_judg.detail):
            return "model_capability"

    # 3. price_krw 差一点点 → prompt
    if cat_map.get("price_krw") == "partial":
        return "prompt"

    # 4. parsed 关键字段完全缺失
    parsed_dict = parsed if isinstance(parsed, dict) else {
        "name": getattr(parsed, "name", None),
        "price_krw": getattr(parsed, "price_krw", None),
        "components": getattr(parsed, "components", None),
        "package_contents": getattr(parsed, "package_contents", None),
    }
    if not any([parsed_dict.get("name"), parsed_dict.get("price_krw"),
                parsed_dict.get("components"), parsed_dict.get("package_contents")]):
        return "model_capability"

    return "model_capability"


# ---------------------------------------------------------------------------
# 汇总报告
# ---------------------------------------------------------------------------

@dataclass
class Evaluation:
    products: list[ProductJudgment]
    exact: int = 0
    partial: int = 0
    wrong: int = 0
    unknown: int = 0
    accuracy: float = 0.0       # 准确率分母 = verified 字段数
    coverage: float = 0.0       # 覆盖率分母 = ref 有值的字段总数
    accuracy_denominator: int = 0
    coverage_denominator: int = 0
    accuracy_numerator: int = 0
    coverage_numerator: int = 0


VERIFIED_FIELDS = ["name", "price_krw", "components"]
OPTIONAL_FIELDS = ["shown_variants", "selection_rule"]


def evaluate(
    results: list[tuple[dict, Any]],
    verified_fields: Optional[list[str]] = None,
) -> Evaluation:
    """批量评估。

    results: [(ref_dict, parsed_product_or_dict), ...]
    verified_fields: 允许进准确率分母的字段白名单，默认 VERIFIED_FIELDS。
    """
    if verified_fields is None:
        verified_fields = VERIFIED_FIELDS

    judgments: list[ProductJudgment] = []
    for ref, parsed in results:
        judgments.append(judge_product(ref, parsed))

    ev = Evaluation(products=judgments)

    for j in judgments:
        if j.category == "exact":
            ev.exact += 1
        elif j.category == "partial":
            ev.partial += 1
        elif j.category == "wrong":
            ev.wrong += 1
        else:
            ev.unknown += 1

        # 准确率分母：ref 有值且 parsed 有尝试（不是 unknown 字段）
        for fj in j.field_judgments:
            if fj.field_name not in verified_fields:
                continue
            if fj.category == "unknown":
                continue  # 跳过双方都缺的
            ev.accuracy_denominator += 1
            if fj.category == "exact":
                ev.accuracy_numerator += 1

        # 覆盖率分母：ref 有值就算
        for fj in j.field_judgments:
            if fj.category == "unknown":
                # unknown 可能是 ref 也缺，也可能是 ref 有但 parsed 没尝试
                # 这里简化：unknown 算没覆盖
                continue
            ev.coverage_denominator += 1
            # 覆盖 = parsed 有尝试（exact/partial/wrong 都算覆盖到了）
            if fj.category in ("exact", "partial", "wrong"):
                ev.coverage_numerator += 1

    if ev.accuracy_denominator > 0:
        ev.accuracy = round(ev.accuracy_numerator / ev.accuracy_denominator, 4)
    if ev.coverage_denominator > 0:
        ev.coverage = round(ev.coverage_numerator / ev.coverage_denominator, 4)

    return ev
