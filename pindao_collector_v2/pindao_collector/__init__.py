"""pindao_collector: a reusable product detail-image collection module.

可被 FastAPI 服务层直接调用的标准 Python 函数接口：

    from pindao_collector import run_collection, CollectionRequest
    result = run_collection(CollectionRequest(...))

本包只负责「采集」与「采集结果结构化」，不负责 AI 解析的真实模型调用；
AI 解析模块位于 pindao_parser/（独立包），此处的阶段 1A stub 已废弃删除。
"""
from .contract import (
    CollectionRequest,
    CollectionResult,
    CollectionOptions,
    Hints,
    DiscoveredProduct,
    ProductImage,
    FieldValue,
    TASK_STATUSES,
    PRODUCT_STATUSES,
    IMAGE_STATUSES,
)
from .runner import run_collection

__all__ = [
    "run_collection",
    "CollectionRequest",
    "CollectionResult",
    "CollectionOptions",
    "Hints",
    "DiscoveredProduct",
    "ProductImage",
    "FieldValue",
    "TASK_STATUSES",
    "PRODUCT_STATUSES",
    "IMAGE_STATUSES",
]
__version__ = "0.1.0"
