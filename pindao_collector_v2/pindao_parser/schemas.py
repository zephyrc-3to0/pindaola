"""阶段 2 解析契约（Pydantic v2）。

每个 AI 提取字段统一为 ParseField，保留 value/source/evidence/confidence/verificationStatus。
未知字段 value 为 null；模型自报 confidence 不代表真实准确率，不能直接作为免审核依据。
"""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

# ---------------------------------------------------------------------------
# 状态枚举
# ---------------------------------------------------------------------------
VerificationStatus = Literal["pending_review", "confirmed", "conflict"]
ParseProductStatus = Literal[
    "not_started", "queued", "parsing", "completed", "failed", "blocked"
]
AttemptStatus = Literal["success", "failed", "blocked"]

# --- 三种互相独立的状态（不得互相冒充）---
# 1) 模型解析状态：模型是否返回了结构化内容
ModelParseStatus = Literal["parsed", "empty", "invalid", "blocked"]
# 2) 确定性校验状态（字段级）：passed / failed / not_applicable
FieldCheckStatus = Literal["passed", "failed", "not_applicable"]
#    确定性校验状态（商品级聚合）：passed / partial / failed
AggregateCheckStatus = Literal["passed", "partial", "failed"]
# 3) 人工审核状态：模型自报 confidence 或 Schema 通过都**不得**自动变为 approved
HumanReviewStatus = Literal["pending", "approved", "rejected"]

PARSE_PRODUCT_STATUSES = (
    "not_started", "queued", "parsing", "completed", "failed", "blocked",
)
ATTEMPT_STATUSES = ("success", "failed", "blocked")

# 解析字段白名单（与 prompt / 校验器 / 参考数据对齐）
# 2026-12-02 改动 2：selection_rule 移除（此类规则无法从官网可靠得出）；
# 新增 chinese_summary（中文摘要，翻译不改编）。历史草稿中的 selection_rule 忽略不报错。
PARSE_FIELDS = (
    "name",
    "price_krw",
    "package_contents",
    "shown_variants",
    "random_attribute",
    "chinese_summary",
    "material_size_spec",
    "detail_image_refs",
)


class PackageComponent(BaseModel):
    """套装组成的一项：品名 + 数量（数量无法确认时为 null）。"""
    item: str
    quantity: Optional[int] = None


class ParseField(BaseModel):
    """单个已解析字段，必须携带来源与证据；无法确认时 value 为 null。"""
    value: Optional[Any] = None
    source: Optional[str] = Field(
        None, description="来源标识：page_text / image:N / image:N,image:M")
    evidence: Optional[str] = Field(
        None, description="支持该字段的原始证据（来源中的原文片段）")
    confidence: float = Field(0.0, ge=0.0, le=1.0)
    verification_status: VerificationStatus = "pending_review"
    field_errors: list[str] = Field(default_factory=list)
    # 确定性校验状态（与人工审核分离；模型 confidence 或 Schema 通过不等于此状态）
    machine_check_status: FieldCheckStatus = "not_applicable"
    # 人工审核状态：解析阶段恒为 pending，绝不因模型自评置信度高而自动 approved
    human_review_status: HumanReviewStatus = "pending"


class ParsedProduct(BaseModel):
    """单商品解析结果（含字段级证据与校验结论）。"""
    task_id: str
    product_key: str
    official_product_id: Optional[str] = None
    # 字段级结果
    name: ParseField
    price_krw: ParseField
    package_contents: ParseField
    shown_variants: ParseField
    random_attribute: ParseField
    # 2026-12-02 改动 2：中文摘要（把韩文商品信息翻译成中文；翻译不改编）
    chinese_summary: ParseField
    material_size_spec: ParseField
    detail_image_refs: ParseField
    # 元数据
    model: str
    prompt_version: str
    input_tokens: int = 0
    output_tokens: int = 0
    cost_estimate: float = 0.0
    parsed_at: str
    raw_response_excerpt: Optional[str] = None
    validation_errors: list[str] = Field(default_factory=list)
    overall_status: ParseProductStatus
    # 三种独立状态（商品级）
    model_status: ModelParseStatus = "parsed"
    machine_check_status: AggregateCheckStatus = "passed"
    human_review_status: HumanReviewStatus = "pending"
    # 图块追溯：图块 -> 原图 ID + 裁切位置；图片覆盖率与告警
    tile_manifest: list[dict] = Field(default_factory=list)
    image_coverage: dict = Field(default_factory=dict)
    image_warnings: list[str] = Field(default_factory=list)
    # ---- 阶段 2.5：HTML 结构化证据注入字段 ----
    html_evidence: Optional[dict] = Field(
        None, description="JSON-LD 提取的完整结构化证据（Product/ProductGroup 类型、hasVariant、offers 价格等）")
    html_source: Optional[str] = Field(None, description="采集来源 URL")
    html_collected_at: Optional[str] = Field(None, description="HTML 采集 ISO 时间")
    html_price_verified: bool = Field(
        False, description="HTML 价格是否与 AI 模型输出交叉验证一致")
    html_variants_source: Optional[str] = Field(
        None, description="变体来源：hasVariant / offers / None")
    # 改动 6：商品信息文字区证据（상품정보 键值对原文，韩文）
    product_info_evidence: Optional[dict] = Field(
        None, description="采集时从详情页文字区提取的 소재/사이즈/중량/구성 键值对原文")
    conflicts: list[dict] = Field(
        default_factory=list, description="AI 输出与 HTML 结构化数据的冲突记录（双方值 + resolution）")
    needs_review: bool = Field(
        False, description="机器判定：存在冲突或证据不足，需要人工进一步审核")


class ParseSummary(BaseModel):
    """任务级解析聚合（API 用）。"""
    task_id: str
    parse_status: str
    total: int
    completed: int
    failed: int
    blocked: int
    pending: int
    parsing: int
    model: Optional[str] = None
    prompt_version: Optional[str] = None
    input_tokens: int = 0
    output_tokens: int = 0
    cost_estimate: float = 0.0
    error: Optional[str] = None
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
