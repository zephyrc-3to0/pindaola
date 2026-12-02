"""HTML 结构化证据注入（阶段 2.5 新增）。

消费 JSON-LD 提取的确定性字段，与 AI 模型输出做冲突感知的合并：
- price_krw：   JSON-LD offers[].price 交叉验证 AI 输出；冲突则记录 conflict + needs_review
- shown_variants：ProductGroup.hasVariant → 权威枚举；单一 Product 但模型有 variants → 保留候选+标记待审
- name：        模型通常提取简称，不强行覆盖
- 价格一致性：   ProductGroup 多价 → needs_review=True
- 证据完整性：   ProductGroup 但 price_consistent=None → 记录 unknown + needs_review

本模块不调用网络、不读取文件、不修改采集侧。
"""
from __future__ import annotations

from typing import Optional

from .schemas import PARSE_FIELDS, ParsedProduct


# ---------------------------------------------------------------------------
# 价格归一化
# ---------------------------------------------------------------------------
def _norm_price(v) -> Optional[int]:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, str):
        import re
        s = re.sub(r"[,\s원₩KRW]", "", v.strip(), flags=re.IGNORECASE)
        try:
            return int(float(s))
        except ValueError:
            return None
    return None


def _norm_str(v) -> Optional[str]:
    if v is None:
        return None
    s = str(v).strip()
    return s if s else None


def _variant_items(v) -> list[str]:
    """把模型 variants 统一为字符串列表（兼容 list 与 'a / b' 字符串）。"""
    if v is None:
        return []
    if isinstance(v, (list, tuple)):
        items = [str(x).strip() for x in v]
    else:
        text = str(v).strip()
        if not text:
            return []
        items = [p.strip() for p in text.split(" / ")]
        if len(items) == 1:
            items = [p.strip() for p in text.split(",")]
    return [i for i in items if i]


def _variant_text(v) -> Optional[str]:
    items = _variant_items(v)
    return " / ".join(items) if items else None


def _sync_machine_check(parsed: ParsedProduct) -> None:
    """HTML 注入可能追加字段错误；商品级机器校验状态必须同步。

    否则会出现"字段有错误但 machine_check_status 仍为 passed"的误表示。
    """
    failed = False
    for name in PARSE_FIELDS:
        f = getattr(parsed, name)
        if f.field_errors:
            f.machine_check_status = "failed"
            f.verification_status = "conflict"
            failed = True
        elif f.machine_check_status == "failed":
            failed = True
    if failed:
        parsed.machine_check_status = "failed"


# ---------------------------------------------------------------------------
# 主入口
# ---------------------------------------------------------------------------
def apply_html_structured(parsed: ParsedProduct, html: dict) -> ParsedProduct:
    """conflict-aware 注入 JSON-LD 证据到 ParsedProduct。

    必须在 validator.validate_product() 返回 ParsedProduct **之后**调用。
    不改变 overall_status / model_status / human_review_status；只操作字段值 + conflicts + needs_review。
    """
    parsed.html_evidence = html
    parsed.html_source = html.get("source")
    parsed.html_collected_at = html.get("collected_at")

    html_type = html.get("type")  # "Product" / "ProductGroup"
    member_short: list[str] = html.get("member_names_short") or []

    # --- 1. price_krw（改动 7 第一步：JSON-LD offers 为权威值，AI 仅交叉校验）---
    html_price = _norm_price(html.get("price_krw"))
    model_price = _norm_price(parsed.price_krw.value)
    if html_price is not None:
        if model_price is None:
            # 模型没提取到 → HTML 直接填（最常见的"null 补值"场景）
            parsed.price_krw.value = html_price
            parsed.price_krw.evidence = f"html_jsonld_offers_price={html_price}"
            parsed.price_krw.source = "html_jsonld"
            parsed.html_price_verified = True
        elif model_price != html_price:
            # 双方都有值但不一样 → 记录 conflict，HTML 作为结构化权威覆盖
            parsed.conflicts.append({
                "field": "price_krw",
                "model_value": model_price,
                "html_value": html_price,
                "resolution": "html_wins",
                "reason": "structured_jsonld_offers_price_more_reliable",
            })
            parsed.price_krw.value = html_price
            parsed.price_krw.evidence = (
                f"html_jsonld_offers_price={html_price}; "
                f"conflict_with_model={model_price}"
            )
            parsed.html_price_verified = True
            parsed.needs_review = True
        else:
            # 完全一致 → 交叉验证通过
            parsed.html_price_verified = True
    elif model_price is not None:
        # JSON-LD 缺失但 AI 有值 → 用 AI 值但标 needs_review（结构化证据缺失）
        parsed.price_krw.source = "model_only"
        parsed.price_krw.field_errors.append(
            "jsonld_offers_missing_price; using model value, needs manual review")
        parsed.needs_review = True

    # ProductGroup 多价一致性
    if html_type == "ProductGroup":
        pc = html.get("price_consistent")
        if pc is False:
            parsed.conflicts.append({
                "field": "price_krw",
                "html_value": html.get("variant_prices", []),
                "resolution": "needs_manual_review",
                "reason": "product_group_has_mixed_prices_per_variant",
            })
            parsed.needs_review = True
        elif pc is None:
            # 价格一致性未知（collector 漏报或 offers 缺失）→ 保守标记
            parsed.conflicts.append({
                "field": "price_krw",
                "html_value": "price_consistent_unknown",
                "resolution": "needs_manual_review",
                "reason": "product_group_price_consistent_not_reported",
            })
            parsed.needs_review = True

    # --- 2. shown_variants ---
    if html_type == "ProductGroup" and len(member_short) >= 2:
        # ProductGroup hasVariant 明确枚举成员 → 这是权威信息
        html_variants_str = " / ".join(member_short)
        parsed.html_variants_source = "hasVariant"
        model_variants = _variant_text(parsed.shown_variants.value)

        if model_variants is not None and model_variants != html_variants_str:
            parsed.conflicts.append({
                "field": "shown_variants",
                "model_value": model_variants,
                "html_value": html_variants_str,
                "resolution": "html_wins",
                "reason": "jsonld_productgroup_hasvariant_is_authoritative",
            })
        parsed.shown_variants.value = html_variants_str
        parsed.shown_variants.evidence = (
            f"html_jsonld_hasVariant_members={member_short}"
        )
        parsed.shown_variants.source = "html_jsonld"
        parsed.needs_review = True  # 强制人工确认（成员枚举≠可指定购买）

    elif html_type == "Product" and len(member_short) == 0:
        # 单一 Product → JSON-LD 无 hasVariant 枚举
        model_variants = _variant_text(parsed.shown_variants.value)
        if model_variants is not None:
            # 模型幻觉了成员枚举，但 HTML 不支持 → 保守保留候选 + 标记待审
            parsed.conflicts.append({
                "field": "shown_variants",
                "model_value": model_variants,
                "html_value": "(single Product, no hasVariant enum)",
                "resolution": "pending_human_review",
                "reason": (
                    "html_jsonld_product_has_no_variant_enum_model_may_be_"
                    "hallucinating_or_may_have_extracted_from_images"
                ),
                "note": "保留模型输出作为候选，需人工对比图片+官方文本确认",
            })
            parsed.shown_variants.field_errors.append(
                "model reports variants but html_jsonld has no hasVariant; "
                "verify against official page"
            )
            parsed.needs_review = True
        # model 输出 null → 保持 null（无冲突）

    # --- 3. name：模型提取的简称通常更准确，HTML 是全名，不强行覆盖 ---
    html_name = _norm_str(html.get("name_clean"))
    model_name = _norm_str(parsed.name.value)
    if model_name and model_name.upper() in ("", "UNKNOWN", "NULL", "NONE", "PRODUCT"):
        parsed.name.value = html_name
        parsed.name.evidence = f"html_jsonld_name={html_name}"
        parsed.name.source = "html_jsonld"
        parsed.needs_review = True

    # --- 4. 5 种补充 needs_review 场景 ---
    _finalize_needs_review(parsed, html)
    # 注入阶段新增的字段错误必须同步到商品级机器校验状态
    _sync_machine_check(parsed)

    return parsed


def _finalize_needs_review(parsed: ParsedProduct, html: dict) -> None:
    """补充性 needs_review 检查（与 apply_html_structured 内部逻辑互补）。"""
    triggers: list[str] = []
    html_type = html.get("type")
    member_short = html.get("member_names_short") or []

    # (1) 已有 conflict 条目（apply_html_structured 里已可能设 needs_review=True）
    if parsed.conflicts:
        triggers.append("has_conflicts")

    # (2) 随机属性 vs 选择规则矛盾
    sel_text = str(parsed.selection_rule.value or "").lower()
    name_text = str(parsed.name.value or "").upper()
    has_random_in_name = "RANDOM" in name_text
    has_random_in_html_name = "RANDOM" in str(html.get("name_clean", "") or "").upper()
    if (has_random_in_name or has_random_in_html_name) and sel_text:
        specific_words = ("可指定", "可选", "指定成员", "指定购买", "choose specific", "select specific")
        if any(w in sel_text for w in specific_words):
            triggers.append("random_product_has_specific_selection_rule_contradiction")
            parsed.conflicts.append({
                "field": "selection_rule",
                "model_value": str(parsed.selection_rule.value),
                "html_value": "(random product, selection_rule should not claim member-specifiable)",
                "resolution": "pending_human_review",
                "reason": "random_product_should_not_have_specific_selection_rule",
            })

    # (3) ProductGroup 有成员但模型没识别 shown_variants
    if html_type == "ProductGroup" and len(member_short) >= 2:
        shown_val = parsed.shown_variants.value
        if not shown_val:
            triggers.append("productgroup_has_members_but_model_failed_to_extract")
            html_variants_str = " / ".join(member_short)
            parsed.shown_variants.value = html_variants_str
            parsed.shown_variants.field_errors.append(
                f"model failed to extract shown_variants; filled from html_jsonld hasVariant"
            )
            parsed.needs_review = True

    # (4) 无法确认 selection_rule（有变体但规则模糊）
    shown_items = _variant_items(parsed.shown_variants.value)
    if len(shown_items) >= 2:
        sel_val = parsed.selection_rule.value
        if sel_val is None:
            triggers.append("has_variants_but_selection_rule_missing")
        else:
            sel_lower = str(sel_val).lower()
            explicitly_specify = any(k in sel_lower for k in ["可指定", "可以指定", "choose", "select", "指定"])
            explicitly_random = any(k in sel_lower for k in ["随机", "random"])
            if not explicitly_specify and not explicitly_random:
                triggers.append("selection_rule_ambiguous_need_checkout_confirmation")

    if triggers:
        parsed.needs_review = True
        # 加进 image_warnings（与 collect.py 里的风格对齐）
        existing = [w for w in (parsed.image_warnings or []) if "needs_review_triggers" not in w]
        existing.append(f"needs_review_triggers: {triggers}")
        parsed.image_warnings = existing
