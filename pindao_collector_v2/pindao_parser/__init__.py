"""pindao_parser: AI 商品信息结构化解析（阶段 2）。

职责：
- 从阶段 1A/1B 已采集的商品结果（标题 + 详情长图）中，调用可配置的多模态模型，
  提取结构化字段，并为每个字段保留 value/source/evidence/confidence/verificationStatus。
- 模型输出后执行确定性校验（Pydantic、价格数值、图片关联、反猜测规则），
  校验失败的字段记录错误并标记为待人工审核，绝不伪造成功。
- 模型未配置时抛 ModelNotConfigured，由 worker 标记 blocked，不假装已解析。

本包不做：React 页面生成、代购报价/限购/赠品/车主售价/车主位置等业务规则推断。
"""
from .schemas import (
    AttemptStatus,
    PackageComponent,
    ParseField,
    ParseProductStatus,
    ParseSummary,
    ParsedProduct,
    VerificationStatus,
)
from .model_client import (
    ImageInput,
    ModelCallError,
    ModelClient,
    ModelNotConfigured,
    ModelResponse,
    OpenAIClient,
    StubClient,
    get_model_client,
)
from .prompt import PROMPT_VERSION, build_system_prompt, build_user_prompt
from .image_prep import prepare_tiles
from .parser import InvalidModelOutput, prepare_images, parse_product
from .validator import validate_product, validate_task_products

__all__ = [
    "PROMPT_VERSION",
    "AttemptStatus",
    "ImageInput",
    "InvalidModelOutput",
    "ModelCallError",
    "ModelClient",
    "ModelNotConfigured",
    "ModelResponse",
    "OpenAIClient",
    "PackageComponent",
    "ParseField",
    "ParseProductStatus",
    "ParseSummary",
    "ParsedProduct",
    "StubClient",
    "VerificationStatus",
    "build_system_prompt",
    "build_user_prompt",
    "get_model_client",
    "parse_product",
    "prepare_images",
    "prepare_tiles",
    "validate_product",
    "validate_task_products",
]
__version__ = "0.2.0"
