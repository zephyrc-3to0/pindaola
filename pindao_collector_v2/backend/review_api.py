"""阶段 3 管理员审核 API 路由（全部需要服务端管理员鉴权）。"""
from __future__ import annotations

from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from .auth import is_dev_auth, require_admin
from .db import session_scope
from .models import CollectionTask
from .review_schemas import (
    CORRECTION_CATEGORIES,
    HIGH_RISK_FIELDS,
    LOW_RISK_FIELDS,
    REVIEW_FIELDS,
    CreateReviewTaskRequest,
    RejectRequest,
    ReviewerRequest,
    SaveFieldsRequest,
)
from .review_service import (
    ReviewError,
    approve_product,
    approve_task,
    create_review_task,
    export_corrections,
    get_product_detail,
    get_review_task,
    get_task_detail,
    list_audit_logs,
    list_published,
    list_review_tasks,
    publish_task,
    reject_product,
    reject_task,
    save_field_decisions,
    unpublish_task,
)


def _fail(status: int, msg: str):
    raise HTTPException(status_code=status, detail=msg)


def _review_call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except ReviewError as e:
        _fail(409, str(e))


def create_review_router() -> APIRouter:
    router = APIRouter(prefix="/api/review", tags=["review"],
                       dependencies=[Depends(require_admin)])

    def engine_of(request: Request):
        return request.app.state.engine

    # ------------------------------------------------------------------
    @router.get("/meta")
    def review_meta(principal: dict = Depends(require_admin)):
        return {
            "review_fields": REVIEW_FIELDS,
            "high_risk_fields": HIGH_RISK_FIELDS,
            "low_risk_fields": LOW_RISK_FIELDS,
            "correction_categories": CORRECTION_CATEGORIES,
            "dev_mode": is_dev_auth(),
            "principal": principal,
        }

    # ------------------------------------------------------------------
    @router.post("/tasks", status_code=201)
    def create_task(body: CreateReviewTaskRequest, request: Request,
                    principal: dict = Depends(require_admin)):
        with session_scope(engine_of(request)) as session:
            rt = _review_call(create_review_task, session,
                              body.collection_task_id, body.title, principal["sub"])
            return {"review_task_id": rt.id, "status": rt.status,
                    "collection_task_id": rt.collection_task_id}

    @router.get("/tasks")
    def get_tasks(request: Request):
        with session_scope(engine_of(request)) as session:
            return {"tasks": list_review_tasks(session)}

    @router.get("/tasks/{review_task_id}")
    def get_task(review_task_id: str, request: Request):
        with session_scope(engine_of(request)) as session:
            return _review_call(get_task_detail, session, review_task_id)

    # ------------------------------------------------------------------
    @router.get("/tasks/{review_task_id}/products/{product_key}")
    def get_product(review_task_id: str, product_key: str, request: Request):
        with session_scope(engine_of(request)) as session:
            return _review_call(get_product_detail, session, review_task_id, product_key)

    @router.post("/tasks/{review_task_id}/products/{product_key}/fields")
    def save_fields(review_task_id: str, product_key: str,
                    body: SaveFieldsRequest, request: Request,
                    principal: dict = Depends(require_admin)):
        reviewer = body.reviewer_id or principal["sub"]
        with session_scope(engine_of(request)) as session:
            return _review_call(save_field_decisions, session, review_task_id,
                                product_key, body.decisions, reviewer)

    @router.post("/tasks/{review_task_id}/products/{product_key}/approve")
    def approve_one(review_task_id: str, product_key: str,
                    body: Optional[ReviewerRequest] = None, request: Request = None,
                    principal: dict = Depends(require_admin)):
        reviewer = (body.reviewer_id if body else None) or principal["sub"]
        with session_scope(engine_of(request)) as session:
            return _review_call(approve_product, session, review_task_id,
                                product_key, reviewer,
                                body.note if body else None)

    @router.post("/tasks/{review_task_id}/products/{product_key}/reject")
    def reject_one(review_task_id: str, product_key: str,
                   body: RejectRequest, request: Request,
                   principal: dict = Depends(require_admin)):
        reviewer = body.reviewer_id or principal["sub"]
        with session_scope(engine_of(request)) as session:
            return _review_call(reject_product, session, review_task_id,
                                product_key, reviewer, body.reason)

    # ------------------------------------------------------------------
    @router.post("/tasks/{review_task_id}/approve")
    def approve_whole(review_task_id: str,
                      body: Optional[ReviewerRequest] = None,
                      request: Request = None,
                      principal: dict = Depends(require_admin)):
        reviewer = (body.reviewer_id if body else None) or principal["sub"]
        with session_scope(engine_of(request)) as session:
            return _review_call(approve_task, session, review_task_id, reviewer,
                                body.note if body else None)

    @router.post("/tasks/{review_task_id}/reject")
    def reject_whole(review_task_id: str, body: RejectRequest,
                     request: Request, principal: dict = Depends(require_admin)):
        reviewer = body.reviewer_id or principal["sub"]
        with session_scope(engine_of(request)) as session:
            return _review_call(reject_task, session, review_task_id,
                                reviewer, body.reason)

    @router.post("/tasks/{review_task_id}/publish")
    def publish(review_task_id: str, request: Request,
                principal: dict = Depends(require_admin)):
        with session_scope(engine_of(request)) as session:
            return _review_call(publish_task, session, review_task_id, principal["sub"])

    @router.post("/tasks/{review_task_id}/unpublish")
    def unpublish(review_task_id: str, request: Request,
                  principal: dict = Depends(require_admin)):
        with session_scope(engine_of(request)) as session:
            return _review_call(unpublish_task, session, review_task_id, principal["sub"])

    # ------------------------------------------------------------------
    @router.get("/tasks/{review_task_id}/history")
    def get_history(review_task_id: str, request: Request):
        with session_scope(engine_of(request)) as session:
            get_review_task(session, review_task_id)
            return {"logs": list_audit_logs(session, review_task_id)}

    @router.get("/tasks/{review_task_id}/published")
    def get_published(review_task_id: str, request: Request):
        with session_scope(engine_of(request)) as session:
            get_review_task(session, review_task_id)
            return {"published": list_published(session, review_task_id)}

    @router.get("/published")
    def all_published(request: Request):
        with session_scope(engine_of(request)) as session:
            return {"published": list_published(session)}

    @router.get("/corrections/export")
    def corrections_export(request: Request,
                           review_task_id: Optional[str] = None):
        with session_scope(engine_of(request)) as session:
            rows = export_corrections(session, review_task_id)
            return {"count": len(rows), "corrections": rows}

    # ------------------------------------------------------------------
    @router.get("/tasks/{review_task_id}/products/{product_key}/images/{index}")
    def get_image(review_task_id: str, product_key: str, index: int, request: Request):
        """只读返回已采集的官方详情图（受限：必须位于 output_root 内）。"""
        settings = request.app.state.settings
        output_root = Path(settings.output_root).resolve()
        with session_scope(engine_of(request)) as session:
            rt = get_review_task(session, review_task_id)
            ct = session.get(CollectionTask, rt.collection_task_id)
            if ct is None:
                _fail(404, "collection task not found")
            local_path = None
            for p in ((ct.result or {}).get("products") or []):
                if p.get("product_key") == product_key:
                    for img in (p.get("images") or []):
                        if img.get("index") == index:
                            local_path = img.get("local_path")
                            break
            if not local_path:
                _fail(404, f"image not found: {product_key} #{index}")
        file_path = Path(local_path).resolve()
        if not file_path.is_file() or not file_path.is_relative_to(output_root):
            _fail(404, "image file unavailable")
        return FileResponse(str(file_path))

    return router
