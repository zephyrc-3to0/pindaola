"""AI 解析边界（阶段 1A：仅接口与 Schema，不接入真实模型）。

采集（collect）与解析（parse）是两个独立步骤：
  - collect: 产出商品链接 + 原始详情图 + 页面快照（image_collector / discover）
  - parse:   消费上述产物，产出结构化字段（名称/韩元价/规格/展示版本等），带证据与置信度

本阶段 parse_product 为显式 stub：不调用任何付费模型 API，不读取既有人工整理的
`pindao_nct_dream_28_product_rules_draft.json`，所有字段标记 unable_to_confirm，
parse_status = "parse_not_run"。后续接入模型时只需替换 _parse_impl，不改契约。
"""
from __future__ import annotations

from typing import TYPE_CHECKING, Optional

from .contract import DiscoveredProduct, FieldValue, ProductImage

if TYPE_CHECKING:
    from playwright.sync_api import Page

# 解析阶段应输出的字段清单（Schema）。真实模型需逐字段给出 value/evidence/confidence。
PARSE_FIELDS: tuple[str, ...] = (
    "name",
    "price_krw",
    "package_contents",
    "shown_variants",
    "selection_rule",
    "material_size_weight",
    "business_type",
)


def _stub_fields() -> dict[str, FieldValue]:
    return {name: FieldValue(value=None, evidence=None, confidence=0.0, unable_to_confirm=True)
            for name in PARSE_FIELDS}


def parse_product(
    product: DiscoveredProduct,
    images: Optional[list[ProductImage]] = None,
    page_snapshot: Optional[str] = None,
) -> tuple[dict[str, FieldValue], list[str], str]:
    """解析单个商品。

    返回 (fields, fields_unable_to_confirm, parse_status)。
    阶段 1A 为 stub：所有字段 unable_to_confirm，状态 parse_not_run。
    """
    # 阶段 1A 严禁加载外部人工 JSON 或调用模型。显式留空以区分「未解析」与「解析为空」。
    fields = _stub_fields()
    unable = list(PARSE_FIELDS)
    return fields, unable, "parse_not_run"


__all__ = ["parse_product", "PARSE_FIELDS"]
