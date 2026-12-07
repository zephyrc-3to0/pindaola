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

        M1.4 修改：公开读取使用 published 版本快照，而非实时组装。
        未重新发布的修改不直接对外生效。响应携带版本 ID 与证据引用。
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

                # M1.4：从快照读取（而非实时组装）
                snap = ver_row.snapshot or {}
                platforms_out.append({
                    "platform_code": snap.get("platform_code", pe.platform_code),
                    "platform_name": snap.get("platform_name", pe.platform_name),
                    "offer_version": ver_row.version,
                    "published_at": ver_row.published_at.isoformat() if ver_row.published_at else None,
                    "shipping": snap.get("shipping"),
                    "gift_rule": snap.get("gift_rule"),
                    "rule_status": snap.get("rule_status", pe.rule_status),
                    "products": snap.get("products", []),
                    "event_evidence": snap.get("event_evidence", []),
                })

            return {
                "event_id": event_id,
                "platforms": platforms_out,
                "published_version": platforms_out[0]["offer_version"] if platforms_out else None,
            }

    return router
