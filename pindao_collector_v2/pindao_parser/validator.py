"""确定性校验：AI 输出后必须经过的程序校验。

规则（与需求第六节对齐）：
- JSON Schema / Pydantic 校验：顶层必须含 fields，字段在白名单内。
- 官网价格必须为合法整数或 null（数字字符串可规整，非法则置 null 并报错）。
- 商品 ID 由采集结果直接带入（不依赖模型），任务级校验不重复。
- 商品图片必须关联真实采集文件（detail_image_refs 序号对应有 sha256 的已下载图片）。
- 套装数量不得为无来源的猜测值（有 quantity 但无 evidence → 冲突）。
- 不允许把"展示六位成员"解释为"可指定六位成员购买"。
- 不允许把"六款随机"解释为"购买六份保证集齐"。

校验失败不丢弃结果：字段标记 verification_status + field_errors，交人工审核。
仅当输出根本不是合法 JSON 或顶层结构缺失时，才由 parser 抛 InvalidModelOutput。
"""
from __future__ import annotations

import json
import re
from typing import Any, Optional

from .model_client import ImageInput
from .schemas import (
    PARSE_FIELDS,
    PackageComponent,
    ParseField,
    ParsedProduct,
)

_CONFIDENCE_CONFIRMED = 0.8
_CONFIDENCE_PENDING = 0.5

_SELECT_CLAIM_WORDS = ("可指定", "可选", "可选择", "指定成员", "任选")
_COMPLETE_SET_CLAIM_WORDS = ("保证集齐", "必出", "买齐", "集齐保证", "确保集齐")


def _clamp_confidence(c: Any) -> float:
    try:
        f = float(c)
    except (TypeError, ValueError):
        return 0.0
    return max(0.0, min(1.0, f))


def _field_from(raw: Any) -> ParseField:
    """把模型输出的字段规整为 ParseField（容忍缺失键与非对象输入）。

    改动 6 修复：模型常直接输出字符串/列表（如 shown_variants="A / B / C"），
    不再一律报「field is not an object」，而是把非对象输入包为 value + 低置信度。
    """
    if isinstance(raw, dict):
        return ParseField(
            value=raw.get("value"),
            source=raw.get("source"),
            evidence=raw.get("evidence"),
            confidence=_clamp_confidence(raw.get("confidence")),
            verification_status="pending_review",
            field_errors=[],
        )
    # 非对象输入：字符串/列表作为 value（模型常直接输出裸值）
    if isinstance(raw, (str, list)):
        if isinstance(raw, list) and not all(isinstance(x, (str, int, float)) for x in raw):
            return ParseField(value=None, source=None, evidence=None,
                              confidence=0.0, verification_status="pending_review",
                              field_errors=["field value list contains non-scalar items"])
        return ParseField(
            value=raw if raw else None,
            source="model_bare_value",
            evidence="model returned a bare value (auto-wrapped)",
            confidence=0.3,
            verification_status="pending_review",
            field_errors=[],
        )
    return ParseField(value=None, source=None, evidence=None,
                      confidence=0.0, verification_status="pending_review",
                      field_errors=[f"field is not an object ({type(raw).__name__})"])


def _refs_field(raw: Any, prepared_images: list[ImageInput]) -> tuple[ParseField, Optional[str]]:
    """规整 detail_image_refs（追溯字段）。

    模型经常直接输出裸数组（如 [1,2]）而不是 {"value": [...]} 对象。
    这里兼容三种可安全归一化的输入；缺失或类型不可用时，若采集清单存在
    真实图块，则确定性地恢复为已送入模型的图块序号，并返回恢复说明。
    返回 (字段, 恢复说明)；恢复说明非空表示值来自采集清单而非模型声明。
    """
    if isinstance(raw, list):
        return ParseField(
            value=raw, source="model_output_list",
            evidence="model returned a bare index array (auto-wrapped)",
            confidence=0.0, verification_status="pending_review"), None
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError):
            parsed = None
        if isinstance(parsed, list):
            return ParseField(
                value=parsed, source="model_output_json_string",
                evidence="model returned a JSON string array (auto-wrapped)",
                confidence=0.0, verification_status="pending_review"), None
    if isinstance(raw, dict):
        # 契约内的对象结构：保持原样；value 为 null 不算类型错误
        return _field_from(raw), None

    # 缺失或类型不可用：可由采集清单确定性恢复
    if prepared_images:
        indices = sorted({img.index for img in prepared_images})
        sources = sorted({img.source_image_index for img in prepared_images
                          if img.source_image_index})
        return ParseField(
            value=indices, source="collection_manifest",
            evidence=(f"derived from collection manifest: tiles={indices}"
                      + (f", source_images={sources}" if sources else "")),
            confidence=1.0, verification_status="pending_review",
        ), (f"detail_image_refs unavailable from model ({type(raw).__name__}); "
            f"recovered from collection manifest tiles={indices}")

    return _field_from(raw), None


def _has_evidence(f: ParseField) -> bool:
    return bool(f.evidence and str(f.evidence).strip())


def _coerce_price(value: Any) -> tuple[Optional[int], Optional[str]]:
    """规整价格为整数或 null；返回 (value, error)。"""
    if value is None:
        return None, None
    if isinstance(value, bool):
        return None, "price must be integer or null"
    if isinstance(value, int):
        return (value, None) if value >= 0 else (None, "price must be >= 0")
    if isinstance(value, float):
        if value.is_integer() and value >= 0:
            return int(value), None
        return None, "price must be integer or null"
    if isinstance(value, str):
        cleaned = re.sub(r"[,\s원₩$]", "", value.strip())
        if cleaned == "":
            return None, None
        if re.fullmatch(r"-?\d+", cleaned):
            n = int(cleaned)
            return (n, None) if n >= 0 else (None, "price must be >= 0")
        if re.fullmatch(r"-?\d+\.\d+", cleaned):
            f = float(cleaned)
            if f.is_integer() and f >= 0:
                return int(f), None
        return None, "price is not a valid integer"
    return None, "price must be integer or null"


def _coerce_package_contents(value: Any) -> tuple[Optional[list], Optional[str]]:
    if value is None:
        return None, None
    if not isinstance(value, list):
        return None, "package_contents must be a list or null"
    out: list[dict] = []
    errors: list[str] = []
    for i, comp in enumerate(value):
        if not isinstance(comp, dict) or "item" not in comp:
            errors.append(f"component[{i}] missing item")
            continue
        item = comp.get("item")
        if not isinstance(item, str) or not item.strip():
            errors.append(f"component[{i}] item must be non-empty string")
            continue
        qty = comp.get("quantity")
        qty_val: Optional[int] = None
        if qty is not None:
            if isinstance(qty, bool):
                errors.append(f"component[{i}] quantity must be integer or null")
            elif isinstance(qty, int) and qty > 0:
                qty_val = qty
            elif isinstance(qty, str) and re.fullmatch(r"\d+", qty.strip()):
                qty_val = int(qty.strip())
            else:
                errors.append(f"component[{i}] quantity must be positive integer or null")
        out.append({"item": item.strip(), "quantity": qty_val})
    return out, ("; ".join(errors) if errors else None)


def _coerce_image_refs(value: Any, valid_indices: set[int]) -> tuple[Optional[list], list[str]]:
    errors: list[str] = []
    if value is None:
        return None, errors
    if not isinstance(value, list):
        return None, ["detail_image_refs must be a list or null"]
    out: list[int] = []
    for v in value:
        try:
            idx = int(v)
        except (TypeError, ValueError):
            errors.append(f"invalid image ref {v!r}")
            continue
        if idx not in valid_indices:
            errors.append(f"image ref {idx} does not match a real collected image")
            continue
        out.append(idx)
    return out, errors


def _set_status(f: ParseField, confirmed_ok: bool) -> None:
    """根据 evidence/confidence 与类型错误，设置确定性校验状态与兼容的 verification_status。

    注意：这里只反映**机器可判定的**结论，绝不设置 human_review_status（保持 pending）。
    """
    if f.field_errors:
        f.verification_status = "conflict"
        f.machine_check_status = "failed"
        return
    if f.value is None:
        f.verification_status = "pending_review"
        f.machine_check_status = "not_applicable"
        return
    if not _has_evidence(f):
        f.verification_status = "conflict"
        f.machine_check_status = "failed"
        f.field_errors.append("value has no supporting evidence")
        return
    # 通过确定性校验；置信度只影响展示用的 verification_status，不代表人工确认
    f.machine_check_status = "passed"
    if f.confidence >= _CONFIDENCE_CONFIRMED and confirmed_ok:
        f.verification_status = "confirmed"
    else:
        f.verification_status = "pending_review"


def validate_product(
    model_output: Any,
    product,  # DiscoveredProduct（或同构 dict）
    prepared_images: list[ImageInput],
    *,
    task_id: str,
    model_name: str,
    prompt_version: str,
    input_tokens: int = 0,
    output_tokens: int = 0,
    cost_estimate: float = 0.0,
    raw_excerpt: Optional[str] = None,
    warnings: Optional[list[str]] = None,
    tile_manifest: Optional[list[dict]] = None,
    image_coverage: Optional[dict] = None,
) -> ParsedProduct:
    validation_errors: list[str] = list(warnings or [])

    # 顶层结构校验
    if not isinstance(model_output, dict):
        raise ValueError("model output is not a JSON object")
    fields_raw = model_output.get("fields")
    if not isinstance(fields_raw, dict):
        raise ValueError("model output missing top-level 'fields' object")

    # 有效图片序号（模型视角 1..N）→ 对应已下载真实图片
    prepared_indices = {img.index for img in prepared_images}
    downloaded_count = len(prepared_images)

    # 规整各字段
    raw_fields: dict[str, ParseField] = {}
    for key in PARSE_FIELDS:
        if key == "detail_image_refs":
            continue  # 追溯字段单独处理，允许模型直接输出裸数组
        raw_fields[key] = _field_from(fields_raw.get(key))
    ref_recovery_note: Optional[str] = None
    raw_fields["detail_image_refs"], ref_recovery_note = _refs_field(
        fields_raw.get("detail_image_refs"), prepared_images)

    # 未知字段：记录但不采用（避免模型自创字段污染）
    unknown = [k for k in fields_raw if k not in PARSE_FIELDS]
    if unknown:
        validation_errors.append(f"unknown fields ignored: {unknown}")

    # --- price_krw ---
    f = raw_fields["price_krw"]
    pv, perr = _coerce_price(f.value)
    f.value = pv
    if perr:
        f.field_errors.append(perr)
    _set_status(f, confirmed_ok=True)

    # --- package_contents ---
    f = raw_fields["package_contents"]
    cv, cerr = _coerce_package_contents(f.value)
    f.value = cv
    if cerr:
        f.field_errors.append(cerr)
    # 套装数量无来源猜测：任一组件 quantity 非空但字段无 evidence → 冲突
    if cv and not _has_evidence(f):
        qty_items = [c["item"] for c in cv if c.get("quantity") is not None]
        if qty_items:
            f.field_errors.append(
                f"quantity given for {qty_items} but no evidence source")
    _set_status(f, confirmed_ok=True)

    # --- detail_image_refs ---
    f = raw_fields["detail_image_refs"]
    iv, ierrs = _coerce_image_refs(f.value, prepared_indices)
    f.value = iv
    for e in ierrs:
        f.field_errors.append(e)
    if downloaded_count == 0 and (f.value is None):
        f.field_errors.append("no detail images were available to parse")
    _set_status(f, confirmed_ok=True)

    image_warnings: list[str] = list(warnings or [])
    if ref_recovery_note and not f.field_errors:
        # 恢复成功：仅作可追溯提示，不计为校验错误
        image_warnings.append(ref_recovery_note)

    # --- shown_variants / random_attribute 反猜测（改动 2：selection_rule 已移除）---
    shown = raw_fields["shown_variants"]
    rand = raw_fields["random_attribute"]
    _set_status(shown, confirmed_ok=True)

    # selection_rule 反猜测规则已随字段移除（2026-12-02）。
    # 不允许把"六款随机"解释为"购买保证集齐"
    rand_text = str(rand.value or "")
    if any(w in rand_text for w in _COMPLETE_SET_CLAIM_WORDS):
        rand.field_errors.append(
            "random_attribute must not imply guaranteed complete set")
    _set_status(rand, confirmed_ok=True)

    # --- name / material_size_spec ---
    _set_status(raw_fields["name"], confirmed_ok=True)
    _set_status(raw_fields["material_size_spec"], confirmed_ok=True)

    # 汇总字段错误
    field_err_summary: list[str] = []
    for key in PARSE_FIELDS:
        ff = raw_fields[key]
        for e in ff.field_errors:
            field_err_summary.append(f"{key}: {e}")
    validation_errors.extend(field_err_summary)

    def _g(key: str):
        if isinstance(product, dict):
            return product.get(key)
        return getattr(product, key, None)

    # official_product_id 由采集结果确定性带入（不依赖模型）
    product_key = _g("product_key")
    official_product_id = _g("official_product_id")

    overall = "completed"
    # 若全部字段均无值且无 evidence → 视为解析失败（模型没输出任何有效内容）
    all_null = all(raw_fields[k].value is None for k in PARSE_FIELDS)
    if all_null and downloaded_count == 0:
        overall = "failed"
        validation_errors.append("no images and no extracted fields")

    # --- 三种独立状态 ---
    # 模型解析状态：是否提取到任何结构化内容
    model_status = "parsed" if not all_null else "empty"
    # 确定性校验状态（商品级聚合）
    # M1.1 修复 B：detail_image_refs 虽不在 PARSE_FIELDS，但其契约失败
    # （引用不存在的图片）也必须纳入 machine_failed，不得被放行
    machine_failed = any(raw_fields[k].machine_check_status == "failed"
                         for k in PARSE_FIELDS)
    if raw_fields["detail_image_refs"].machine_check_status == "failed":
        machine_failed = True
    machine_passed_any = any(raw_fields[k].machine_check_status == "passed"
                             for k in PARSE_FIELDS)
    any_value = any(raw_fields[k].value is not None for k in PARSE_FIELDS)
    if machine_failed:
        machine_check_status = "failed"
    elif machine_passed_any and all(
            raw_fields[k].machine_check_status == "passed"
            for k in PARSE_FIELDS if raw_fields[k].value is not None):
        machine_check_status = "passed"
    else:
        machine_check_status = "partial"
    # 图片覆盖率不完整 → 结果可能缺失规格，显式升级为待人工复核，绝不静默
    if image_coverage and not image_coverage.get("complete", True):
        validation_errors.append(
            "image coverage incomplete: some tiles/regions were not sent to the model; "
            "human review required")

    return ParsedProduct(
        task_id=task_id,
        product_key=product_key,
        official_product_id=official_product_id,
        name=raw_fields["name"],
        price_krw=raw_fields["price_krw"],
        package_contents=raw_fields["package_contents"],
        shown_variants=raw_fields["shown_variants"],
        random_attribute=raw_fields["random_attribute"],
        material_size_spec=raw_fields["material_size_spec"],
        detail_image_refs=raw_fields["detail_image_refs"],
        model=model_name,
        prompt_version=prompt_version,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cost_estimate=cost_estimate,
        parsed_at=_now_iso(),
        raw_response_excerpt=raw_excerpt,
        validation_errors=validation_errors,
        overall_status=overall,
        model_status=model_status,
        machine_check_status=machine_check_status,
        human_review_status="pending",  # 人工审核恒从 pending 开始
        tile_manifest=tile_manifest or [],
        image_coverage=image_coverage or {},
        image_warnings=image_warnings,
    )


def _now_iso() -> str:
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat()


def validate_task_products(parsed: list[ParsedProduct]) -> list[str]:
    """任务级校验：商品 ID 不得重复。返回错误描述列表。"""
    errors: list[str] = []
    seen: dict[str, str] = {}
    for p in parsed:
        oid = p.official_product_id
        if not oid:
            continue
        if oid in seen:
            errors.append(
                f"duplicate official_product_id {oid} in {seen[oid]} and {p.product_key}")
        else:
            seen[oid] = p.product_key
    return errors
