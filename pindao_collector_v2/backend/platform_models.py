"""M1.2 平台报价与规则数据模型（ORM）。

对应迁移 0005_platform_offers.sql。
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    Numeric,
    String,
    Text,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from .models import Base


class PlatformEvent(Base):
    """平台活动（代购平台在某活动下的整体规则）。"""
    __tablename__ = "platform_events"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    review_task_id: Mapped[str] = mapped_column(String(64), ForeignKey("review_tasks.id", ondelete="CASCADE"))
    platform_code: Mapped[str] = mapped_column(String(32))
    platform_name: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="pending_review")
    shipping_base_amount: Mapped[Optional[float]] = mapped_column(Numeric(12, 2), nullable=True)
    shipping_per_unit: Mapped[Optional[float]] = mapped_column(Numeric(12, 2), nullable=True)
    shipping_unit: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    gift_threshold_amount: Mapped[Optional[float]] = mapped_column(Numeric(12, 2), nullable=True)
    gift_threshold_currency: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    gift_basis: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    gift_item_description: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    gift_per_order_limit: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    gift_stackable: Mapped[Optional[bool]] = mapped_column(Boolean, nullable=True)
    rule_status: Mapped[str] = mapped_column(String(24), default="pending_review")
    evidence_ref: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PlatformProduct(Base):
    """平台商品（某平台在某活动下的具体报价 + 限购）。"""
    __tablename__ = "platform_products"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    platform_event_id: Mapped[str] = mapped_column(String(64), ForeignKey("platform_events.id", ondelete="CASCADE"))
    product_key: Mapped[str] = mapped_column(Text)
    version: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    platform_product_name: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    list_price_amount: Mapped[Optional[float]] = mapped_column(Numeric(12, 2), nullable=True)
    list_price_currency: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    group_price_amount: Mapped[Optional[float]] = mapped_column(Numeric(12, 2), nullable=True)
    group_price_currency: Mapped[Optional[str]] = mapped_column(String(8), nullable=True)
    price_unit: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    price_conditions: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    per_order_limit: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    per_parcel_limit: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    limit_scope: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    shipping_exception: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    link_status: Mapped[str] = mapped_column(String(24), default="unlinked")
    evidence_refs: Mapped[Optional[list[Any]]] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PlatformOfferVersion(Base):
    """平台报价规则版本（改价时新建版本，旧版可追溯）。"""
    __tablename__ = "platform_offer_versions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    platform_event_id: Mapped[str] = mapped_column(String(64), ForeignKey("platform_events.id", ondelete="CASCADE"))
    version: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16), default="draft")
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON)
    published_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    superseded_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class PlatformEvidence(Base):
    """证据引用（追加式）。"""
    __tablename__ = "platform_evidence"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    platform_product_id: Mapped[Optional[str]] = mapped_column(String(64), ForeignKey("platform_products.id", ondelete="SET NULL"), nullable=True)
    platform_event_id: Mapped[Optional[str]] = mapped_column(String(64), ForeignKey("platform_events.id", ondelete="SET NULL"), nullable=True)
    evidence_type: Mapped[str] = mapped_column(String(16))
    source_url: Mapped[str] = mapped_column(Text)
    location: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    content_excerpt: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    verified_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
