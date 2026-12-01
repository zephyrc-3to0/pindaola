"""环境配置。所有密钥/连接串均来自环境变量，源码中不写死任何密码。

默认 DATABASE_URL 指向本机 trust 认证的 PostgreSQL（无密码，仅限 127.0.0.1）。
"""
from __future__ import annotations

import os
import socket
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT_ROOT = REPO_ROOT / "output"
# 本机开发库（trust，无密码）；真实部署用 PINDAO_DATABASE_URL 覆盖
DEFAULT_DATABASE_URL = "postgresql+psycopg://postgres@127.0.0.1:55432/pindao"


@dataclass
class Settings:
    database_url: str
    output_root: str
    worker_id: str
    poll_interval_seconds: float
    lease_seconds: int
    heartbeat_interval_seconds: float
    max_attempts: int
    max_active_tasks: int
    bind_host: str
    port: int
    # 阶段 2：AI 解析
    parse_model: str
    parse_max_images: int
    parse_image_long_side: int
    # 阶段 2 补充：分段裁切（tiling）
    parse_max_source_images: int
    parse_max_tiles: int
    parse_tile_height: int
    parse_tile_overlap: int
    parse_tile_max_width: int
    parse_tile_min_width: int
    parse_tile_max_height: int
    parse_timeout_seconds: float
    parse_min_interval_seconds: float
    parse_max_tokens: int
    parse_temperature: float
    parse_max_attempts: int
    parse_max_cost_per_task: float   # 0 = 不限制
    parse_lease_seconds: int
    parse_heartbeat_interval_seconds: float
    parse_poll_interval_seconds: float
    # 投稿防滥用：按客户端指纹的滑窗计数与最小提交间隔
    submission_rate_window_seconds: int
    submission_rate_max: int
    submission_rate_min_interval_seconds: float
    # 自动流水线：采集完成后自动入队 AI 解析（管理员仍可手动暂停/重试）
    auto_parse_enabled: bool
    auto_parse_max_products: int
    # 采集浏览器模式：本机未安装 chrome-headless-shell 时用 PINDAO_COLLECTION_HEADLESS=0
    collection_headless: bool


def get_settings() -> Settings:
    """每次调用重新读取环境变量，便于测试与多进程隔离。"""
    return Settings(
        database_url=os.environ.get("PINDAO_DATABASE_URL", DEFAULT_DATABASE_URL),
        output_root=os.environ.get("PINDAO_OUTPUT_ROOT", str(DEFAULT_OUTPUT_ROOT)),
        worker_id=os.environ.get("PINDAO_WORKER_ID")
        or f"worker-{socket.gethostname()}-{os.getpid()}",
        poll_interval_seconds=float(os.environ.get("PINDAO_POLL_INTERVAL", "2")),
        lease_seconds=int(os.environ.get("PINDAO_LEASE_SECONDS", "120")),
        heartbeat_interval_seconds=float(os.environ.get("PINDAO_HEARTBEAT_INTERVAL", "15")),
        max_attempts=int(os.environ.get("PINDAO_MAX_ATTEMPTS", "10")),
        max_active_tasks=int(os.environ.get("PINDAO_MAX_ACTIVE_TASKS", "50")),
        bind_host=os.environ.get("PINDAO_BIND_HOST", "127.0.0.1"),  # 仅本地，不开公网
        port=int(os.environ.get("PINDAO_PORT", "8000")),
        # 阶段 2：AI 解析（模型/密钥在 pindao_parser.model_client 读取环境变量）
        parse_model=os.environ.get("OPENAI_MODEL") or os.environ.get(
            "PINDAO_LLM_MODEL", "gpt-4o"),
        parse_max_images=int(os.environ.get("PINDAO_PARSE_MAX_IMAGES", "2")),
        parse_image_long_side=int(os.environ.get("PINDAO_PARSE_IMAGE_LONG_SIDE", "1024")),
        # 阶段 2 补充：分段裁切。默认每块高 1100px、重叠 120px、全局最多 10 块。
        parse_max_source_images=int(os.environ.get("PINDAO_PARSE_MAX_SOURCE_IMAGES", "4")),
        parse_max_tiles=int(os.environ.get("PINDAO_PARSE_MAX_TILES", "10")),
        parse_tile_height=int(os.environ.get("PINDAO_PARSE_TILE_HEIGHT", "1100")),
        parse_tile_overlap=int(os.environ.get("PINDAO_PARSE_TILE_OVERLAP", "120")),
        parse_tile_max_width=int(os.environ.get("PINDAO_PARSE_TILE_MAX_WIDTH", "1600")),
        parse_tile_min_width=int(os.environ.get("PINDAO_PARSE_TILE_MIN_WIDTH", "720")),
        parse_tile_max_height=int(os.environ.get("PINDAO_PARSE_TILE_MAX_HEIGHT", "1800")),
        parse_timeout_seconds=float(os.environ.get("PINDAO_PARSE_TIMEOUT", "60")),
        parse_min_interval_seconds=float(os.environ.get("PINDAO_PARSE_MIN_INTERVAL", "1")),
        parse_max_tokens=int(os.environ.get("PINDAO_PARSE_MAX_TOKENS", "2000")),
        parse_temperature=float(os.environ.get("PINDAO_PARSE_TEMPERATURE", "0")),
        parse_max_attempts=int(os.environ.get("PINDAO_PARSE_MAX_ATTEMPTS", "5")),
        parse_max_cost_per_task=float(os.environ.get("PINDAO_PARSE_MAX_COST", "0")),
        parse_lease_seconds=int(os.environ.get("PINDAO_PARSE_LEASE_SECONDS", "120")),
        parse_heartbeat_interval_seconds=float(
            os.environ.get("PINDAO_PARSE_HEARTBEAT_INTERVAL", "15")),
        parse_poll_interval_seconds=float(
            os.environ.get("PINDAO_PARSE_POLL_INTERVAL", "2")),
        submission_rate_window_seconds=int(
            os.environ.get("PINDAO_SUBMISSION_RATE_WINDOW", "300")),
        submission_rate_max=int(
            os.environ.get("PINDAO_SUBMISSION_RATE_MAX", "10")),
        submission_rate_min_interval_seconds=float(
            os.environ.get("PINDAO_SUBMISSION_RATE_MIN_INTERVAL", "3")),
        auto_parse_enabled=os.environ.get("PINDAO_AUTO_PARSE", "1").strip().lower()
        not in ("0", "false", "no", "off"),
        auto_parse_max_products=int(os.environ.get("PINDAO_AUTO_PARSE_MAX_PRODUCTS", "3")),
        collection_headless=os.environ.get("PINDAO_COLLECTION_HEADLESS", "1").strip().lower()
        not in ("0", "false", "no", "off"),
    )
