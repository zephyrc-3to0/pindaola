"""独立采集 worker：轮询 PostgreSQL 任务表并调用 pindao_collector.run_collection。

- 不依赖 FastAPI BackgroundTasks：独立进程，API 重启/退出不影响任务记录。
- 认领：SELECT ... FOR UPDATE SKIP LOCKED，保证同一任务不会被多个 worker 重复执行。
- 租约：collecting 任务带 heartbeat；worker 崩溃后心跳过期，其他 worker 可回收重跑
  （run_collection 自身基于 manifest 断点续采，已下载图片不会重下/清空）。
- 双状态：只写 collection_status，parse_status 永远不由采集流程改动。

用法：python -m backend.worker
"""
from __future__ import annotations

import threading
import time
import traceback
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import and_, or_, select
from sqlalchemy.engine import Engine

from pindao_collector import CollectionRequest, run_collection

from .config import Settings, get_settings
from .db import make_engine, session_scope
from .models import CollectionTask


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------------------
# 认领（原子，防多 worker 重复执行）
# ---------------------------------------------------------------------------
def claim_next_task(engine: Engine, worker_id: str, lease_seconds: int,
                    task_id: Optional[str] = None) -> Optional[str]:
    """认领一个可执行任务并置为 collecting。返回 task_id 或 None。

    task_id 非空时只认领指定任务，便于对一个投稿做定向推进（不影响队列顺序）。
    """
    stale_before = _utcnow() - timedelta(seconds=lease_seconds)
    with session_scope(engine) as session:
        conditions = [
            or_(
                CollectionTask.collection_status == "queued",
                and_(
                    CollectionTask.collection_status == "collecting",
                    CollectionTask.heartbeat_at < stale_before,  # 崩溃遗留的租约过期任务
                ),
            ),
            CollectionTask.attempts < CollectionTask.max_attempts,
        ]
        if task_id:
            conditions.append(CollectionTask.id == task_id)
        task = session.scalar(
            select(CollectionTask)
            .where(*conditions)
            .order_by(CollectionTask.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)  # 并发 worker 跳过已锁定行
        )
        if task is None:
            return None
        task.collection_status = "collecting"
        task.locked_by = worker_id
        task.locked_at = _utcnow()
        task.heartbeat_at = _utcnow()
        task.started_at = _utcnow()
        task.finished_at = None
        task.error = None
        task.attempts += 1
        return task.id


# ---------------------------------------------------------------------------
# 心跳（采集期间续租，崩溃后心跳自然过期 -> 可被回收）
# ---------------------------------------------------------------------------
def _heartbeat_loop(engine: Engine, task_id: str, stop: threading.Event, interval: float) -> None:
    while not stop.wait(interval):
        try:
            with session_scope(engine) as session:
                task = session.get(CollectionTask, task_id)
                if task is not None:
                    task.heartbeat_at = _utcnow()
        except Exception:
            pass  # 心跳失败不中断采集；租约过期后由恢复机制兜底


# ---------------------------------------------------------------------------
# 采集完成 → 自动衔接 AI 解析（幂等 + 预算控制）
# ---------------------------------------------------------------------------
def maybe_enqueue_parse_after_collection(session, task: CollectionTask,
                                         settings: Settings) -> int:
    """采集成功后自动登记解析任务。返回本次新入队数量。

    - 只在任务从未启动过解析时自动入队，避免 worker 重启/重复采集反复消耗模型额度；
    - 商品数超过 auto_parse_max_products 时跳过并写明原因，由管理员手动启动；
    - 只入队，不自动审核、不自动发布。
    """
    from . import parse_worker

    if not settings.auto_parse_enabled:
        return 0
    if task.collection_status not in ("completed", "partial"):
        return 0
    if task.parse_status != "not_started" or task.parse_started_at is not None:
        return 0

    products = parse_worker._load_products(task, settings.output_root)
    if not products:
        task.parse_error = "采集完成但没有可解析的商品，未自动启动 AI 解析。"
        return 0
    if len(products) > settings.auto_parse_max_products:
        task.parse_error = (
            f"商品数量 {len(products)} 超过自动解析上限 "
            f"{settings.auto_parse_max_products}，已跳过自动解析，需管理员手动启动。")
        return 0

    queued = parse_worker.enqueue_parse_for_task(session, task, settings)
    if queued:
        task.parse_error = None
    return queued


# ---------------------------------------------------------------------------
# 执行
# ---------------------------------------------------------------------------
def _build_request(task: CollectionTask, settings: Settings) -> CollectionRequest:
    request = CollectionRequest(**task.to_request_dict())
    if not settings.collection_headless:
        # 任务未显式指定时，按部署环境降级为有头 Chromium（无 chrome-headless-shell 时必需）
        from pindao_collector.contract import CollectionOptions
        options = (request.options or CollectionOptions()).model_copy(
            update={"headless": False})
        request = request.model_copy(update={"options": options})
    return request


def process_task(engine: Engine, settings: Settings, task_id: str) -> None:
    stop = threading.Event()
    hb = threading.Thread(
        target=_heartbeat_loop,
        args=(engine, task_id, stop, settings.heartbeat_interval_seconds),
        daemon=True,
    )
    hb.start()
    try:
        with session_scope(engine) as session:
            request = _build_request(session.get(CollectionTask, task_id), settings)

        # 真实采集（长耗时，独立 worker 进程执行，不阻塞 API）
        result = run_collection(request, output_root=settings.output_root)

        with session_scope(engine) as session:
            task = session.get(CollectionTask, task_id)
            task.result = result.model_dump(mode="json")
            task.stats = dict(result.stats or {})
            task.output_dir = result.output_dir
            task.collection_status = result.status  # completed / partial / failed
            if result.status == "failed":
                reasons = list(result.errors or []) + list(result.discovery_notes or [])
                task.error = ("; ".join(reasons) or "collection failed")[:1500]
            else:
                task.error = ("; ".join(result.errors or []) or None)
                if task.error:
                    task.error = task.error[:1500]
            # 注意：绝不把采集完成标记为 AI 解析完成，parse_status 由解析流程更新
            if result.status in ("completed", "partial"):
                try:
                    maybe_enqueue_parse_after_collection(session, task, settings)
                except Exception as exc:  # 自动衔接失败不影响已完成的采集结果
                    task.parse_error = f"自动入队解析失败：{type(exc).__name__}: {exc}"[:2000]
                    traceback.print_exc()
    except Exception as e:
        with session_scope(engine) as session:
            task = session.get(CollectionTask, task_id)
            task.collection_status = "failed"
            task.error = f"{type(e).__name__}: {e}"[:1500]
        traceback.print_exc()
    finally:
        stop.set()
        hb.join(timeout=2)
        with session_scope(engine) as session:
            task = session.get(CollectionTask, task_id)
            task.locked_by = None
            task.locked_at = None
            task.heartbeat_at = None
            task.finished_at = _utcnow()


def run_once(engine: Engine, settings: Settings, worker_id: Optional[str] = None,
             task_id: Optional[str] = None) -> Optional[str]:
    """认领并执行一个任务。返回执行的 task_id；没有可执行任务返回 None。"""
    worker_id = worker_id or settings.worker_id
    task_id = claim_next_task(engine, worker_id, settings.lease_seconds, task_id=task_id)
    if task_id is None:
        return None
    process_task(engine, settings, task_id)
    return task_id


def main() -> None:
    settings = get_settings()
    engine = make_engine(settings.database_url)
    print(f"[worker] id={settings.worker_id} poll={settings.poll_interval_seconds}s "
          f"lease={settings.lease_seconds}s output={settings.output_root}", flush=True)
    try:
        while True:
            did = run_once(engine, settings)
            if did is None:
                time.sleep(settings.poll_interval_seconds)
            else:
                print(f"[worker] finished task {did}", flush=True)
    except KeyboardInterrupt:
        print("[worker] stopped", flush=True)


if __name__ == "__main__":
    main()
