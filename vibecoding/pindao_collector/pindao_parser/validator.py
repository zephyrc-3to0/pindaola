"""确定性校验：对模型输出做结构化检查，设置 machine_check_status。

- 基本非空检查（name / price_krw / package_contents / components 必须至少有一）
- 组件数量必须是正整数
- price_krw 必须是整数
- 覆盖率（image_coverage.complete=False）时追加 validation_errors

不做的事：
- 不判断人工层面的"正确与否"——那是 human_review_status
- 不试图判断字段语义——只判断格式
"""
from __future__ import annotations

from typing import Any

from .schemas import ParsedProduct, ParseField, AggregateCheckStatus, FieldCheckStatus


NUMERIC_FIELDS = {"price_krw"}
STRING_FIELDS = {"name", "package_contents", "shown_variants", "selection_rule",
                 "material_size_weight", "business_type_suggestion", "detail_note"}


def _is_positive_int(val: Any) -> bool:
    if isinstance(val, bool):
        return False
    if isinstance(val, int):
        return val > 0
    if isinstance(val, float):
        return val.is_integer() and val > 0
    return False


def _is_nonempty_str(val: Any) -> bool:
    return isinstance(val, str) and val.strip() != ""


def validate_product(
    parsed: ParsedProduct,
    *,
    tile_manifest: list[dict] | None = None,
    image_coverage: dict | None = None,
) -> ParsedProduct:
    """就地修改 parsed，填充 fields{} 的 machine_check_status 和商品级状态。

    返回同一个 ParsedProduct（修改过的副本）。
    """
    fields: dict[str, ParseField] = {}
    errors: list[str] = []

    # 1. 每个字段做基本格式检查
    # 组件是特殊字段
    components_raw = None
    try:
        components_raw = parsed.components
    except Exception:
        pass

    for fname in STRING_FIELDS:
        v = getattr(parsed, fname, None)
        passed = _is_nonempty_str(v) if v is not None else True  # null 不判失败
        if v is not None and not passed:
            errors.append(f"field {fname}: expected non-empty string, got {type(v).__name__}")
        fields[fname] = ParseField(
            value=v,
            machine_check_status="passed" if passed else "failed",
        )

    for fname in NUMERIC_FIELDS:
        v = getattr(parsed, fname, None)
        passed = _is_positive_int(v) if v is not None else True
        if v is not None and not passed:
            errors.append(f"field {fname}: expected positive int, got {v!r}")
        fields[fname] = ParseField(
            value=v,
            machine_check_status="passed" if passed else "failed",
        )

    # 2. 组件
    comp_passed = True
    if components_raw is not None:
        if not isinstance(components_raw, list) or len(components_raw) == 0:
            comp_passed = False
            errors.append("components: expected non-empty list when present")
        else:
            for i, c in enumerate(components_raw):
                if not isinstance(c, dict):
                    comp_passed = False
                    errors.append(f"components[{i}]: expected dict, got {type(c).__name__}")
                    break
                if not _is_nonempty_str(c.get("name")):
                    comp_passed = False
                    errors.append(f"components[{i}].name: empty or missing")
                if not _is_positive_int(c.get("qty")):
                    comp_passed = False
                    errors.append(f"components[{i}].qty: expected positive int")
    fields["components"] = ParseField(
        value=components_raw,
        machine_check_status="passed" if comp_passed else "failed",
    )

    # 3. 聚合 machine_check_status
    failed_count = sum(1 for f in fields.values() if f.machine_check_status == "failed")
    passed_count = sum(1 for f in fields.values() if f.machine_check_status == "passed")
    if failed_count == 0 and passed_count > 0:
        agg: AggregateCheckStatus = "passed"
    elif failed_count > 0 and passed_count > 0:
        agg = "partial"
    elif failed_count > 0 and passed_count == 0:
        agg = "failed"
    else:
        agg = "failed"

    # 4. 覆盖率警告
    if image_coverage and not image_coverage.get("complete", True):
        missing = image_coverage.get("uncovered_regions", [])
        errors.append(f"image coverage incomplete: {len(missing)} uncovered regions")

    parsed.fields = fields
    parsed.validation_errors = errors
    parsed.machine_check_status = agg

    if tile_manifest is not None:
        parsed.tile_manifest = tile_manifest
    if image_coverage is not None:
        parsed.image_coverage = image_coverage

    return parsed
