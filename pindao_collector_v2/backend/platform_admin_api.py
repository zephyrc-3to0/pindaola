"""M1.4 平台报价管理员发布接口。

事务内：锁行 → 关联匹配 → 门槛校验 → 写新版本快照 → 旧版 superseded → 平台状态 published。
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from .auth import require_admin
from .db import session_scope
from .platform_models import PlatformEvent, PlatformEvidence, PlatformOfferVersion, PlatformProduct
from .review_models import PublishedProduct


def _fail(status: int, msg: str, detail: Optional[dict] = None):
    body: dict[str, Any] = {"detail": msg}
    if detail:
        body.update(detail)
    raise HTTPException(status_code=status, detail=body)


def create_platform_admin_router() -> APIRouter:
    router = APIRouter(prefix="/api/admin/platform-events", tags=["platform-admin"])

    @router.post("/{platform_event_id}/publish")
    def publish_platform_event(
        platform_event_id: str,
        request: Request,
        principal: dict = Depends(require_admin),
    ):
        """发布平台报价：关联匹配 → 门槛校验 → 版本快照 → 原子切换。"""
        engine = request.app.state.engine

        with session_scope(engine) as s:
            # 1) 锁行（SELECT FOR UPDATE）
            pe = s.get(PlatformEvent, platform_event_id)
            if pe is None:
                _fail(404, "platform event not found")
            # 显式锁行（PostgreSQL）
            s.connection().execute(
                select(PlatformEvent).where(PlatformEvent.id == platform_event_id)
                .with_for_update()
            )
            # 重新获取（确保锁生效）
            pe = s.get(PlatformEvent, platform_event_id)

            # 2) 关联匹配：PlatformProduct.product_key ↔ PublishedProduct.product_key
            task_id = pe.review_task_id
            all_products = s.scalars(
                select(PlatformProduct).where(PlatformProduct.platform_event_id == pe.id)
            ).all()

            # 查该活动下所有已发布官方商品
            published_keys = set(s.scalars(
                select(PublishedProduct.product_key).where(
                    PublishedProduct.review_task_id == task_id,
                    PublishedProduct.status == "published",
                )
            ).all())

            linked_products: list[PlatformProduct] = []
            unlinked_keys: list[str] = []
            for pp in all_products:
                if pp.product_key in published_keys:
                    pp.link_status = "linked"
                    linked_products.append(pp)
                else:
                    pp.link_status = "unlinked"
                    unlinked_keys.append(pp.product_key)

            # 3) 门槛：至少一件关联商品带有效正价或团购价
            valid_linked = [
                p for p in linked_products
                if (p.group_price_amount is not None) or (p.list_price_amount is not None)
            ]
            if not valid_linked:
                _fail(
                    400,
                    "publish threshold not met: no linked product with valid price",
                    {"unlinked_product_keys": unlinked_keys, "linked_count": len(linked_products)},
                )

            # 4) 构建快照
            now = datetime.now(timezone.utc)
            snapshot = _build_snapshot(pe, linked_products, s)

            # 5) 版本号：历史最大 + 1
            max_ver = s.scalar(
                select(func.max(PlatformOfferVersion.version)).where(
                    PlatformOfferVersion.platform_event_id == pe.id
                )
            ) or 0
            new_version = max_ver + 1

            # 6) 旧 published 版本 → superseded
            old_published = s.scalars(
                select(PlatformOfferVersion).where(
                    PlatformOfferVersion.platform_event_id == pe.id,
                    PlatformOfferVersion.status == "published",
                )
            ).all()
            for old in old_published:
                old.status = "superseded"
                old.superseded_at = now

            # 7) 写新版本
            new_ver = PlatformOfferVersion(
                platform_event_id=pe.id,
                version=new_version,
                status="published",
                snapshot=snapshot,
                published_at=now,
            )
            s.add(new_ver)

            # 8) 平台状态 → published
            pe.status = "published"

            try:
                s.flush()
            except IntegrityError as e:
                s.rollback()
                _fail(409, f"version conflict: {str(e)[:200]}")

            return {
                "platform_event_id": pe.id,
                "platform_code": pe.platform_code,
                "version": new_version,
                "status": "published",
                "published_at": now.isoformat(),
                "linked_count": len(linked_products),
                "unlinked_product_keys": unlinked_keys,
            }

    return router


def _build_snapshot(pe: PlatformEvent, linked_products: list[PlatformProduct], s) -> dict:
    """从 PlatformEvent + linked PlatformProducts + Evidence 构建发布快照。"""
    # 事件级证据
    ev_rows = s.scalars(
        select(PlatformEvidence).where(PlatformEvidence.platform_event_id == pe.id)
    ).all()
    event_evidence = [
        {
            "type": e.evidence_type,
            "source_url": e.source_url,
            "location": e.location,
            "content_excerpt": e.content_excerpt,
            "verified_at": e.verified_at.isoformat() if e.verified_at else None,
        }
        for e in ev_rows
    ]

    # 商品级证据
    products_snapshot = []
    for pp in linked_products:
        p_ev = s.scalars(
            select(PlatformEvidence).where(PlatformEvidence.platform_product_id == pp.id)
        ).all()
        products_snapshot.append({
            "product_key": pp.product_key,
            "platform_product_name": pp.platform_product_name,
            "list_price": {
                "amount": float(pp.list_price_amount) if pp.list_price_amount is not None else None,
                "currency": pp.list_price_currency,
            },
            "group_price": {
                "amount": float(pp.group_price_amount) if pp.group_price_amount is not None else None,
                "currency": pp.group_price_currency,
            },
            "price_unit": pp.price_unit,
            "price_conditions": pp.price_conditions,
            "per_order_limit": pp.per_order_limit,
            "per_parcel_limit": pp.per_parcel_limit,
            "limit_scope": pp.limit_scope,
            "shipping_exception": pp.shipping_exception,
            "evidence": [
                {
                    "type": e.evidence_type,
                    "source_url": e.source_url,
                    "location": e.location,
                    "content_excerpt": e.content_excerpt,
                    "verified_at": e.verified_at.isoformat() if e.verified_at else None,
                }
                for e in p_ev
            ],
        })

    return {
        "platform_code": pe.platform_code,
        "platform_name": pe.platform_name,
        "shipping": {
            "base_amount": float(pe.shipping_base_amount) if pe.shipping_base_amount is not None else None,
            "per_unit": float(pe.shipping_per_unit) if pe.shipping_per_unit is not None else None,
            "unit": pe.shipping_unit,
        },
        "gift_rule": {
            "threshold_amount": float(pe.gift_threshold_amount) if pe.gift_threshold_amount is not None else None,
            "threshold_currency": pe.gift_threshold_currency,
            "basis": pe.gift_basis,
            "item_description": pe.gift_item_description,
            "per_order_limit": pe.gift_per_order_limit,
            "stackable": pe.gift_stackable,
        },
        "rule_status": pe.rule_status,
        "products": products_snapshot,
        "event_evidence": event_evidence,
    }
