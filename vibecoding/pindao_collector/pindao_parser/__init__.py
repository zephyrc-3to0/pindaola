"""pindao_parser — 品道商品详情图多模态解析。"""
from .schemas import ParsedProduct, ParseField
from .image_prep import prepare_tiles, Tile, Coverage, tile_manifest, coverage_dict
from .prompt import SYSTEM_PROMPT, build_user_prompt
from .model_client import call_vision_parse, ModelCallResult, get_config, list_cloud_models
from .validator import validate_product
from .parser import parse_product, probe_cloud_model_list
from .accuracy import (
    parse_ref_components,
    evaluate,
    judge_product,
    ProductJudgment,
    FieldJudgment,
    Evaluation,
)

__all__ = [
    "ParsedProduct", "ParseField",
    "prepare_tiles", "Tile", "Coverage", "tile_manifest", "coverage_dict",
    "SYSTEM_PROMPT", "build_user_prompt",
    "call_vision_parse", "ModelCallResult", "get_config", "list_cloud_models",
    "validate_product",
    "parse_product", "probe_cloud_model_list",
    "parse_ref_components", "evaluate", "judge_product",
    "ProductJudgment", "FieldJudgment", "Evaluation",
]
