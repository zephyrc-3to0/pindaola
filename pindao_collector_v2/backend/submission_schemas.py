"""投稿 API 请求模型（公开投稿与管理员操作共用）。"""
from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field


class CreateSubmissionRequest(BaseModel):
    """普通用户投稿：官方活动链接必填，其余选填。"""

    source_url: str = Field(..., min_length=1, max_length=2000)
    event_name: Optional[str] = Field(None, max_length=120)
    group_name: Optional[str] = Field(None, max_length=60)
    note: Optional[str] = Field(None, max_length=500)


class AdminCreateSubmissionRequest(CreateSubmissionRequest):
    """管理员自行提交：同样需要完整落库与审计留痕。"""

    admin_note: Optional[str] = Field(None, max_length=500)


class RejectSubmissionRequest(BaseModel):
    reason: str = Field(..., min_length=2, max_length=200)
    admin_note: Optional[str] = Field(None, max_length=500)


class SupplementUrlRequest(BaseModel):
    confirmed_category_url: str = Field(..., min_length=1, max_length=2000)
    admin_note: Optional[str] = Field(None, max_length=500)


class StartParseRequest(BaseModel):
    force: bool = False


class UpdateKeywordRequest(BaseModel):
    """改动 5：管理员调整活动范围关键词并重跑发现。"""
    discovery_keyword: str = Field(
        ..., min_length=1, max_length=200,
        description="活动范围过滤关键词；设为空或与当前一致则只重算统计",
    )
    admin_note: Optional[str] = Field(None, max_length=500)
