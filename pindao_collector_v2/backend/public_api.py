"""阶段 4：公开只读活动/商品目录 API。

原则：
- 不需要管理员令牌（普通用户可访问），但**只读已发布版本**。
- 不暴露：管理员审计、AI 原始草稿、本地文件路径、内部 ID 之外的隐私信息。
- 图片通过 URL 访问，服务端内部从 collection_tasks.result 读取 local_path。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from sqlalchemy import func, select

from .db import session_scope
from .models import CollectionTask
from .review_models import PublishedProduct, ReviewTask


def _fail(status: int, msg: str):
    raise HTTPException(status_code=status, detail=msg)


def _detail_page_urls(session, review_task: ReviewTask) -> dict[str, str]:
    """公开目录只补充官方来源页，用于前端核对团体归属；不公开本地证据路径。"""
    collection = session.get(CollectionTask, review_task.collection_task_id)
    if collection is None:
        return {}
    return {
        p["product_key"]: p["detail_page_url"]
        for p in ((collection.result or {}).get("products") or [])
        if p.get("product_key") and p.get("detail_page_url")
    }


def create_public_router() -> APIRouter:
    router = APIRouter(prefix="/api/public", tags=["public-catalog"])

    # ------------------------------------------------------------------
    # 已发布活动列表
    # ------------------------------------------------------------------
    @router.get("/events")
    def list_events(request: Request):
        engine = request.app.state.engine
        with session_scope(engine) as s:
            # 查询每个 review_task 的最新已发布版本
            rows = s.execute(
                select(
                    PublishedProduct.review_task_id,
                    func.max(PublishedProduct.version).label("max_version"),
                )
                .where(PublishedProduct.status == "published")
                .group_by(PublishedProduct.review_task_id)
            ).all()
            if not rows:
                return {"events": []}

            events = []
            for review_task_id, max_version in rows:
                rt = s.get(ReviewTask, review_task_id)
                if rt is None:
                    continue
                products = s.scalars(
                    select(PublishedProduct).where(
                        PublishedProduct.review_task_id == review_task_id,
                        PublishedProduct.version == max_version,
                        PublishedProduct.status == "published",
                    )
                ).all()
                events.append({
                    "event_id": review_task_id,
                    "title": rt.title or f"活动 {review_task_id[:8]}",
                    "product_count": len(products),
                    "published_version": max_version,
                    "published_at": rt.published_at.isoformat() if rt.published_at else None,
                })
            return {"events": events}

    # ------------------------------------------------------------------
    # 单活动详情（含商品列表）
    # ------------------------------------------------------------------
    @router.get("/events/{event_id}")
    def get_event(event_id: str, request: Request):
        engine = request.app.state.engine
        with session_scope(engine) as s:
            rt = s.get(ReviewTask, event_id)
            if rt is None:
                _fail(404, "event not found")
            max_version = s.scalar(
                select(func.max(PublishedProduct.version)).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.status == "published",
                )
            )
            if not max_version:
                _fail(404, "event not published")
            products = s.scalars(
                select(PublishedProduct).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.version == max_version,
                    PublishedProduct.status == "published",
                )
            ).all()
            source_urls = _detail_page_urls(s, rt)
            return {
                "event_id": event_id,
                "title": rt.title or f"活动 {event_id[:8]}",
                "published_version": max_version,
                "published_at": rt.published_at.isoformat() if rt.published_at else None,
                "products": [
                    _product_summary(p, source_urls.get(p.product_key)) for p in products
                ],
            }

    # ------------------------------------------------------------------
    # 单商品详情
    # ------------------------------------------------------------------
    @router.get("/events/{event_id}/products/{product_key}")
    def get_product(event_id: str, product_key: str, request: Request):
        engine = request.app.state.engine
        with session_scope(engine) as s:
            max_version = s.scalar(
                select(func.max(PublishedProduct.version)).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.status == "published",
                )
            )
            if not max_version:
                _fail(404, "event not published")
            p = s.scalar(
                select(PublishedProduct).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.product_key == product_key,
                    PublishedProduct.version == max_version,
                    PublishedProduct.status == "published",
                )
            )
            if p is None:
                _fail(404, "product not found in published version")
            rt = s.get(ReviewTask, event_id)
            source_url = _detail_page_urls(s, rt).get(product_key) if rt else None
            return _product_detail(p, source_url)

    # ------------------------------------------------------------------
    # 官方详情图（公开只读，服务端内部读本地文件）
    # ------------------------------------------------------------------
    @router.get("/events/{event_id}/products/{product_key}/images/{index}")
    def get_image(event_id: str, product_key: str, index: int, request: Request):
        engine = request.app.state.engine
        settings = request.app.state.settings
        output_root = Path(settings.output_root).resolve()
        with session_scope(engine) as s:
            max_version = s.scalar(
                select(func.max(PublishedProduct.version)).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.status == "published",
                )
            )
            if not max_version:
                _fail(404, "event not published")
            p = s.scalar(
                select(PublishedProduct).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.product_key == product_key,
                    PublishedProduct.version == max_version,
                    PublishedProduct.status == "published",
                )
            )
            if p is None:
                _fail(404, "product not found")
            rt = s.get(ReviewTask, event_id)
            ct = s.get(CollectionTask, rt.collection_task_id)
            if ct is None:
                _fail(404, "collection not found")
            local_path = None
            for prod in ((ct.result or {}).get("products") or []):
                if prod.get("product_key") == product_key:
                    for img in (prod.get("images") or []):
                        if img.get("index") == index:
                            local_path = img.get("local_path")
                            break
            if not local_path:
                _fail(404, "image not found")
        file_path = Path(local_path).resolve()
        if not file_path.is_file() or not file_path.is_relative_to(output_root):
            _fail(404, "image file unavailable")
        return FileResponse(str(file_path))

    return router


def _product_summary(p: PublishedProduct, detail_page_url: Optional[str] = None) -> dict[str, Any]:
    payload = p.payload or {}
    return {
        "product_key": p.product_key,
        "official_product_id": payload.get("official_product_id"),
        "name": payload.get("name"),
        "official_price_krw": payload.get("price_krw"),
        "category": "官方商品",
        "version": p.version,
        "detail_page_url": detail_page_url,
        # D30：知识库字段随目录返回（前端规则检索与模型 prompt 共用）
        "material_size_spec": payload.get("material_size_spec"),
        "package_contents": payload.get("package_contents"),
        "shown_variants": payload.get("shown_variants"),
        "random_attribute": payload.get("random_attribute"),
        "selection_rule": payload.get("selection_rule"),
    }


def _product_detail(p: PublishedProduct, detail_page_url: Optional[str] = None) -> dict[str, Any]:
    payload = p.payload or {}
    return {
        "product_key": p.product_key,
        "detail_page_url": detail_page_url,
        "official_product_id": payload.get("official_product_id"),
        "name": payload.get("name"),
        "official_price_krw": payload.get("price_krw"),
        "package_contents": payload.get("package_contents"),
        "shown_variants": payload.get("shown_variants"),
        "random_attribute": payload.get("random_attribute"),
        "selection_rule": payload.get("selection_rule"),
        "material_size_spec": payload.get("material_size_spec"),
        "unknown_fields": payload.get("unknown_fields") or [],
        "ai_model": payload.get("ai_model"),
        "ai_prompt_version": payload.get("ai_prompt_version"),
        "evidence_hash": payload.get("evidence_hash"),
        "reviewed_at": payload.get("reviewed_at"),
        "reviewed_by": payload.get("reviewed_by"),
        "version": p.version,
        "published_at": p.published_at.isoformat() if p.published_at else None,
    }
