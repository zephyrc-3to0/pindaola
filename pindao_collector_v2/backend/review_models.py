"""阶段 3 审核相关 ORM。与 backend/migrations/0003_review.sql 保持一致。

设计要点：
- ai_snapshot 为首次 AI 原始解析快照，创建后不再被任何流程覆盖（只读）。
- latest_ai_result 随重新解析更新，仅供管理员参考对比，不影响人工稿。
- draft / field_states 是可编辑的人工审核稿与字段审核状态。
- field_revisions / review_audit_logs 为追加式审计，任何修改都必须新增行。
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from sqlalchemy import BigInteger, DateTime, Integer, String, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .models import Base


class ReviewTask(Base):
    __tablename__ = "review_tasks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    collection_task_id: Mapped[str] = mapped_column(String(64), index=True)
    title: Mapped[Optional[str]] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    reviewer_id: Mapped[Optional[str]] = mapped_column(String(128))
    reject_reason: Mapped[Optional[str]] = mapped_column(Text)
    approved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    rejected_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    published_version: Mapped[Optional[int]] = mapped_column(Integer)
    published_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ProductReviewDraft(Base):
    __tablename__ = "product_review_drafts"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    review_task_id: Mapped[str] = mapped_column(String(64), index=True)
    task_id: Mapped[str] = mapped_column(String(64))
    product_key: Mapped[str] = mapped_column(Text)
    official_product_id: Mapped[Optional[str]] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    ai_snapshot: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    ai_model: Mapped[Optional[str]] = mapped_column(String(64))
    ai_prompt_version: Mapped[Optional[str]] = mapped_column(String(32))
    latest_ai_result: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    latest_ai_model: Mapped[Optional[str]] = mapped_column(String(64))
    latest_ai_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    draft: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    field_states: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    conflicts: Mapped[Optional[list]] = mapped_column(JSONB)
    html_evidence: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    approved_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    approved_by: Mapped[Optional[str]] = mapped_column(String(128))
    rejected_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
    reject_reason: Mapped[Optional[str]] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class FieldRevision(Base):
    __tablename__ = "field_revisions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    review_task_id: Mapped[str] = mapped_column(String(64), index=True)
    product_key: Mapped[str] = mapped_column(Text)
    field_name: Mapped[str] = mapped_column(String(64))
    action: Mapped[str] = mapped_column(String(16))  # confirm / revise / unverifiable
    ai_original_value: Mapped[Optional[Any]] = mapped_column(JSONB)
    previous_value: Mapped[Optional[Any]] = mapped_column(JSONB)
    revised_value: Mapped[Optional[Any]] = mapped_column(JSONB)
    correction_reason: Mapped[Optional[str]] = mapped_column(Text)
    correction_category: Mapped[Optional[str]] = mapped_column(String(32))
    evidence_reference: Mapped[Optional[str]] = mapped_column(Text)
    reviewer_id: Mapped[str] = mapped_column(String(128))
    model: Mapped[Optional[str]] = mapped_column(String(64))
    prompt_version: Mapped[Optional[str]] = mapped_column(String(32))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ReviewAuditLog(Base):
    __tablename__ = "review_audit_logs"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    review_task_id: Mapped[Optional[str]] = mapped_column(String(64), index=True)
    product_key: Mapped[Optional[str]] = mapped_column(Text)
    actor: Mapped[str] = mapped_column(String(128))
    action: Mapped[str] = mapped_column(String(48))
    detail: Mapped[Optional[dict[str, Any]]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PublishedProduct(Base):
    __tablename__ = "published_products"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    review_task_id: Mapped[str] = mapped_column(String(64), index=True)
    product_key: Mapped[str] = mapped_column(Text)
    version: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default="published")
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    published_by: Mapped[str] = mapped_column(String(128))
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    unpublished_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True))
