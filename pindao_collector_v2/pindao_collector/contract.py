"""输入输出契约（Pydantic v2）。

这些模型是 FastAPI 服务层可直接消费的类型；同时用于生成 JSON Schema。
阶段 1A 不接入数据库，任务状态以本地 JSON manifest 持久化（见 task_store.py）。
"""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

# ---------------------------------------------------------------------------
# 状态枚举（字符串字面量，便于 JSON 序列化与前端对齐）
# ---------------------------------------------------------------------------
SourceType = Literal[
    "official_post",           # 官方活动贴文（X / 公告等）
    "official_store_category", # 官方商城分类页
    "official_product",        # 单个官方商品详情页
    "official_notice",         # 官方公告页（Weverse 等）
]

TaskStatus = Literal["collecting", "completed", "partial", "failed"]
ProductStatus = Literal[
    "discovered",       # 已发现商品链接，尚未采集图片
    "images_ok",        # 图片采集成功（至少 1 张）
    "images_missing",   # 页面可达但无合格图片
    "images_failed",    # 页面访问或下载失败
    "parse_not_run",    # 解析步骤未执行（阶段 1A 默认）
    "failed",           # 致命失败
]
ImageStatus = Literal["downloaded", "error", "skipped"]

TASK_STATUSES = ("collecting", "completed", "partial", "failed")
PRODUCT_STATUSES = (
    "discovered", "images_ok", "images_missing", "images_failed",
    "parse_not_run", "failed",
)
IMAGE_STATUSES = ("downloaded", "error", "skipped")


# ---------------------------------------------------------------------------
# 输入
# ---------------------------------------------------------------------------
class CollectionOptions(BaseModel):
    """采集限制。所有字段均有默认值，调用方可覆盖。"""
    max_products: int = Field(200, ge=1, le=2000)
    max_image_bytes: int = Field(10 * 1024 * 1024, ge=1024)        # 单图体积上限
    min_image_bytes: int = Field(30_000, ge=0)                       # 单图体积下限（过滤小图/图标）
    min_image_width: int = Field(500, ge=0)
    min_image_height: int = Field(900, ge=0)
    min_aspect_ratio: float = Field(1.25, ge=0.0)                    # 高/宽，过滤横版 banner
    page_timeout_ms: int = Field(45_000, ge=1000)
    image_timeout_ms: int = Field(25_000, ge=1000)
    request_interval_ms: int = Field(600, ge=0)                      # 请求间限速
    max_redirects: int = Field(5, ge=0, le=20)
    max_depth: int = Field(3, ge=0, le=6)                            # 中间跳转最大深度
    max_retries: int = Field(2, ge=0, le=5)                          # 单商品/单图失败重试
    concurrency: int = Field(1, ge=1, le=4)                          # 阶段 1A 默认串行
    headless: bool = True


class Hints(BaseModel):
    """人工补充线索。全部可选；不得被当作自动发现结果。"""
    event_name: Optional[str] = None
    # 改动 5：活动范围过滤关键词。默认取 event_name；管理员可在受理页调整后重跑发现。
    # 为空时不过滤（全收，但受理页会提示总件数）。
    discovery_keyword: Optional[str] = None
    expected_product_names: Optional[list[str]] = Field(
        None, description="可选：仅用于辅助匹配，不作为强制清单或发现结果"
    )
    known_detail_urls: Optional[dict[str, str]] = Field(
        None, description="可选：人工确认的商品详情页 URL，name -> url"
    )
    locale: Optional[str] = None


class CollectionRequest(BaseModel):
    """统一任务入口。"""
    task_id: str = Field(..., min_length=1)
    source_url: str = Field(..., min_length=1)
    source_type: SourceType
    submitted_by: str = Field(..., min_length=1)
    confirmed_category_url: Optional[str] = Field(
        None, description="可选：已确认的官方商城分类页 URL（贴文无法访问时的回退）"
    )
    hints: Optional[Hints] = None
    options: Optional[CollectionOptions] = None


# ---------------------------------------------------------------------------
# 输出
# ---------------------------------------------------------------------------
class FieldValue(BaseModel):
    """单个已解析字段，必须携带证据与置信度；无法确认时显式标记。"""
    value: Optional[str] = None
    evidence: Optional[str] = None
    confidence: float = Field(0.0, ge=0.0, le=1.0)
    unable_to_confirm: bool = True


class ProductImage(BaseModel):
    index: int
    local_path: Optional[str] = None
    public_url: Optional[str] = None
    source_url: str
    sha256: str
    width: int = 0
    height: int = 0
    bytes: int = 0
    format: Optional[str] = None
    status: ImageStatus = "downloaded"
    suspected_shared: bool = False
    error: Optional[str] = None


class DiscoveredProduct(BaseModel):
    product_key: str = Field(..., description="稳定键：source_domain|official_product_id")
    source_domain: str
    official_product_id: Optional[str] = None
    name: Optional[str] = None
    detail_page_url: str
    discovered_from: str
    discovery_depth: int = 0
    price_krw: Optional[int] = None
    # HTML 结构化证据（阶段 2.5 新增）：采集时保存的 JSON-LD 路径；无 JSON-LD 时为 None
    html_evidence_path: Optional[str] = None
    # 商品信息文字区证据（改动 6 新增）：상품정보 键值对（소재/사이즈/중량/구성 等）；
    # 与 jsonld 同目录按商品隔离；无文字区时为 None
    product_info_path: Optional[str] = None
    # 改动 5：发现阶段按活动关键词过滤的档位
    # kept=命中收录；pending_confirmation=疑似待确认（不丢弃，不下载图片）；filtered=明确不相关
    filter_status: Optional[str] = Field(
        None, description="kept / pending_confirmation / filtered；无关键词时为 None"
    )
    status: ProductStatus = "discovered"
    parse_status: Optional[str] = Field(None, description="解析阶段状态，如 parse_not_run / parsed / parse_failed")
    images: list[ProductImage] = Field(default_factory=list)
    parse_fields: dict[str, FieldValue] = Field(default_factory=dict)
    fields_unable_to_confirm: list[str] = Field(default_factory=list)
    errors: list[str] = Field(default_factory=list)


class CollectionResult(BaseModel):
    task_id: str
    source_url: str
    status: TaskStatus
    started_at: str
    finished_at: Optional[str] = None
    event_name: Optional[str] = None
    confirmed_category_url: Optional[str] = None
    products: list[DiscoveredProduct] = Field(default_factory=list)
    stats: dict = Field(default_factory=dict)
    errors: list[str] = Field(default_factory=list)
    discovery_notes: list[str] = Field(default_factory=list)
    output_dir: Optional[str] = None
