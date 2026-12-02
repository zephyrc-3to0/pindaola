"""阶段 3 审核 API 的请求模型与字段白名单。"""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, field_validator

# 可审核字段（与 pindao_parser 输出字段对齐；detail_image_refs 为追溯字段不单独审核）
# 2026-12-02：selection_rule 已移除；chinese_summary 已移除（先去掉翻译）
REVIEW_FIELDS = [
    "name",
    "price_krw",
    "package_contents",
    "shown_variants",
    "random_attribute",
    "material_size_spec",
]

# 高风险字段：未经人工核实不得作为肯定购买规则发布
HIGH_RISK_FIELDS = ["price_krw", "random_attribute", "package_contents", "shown_variants"]

# 低风险字段：支持一键批量确认（名称、材质尺寸）
# 改动 2 复核：shown_variants 仍高风险（成员款式影响凑套判断），不进批量确认
LOW_RISK_FIELDS = ["name", "material_size_spec"]

# 纠错原因分类（可导出纠错数据集）
CORRECTION_CATEGORIES = [
    "name_error",
    "price_error",
    "package_error",
    "variant_error",
    "random_misjudge",
    "selection_rule_unsupported",
    "evidence_missing",
    "other",
]

FieldAction = Literal["confirm", "revise", "unverifiable"]


class CreateReviewTaskRequest(BaseModel):
    collection_task_id: str = Field(..., min_length=1)
    title: Optional[str] = None


class FieldDecision(BaseModel):
    field_name: str
    action: FieldAction
    value: Optional[Any] = None          # action=revise 时必填
    reason: Optional[str] = None         # action=revise/unverifiable 时建议填写
    category: Optional[str] = None       # 纠错分类，见 CORRECTION_CATEGORIES
    evidence_reference: Optional[str] = None

    @field_validator("field_name")
    @classmethod
    def _known_field(cls, v: str) -> str:
        if v not in REVIEW_FIELDS:
            raise ValueError(f"unknown review field: {v}")
        return v


class SaveFieldsRequest(BaseModel):
    decisions: list[FieldDecision] = Field(..., min_length=1)
    reviewer_id: Optional[str] = None


class RejectRequest(BaseModel):
    reason: str = Field(..., min_length=1)
    reviewer_id: Optional[str] = None


class ReviewerRequest(BaseModel):
    reviewer_id: Optional[str] = None
    note: Optional[str] = None
