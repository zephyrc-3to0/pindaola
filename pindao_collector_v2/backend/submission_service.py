"""官方活动链接投稿业务逻辑（纯服务层，不依赖 FastAPI）。

职责：
- 普通用户/管理员投稿的统一落库与去重（同一官方链接返回同一投稿编号）。
- 服务端限速与防滥用（按客户端指纹滑窗计数 + 最小提交间隔）。
- 管理员受理后创建/复用既有采集任务，不重新实现采集器。
- 投稿状态独立推导：不覆盖 collection_tasks.parse_status 等既有字段。

状态机：
submitted → accepted → collecting → parsing → ready_for_review → published
                              └→ failed            └→ rejected
被 rejected / failed 的链接允许重新投稿，复用同一投稿编号以避免重复消耗模型调用。
"""
from __future__ import annotations

import hashlib
import math
import re
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from urllib.parse import urlparse

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from pindao_collector import task_store
from pindao_collector.event_filter import classify_product_title
from pindao_collector.security import SecurityConfig, assert_safe_url

from .config import Settings
from .models import CollectionTask
from .review_models import ReviewAuditLog, ReviewTask
from .submission_models import EventSubmission
from .urlnorm import dedup_key, normalize_url

_SEC_CFG = SecurityConfig()

STATUSES = (
    "submitted", "accepted", "collecting", "parsing",
    "ready_for_review", "published", "rejected", "failed",
)


class SubmissionError(Exception):
    """业务校验失败；API 层按 status_code 转换。"""

    status_code = 409


class SubmissionNotFound(SubmissionError):
    status_code = 404


class SubmissionInvalid(SubmissionError):
    status_code = 400


class SubmissionConflict(SubmissionError):
    status_code = 409


class SubmissionRateLimited(SubmissionError):
    status_code = 429

    def __init__(self, message: str, retry_after: int):
        super().__init__(message)
        self.retry_after = retry_after


class SubmissionUnavailable(SubmissionError):
    status_code = 429


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:20]}"


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value else None


def _audit(session: Session, actor: str, action: str, detail: dict[str, Any]) -> None:
    """管理员动作写入既有追加式审计表；投稿自身状态另存 event_submissions。"""
    session.add(ReviewAuditLog(actor=actor, action=action, detail=detail))


def fingerprint_of(client_key: str) -> str:
    return hashlib.sha256((client_key or "unknown").encode("utf-8")).hexdigest()[:32]


def infer_source_type(url: str) -> str:
    host = (urlparse(url).hostname or "").lower()
    path = (urlparse(url).path or "").lower()
    if host in ("x.com", "twitter.com", "mobile.twitter.com"):
        return "official_post"
    if "list_thumb" in path:
        return "official_store_category"
    if re.search(r"/product/[^/]+/\d+", path):
        return "official_product"
    if "product" in path or "shop" in host:
        return "official_store_category"
    if "weverse" in host or "notice" in path:
        return "official_notice"
    return "official_post"


def validate_source_url(url: str) -> None:
    ok, reason = assert_safe_url(url, _SEC_CFG, resolve_dns=False)
    if ok:
        return
    host = (urlparse(url).hostname or "").lower()
    if "whitelist" in reason:
        raise SubmissionInvalid(
            f"暂不支持该网站：{host or '未知域名'}。"
            "目前仅支持 SMTOWN 商城、X / Weverse 官方账号等已登记官方来源。")
    raise SubmissionInvalid(f"链接不可用：{reason}")


# ---------------------------------------------------------------------------
# 限速
# ---------------------------------------------------------------------------
def _enforce_rate_limit(session: Session, fingerprint: str, settings: Settings) -> None:
    now = _now()
    latest = session.scalar(
        select(func.max(EventSubmission.created_at)).where(
            EventSubmission.client_fingerprint == fingerprint))
    if latest is not None:
        elapsed = (now - latest).total_seconds()
        if elapsed < settings.submission_rate_min_interval_seconds:
            wait = max(1, math.ceil(settings.submission_rate_min_interval_seconds - elapsed))
            raise SubmissionRateLimited(
                f"提交过于频繁，请 {wait} 秒后再试。", retry_after=wait)

    window_start = now - timedelta(seconds=settings.submission_rate_window_seconds)
    recent = session.scalar(
        select(func.count()).select_from(EventSubmission).where(
            EventSubmission.client_fingerprint == fingerprint,
            EventSubmission.created_at >= window_start))
    if recent is not None and recent >= settings.submission_rate_max:
        raise SubmissionRateLimited(
            "短时间内投稿次数过多，请稍后再试。",
            retry_after=settings.submission_rate_window_seconds)


# ---------------------------------------------------------------------------
# 投稿
# ---------------------------------------------------------------------------
def submit_event_link(
    session: Session,
    settings: Settings,
    *,
    source_url: str,
    event_name: Optional[str],
    group_name: Optional[str],
    note: Optional[str],
    submitter_kind: str,
    submitter_id: str,
    client_key: str,
    admin_note: Optional[str] = None,
) -> tuple[EventSubmission, bool]:
    """返回 (投稿, 是否重复)。重复投稿不新建记录、不触发采集或模型调用。"""
    url = (source_url or "").strip()
    validate_source_url(url)

    source_type = infer_source_type(url)
    normalized = normalize_url(url)
    key = dedup_key(url, source_type)
    fingerprint = fingerprint_of(client_key) if submitter_kind == "user" else None

    existing = session.scalar(
        select(EventSubmission).where(EventSubmission.dedup_key == key))
    if existing is not None:
        if existing.status in ("rejected", "failed"):
            # 允许被拒绝/采集失败后重新投稿；复用编号，保留原审计日志
            existing.source_url = url
            existing.normalized_url = normalized
            existing.source_type = source_type
            existing.event_name = event_name or existing.event_name
            existing.group_name = group_name or existing.group_name
            existing.note = note or existing.note
            existing.submitter_kind = submitter_kind
            existing.submitter_id = submitter_id
            existing.client_fingerprint = fingerprint or existing.client_fingerprint
            existing.status = "submitted"
            existing.reject_reason = None
            existing.admin_note = None
            existing.last_error = None
            existing.updated_at = _now()
            session.flush()
            return existing, False
        return existing, True

    if submitter_kind == "user":
        _enforce_rate_limit(session, fingerprint or "", settings)

    row = EventSubmission(
        id=_uid("sub"),
        source_url=url,
        normalized_url=normalized,
        dedup_key=key,
        source_type=source_type,
        event_name=(event_name or "").strip() or None,
        group_name=(group_name or "").strip() or None,
        note=(note or "").strip() or None,
        submitter_kind=submitter_kind,
        submitter_id=submitter_id,
        client_fingerprint=fingerprint,
        status="submitted",
        admin_note=admin_note,
    )
    session.add(row)
    session.flush()
    if submitter_kind == "admin":
        _audit(session, submitter_id, "submission_admin_created", {
            "submission_id": row.id,
            "source_url": row.source_url,
            "event_name": row.event_name,
        })
    return row, False


# ---------------------------------------------------------------------------
# 状态推导与序列化
# ---------------------------------------------------------------------------
def _loaded(session: Session, sub: EventSubmission) -> tuple[Optional[CollectionTask], Optional[ReviewTask]]:
    collection = session.get(CollectionTask, sub.collection_task_id) if sub.collection_task_id else None
    review = session.get(ReviewTask, sub.review_task_id) if sub.review_task_id else None
    return collection, review


def derive_status(sub: EventSubmission,
                  collection: Optional[CollectionTask],
                  review: Optional[ReviewTask]) -> str:
    if sub.status == "rejected":
        return "rejected"
    if review is not None and review.published_at is not None:
        return "published"
    if collection is None:
        return "submitted"
    cs = collection.collection_status
    if cs == "collecting":
        return "collecting"
    if cs == "queued":
        return "accepted"
    if cs == "failed":
        return "failed"
    # 采集完成 / 部分完成
    if review is not None:
        return "ready_for_review"
    ps = collection.parse_status
    if ps == "parsing":
        return "parsing"
    if ps in ("completed", "partial"):
        return "ready_for_review"
    if ps == "failed":
        return "failed"
    return "accepted"


def sync_submission(session: Session, sub: EventSubmission) -> str:
    collection, review = _loaded(session, sub)
    status = derive_status(sub, collection, review)
    if status != sub.status:
        sub.status = status
        sub.updated_at = _now()

    if collection is not None:
        if collection.collection_status in ("completed", "partial") and sub.collected_at is None:
            sub.collected_at = collection.finished_at or _now()
        if collection.parse_status in ("completed", "partial") and sub.parsed_at is None:
            sub.parsed_at = collection.parse_finished_at or _now()
        if status == "failed":
            sub.last_error = (collection.parse_error or collection.error or "采集或解析失败")[:1500]
        elif status != "rejected":
            sub.last_error = None
    if review is not None and review.published_at is not None:
        sub.published_at = review.published_at
    return status


def _public_status_detail(status: str, collection, sub) -> Optional[str]:
    """面向投稿人的状态说明：只描述流程阶段，不暴露内部任务 ID / 原始错误。"""
    if status == "collecting":
        return "正在采集官方页面。"
    if status == "parsing":
        return "采集已完成，AI 解析进行中。"
    if status == "ready_for_review":
        return "采集与 AI 解析已完成，等待管理员审核。"
    if status == "published":
        return "已发布，可在活动目录查看。"
    if status == "failed":
        return "采集或解析未成功，管理员可在活动收录管理中重试。"
    if status == "accepted" and collection is not None:
        if collection.collection_status == "completed" and collection.parse_status == "not_started":
            if collection.parse_error:
                return "采集已完成，但自动解析已暂停，等待管理员手动启动。"
            return "采集已完成，等待启动 AI 解析。"
    return None


def _public_error(status: str, error: Optional[str]) -> Optional[str]:
    """公开接口只返回可操作的原因分类，避免泄露内部路径、堆栈或供应商细节。"""
    if status != "failed":
        return None
    raw = error or ""
    text = raw.lower()
    if "model not configured" in text or "api key" in text:
        return "AI 解析服务未配置，请联系管理员配置模型密钥后重试。"
    if "x.com" in text or "twitter" in text or "无法访问" in raw or "贴文" in raw:
        return "官方 X 贴文无法访问，需管理员补充已确认的商城链接。"
    if "timeout" in text or "timed out" in text:
        return "官方站点响应超时，请稍后重试或补充商城链接。"
    if "whitelist" in text or "private" in text or "ssrf" in text:
        return "官方链接无法访问或不被支持。"
    if "no products" in text:
        return "未发现可采集的官方商品。"
    return "采集或解析失败，管理员正在处理。"


def serialize_submission(session: Session, sub: EventSubmission,
                         *, public: bool = False) -> dict[str, Any]:
    status = sync_submission(session, sub)
    collection, review = _loaded(session, sub)
    payload: dict[str, Any] = {
        "submission_id": sub.id,
        "status": status,
        "source_url": sub.source_url,
        "normalized_url": sub.normalized_url,
        "source_type": sub.source_type,
        "event_name": sub.event_name,
        "group_name": sub.group_name,
        "note": sub.note,
        "reject_reason": sub.reject_reason,
        "confirmed_category_url": sub.confirmed_category_url,
        "error": sub.last_error,
        "created_at": _iso(sub.created_at),
        "updated_at": _iso(sub.updated_at),
        "accepted_at": _iso(sub.accepted_at),
        "collected_at": _iso(sub.collected_at),
        "parsed_at": _iso(sub.parsed_at),
        "published_at": _iso(sub.published_at),
        "collection_task_id": sub.collection_task_id,
        "collection_status": collection.collection_status if collection else None,
        "parse_status": collection.parse_status if collection else None,
        "review_task_id": sub.review_task_id,
        "review_status": review.status if review else None,
        "published_version": review.published_version if review else None,
    }
    if not public:
        payload.update({
            "submitter_kind": sub.submitter_kind,
            "submitter_id": sub.submitter_id,
            "admin_note": sub.admin_note,
            # 管理员进度视图：直接来自采集/解析任务表的真实结果
            "collection_stats": collection.stats if collection else None,
            "parse_summary": collection.parse_stats if collection else None,
            "collection_error": collection.error if collection else None,
            "parse_error": collection.parse_error if collection else None,
        })
    else:
        # 数据最小化：不返回提交人、内部任务 ID、审核状态与原始错误
        payload["error"] = _public_error(status, sub.last_error)
        payload["status_detail"] = _public_status_detail(status, collection, sub)
        # 已发布时仅暴露公开活动 ID（与 /api/public/events 中一致），用于用户跳转活动页
        if status == "published" and review is not None:
            payload["published_event_id"] = review.id
        for key in ("normalized_url", "collection_task_id", "review_task_id",
                    "review_status", "published_version"):
            payload.pop(key, None)
    return payload


def get_submission(session: Session, submission_id: str) -> EventSubmission:
    row = session.get(EventSubmission, submission_id)
    if row is None:
        raise SubmissionNotFound(f"submission not found: {submission_id}")
    return row


def get_public_submissions(session: Session, ids: list[str]) -> list[dict[str, Any]]:
    rows = session.scalars(
        select(EventSubmission).where(EventSubmission.id.in_(ids))).all()
    by_id = {r.id: r for r in rows}
    return [serialize_submission(session, by_id[i], public=True)
            for i in ids if i in by_id]


def list_submissions(session: Session, *, status: Optional[str] = None,
                     limit: int = 200) -> list[dict[str, Any]]:
    rows = session.scalars(
        select(EventSubmission).order_by(EventSubmission.created_at.desc()).limit(limit)).all()
    items = [serialize_submission(session, r) for r in rows]
    if status:
        items = [item for item in items if item["status"] == status]
    return items


# ---------------------------------------------------------------------------
# 管理员操作
# ---------------------------------------------------------------------------
def _requeue_collection(task: CollectionTask, settings: Settings) -> None:
    if task.attempts >= task.max_attempts:
        raise SubmissionConflict(
            f"采集重试次数已用尽（{task.attempts}/{task.max_attempts}）")
    task.collection_status = "queued"
    task.error = None
    task.locked_by = None
    task.locked_at = None
    task.heartbeat_at = None
    task.started_at = None
    task.finished_at = None
    task.updated_at = _now()


def accept_submission(session: Session, settings: Settings,
                      sub: EventSubmission, actor: str) -> dict[str, Any]:
    sync_submission(session, sub)
    if sub.status == "published":
        raise SubmissionConflict("该投稿已发布，无需重复受理。")
    if sub.status == "rejected":
        raise SubmissionConflict("该投稿已被拒绝，需由投稿人重新提交。")

    task: Optional[CollectionTask] = None
    if sub.collection_task_id:
        task = session.get(CollectionTask, sub.collection_task_id)

    if task is None:
        key = dedup_key(sub.source_url, sub.source_type)
        task = session.scalar(
            select(CollectionTask).where(CollectionTask.dedup_key == key))
        if task is None:
            # 同一规范化 URL 可能已由旧来源类型创建过任务（历史数据兼容）
            task = session.scalar(
                select(CollectionTask)
                .where(CollectionTask.normalized_url == sub.normalized_url)
                .order_by(CollectionTask.created_at.desc())
                .limit(1))
        if task is None:
            active = session.scalar(
                select(func.count()).select_from(CollectionTask).where(
                    CollectionTask.collection_status.in_(["queued", "collecting"])))
            if active is not None and active >= settings.max_active_tasks:
                raise SubmissionUnavailable(
                    f"当前采集任务过多（上限 {settings.max_active_tasks}），请稍后再受理。")
            task = CollectionTask(
                id=uuid.uuid4().hex,
                source_url=sub.source_url,
                normalized_url=sub.normalized_url,
                dedup_key=key,
                source_type=sub.source_type,
                submitted_by=actor,
                confirmed_category_url=sub.confirmed_category_url,
                collection_status="queued",
                parse_status="not_started",
                max_attempts=settings.max_attempts,
                # 改动 5：把投稿的 event_name 写入 hints，作为发现阶段的过滤关键词默认值
                hints={"event_name": sub.event_name, "discovery_keyword": sub.event_name}
                      if sub.event_name else None,
            )
            session.add(task)
            session.flush()
            task.output_dir = str(task_store.task_dir(task.id, settings.output_root))
        sub.collection_task_id = task.id
    elif task.collection_status == "failed":
        _requeue_collection(task, settings)

    if sub.accepted_at is None:
        sub.accepted_at = _now()
    sub.last_error = None
    session.flush()
    _audit(session, actor, "submission_accepted", {
        "submission_id": sub.id,
        "collection_task_id": sub.collection_task_id,
        "collection_status": task.collection_status,
    })
    return serialize_submission(session, sub)


def reject_submission(session: Session, sub: EventSubmission, actor: str,
                      reason: str, admin_note: Optional[str] = None) -> dict[str, Any]:
    collection, _ = _loaded(session, sub)
    if sub.status == "published":
        raise SubmissionConflict("已发布的投稿不能直接拒绝，请先在审核工作台取消发布。")
    if collection is not None and collection.collection_status in ("queued", "collecting"):
        raise SubmissionConflict("采集任务正在进行中，无法拒绝；请等待采集结束后再处理。")
    if collection is not None and collection.parse_status == "parsing":
        raise SubmissionConflict("AI 解析正在进行中，无法拒绝。")
    sub.status = "rejected"
    sub.reject_reason = reason
    sub.admin_note = admin_note or sub.admin_note
    sub.updated_at = _now()
    _audit(session, actor, "submission_rejected", {
        "submission_id": sub.id,
        "reason": reason,
    })
    session.flush()
    return serialize_submission(session, sub)


def supplement_category_url(session: Session, settings: Settings,
                            sub: EventSubmission, url: str,
                            actor: str) -> dict[str, Any]:
    validate_source_url(url)
    if not sub.collection_task_id:
        raise SubmissionConflict("该投稿尚未受理，请先批准申请并创建采集任务。")
    task = session.get(CollectionTask, sub.collection_task_id)
    if task is None:
        raise SubmissionConflict("关联的采集任务不存在，请重新受理。")
    if task.collection_status not in ("failed", "queued", "collecting"):
        raise SubmissionConflict(
            f"采集状态为 {task.collection_status}，无需补充商城链接。")

    sub.confirmed_category_url = url
    task.confirmed_category_url = url
    sub.last_error = None
    if task.collection_status == "failed":
        _requeue_collection(task, settings)
    _audit(session, actor, "submission_supplement_url", {
        "submission_id": sub.id,
        "collection_task_id": task.id,
        "confirmed_category_url": url,
    })
    session.flush()
    return serialize_submission(session, sub)


def start_parse(session: Session, settings: Settings, sub: EventSubmission,
                actor: str, *, force: bool = False) -> dict[str, Any]:
    if not sub.collection_task_id:
        raise SubmissionConflict("该投稿尚未创建采集任务。")
    task = session.get(CollectionTask, sub.collection_task_id)
    if task is None:
        raise SubmissionConflict("关联的采集任务不存在。")
    if task.collection_status not in ("completed", "partial"):
        raise SubmissionConflict(
            f"采集尚未完成（当前 {task.collection_status}），不能启动 AI 解析。")

    from . import parse_worker  # 延迟导入，避免服务层加载解析依赖

    products = parse_worker._load_products(task, settings.output_root)
    if not products:
        raise SubmissionConflict("没有可解析的商品，无法启动 AI 解析。")
    queued = parse_worker.enqueue_parse_for_task(session, task, settings, reset=force)
    _audit(session, actor, "submission_parse_started", {
        "submission_id": sub.id,
        "collection_task_id": task.id,
        "queued": queued,
        "force": force,
    })
    session.flush()
    payload = serialize_submission(session, sub)
    payload["queued"] = queued
    return payload


def open_review(session: Session, sub: EventSubmission, actor: str) -> dict[str, Any]:
    if not sub.collection_task_id:
        raise SubmissionConflict("该投稿尚未创建采集任务。")
    task = session.get(CollectionTask, sub.collection_task_id)
    if task is None:
        raise SubmissionConflict("关联的采集任务不存在。")

    from .review_service import ReviewError, create_review_task

    try:
        rt = create_review_task(session, task.id,
                                sub.event_name or sub.group_name, actor)
    except ReviewError as exc:
        raise SubmissionConflict(str(exc)) from exc

    sub.review_task_id = rt.id
    _audit(session, actor, "submission_review_opened", {
        "submission_id": sub.id,
        "review_task_id": rt.id,
        "collection_task_id": task.id,
    })
    session.flush()
    return serialize_submission(session, sub)


# ---------------------------------------------------------------------------
# 改动 5：活动范围关键词调整 + 重算统计
# ---------------------------------------------------------------------------
def update_discovery_keyword(session: Session, settings: Settings,
                             sub: EventSubmission, keyword: str,
                             actor: str, admin_note: Optional[str] = None) -> dict[str, Any]:
    """管理员调整活动范围关键词，按新关键词重算所有商品的 filter_status 与 stats。

    复用已下载的图片（不重复下载）；只改变商品档位置换与统计快照。
    若任务尚未采集完成（无 result.products），只更新 keyword，待下次采集时生效。
    """
    if not sub.collection_task_id:
        raise SubmissionConflict("该投稿尚未创建采集任务。")
    task = session.get(CollectionTask, sub.collection_task_id)
    if task is None:
        raise SubmissionConflict("关联的采集任务不存在。")

    keyword = (keyword or "").strip()
    # 把关键词写进任务的 result.metadata（持久化，供下次采集复用）
    result = task.result or {}
    products = result.get("products") or []

    # 按新关键词重算 filter_status
    n_kept = n_pending = n_filtered = 0
    for p in products:
        if not isinstance(p, dict):
            continue
        name = p.get("name") or ""
        status = classify_product_title(name, keyword) if keyword else "kept"
        p["filter_status"] = status
        if status == "kept":
            n_kept += 1
        elif status == "pending_confirmation":
            n_pending += 1
        else:
            n_filtered += 1

    # 重算 stats（从实际 products 数据出发，禁止快照与实际不一致）
    stats = result.get("stats") or {}
    stats["discovered"] = len(products)
    stats["kept"] = n_kept
    stats["pending_confirmation"] = n_pending
    stats["filtered"] = n_filtered
    # with_images / images_missing / images_failed 从实际商品状态重算
    stats["with_images"] = sum(1 for p in products
                                if isinstance(p, dict) and p.get("status") == "images_ok")
    stats["images_missing"] = sum(1 for p in products
                                  if isinstance(p, dict) and p.get("status") == "images_missing")
    stats["images_failed"] = sum(1 for p in products
                                 if isinstance(p, dict) and p.get("status") == "images_failed")

    result["products"] = products
    result["stats"] = stats
    result["discovery_keyword"] = keyword or None
    task.result = result
    task.stats = stats
    task.updated_at = _now()
    # 同步更新 hints，让下次采集（如失败重跑）使用新关键词
    existing_hints = task.hints or {}
    task.hints = {
        **existing_hints,
        "event_name": existing_hints.get("event_name") or keyword,
        "discovery_keyword": keyword or existing_hints.get("event_name"),
    } if keyword else existing_hints

    # 同步投稿的 event_name（若管理员调整了关键词，建议同步展示）
    if keyword and not sub.event_name:
        sub.event_name = keyword
    elif keyword and keyword != (sub.event_name or ""):
        # 保留原 event_name，关键词单独存到 result.metadata
        pass

    _audit(session, actor, "submission_keyword_updated", {
        "submission_id": sub.id,
        "collection_task_id": task.id,
        "keyword": keyword,
        "kept": n_kept,
        "pending_confirmation": n_pending,
        "filtered": n_filtered,
        "admin_note": admin_note,
    })
    session.flush()
    payload = serialize_submission(session, sub)
    payload["discovery_keyword"] = keyword or None
    payload["kept"] = n_kept
    payload["pending_confirmation"] = n_pending
    payload["filtered"] = n_filtered
    return payload
