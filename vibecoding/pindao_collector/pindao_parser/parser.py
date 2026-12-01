"""主解析流程：准备 tiles → 调 Ollama Cloud → 校验 → 输出 ParsedProduct。"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Optional

from .image_prep import prepare_tiles, tile_manifest, coverage_dict, Coverage
from .prompt import SYSTEM_PROMPT, build_user_prompt
from .model_client import call_vision_parse, ModelCallResult, list_cloud_models
from .validator import validate_product
from .schemas import ParsedProduct


# ---------------------------------------------------------------------------
# 单商品解析
# ---------------------------------------------------------------------------

def parse_product(
    *,
    product_id: Optional[int] = None,
    official_product_id: Optional[int] = None,
    product_name_hint: Optional[str] = None,
    image_paths: list[str | Path],
    html_structured: Optional[dict] = None,  # 新增：JSON-LD 结构化数据（确定性输入）
    max_tiles: int = 10,
    tile_height: int = 1100,
    tile_overlap: int = 120,
    tile_max_width: int = 1600,
    tile_min_width: int = 720,
    tile_max_height: int = 1800,
    preferred_endpoint: str = "auto",
) -> tuple[ParsedProduct, ModelCallResult]:
    """解析一件商品。返回 (ParsedProduct, raw_call_result)。

    ParsedProduct.model_status 会根据 call result 自动设置。
    html_structured 是从官方商品页 JSON-LD 提取的确定性字段，
    其优先级高于视觉模型输出（因为是结构化抓取，不是 AI 推断）。
    """
    parsed = ParsedProduct(
        product_id=product_id,
        official_product_id=official_product_id,
        name=product_name_hint,
    )

    # 1. 准备 tiles
    tiles, coverage = prepare_tiles(
        image_paths,
        max_tiles=max_tiles,
        tile_height=tile_height,
        overlap=tile_overlap,
        tile_max_width=tile_max_width,
        tile_min_width=tile_min_width,
        tile_max_height=tile_max_height,
    )

    parsed.tile_manifest = tile_manifest(tiles)
    parsed.image_coverage = coverage_dict(coverage)
    parsed.image_warnings = list(coverage.warnings)

    if not tiles:
        parsed.model_status = "empty"
        parsed.validation_errors.append("no tiles generated from images")
        return parsed, ModelCallResult(ok=False, error="no tiles")

    # 2. 组 prompt
    tile_labels = [t.label for t in tiles]
    user = build_user_prompt(
        product_name_hint=product_name_hint,
        source_image_count=len(image_paths),
        tile_labels=tile_labels,
    )

    # 3. 调模型
    result = call_vision_parse(
        system_prompt=SYSTEM_PROMPT,
        user_prompt=user,
        images=[t.data_url for t in tiles],
        preferred_endpoint=preferred_endpoint,
    )

    # 4. 把模型输出灌进 ParsedProduct
    if not result.ok:
        parsed.model_status = "blocked" if _looks_like_auth_or_quota(result.error) else "invalid"
        parsed.raw_response_ref = result.error
        parsed.image_warnings.append(f"model_call_failed: {result.error[:200]}")
        return parsed, result

    if result.parsed_json is None:
        parsed.model_status = "invalid"
        parsed.raw_response_ref = (result.raw_text or "")[:500]
        parsed.image_warnings.append(
            f"json_extract_failed; raw_len={len(result.raw_text or '')}; "
            f"endpoint={result.endpoint_used}; json_mode={result.json_mode}"
        )
        return parsed, result

    j = result.parsed_json
    try:
        parsed.name = j.get("name")
        parsed.price_krw = _to_int_or_none(j.get("price_krw"))
        parsed.package_contents = j.get("package_contents")
        parsed.components = j.get("components")
        parsed.shown_variants = j.get("shown_variants")
        parsed.selection_rule = j.get("selection_rule")
        parsed.material_size_weight = j.get("material_size_weight")
        parsed.business_type_suggestion = j.get("business_type_suggestion")
        parsed.detail_note = j.get("detail_note")

        # 模型级状态
        if not any([parsed.name, parsed.price_krw, parsed.package_contents, parsed.components]):
            parsed.model_status = "empty"
        else:
            parsed.model_status = "parsed"
    except Exception as e:
        parsed.model_status = "invalid"
        parsed.image_warnings.append(f"schema_apply_error: {e}")

    # 4.5 HTML 确定性字段后注入（conflict-aware）
    if html_structured:
        parsed = _apply_html_structured(parsed, html_structured)

    # 5. 成本
    parsed.model_used = result.model
    parsed.prompt_tokens = result.usage.get("prompt_tokens") if result.usage else None
    parsed.completion_tokens = result.usage.get("completion_tokens") if result.usage else None
    parsed.total_tokens = result.usage.get("total_tokens") if result.usage else None

    # 6. 机器校验
    parsed = validate_product(
        parsed,
        tile_manifest=parsed.tile_manifest,
        image_coverage=parsed.image_coverage,
    )

    return parsed, result


def _apply_html_structured(parsed: ParsedProduct, html: dict) -> ParsedProduct:
    """conflict-aware HTML 确定性字段后注入。

    原则：
    1. 所有从 JSON-LD 提取的确定性字段 → 保存到 parsed.html_evidence
    2. 模型输出 vs HTML 输出 → 逐项比较；一致则静默采用，冲突则记录 conflict
    3. HTML 覆盖仅对 **结构化确定性** 字段（price_krw, 已验证的 shown_variants）
    4. selection_rule / random_attribute / package_contents → **不**从 HTML 推断（需理解文本）
    5. ProductGroup 多成员版本但 variants 价格不一致 → 标记 needs_review=True
    6. 单一 Product（JSON-LD 没有 hasVariant）→ **严禁**模型幻觉成员名单覆盖 shown_variants

    冲突不静默消解：保存双方值 + 来源 + resolution。
    """
    parsed.html_evidence = html
    parsed.html_source = html.get("source")
    parsed.html_collected_at = html.get("collected_at")

    html_type = html.get("type")  # "Product" / "ProductGroup" / None
    model_name = parsed.name
    model_price = parsed.price_krw
    model_variants = parsed.shown_variants  # 模型幻觉的成员名单

    # --- price_krw ---
    html_price = html.get("price_krw")
    if html_price is not None:
        html_price = int(html_price) if isinstance(html_price, (int, float)) else _to_int_or_none(str(html_price))

        # 价格冲突？
        if model_price is not None and html_price != model_price:
            # 双方都有值但不一样 → 记录 conflict
            parsed.conflicts.append({
                "field": "price_krw",
                "model_value": model_price,
                "html_value": html_price,
                "resolution": "html_wins",
                "reason": "structured_jsonld_offers_price_more_reliable",
            })
            parsed.price_krw = html_price  # HTML 是结构化价格，更可靠
            parsed.needs_review = True
        elif model_price is None and html_price is not None:
            # 模型没提取到价格 → HTML 直接填（这是最常见的"冲突"场景：null vs value）
            parsed.price_krw = html_price
            parsed.html_price_verified = True
        elif model_price == html_price:
            parsed.html_price_verified = True

        # ProductGroup 多价不一致 → 标记需要审核
        if html_type == "ProductGroup" and not html.get("price_consistent", True):
            parsed.conflicts.append({
                "field": "price_krw",
                "model_value": model_price,
                "html_value": html_price,
                "resolution": "needs_manual_review",
                "reason": "product_group_has_mixed_prices_per_variant",
                "variant_prices": html.get("variant_prices", []),
            })
            parsed.needs_review = True

    # --- shown_variants ---
    member_short = html.get("member_names_short") or []
    if html_type == "ProductGroup" and len(member_short) >= 2:
        # ProductGroup hasVariant 列了明确的成员 → 这是确定性信息
        html_variants = " / ".join(member_short)
        parsed.html_variants_source = "hasVariant"

        if model_variants is not None and model_variants != html_variants:
            # 模型输出了 something else → conflict，但 HTML 是权威枚举
            parsed.conflicts.append({
                "field": "shown_variants",
                "model_value": model_variants,
                "html_value": html_variants,
                "resolution": "html_wins",
                "reason": "jsonld_productgroup_hasvariant_is_authoritative",
            })
            parsed.shown_variants = html_variants
            parsed.needs_review = True
        else:
            parsed.shown_variants = html_variants

    elif html_type == "Product" and len(member_short) == 0:
        # 单一 Product → JSON-LD 没有 hasVariant 枚举
        # 注意：**不等于** 商品没有版本——可能是 SM Town 这类电商的 JSON-LD 结构简化，
        # 也可能模型真的从图片里识别到了款式（TIN CASE 就有 6 designs）。
        # 保守策略：保留模型输出，标记待人工审核，不武断判定幻觉。
        if model_variants is not None:
            # 模型给了 shown_variants，但 HTML hasVariant 为空 → 存疑
            parsed.conflicts.append({
                "field": "shown_variants",
                "model_value": model_variants,
                "html_value": "(single Product, no hasVariant enum)",
                "resolution": "pending_human_review",
                "reason": "html_jsonld_product_has_no_variant_enum_model_may_be_hallucinating_or_may_have_extracted_from_images",
                "note": "保留模型输出作为候选，需人工对比图片+官方文本确认",
            })
            # **保留** model_variants 作为候选，不静默清除
            # 不覆盖 parsed.shown_variants = model_variants（已经被模型设置了）
            parsed.needs_review = True
        # 模型输出 null → 保持 null（没有冲突）

    # --- name ---
    html_name = html.get("name_clean")
    if html_name and model_name and html_name != model_name:
        # 模型通常提取产品简称（"PHOTO SET"），HTML 是全名
        # 不冲突，两个都算"对"——模型提取的是用户理解层面的产品名
        # 只有模型输出明显的占位或幻觉才替换
        if model_name.upper() in ("", "UNKNOWN", "NULL", "NONE", "PRODUCT"):
            parsed.name = html_name
        # 否则保留模型输出（它更可能提取到产品简称）

    # --- business_type_suggestion（从 HTML 类型推断，辅助下游理解）---
    if html_type == "ProductGroup":
        parsed.business_type_suggestion = "member_variant"
    elif html_type == "Product":
        full_name = (html.get("name_clean") or parsed.name or "").upper()
        if "RANDOM" in full_name:
            parsed.business_type_suggestion = "random"
        else:
            parsed.business_type_suggestion = "single"

    # --- 统一 needs_review 覆盖（5 种场景）---
    parsed = _finalize_needs_review(parsed, html)

    return parsed


def _finalize_needs_review(parsed: ParsedProduct, html: dict) -> ParsedProduct:
    """在 _apply_html_structured 结束后统一检查 5 种需要审核的场景。

    原则：
    - 任何一种触发 → needs_review=True
    - 不自动填充 selection_rule（null 可能是正确结果）
    - 标记待审 ≠ 阻止下游，只要求下游使用前人工看一眼
    """
    triggers: list[str] = []

    # (1) 已有 conflict 条目 → needs_review 已经被置 True，这里只是记录
    if parsed.conflicts:
        triggers.append("has_conflicts")

    # (2) 随机属性 vs 选择规则矛盾
    # 例如：business_type=random（随机商品）但 selection_rule 说"可以指定" → 矛盾
    btype = parsed.business_type_suggestion or ""
    rule = parsed.selection_rule or ""
    rule_lower = rule.lower()
    if "random" in btype.lower():
        # 随机商品不应该有确定的指定规则
        if any(k in rule_lower for k in ["choose specific", "select specific", "指定", "指定购买", "指定款式", "choose member"]):
            triggers.append(f"random_product_has_specific_selection_rule_contradiction")
            parsed.conflicts.append({
                "field": "selection_rule",
                "model_value": rule,
                "html_value": f"(business_type={btype}, expected: random_no_specify)",
                "resolution": "pending_human_review",
                "reason": "random_product_should_not_have_specific_selection_rule",
            })

    # (3) 商品版本缺少足够证据
    # 单一 Product 类型但模型给了成员枚举 → 保留候选但标记待审（前面已经处理过）
    # ProductGroup hasVariant 枚举存在但模型没识别 → 也标记
    html_type = html.get("type")
    has_member_enum = len(html.get("member_names_short") or []) >= 2
    if html_type == "ProductGroup" and has_member_enum:
        # HTML 有成员枚举，模型 shown_variants 应该匹配
        if parsed.shown_variants is None:
            triggers.append("productgroup_has_members_but_model_failed_to_extract")
            parsed.conflicts.append({
                "field": "shown_variants",
                "model_value": None,
                "html_value": f"hasVariant {len(html.get('member_names_short'))} members",
                "resolution": "html_wins",
                "reason": "productgroup_hasvariant_missing_from_model_output",
            })
            parsed.shown_variants = " / ".join(html.get("member_names_short", []))
    if html_type == "Product" and len(html.get("member_names_short") or []) == 0:
        if parsed.shown_variants is not None:
            # 已经在上面冲突处理里记录了，这里加 triggers
            if any(c.get("field") == "shown_variants" for c in parsed.conflicts):
                triggers.append("product_single_but_model_reports_variants_no_html_evidence")

    # (4) 多价 ProductGroup
    if html_type == "ProductGroup" and not html.get("price_consistent", True):
        triggers.append("productgroup_has_mixed_prices")

    # (5) 无法确认是否允许指定款式购买
    # 有成员枚举 ≠ 可以指定购买（结算页才知道）
    # selection_rule 是 null 或者没说能不能指定 → 需要审核
    if parsed.shown_variants and len(parsed.shown_variants.split(" / ")) >= 2:
        if parsed.selection_rule is None:
            triggers.append("has_variants_but_selection_rule_missing")
        else:
            rule_text = parsed.selection_rule.lower()
            # 不明确说"可以指定"也不明确说"随机" → 模糊，需要审核
            explicitly_says_specify = any(k in rule_text for k in ["可指定", "可以指定", "choose", "select", "指定"])
            explicitly_says_random = any(k in rule_text for k in ["随机", "random"])
            if not explicitly_says_specify and not explicitly_says_random:
                triggers.append("selection_rule_ambiguous_need_checkout_confirmation")

    if triggers:
        parsed.needs_review = True
        # 把 triggers 加进 image_warnings（不是最干净的位置，但方便 debug）
        parsed.image_warnings.append(f"needs_review_triggers: {triggers}")

    return parsed


def _to_int_or_none(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, str):
        s = v.replace(",", "").replace("원", "").replace("KRW", "").strip()
        try:
            return int(s)
        except ValueError:
            return None
    return None


def _looks_like_auth_or_quota(err: str) -> bool:
    low = (err or "").lower()
    return any(k in low for k in [
        "http_401", "http_403", "unauthorized", "invalid api key",
        "quota", "insufficient", "payment", "billing", "credits",
    ])


# ---------------------------------------------------------------------------
# 诊断辅助
# ---------------------------------------------------------------------------

def probe_cloud_model_list() -> tuple[bool, str]:
    """列出账号可用的 cloud vision 模型，用于快速确认账号状态。"""
    ok, models, err = list_cloud_models()
    if not ok:
        return False, err
    if not models:
        return True, "account accessible but no cloud models listed"
    lines = []
    for m in models:
        name = m.get("name") or m.get("model") or "?"
        # 粗略判断 vision：看 tag 或大小/描述
        tag = (m.get("tags") or []) if isinstance(m.get("tags"), list) else []
        full_tag = " ".join(tag)
        vision = "vision" in full_tag.lower() or "vision" in name.lower()
        lines.append(f"  - {name}" + ("  [VISION]" if vision else ""))
    return True, f"found {len(models)} cloud models:\n" + "\n".join(lines)
