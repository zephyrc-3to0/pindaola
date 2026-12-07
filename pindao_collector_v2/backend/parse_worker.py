"""独立解析 worker：轮询 product_parses 表，调用 pindao_parser 解析单商品。

- 与采集 worker 完全独立：只写 product_parses / parse_attempts 与 collection_tasks 的
  parse_* 汇总列，绝不改动 collection_tasks.result（解析失败不清空采集结果）。
- 认领：SELECT ... FOR UPDATE SKIP LOCKED，同一商品不会被多 worker 重复解析。
- 租约：parsing 行带 heartbeat；崩溃后心跳过期可被回收重跑。
- 模型未配置：get_model_client 抛 ModelNotConfigured -> 商品标记 blocked，
  绝不伪造解析成功（满足"未配置不得伪造成功"）。
- 单商品重试：API 把对应行重置为 queued 即可，worker 下次轮询认领。
- 成本控制：parse_max_cost_per_task > 0 时，累计成本超阈值后剩余商品标记 blocked。

用法：python -m backend.parse_worker
"""
from __future__ import annotations

import threading
import time
import traceback
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import and_, func, or_, select
from sqlalchemy.engine import Engine

from pindao_collector import task_store
from pindao_parser import (
    PROMPT_VERSION,
    InvalidModelOutput,
    ModelCallError,
    ModelClient,
    ModelNotConfigured,
    get_model_client,
    parse_product,
    validate_task_products,
)
from pindao_parser.schemas import ParsedProduct

from .config import Settings, get_settings
from .db import make_engine, session_scope
from .models import CollectionTask
from .parse_models import ParseAttempt, ProductParse


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------------------
# 读取采集结果（不修改）
# ---------------------------------------------------------------------------
def _load_products(task: CollectionTask, output_root: str) -> list[dict]:
    """返回该任务采集到的商品 dict 列表（优先读库内 result，兜底读磁盘 manifest）。"""
    result = task.result
    if not result:
        result = task_store.load_manifest(task.id, output_root)
    if not result:
        return []
    products = result.get("products") or []
    return [p for p in products if isinstance(p, dict)]


def _product_field(product: dict, key: str):
    return product.get(key)


# ---------------------------------------------------------------------------
# 证据门禁（改动 6 修复 · 防烧额度）
# ---------------------------------------------------------------------------
def _product_info_available(product: dict, output_root: str) -> bool:
    """校验商品的 product_info.json 存在且可读。缺失时返回 False（跳过模型调用）。"""
    path = product.get("product_info_path")
    if not path:
        return False
    try:
        from pathlib import Path
        p = Path(path)
        if not p.exists():
            return False
        # 可读且能解析 JSON
        import json
        data = json.loads(p.read_text(encoding="utf-8"))
        return bool(data.get("fields"))
    except Exception:
        return False


# ---------------------------------------------------------------------------
# 入队：把任务的商品登记为待解析（支持单商品重试 / 全量重置）
# ---------------------------------------------------------------------------
def enqueue_parse_for_task(
    session,
    task: CollectionTask,
    settings: Settings,
    *,
    reset: bool = False,
    only_keys: Optional[set[str]] = None,
) -> int:
    """为 task 的商品创建/重置 product_parses 行。返回本次新入队数量。"""
    products = _load_products(task, settings.output_root)
    queued = 0
    for product in products:
        pkey = _product_field(product, "product_key")
        if not pkey:
            continue
        if only_keys is not None and pkey not in only_keys:
            continue
        row = session.scalar(
            select(ProductParse).where(
                ProductParse.task_id == task.id,
                ProductParse.product_key == pkey,
            )
        )
        if row is None:
            row = ProductParse(
                id=uuid.uuid4().hex,
                task_id=task.id,
                product_key=pkey,
                official_product_id=_product_field(product, "official_product_id"),
                status="queued",
                max_attempts=settings.parse_max_attempts,
            )
            session.add(row)
            queued += 1
            continue
        if reset:
            if row.status != "parsing":  # 不打断正在进行的解析
                row.status = "queued"
                row.error = None
                row.locked_by = None
                row.heartbeat_at = None
                queued += 1
        elif row.status in ("failed", "blocked", "not_started"):
            row.status = "queued"
            row.error = None
            queued += 1
        # completed / parsing / queued 保持不动（幂等）

    if queued > 0:
        task.parse_status = "parsing"
        if task.parse_started_at is None:
            task.parse_started_at = _utcnow()
        task.parse_finished_at = None
        task.parse_error = None
        # 入队后立即生成真实汇总，管理员视图无需等待首个商品解析完成
        rows = session.scalars(
            select(ProductParse).where(ProductParse.task_id == task.id)).all()
        task.parse_stats = _parse_summary(rows)
    return queued


def _parse_summary(rows) -> dict:
    """按 product_parses 行聚合任务级解析统计（入队与完成时共用）。"""
    total = len(rows)
    return {
        "total": total,
        "completed": sum(1 for r in rows if r.status == "completed"),
        "failed": sum(1 for r in rows if r.status == "failed"),
        "blocked": sum(1 for r in rows if r.status == "blocked"),
        "parsing": sum(1 for r in rows if r.status == "parsing"),
        "queued": sum(1 for r in rows if r.status in ("queued", "not_started")),
        "input_tokens": sum(r.input_tokens for r in rows),
        "output_tokens": sum(r.output_tokens for r in rows),
        "cost_estimate": round(sum(r.cost_estimate for r in rows), 6),
        "model": next((r.model for r in rows if r.model), None),
        "prompt_version": next((r.prompt_version for r in rows if r.prompt_version), None),
    }


# ---------------------------------------------------------------------------
# 认领（原子，防多 worker 重复）
# ---------------------------------------------------------------------------
def claim_next_product_parse(
    engine: Engine, worker_id: str, lease_seconds: int
) -> Optional[str]:
    stale_before = _utcnow() - timedelta(seconds=lease_seconds)
    with session_scope(engine) as session:
        row = session.scalar(
            select(ProductParse)
            .where(
                or_(
                    ProductParse.status == "queued",
                    and_(
                        ProductParse.status == "parsing",
                        ProductParse.heartbeat_at < stale_before,
                    ),
                ),
                ProductParse.attempts < ProductParse.max_attempts,
            )
            .order_by(ProductParse.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if row is None:
            return None
        row.status = "parsing"
        row.locked_by = worker_id
        row.locked_at = _utcnow()
        row.heartbeat_at = _utcnow()
        row.started_at = _utcnow()
        row.attempts += 1
        return row.id


def _heartbeat_loop(engine: Engine, parse_id: str, stop: threading.Event, interval: float) -> None:
    while not stop.wait(interval):
        try:
            with session_scope(engine) as session:
                row = session.get(ProductParse, parse_id)
                if row is not None:
                    row.heartbeat_at = _utcnow()
        except Exception:
            pass


def _record_attempt(
    session,
    row: ProductParse,
    status: str,
    *,
    model: Optional[str] = None,
    prompt_version: Optional[str] = None,
    input_tokens: int = 0,
    output_tokens: int = 0,
    cost_estimate: float = 0.0,
    error: Optional[str] = None,
    excerpt: Optional[str] = None,
) -> None:
    session.add(ParseAttempt(
        product_parse_id=row.id,
        task_id=row.task_id,
        product_key=row.product_key,
        model=model,
        prompt_version=prompt_version,
        status=status,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        cost_estimate=cost_estimate,
        error=error[:2000] if error else None,
        response_excerpt=excerpt[:2000] if excerpt else None,
    ))


def _task_cost_so_far(session, task_id: str) -> float:
    total = session.scalar(
        select(func.coalesce(func.sum(ProductParse.cost_estimate), 0.0))
        .where(ProductParse.task_id == task_id)
    )
    return float(total or 0.0)


# ---------------------------------------------------------------------------
# 执行单商品解析
# ---------------------------------------------------------------------------
def process_product_parse(
    engine: Engine,
    settings: Settings,
    parse_id: str,
    model_client: Optional[ModelClient] = None,
) -> None:
    stop = threading.Event()
    hb = threading.Thread(
        target=_heartbeat_loop,
        args=(engine, parse_id, stop, settings.parse_heartbeat_interval_seconds),
        daemon=True,
    )
    hb.start()
    client = model_client
    try:
        with session_scope(engine) as session:
            row = session.get(ProductParse, parse_id)
            if row is None:
                return
            task = session.get(CollectionTask, row.task_id)
            if task is None:
                row.status = "failed"
                row.error = "parent task not found"
                return
            products = _load_products(task, settings.output_root)
            product = next((p for p in products
                            if _product_field(p, "product_key") == row.product_key), None)
            if product is None:
                row.status = "failed"
                row.error = f"product not found in collection result: {row.product_key}"
                _record_attempt(session, row, "failed", error=row.error)
                return

            # 证据门禁（改动 6 修复）：product_info.json 缺失则跳过模型调用，标记 evidence_missing
            if not _product_info_available(product, settings.output_root):
                row.status = "blocked"
                row.error = "evidence_missing: product_info.json not available"
                row.model = settings.parse_model
                row.prompt_version = PROMPT_VERSION
                _record_attempt(session, row, "blocked", model=settings.parse_model,
                                prompt_version=PROMPT_VERSION, error=row.error)
                return

            # 成本上限：超限则不调用模型，直接 blocked
            cap = settings.parse_max_cost_per_task
            if cap and cap > 0:
                spent = _task_cost_so_far(session, task.id)
                if spent >= cap:
                    row.status = "blocked"
                    row.error = f"cost cap reached ({spent:.6f} >= {cap})"
                    row.model = settings.parse_model
                    row.prompt_version = PROMPT_VERSION
                    _record_attempt(session, row, "blocked", model=settings.parse_model,
                                    prompt_version=PROMPT_VERSION, error=row.error)
                    return

            # 获取模型客户端（未配置 -> blocked，不伪造成功）
            if client is None:
                try:
                    client = get_model_client()
                except ModelNotConfigured as e:
                    row.status = "blocked"
                    row.error = f"model not configured: {e}"
                    row.model = settings.parse_model
                    row.prompt_version = PROMPT_VERSION
                    _record_attempt(session, row, "blocked", model=settings.parse_model,
                                    prompt_version=PROMPT_VERSION, error=row.error)
                    return

        # 解析（长耗时，独立进程）
        parsed = parse_product(
            product, client,
            task_id=row.task_id,
            model_name=settings.parse_model,
            prompt_version=PROMPT_VERSION,
            max_source_images=settings.parse_max_source_images,
            max_tiles=settings.parse_max_tiles,
            tile_height=settings.parse_tile_height,
            tile_overlap=settings.parse_tile_overlap,
            tile_max_width=settings.parse_tile_max_width,
            tile_min_width=settings.parse_tile_min_width,
            tile_max_height=settings.parse_tile_max_height,
        )

        # 任务级去重校验：同一任务内 official_product_id 不得重复
        with session_scope(engine) as session:
            row = session.get(ProductParse, parse_id)
            dup = _check_duplicate_oid(session, row.task_id, row.product_key,
                                       parsed.official_product_id)
            if dup:
                parsed.validation_errors.append(
                    f"duplicate official_product_id with {dup}")
                for f in ("name", "price_krw"):
                    pf = getattr(parsed, f)
                    if pf.verification_status == "confirmed":
                        pf.verification_status = "conflict"
                        pf.field_errors.append("duplicate official_product_id")
            row.result = parsed.model_dump(mode="json")
            row.status = parsed.overall_status  # completed / failed
            row.model = parsed.model
            row.prompt_version = parsed.prompt_version
            row.input_tokens = parsed.input_tokens
            row.output_tokens = parsed.output_tokens
            row.cost_estimate = parsed.cost_estimate
            row.error = ("; ".join(parsed.validation_errors) or None)
            if row.error:
                row.error = row.error[:2000]
            _record_attempt(
                session, row, "success",
                model=parsed.model, prompt_version=parsed.prompt_version,
                input_tokens=parsed.input_tokens, output_tokens=parsed.output_tokens,
                cost_estimate=parsed.cost_estimate,
                excerpt=parsed.raw_response_excerpt,
            )

            # M1.1 修复 A（Plan A）：解析回写同步未发布草稿
            # 重新解析后 ProductParse.result 更新了，但 ProductReviewDraft 的
            # ai_snapshot 不更新 -> 前端只显示徽章不渲染新值。
            # 此处同步 latest_ai_* 字段（仅未发布草稿，已发布/已批准不动）。
            if parsed.overall_status == "completed":
                _sync_draft_latest_ai(session, row.task_id, row.product_key,
                                      row.result, row.model, row.prompt_version,
                                      row.finished_at)

    except (ModelCallError, InvalidModelOutput) as e:
        with session_scope(engine) as session:
            row = session.get(ProductParse, parse_id)
            if row is not None:
                exhausted = row.attempts >= row.max_attempts
                row.status = "failed"
                row.error = f"{type(e).__name__}: {e}"[:2000]
                _record_attempt(session, row, "failed", error=row.error)
                if not exhausted:
                    # 留待下次认领重试（保持 failed 但 attempts 已增）
                    pass
        traceback.print_exc()
    except Exception as e:
        with session_scope(engine) as session:
            row = session.get(ProductParse, parse_id)
            if row is not None:
                row.status = "failed"
                row.error = f"{type(e).__name__}: {e}"[:2000]
                _record_attempt(session, row, "failed", error=row.error)
        traceback.print_exc()
    finally:
        stop.set()
        hb.join(timeout=2)
        with session_scope(engine) as session:
            row = session.get(ProductParse, parse_id)
            if row is not None:
                row.locked_by = None
                row.locked_at = None
                row.heartbeat_at = None
                row.finished_at = _utcnow()
                task_id = row.task_id
            else:
                task_id = None
        if task_id:
            _update_task_parse_status(engine, task_id)


def _sync_draft_latest_ai(
    session,
    task_id: str,
    product_key: str,
    result: dict,
    model: Optional[str],
    prompt_version: Optional[str],
    finished_at,
) -> int:
    """M1.1 修复 A（Plan A）：解析完成后同步未发布草稿的 latest_ai_* 字段。

    只更新 latest_ai_result / latest_ai_model / latest_ai_at（供审核台展示最新 AI 值），
    不覆盖 ai_snapshot（首次快照，审计用）和 draft（人工已确认/修订的值）。
    已批准（approved）或已发布（published）的草稿不动。

    返回同步的草稿数。
    """
    from .review_models import ProductReviewDraft
    drafts = session.scalars(
        select(ProductReviewDraft).where(
            ProductReviewDraft.task_id == task_id,
            ProductReviewDraft.product_key == product_key,
            ProductReviewDraft.status.in_(["pending", "in_review"]),
        )
    ).all()
    for d in drafts:
        d.latest_ai_result = result
        d.latest_ai_model = model
        d.latest_ai_at = finished_at
    return len(drafts)


def _check_duplicate_oid(session, task_id: str, self_key: str, oid) -> Optional[str]:
    if not oid:
        return None
    other = session.scalar(
        select(ProductParse).where(
            ProductParse.task_id == task_id,
            ProductParse.product_key != self_key,
            ProductParse.status == "completed",
            ProductParse.official_product_id == oid,
        ).limit(1)
    )
    return other.product_key if other else None


# ---------------------------------------------------------------------------
# 任务级汇总
# ---------------------------------------------------------------------------
def _update_task_parse_status(engine: Engine, task_id: str) -> None:
    with session_scope(engine) as session:
        task = session.get(CollectionTask, task_id)
        if task is None:
            return
        rows = session.scalars(
            select(ProductParse).where(ProductParse.task_id == task_id)
        ).all()
        summary = _parse_summary(rows)
        total = summary["total"]
        n_completed = summary["completed"]
        n_parsing = summary["parsing"]
        n_queued = summary["queued"]

        if total == 0:
            new_status = "not_started"
        elif n_parsing > 0 or n_queued > 0:
            new_status = "parsing"
        elif n_completed == total:
            new_status = "completed"
        elif n_completed > 0:
            new_status = "partial"
        else:
            new_status = "failed"
        task.parse_status = new_status
        task.parse_stats = summary
        if new_status in ("completed", "partial", "failed"):
            task.parse_finished_at = _utcnow()
        # 汇总失败原因
        fails = [r.error for r in rows
                 if r.status in ("failed", "blocked") and r.error]
        task.parse_error = ("; ".join(fails) or None)
        if task.parse_error:
            task.parse_error = task.parse_error[:2000]
        # 任务级重复 ID 校验
        completed = [ParsedProduct(**r.result) for r in rows
                     if r.status == "completed" and r.result]
        dup_errors = validate_task_products(completed)
        if dup_errors:
            existing = task.parse_error or ""
            task.parse_error = (existing + ("; " if existing else "")
                                + "; ".join(dup_errors))[:2000]


# ---------------------------------------------------------------------------
# 轮询入口
# ---------------------------------------------------------------------------
def run_once(
    engine: Engine, settings: Settings,
    worker_id: Optional[str] = None,
    model_client: Optional[ModelClient] = None,
) -> Optional[str]:
    worker_id = worker_id or settings.worker_id
    parse_id = claim_next_product_parse(engine, worker_id, settings.parse_lease_seconds)
    if parse_id is None:
        return None
    process_product_parse(engine, settings, parse_id, model_client=model_client)
    return parse_id


def main() -> None:
    settings = get_settings()
    engine = make_engine(settings.database_url)
    print(f"[parse-worker] id={settings.worker_id} poll={settings.parse_poll_interval_seconds}s "
          f"lease={settings.parse_lease_seconds}s model={settings.parse_model} "
          f"max_tiles={settings.parse_max_tiles} tile_h={settings.parse_tile_height} "
          f"cost_cap={settings.parse_max_cost_per_task}",
          flush=True)
    try:
        while True:
            did = run_once(engine, settings)
            if did is None:
                time.sleep(settings.parse_poll_interval_seconds)
            else:
                print(f"[parse-worker] finished parse {did}", flush=True)
                if settings.parse_min_interval_seconds > 0:
                    time.sleep(settings.parse_min_interval_seconds)
    except KeyboardInterrupt:
        print("[parse-worker] stopped", flush=True)


if __name__ == "__main__":
    main()
