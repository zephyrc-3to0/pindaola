"""Pydantic 类型定义。

三态分离：
- model_status:        模型层面——成功解析 / 空 / 非法 / 被阻塞
- machine_check_status: 确定性校验——字段是否符合格式、组件是否可从图中提取
- human_review_status: 人工审核——默认为 pending，人工看完才置 approved/rejected

注意：machine_check_status 通过 ≠ 人工已确认。confidence 高也不代表 human approved。
"""
from __future__ import annotations

from typing import Literal, Optional, Any
from pydantic import BaseModel, Field


ModelParseStatus = Literal["parsed", "empty", "invalid", "blocked"]
FieldCheckStatus = Literal["passed", "failed", "not_applicable"]
AggregateCheckStatus = Literal["passed", "partial", "failed"]
HumanReviewStatus = Literal["pending", "approved", "rejected"]


class ParseField(BaseModel):
    """一个待解析字段。"""
    value: Optional[Any] = None
    source: Optional[str] = None                              # 来自哪块图："图1 块2" 等
    evidence: Optional[str] = None                            # 模型提取的证据文字
    confidence: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    field_errors: list[str] = Field(default_factory=list)
    machine_check_status: FieldCheckStatus = "not_applicable" # 机器确定性校验
    human_review_status: HumanReviewStatus = "pending"         # 人工审核，初始恒 pending


class ParsedProduct(BaseModel):
    """一个商品的解析结果。"""
    # === 核心字段 ===
    product_id: Optional[int] = None
    official_product_id: Optional[int] = None
    name: Optional[str] = None
    price_krw: Optional[int] = None
    package_contents: Optional[str] = None          # "明信片8张＋折叠海报1张"
    components: Optional[list[dict]] = None         # 结构化组件列表 [{name, qty, unit?}]
    shown_variants: Optional[str] = None            # 官方展示的款式/成员枚举
    random_attribute: Optional[str] = None          # 是否随机发货（"random" / "fixed" / null）
    selection_rule: Optional[str] = None             # 是否允许指定 + 规则描述
    material_size_weight: Optional[str] = None
    business_type_suggestion: Optional[str] = None
    detail_note: Optional[str] = None

    # === 三态 ===
    model_status: ModelParseStatus = "parsed"
    machine_check_status: AggregateCheckStatus = "passed"
    human_review_status: HumanReviewStatus = "pending"

    # === 字段级三态 ===
    fields: dict[str, ParseField] = Field(default_factory=dict)

    # === 错误与追溯 ===
    validation_errors: list[str] = Field(default_factory=list)
    field_errors: list[str] = Field(default_factory=list)
    tile_manifest: list[dict] = Field(default_factory=list)
    image_coverage: dict = Field(default_factory=dict)
    image_warnings: list[str] = Field(default_factory=list)
    raw_response_ref: Optional[str] = None          # 原始响应摘要/截断

    # === HTML 结构化证据（确定性输入） ===
    html_evidence: Optional[dict] = None            # 原始 JSON-LD 提取结果（完整）
    html_source: Optional[str] = None               # 采集 URL
    html_collected_at: Optional[str] = None         # ISO 时间
    html_price_verified: bool = False               # HTML 价格是否已与 offers 交叉验证
    html_variants_source: Optional[str] = None     # "hasVariant" / "offers" / null

    # === 冲突追踪 ===
    conflicts: list[dict] = Field(default_factory=list)  # [{"field": "price_krw", "model_value": null, "html_value": 15000, "resolution": "html_wins", "reason": "structured_jsonld_more_reliable"}]
    needs_review: bool = False                      # 存在冲突或证据不足时置 True

    # === 成本 ===
    model_used: Optional[str] = None
    prompt_tokens: Optional[int] = None
    completion_tokens: Optional[int] = None
    total_tokens: Optional[int] = None
    cost_usd: Optional[float] = None
