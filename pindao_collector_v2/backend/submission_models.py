"""投稿申请 ORM。与 migrations/0004_submissions.sql 保持一致。

投稿状态独立保存，不覆盖 collection_tasks / review_tasks 的自身状态：
submitted → accepted → collecting → parsing → ready_for_review → published
                             └→ failed（采集/解析失败）        └→ rejected（管理员拒绝）
"""
from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from .models import Base


class EventSubmission(Base):
    __tablename__ = "event_submissions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    source_url: Mapped[str] = mapped_column(Text)
    normalized_url: Mapped[str] = mapped_column(Text)
    dedup_key: Mapped[str] = mapped_column(String(64), unique=True)
    source_type: Mapped[str] = mapped_column(String(32), default="official_post")
    event_name: Mapped[Optional[str]] = mapped_column(Text)
    group_name: Mapped[Optional[str]] = mapped_column(Text)
    note: Mapped[Optional[str]] = mapped_column(Text)
    submitter_kind: Mapped[str] = mapped_column(String(16), default="user")
    submitter_id: Mapped[str] = mapped_column(String(128))
    client_fingerprint: Mapped[Optional[str]] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(24), default="submitted", index=True)
    collection_task_id: Mapped[Optional[str]] = mapped_column(String(64))
    review_task_id: Mapped[Optional[str]] = mapped_column(String(64))
    reject_reason: Mapped[Optional[str]] = mapped_column(Text)
    admin_note: Mapped[Optional[str]] = mapped_column(Text)
    confirmed_category_url: Mapped[Optional[str]] = mapped_column(Text)
    last_error: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
    accepted_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    collected_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    parsed_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
