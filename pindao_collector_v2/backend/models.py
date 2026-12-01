"""任务表 ORM。与 migrations/0001_init.sql 保持一致（DDL 以迁移文件为准）。

采集状态 collection_status：queued / collecting / completed / partial / failed
解析状态 parse_status：not_started / parsing / completed / failed（采集完成绝不影响它）
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from sqlalchemy import DateTime, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class CollectionTask(Base):
    __tablename__ = "collection_tasks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    # 请求原文与去重
    source_url: Mapped[str] = mapped_column(Text)                 # 原始 URL（保留）
    normalized_url: Mapped[str] = mapped_column(Text)             # 规范化 URL（去重用）
    dedup_key: Mapped[str] = mapped_column(String(64), unique=True)
    source_type: Mapped[str] = mapped_column(String(32))
    submitted_by: Mapped[str] = mapped_column(String(128), default="local-dev")
    confirmed_category_url: Mapped[Optional[str]] = mapped_column(Text)
    hints: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    options: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    # 双状态：采集与 AI 解析相互独立
    collection_status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    parse_status: Mapped[str] = mapped_column(String(16), default="not_started")
    # 阶段 2：解析汇总（与采集 result 分离；解析失败不清空采集结果）
    parse_stats: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    parse_error: Mapped[Optional[str]] = mapped_column(Text)
    parse_started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    parse_finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    # 结果与错误
    error: Mapped[Optional[str]] = mapped_column(Text)
    stats: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    result: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)  # CollectionResult 索引
    output_dir: Mapped[Optional[str]] = mapped_column(Text)
    # 执行与租约（防多 worker 重复执行 + 崩溃恢复）
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, default=10)
    locked_by: Mapped[Optional[str]] = mapped_column(String(128))
    locked_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    heartbeat_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    # 时间戳
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    started_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))

    def to_request_dict(self) -> dict[str, Any]:
        return {
            "task_id": self.id,
            "source_url": self.source_url,
            "source_type": self.source_type,
            "submitted_by": self.submitted_by,
            "confirmed_category_url": self.confirmed_category_url,
            "hints": self.hints,
            "options": self.options,
        }
