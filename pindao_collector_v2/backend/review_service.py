"""阶段 3 审核业务逻辑（纯函数式，不依赖 FastAPI）。

核心约束：
- 只读三层数据中的「原始证据」与「AI 原始快照」；人工稿单独存放。
- 所有字段改动都以追加方式写入 field_revisions，不更新历史行。
- 发布前做门禁：活动需 approved；每个商品的高风险字段必须已被人工处理。
- 发布稿成为独立版本，版本号只增不减，不覆盖 AI 原始解析。
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .models import CollectionTask
from .parse_models import ProductParse
from .review_models import (
    FieldRevision,
    ProductReviewDraft,
    PublishedProduct,
    ReviewAuditLog,
    ReviewTask,
)
from .review_schemas import HIGH_RISK_FIELDS, REVIEW_FIELDS


class ReviewError(Exception):
    """业务校验失败；API 层转为 409/400。"""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:20]}"


def _field_value(ai_result: Optional[dict], field: str) -> Any:
    """从 AI 解析结果中读取字段值（ParseField -> value）。"""
    if not ai_result:
        return None
    node = ai_result.get(field)
    if isinstance(node, dict):
        return node.get("value")
    return node


def _audit(session: Session, actor: str, action: str,
           review_task_id: Optional[str] = None,
           product_key: Optional[str] = None,
           detail: Optional[dict] = None) -> None:
    session.add(ReviewAuditLog(
        review_task_id=review_task_id, product_key=product_key,
        actor=actor, action=action, detail=detail,
    ))


# ---------------------------------------------------------------------------
# 创建 / 查询
# ---------------------------------------------------------------------------
def create_review_task(session: Session, collection_task_id: str,
                       title: Optional[str], actor: str) -> ReviewTask:
    ct = session.get(CollectionTask, collection_task_id)
    if ct is None:
        raise ReviewError(f"collection task not found: {collection_task_id}")
    if ct.collection_status not in ("completed", "partial"):
        raise ReviewError(
            f"collection not finished (status={ct.collection_status})")

    existing = session.scalar(select(ReviewTask).where(
        ReviewTask.collection_task_id == collection_task_id))
    if existing is not None:
        return existing

    parses = session.scalars(select(ProductParse).where(
        ProductParse.task_id == collection_task_id)).all()
    if not parses:
        raise ReviewError("no AI parse results for this collection task; run parse first")
    completed = [p for p in parses if p.status == "completed" and p.result]
    if not completed:
        raise ReviewError("no completed AI parse results; cannot create review task")

    rt = ReviewTask(
        id=_uid("rt"), collection_task_id=collection_task_id,
        title=title or f"审核任务 {collection_task_id[:8]}",
        status="pending",
    )
    session.add(rt)
    session.flush()

    for p in completed:
        result = p.result or {}
        draft: dict[str, Any] = {}
        field_states: dict[str, Any] = {}
        for f in REVIEW_FIELDS:
            draft[f] = _field_value(result, f)
            field_states[f] = {
                "status": "pending",
                "high_risk": f in HIGH_RISK_FIELDS,
                "updated_at": None,
            }
        session.add(ProductReviewDraft(
            id=_uid("prd"),
            review_task_id=rt.id,
            task_id=collection_task_id,
            product_key=p.product_key,
            official_product_id=p.official_product_id,
            status="pending",
            ai_snapshot=result,
            ai_model=p.model,
            ai_prompt_version=p.prompt_version,
            latest_ai_result=result,
            latest_ai_model=p.model,
            latest_ai_at=p.finished_at or p.updated_at,
            draft=draft,
            field_states=field_states,
            conflicts=result.get("conflicts") or [],
            html_evidence=result.get("html_evidence"),
        ))
    _audit(session, actor, "review_task_created", rt.id,
           detail={"collection_task_id": collection_task_id,
                   "product_count": len(completed)})
    session.flush()
    return rt


def list_review_tasks(session: Session) -> list[dict[str, Any]]:
    tasks = session.scalars(
        select(ReviewTask).order_by(ReviewTask.created_at.desc())).all()
    out = []
    for t in tasks:
        rows = session.scalars(select(ProductReviewDraft).where(
            ProductReviewDraft.review_task_id == t.id)).all()
        out.append({
            "review_task_id": t.id,
            "collection_task_id": t.collection_task_id,
            "title": t.title,
            "status": t.status,
            "reviewer_id": t.reviewer_id,
            "published_version": t.published_version,
            "product_count": len(rows),
            "approved_count": sum(1 for r in rows if r.status == "approved"),
            "pending_count": sum(1 for r in rows if r.status in ("pending", "in_review")),
            "rejected_count": sum(1 for r in rows if r.status == "rejected"),
            "created_at": t.created_at.isoformat() if t.created_at else None,
            "updated_at": t.updated_at.isoformat() if t.updated_at else None,
        })
    return out


def get_review_task(session: Session, review_task_id: str) -> ReviewTask:
    rt = session.get(ReviewTask, review_task_id)
    if rt is None:
        raise ReviewError(f"review task not found: {review_task_id}")
    return rt


def get_draft(session: Session, review_task_id: str, product_key: str) -> ProductReviewDraft:
    d = session.scalar(select(ProductReviewDraft).where(
        ProductReviewDraft.review_task_id == review_task_id,
        ProductReviewDraft.product_key == product_key))
    if d is None:
        raise ReviewError(f"product draft not found: {product_key}")
    return d


def get_task_detail(session: Session, review_task_id: str) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    drafts = session.scalars(select(ProductReviewDraft).where(
        ProductReviewDraft.review_task_id == review_task_id).order_by(
        ProductReviewDraft.created_at)).all()
    products = []
    for d in drafts:
        products.append({
            "product_key": d.product_key,
            "official_product_id": d.official_product_id,
            "status": d.status,
            "name": (d.draft or {}).get("name"),
            "price_krw": (d.draft or {}).get("price_krw"),
            "needs_review_fields": [f for f, s in (d.field_states or {}).items()
                                    if (s or {}).get("status") == "pending"],
            "conflict_count": len(d.conflicts or []),
            "ai_model": d.ai_model,
            "ai_prompt_version": d.ai_prompt_version,
            "approved_at": d.approved_at.isoformat() if d.approved_at else None,
        })
    return {
        "review_task_id": rt.id,
        "collection_task_id": rt.collection_task_id,
        "title": rt.title,
        "status": rt.status,
        "reviewer_id": rt.reviewer_id,
        "reject_reason": rt.reject_reason,
        "published_version": rt.published_version,
        "published_at": rt.published_at.isoformat() if rt.published_at else None,
        "created_at": rt.created_at.isoformat() if rt.created_at else None,
        "products": products,
    }


def get_product_detail(session: Session, review_task_id: str,
                       product_key: str) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    d = get_draft(session, review_task_id, product_key)
    ct = session.get(CollectionTask, rt.collection_task_id)

    # 原始证据：官方图片与页面前提（只读）
    images: list[dict] = []
    detail_page_url = None
    if ct is not None and ct.result:
        for p in (ct.result.get("products") or []):
            if p.get("product_key") == product_key:
                detail_page_url = p.get("detail_page_url")
                for img in (p.get("images") or []):
                    images.append({
                        "index": img.get("index"),
                        "source_url": img.get("source_url"),
                        "sha256": img.get("sha256"),
                        "width": img.get("width"),
                        "height": img.get("height"),
                        "local_path": img.get("local_path"),
                    })

    # 最新 AI 结果（可能与首次快照不同；仅用于提示，不覆盖人工稿）
    latest = session.scalar(select(ProductParse).where(
        ProductParse.task_id == d.task_id,
        ProductParse.product_key == product_key))
    ai_changed = False
    if latest and latest.result and d.ai_snapshot:
        for f in REVIEW_FIELDS:
            if _field_value(latest.result, f) != _field_value(d.ai_snapshot, f):
                ai_changed = True
                break

    revisions = session.scalars(select(FieldRevision).where(
        FieldRevision.review_task_id == review_task_id,
        FieldRevision.product_key == product_key).order_by(
        FieldRevision.created_at)).all()

    return {
        "review_task_id": review_task_id,
        "product_key": product_key,
        "official_product_id": d.official_product_id,
        "status": d.status,
        "detail_page_url": detail_page_url,
        "images": images,
        "html_evidence": d.html_evidence,
        "ai_snapshot": _snapshot_view(d.ai_snapshot),
        "latest_ai": _snapshot_view(latest.result) if latest and latest.result else None,
        "ai_quality": _quality_view(d.ai_snapshot),
        "latest_ai_quality": _quality_view(latest.result) if latest and latest.result else None,
        "ai_changed_since_snapshot": ai_changed,
        "ai_model": d.ai_model,
        "ai_prompt_version": d.ai_prompt_version,
        "draft": d.draft,
        "field_states": d.field_states,
        "conflicts": d.conflicts or [],
        "high_risk_fields": HIGH_RISK_FIELDS,
        "review_fields": REVIEW_FIELDS,
        "revisions": [_revision_view(r) for r in revisions],
        "approved_at": d.approved_at.isoformat() if d.approved_at else None,
        "approved_by": d.approved_by,
        "reject_reason": d.reject_reason,
    }


def _snapshot_view(result: Optional[dict]) -> Optional[dict]:
    if not result:
        return None
    view: dict[str, Any] = {}
    for f in REVIEW_FIELDS:
        node = result.get(f)
        if isinstance(node, dict):
            view[f] = {
                "value": node.get("value"),
                "source": node.get("source"),
                "evidence": node.get("evidence"),
                "confidence": node.get("confidence"),
                "verification_status": node.get("verification_status"),
            }
        else:
            view[f] = {"value": node}
    view["model"] = result.get("model")
    view["prompt_version"] = result.get("prompt_version")
    view["parsed_at"] = result.get("parsed_at")
    view["needs_review"] = result.get("needs_review")
    return view


def _quality_view(result: Optional[dict]) -> Optional[dict]:
    """机器校验与数据质量摘要（只读展示，不参与审核写入）。"""
    if not isinstance(result, dict):
        return None
    field_errors: list[str] = []
    for name, node in result.items():
        if isinstance(node, dict):
            for err in (node.get("field_errors") or []):
                field_errors.append(f"{name}: {err}")
    return {
        "machine_check_status": result.get("machine_check_status"),
        "model_status": result.get("model_status"),
        "needs_review": bool(result.get("needs_review")),
        "validation_errors": list(result.get("validation_errors") or []),
        "field_errors": field_errors,
        "image_warnings": list(result.get("image_warnings") or []),
    }


def _revision_view(r: FieldRevision) -> dict[str, Any]:
    return {
        "id": r.id,
        "field_name": r.field_name,
        "action": r.action,
        "ai_original_value": r.ai_original_value,
        "previous_value": r.previous_value,
        "revised_value": r.revised_value,
        "correction_reason": r.correction_reason,
        "correction_category": r.correction_category,
        "evidence_reference": r.evidence_reference,
        "reviewer_id": r.reviewer_id,
        "model": r.model,
        "prompt_version": r.prompt_version,
        "created_at": r.created_at.isoformat() if r.created_at else None,
    }


# ---------------------------------------------------------------------------
# 字段确认 / 修订 / 标记无法核实
# ---------------------------------------------------------------------------
def save_field_decisions(session: Session, review_task_id: str, product_key: str,
                         decisions: list, reviewer: str) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    if rt.status in ("approved", "published"):
        raise ReviewError("review task already approved/published; cannot modify")
    d = get_draft(session, review_task_id, product_key)
    if d.status == "approved":
        raise ReviewError("product already approved; reopen before modifying")

    draft = dict(d.draft or {})
    states = {k: dict(v or {}) for k, v in (d.field_states or {}).items()}
    added = 0

    for dec in decisions:
        field = dec.field_name
        ai_val = _field_value(d.ai_snapshot, field)
        prev_val = draft.get(field)
        if dec.action == "confirm":
            new_val = prev_val
            status = "confirmed"
        elif dec.action == "revise":
            new_val = dec.value
            status = "revised"
            if dec.value is None and prev_val is not None:
                raise ReviewError(f"revise value for {field} must not be null")
        else:  # unverifiable
            new_val = None
            status = "unverifiable"

        session.add(FieldRevision(
            review_task_id=review_task_id, product_key=product_key,
            field_name=field, action=dec.action,
            ai_original_value=ai_val, previous_value=prev_val,
            revised_value=new_val,
            correction_reason=dec.reason,
            correction_category=dec.category,
            evidence_reference=dec.evidence_reference,
            reviewer_id=reviewer,
            model=d.latest_ai_model or d.ai_model,
            prompt_version=d.ai_prompt_version,
        ))
        draft[field] = new_val
        states[field] = {**states.get(field, {}), "status": status,
                         "high_risk": field in HIGH_RISK_FIELDS,
                         "updated_at": _now().isoformat()}
        added += 1

    d.draft = draft
    d.field_states = states
    if d.status == "pending":
        d.status = "in_review"
    if rt.status == "pending":
        rt.status = "in_review"
    _audit(session, reviewer, "fields_decided", review_task_id, product_key,
           detail={"count": added, "fields": [x.field_name for x in decisions]})
    session.flush()
    return {"product_key": product_key, "draft": draft,
            "field_states": states, "revisions_added": added}


# ---------------------------------------------------------------------------
# 商品审核
# ---------------------------------------------------------------------------
def approve_product(session: Session, review_task_id: str, product_key: str,
                    reviewer: str, note: Optional[str] = None) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    if rt.status in ("approved", "published"):
        raise ReviewError("review task already approved/published")
    d = get_draft(session, review_task_id, product_key)
    if d.status == "approved":
        raise ReviewError("product already approved")

    pending_high = [
        f for f in HIGH_RISK_FIELDS
        if ((d.field_states or {}).get(f) or {}).get("status") in (None, "pending")
    ]
    if pending_high:
        raise ReviewError(
            "high-risk fields must be reviewed before approval: "
            + ", ".join(pending_high))

    d.status = "approved"
    d.approved_at = _now()
    d.approved_by = reviewer
    d.reject_reason = None
    _audit(session, reviewer, "product_approved", review_task_id, product_key,
           detail={"note": note})
    session.flush()
    return {"product_key": product_key, "status": "approved"}


def reject_product(session: Session, review_task_id: str, product_key: str,
                   reviewer: str, reason: str) -> dict[str, Any]:
    get_review_task(session, review_task_id)
    d = get_draft(session, review_task_id, product_key)
    d.status = "rejected"
    d.rejected_at = _now()
    d.reject_reason = reason
    _audit(session, reviewer, "product_rejected", review_task_id, product_key,
           detail={"reason": reason})
    session.flush()
    return {"product_key": product_key, "status": "rejected"}


# ---------------------------------------------------------------------------
# 活动审核
# ---------------------------------------------------------------------------
def approve_task(session: Session, review_task_id: str, reviewer: str,
                 note: Optional[str] = None) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    if rt.status == "published":
        raise ReviewError("already published")
    drafts = session.scalars(select(ProductReviewDraft).where(
        ProductReviewDraft.review_task_id == review_task_id)).all()
    if not drafts:
        raise ReviewError("no products in review task")
    not_approved = [d.product_key for d in drafts if d.status != "approved"]
    if not_approved:
        raise ReviewError(
            "all products must be approved before approving the task: "
            + ", ".join(not_approved[:5]))

    rt.status = "approved"
    rt.reviewer_id = reviewer
    rt.approved_at = _now()
    rt.rejected_at = None
    rt.reject_reason = None
    _audit(session, reviewer, "task_approved", review_task_id, detail={"note": note})
    session.flush()
    return {"review_task_id": review_task_id, "status": "approved"}


def reject_task(session: Session, review_task_id: str, reviewer: str,
                reason: str) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    if rt.status == "published":
        raise ReviewError("published task must be unpublished before rejection")
    rt.status = "rejected"
    rt.reviewer_id = reviewer
    rt.rejected_at = _now()
    rt.reject_reason = reason
    _audit(session, reviewer, "task_rejected", review_task_id, detail={"reason": reason})
    session.flush()
    return {"review_task_id": review_task_id, "status": "rejected"}


# ---------------------------------------------------------------------------
# 发布 / 取消发布
# ---------------------------------------------------------------------------
def _build_publish_payload(d: ProductReviewDraft) -> dict[str, Any]:
    draft = d.draft or {}
    states = d.field_states or {}
    unknown_fields = [f for f in REVIEW_FIELDS
                      if (states.get(f) or {}).get("status") == "unverifiable"]
    evidence_ref = None
    if isinstance(d.html_evidence, dict):
        evidence_ref = d.html_evidence.get("source_hash")
    return {
        "product_key": d.product_key,
        "official_product_id": d.official_product_id,
        "name": draft.get("name"),
        "price_krw": draft.get("price_krw"),
        "package_contents": draft.get("package_contents"),
        "shown_variants": draft.get("shown_variants"),
        "random_attribute": draft.get("random_attribute"),
        "chinese_summary": draft.get("chinese_summary"),
        "material_size_spec": draft.get("material_size_spec"),
        "unknown_fields": unknown_fields,
        "human_review_status": "approved",
        "machine_check_status": d.ai_snapshot.get("machine_check_status")
        if isinstance(d.ai_snapshot, dict) else None,
        "ai_model": d.ai_model,
        "ai_prompt_version": d.ai_prompt_version,
        "evidence_hash": evidence_ref,
        "reviewed_at": d.approved_at.isoformat() if d.approved_at else None,
        "reviewed_by": d.approved_by,
        "source": "human_reviewed_draft",
    }


def publish_task(session: Session, review_task_id: str, reviewer: str) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    if rt.status != "approved":
        raise ReviewError(f"task must be approved before publishing (status={rt.status})")
    drafts = session.scalars(select(ProductReviewDraft).where(
        ProductReviewDraft.review_task_id == review_task_id)).all()

    # 门禁：高风险字段必须已处理（confirmed / revised / unverifiable），不能是 pending
    unresolved: list[str] = []
    for d in drafts:
        states = d.field_states or {}
        for f in HIGH_RISK_FIELDS:
            st = (states.get(f) or {}).get("status")
            if st in (None, "pending"):
                unresolved.append(f"{d.product_key}:{f}")
    if unresolved:
        raise ReviewError(
            "cannot publish: unresolved high-risk fields -> " + ", ".join(unresolved[:8]))

    next_version = (rt.published_version or 0) + 1
    for d in drafts:
        session.add(PublishedProduct(
            review_task_id=review_task_id,
            product_key=d.product_key,
            version=next_version,
            status="published",
            payload=_build_publish_payload(d),
            published_by=reviewer,
        ))
    rt.status = "published"
    rt.published_version = next_version
    rt.published_at = _now()
    _audit(session, reviewer, "task_published", review_task_id,
           detail={"version": next_version, "product_count": len(drafts)})
    session.flush()
    return {"review_task_id": review_task_id, "status": "published",
            "version": next_version, "product_count": len(drafts)}


def unpublish_task(session: Session, review_task_id: str, reviewer: str) -> dict[str, Any]:
    rt = get_review_task(session, review_task_id)
    if rt.status != "published":
        raise ReviewError(f"task is not published (status={rt.status})")
    rows = session.scalars(select(PublishedProduct).where(
        PublishedProduct.review_task_id == review_task_id,
        PublishedProduct.status == "published")).all()
    for row in rows:
        row.status = "unpublished"
        row.unpublished_at = _now()
    rt.status = "approved"
    _audit(session, reviewer, "task_unpublished", review_task_id,
           detail={"version": rt.published_version, "product_count": len(rows)})
    session.flush()
    return {"review_task_id": review_task_id, "status": "approved",
            "unpublished_version": rt.published_version}


def list_published(session: Session, review_task_id: Optional[str] = None) -> list[dict[str, Any]]:
    q = select(PublishedProduct).order_by(PublishedProduct.id.desc())
    if review_task_id:
        q = q.where(PublishedProduct.review_task_id == review_task_id)
    rows = session.scalars(q).all()
    return [{
        "id": r.id, "review_task_id": r.review_task_id, "product_key": r.product_key,
        "version": r.version, "status": r.status, "payload": r.payload,
        "published_by": r.published_by,
        "published_at": r.published_at.isoformat() if r.published_at else None,
        "unpublished_at": r.unpublished_at.isoformat() if r.unpublished_at else None,
    } for r in rows]


# ---------------------------------------------------------------------------
# 审计 / 纠错导出
# ---------------------------------------------------------------------------
def list_audit_logs(session: Session, review_task_id: Optional[str] = None) -> list[dict[str, Any]]:
    q = select(ReviewAuditLog).order_by(ReviewAuditLog.id.desc())
    if review_task_id:
        q = q.where(ReviewAuditLog.review_task_id == review_task_id)
    rows = session.scalars(q.limit(500)).all()
    return [{
        "id": r.id, "review_task_id": r.review_task_id, "product_key": r.product_key,
        "actor": r.actor, "action": r.action, "detail": r.detail,
        "created_at": r.created_at.isoformat() if r.created_at else None,
    } for r in rows]


def export_corrections(session: Session, review_task_id: Optional[str] = None) -> list[dict[str, Any]]:
    """导出纠错数据集：所有 revise / unverifiable 记录（含 AI 原值、人工新值、原因、模型版本）。"""
    q = select(FieldRevision).where(
        FieldRevision.action.in_(["revise", "unverifiable"])).order_by(
        FieldRevision.id)
    if review_task_id:
        q = q.where(FieldRevision.review_task_id == review_task_id)
    rows = session.scalars(q).all()
    return [{
        "review_task_id": r.review_task_id,
        "product_key": r.product_key,
        "field_name": r.field_name,
        "action": r.action,
        "ai_original_value": r.ai_original_value,
        "previous_value": r.previous_value,
        "revised_value": r.revised_value,
        "correction_reason": r.correction_reason,
        "correction_category": r.correction_category,
        "evidence_reference": r.evidence_reference,
        "reviewer_id": r.reviewer_id,
        "model": r.model,
        "prompt_version": r.prompt_version,
        "created_at": r.created_at.isoformat() if r.created_at else None,
    } for r in rows]
