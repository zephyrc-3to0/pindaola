"""API 请求/响应模型。采集相关字段直接复用 pindao_collector.contract，避免重复定义。"""
from __future__ import annotations

from datetime import datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from pindao_collector.contract import (
    CollectionOptions,
    CollectionRequest,
    Hints,
    SourceType,
)

# 与 DB/采集器对齐的状态字面量
CollectionStatus = Literal["queued", "collecting", "completed", "partial", "failed"]
ParseStatus = Literal["not_started", "parsing", "completed", "partial", "failed"]


class CreateTaskRequest(BaseModel):
    """POST /api/collection-tasks 入参：与 CollectionRequest 同构，task_id 由服务端生成。"""
    source_url: str = Field(..., min_length=1)
    source_type: SourceType
    submitted_by: Optional[str] = None
    confirmed_category_url: Optional[str] = None
    hints: Optional[Hints] = None
    options: Optional[CollectionOptions] = None

    def to_collection_request(self, task_id: str, submitted_by: str) -> CollectionRequest:
        return CollectionRequest(
            task_id=task_id,
            source_url=self.source_url,
            source_type=self.source_type,
            submitted_by=submitted_by,
            confirmed_category_url=self.confirmed_category_url,
            hints=self.hints,
            options=self.options,
        )


class RetryTaskRequest(BaseModel):
    """重试时可补充人工确认的官方商城分类页链接 / 线索（不会记为完全自动发现）。"""
    confirmed_category_url: Optional[str] = None
    hints: Optional[Hints] = None


class TaskResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    task_id: str
    source_url: str
    normalized_url: str
    source_type: SourceType
    submitted_by: str
    confirmed_category_url: Optional[str] = None
    collection_status: CollectionStatus
    parse_status: ParseStatus
    error: Optional[str] = None
    attempts: int
    stats: Optional[dict] = None
    output_dir: Optional[str] = None
    created_at: Optional[datetime] = None
    started_at: Optional[datetime] = None
    finished_at: Optional[datetime] = None
    deduplicated: bool = False   # 仅创建接口：本次是否复用了已有任务
    result_url: str

    @classmethod
    def from_task(cls, task, deduplicated: bool = False) -> "TaskResponse":
        return cls(
            task_id=task.id,
            source_url=task.source_url,
            normalized_url=task.normalized_url,
            source_type=task.source_type,
            submitted_by=task.submitted_by,
            confirmed_category_url=task.confirmed_category_url,
            collection_status=task.collection_status,
            parse_status=task.parse_status,
            error=task.error,
            attempts=task.attempts,
            stats=task.stats,
            output_dir=task.output_dir,
            created_at=task.created_at,
            started_at=task.started_at,
            finished_at=task.finished_at,
            deduplicated=deduplicated,
            result_url=f"/api/collection-tasks/{task.id}/result",
        )


class HealthResponse(BaseModel):
    status: str
    db: str
    time: datetime
