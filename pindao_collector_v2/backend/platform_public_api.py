"""M1.2 平台报价公开读取接口。

原则（D-M1-03）：
- 只返回已发布版本（status=published 的 platform_offer_versions）。
- 无报价时返回确定空态（platforms: []）。
- 未关联（link_status=unlinked）和草稿不出现在公开数据里。
- 响应携带版本 ID 与证据引用。
"""
from __future__ import annotations

from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import func, select

from .db import session_scope
from .platform_models import (
    PlatformEvent,
    PlatformEvidence,
    PlatformOfferVersion,
    PlatformProduct,
)
from .review_models import ReviewTask


def _fail(status: int, msg: str):
    raise HTTPException(status_code=status, detail=msg)


def create_platform_public_router() -> APIRouter:
    router = APIRouter(prefix="/api/public", tags=["platform-offers"])

    @router.get("/events/{event_id}/platform-offers")
    def get_platform_offers(event_id: str, request: Request):
        """按已发布活动 ID 读取可选平台及其已关联报价和规则。

        响应携带版本 ID 与证据引用。无报价时返回确定空态。
        """
        engine = request.app.state.engine
        with session_scope(engine) as s:
            rt = s.get(ReviewTask, event_id)
            if rt is None:
                _fail(404, "event not found")

            # 查该活动下所有平台活动
            platform_events = s.scalars(
                select(PlatformEvent).where(PlatformEvent.review_task_id == event_id)
            ).all()
            if not platform_events:
                return {"event_id": event_id, "platforms": [], "published_version": None}

            platforms_out: list[dict[str, Any]] = []
            for pe in platform_events:
                # 只取该平台最新已发布版本
                latest_ver = s.scalar(
                    select(func.max(PlatformOfferVersion.version)).where(
                        PlatformOfferVersion.platform_event_id == pe.id,
                        PlatformOfferVersion.status == "published",
                    )
                )
                if not latest_ver:
                    continue  # 无已发布版本 -> 不出现在公开数据

                ver_row = s.scalar(
                    select(PlatformOfferVersion).where(
                        PlatformOfferVersion.platform_event_id == pe.id,
                        PlatformOfferVersion.version == latest_ver,
                        PlatformOfferVersion.status == "published",
                    )
                )

                # 该平台下所有已关联商品
                products = s.scalars(
                    select(PlatformProduct).where(
                        PlatformProduct.platform_event_id == pe.id,
                        PlatformProduct.link_status == "linked",
                    )
                ).all()

                # 组装商品报价
                products_out = []
                for pp in products:
                    # 取该商品的证据
                    ev_rows = s.scalars(
                        select(PlatformEvidence).where(PlatformEvidence.platform_product_id == pp.id)
                    ).all()
                    evidence = [
                        {
                            "type": e.evidence_type,
                            "source_url": e.source_url,
                            "location": e.location,
                            "content_excerpt": e.content_excerpt,
                            "verified_at": e.verified_at.isoformat() if e.verified_at else None,
                        }
                        for e in ev_rows
                    ]
                    products_out.append({
                        "product_key": pp.product_key,
                        "platform_product_name": pp.platform_product_name,
                        "list_price": {
                            "amount": float(pp.list_price_amount) if pp.list_price_amount is not None else None,
                            "currency": pp.list_price_currency,
                        } if pp.list_price_amount is not None or pp.list_price_currency else None,
                        "group_price": {
                            "amount": float(pp.group_price_amount) if pp.group_price_amount is not None else None,
                            "currency": pp.group_price_currency,
                        } if pp.group_price_amount is not None or pp.group_price_currency else None,
                        "price_unit": pp.price_unit,
                        "per_order_limit": pp.per_order_limit,
                        "per_parcel_limit": pp.per_parcel_limit,
                        "limit_scope": pp.limit_scope,
                        "shipping_exception": pp.shipping_exception,
                        "evidence": evidence,
                    })

                # 活动级规则证据
                event_ev_rows = s.scalars(
                    select(PlatformEvidence).where(PlatformEvidence.platform_event_id == pe.id)
                ).all()

                platforms_out.append({
                    "platform_code": pe.platform_code,
                    "platform_name": pe.platform_name,
                    "offer_version": ver_row.version,
                    "published_at": ver_row.published_at.isoformat() if ver_row.published_at else None,
                    "shipping": {
                        "base_amount": float(pe.shipping_base_amount) if pe.shipping_base_amount is not None else None,
                        "per_unit": float(pe.shipping_per_unit) if pe.shipping_per_unit is not None else None,
                        "unit": pe.shipping_unit,
                    } if pe.shipping_base_amount is not None or pe.shipping_per_unit is not None else None,
                    "gift_rule": {
                        "threshold_amount": float(pe.gift_threshold_amount) if pe.gift_threshold_amount is not None else None,
                        "threshold_currency": pe.gift_threshold_currency,
                        "basis": pe.gift_basis,
                        "item_description": pe.gift_item_description,
                        "per_order_limit": pe.gift_per_order_limit,
                        "stackable": pe.gift_stackable,
                    } if pe.gift_threshold_amount is not None or pe.gift_item_description else None,
                    "rule_status": pe.rule_status,
                    "products": products_out,
                    "event_evidence": [
                        {
                            "type": e.evidence_type,
                            "source_url": e.source_url,
                            "location": e.location,
                            "content_excerpt": e.content_excerpt,
                            "verified_at": e.verified_at.isoformat() if e.verified_at else None,
                        }
                        for e in event_ev_rows
                    ],
                })

            return {
                "event_id": event_id,
                "platforms": platforms_out,
                "published_version": platforms_out[0]["offer_version"] if platforms_out else None,
            }

    return router
