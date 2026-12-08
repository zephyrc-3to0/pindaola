"""FastAPI 应用：采集任务提交 / 查询 / 结果 / 重试 / 健康检查。

仅监听本地地址（uvicorn --host 127.0.0.1）。任务执行由独立 worker 进程完成，
API 进程只做 DB 读写，不阻塞、不依赖 BackgroundTasks。
"""
from __future__ import annotations

import os
import uuid
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from pindao_collector.contract import CollectionResult
from pindao_collector import task_store
from pindao_collector.security import SecurityConfig, assert_safe_url

from .config import Settings, get_settings
from .db import make_engine, session_scope
from .migrate import run_migrations
from .models import CollectionTask
from .schemas import (
    CreateTaskRequest,
    HealthResponse,
    RetryTaskRequest,
    TaskResponse,
)
from .urlnorm import dedup_key, normalize_url
from .parse_models import ParseAttempt, ProductParse
from . import parse_worker
from .review_api import create_review_router
from .public_api import create_public_router
from .submission_api import create_admin_submission_router, create_submission_router
from .platform_public_api import create_platform_public_router
from .platform_admin_api import create_platform_admin_router
from .auth import require_admin
from pindao_parser import PROMPT_VERSION

_SEC_CFG = SecurityConfig()


def get_principal() -> dict:
    """认证/权限边界占位：本地开发固定主体。

    未来接入真实用户认证时，仅需替换此依赖（校验 token、返回用户与角色），
    路由层无需改动；服务端权限校验也应在此集中实施。
    """
    return {"sub": "local-dev", "roles": ["local"]}


def _validate_url(url: str, field: str = "source_url") -> None:
    """提交期校验：HTTPS + 域名白名单 + 字面量私有地址（免 DNS）。

    DNS 级 SSRF 与跳转校验由 worker 在真实采集时再次执行（见 discover/security）。
    """
    ok, reason = assert_safe_url(url, _SEC_CFG, resolve_dns=False)
    if not ok:
        raise HTTPException(status_code=400, detail=f"invalid {field}: {reason}")


def _get_task_or_404(session: Session, task_id: str) -> CollectionTask:
    task = session.get(CollectionTask, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail=f"task not found: {task_id}")
    return task


def create_app() -> FastAPI:
    settings: Settings = get_settings()
    engine = make_engine(settings.database_url)
    run_migrations(engine)  # 幂等，确保表结构存在

    app = FastAPI(
        title="拼到啦 采集服务（阶段 1B · 本地）",
        version="0.2.0",
        description="采集任务 API。采集状态与 AI 解析状态分离；执行由独立 worker 完成。",
    )
    app.state.engine = engine
    app.state.settings = settings

    # 阶段 3：本地开发允许 React（vite dev server）跨域访问审核 API；仅本机来源。
    # 阶段 5（上线）：生产来源通过环境变量 PINDAO_CORS_ORIGINS 注入（逗号分隔），
    # 未设置时行为与原配置一致（仅放行 localhost / 127.0.0.1）。
    cors_origins = os.environ.get("PINDAO_CORS_ORIGINS", "")
    allow_origins = [o.strip() for o in cors_origins.split(",") if o.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=allow_origins,
        allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?",
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "X-Admin-Token"],
    )

    # 阶段 3：管理员审核 API（全部需要 X-Admin-Token 服务端鉴权）
    app.include_router(create_review_router())
    # 阶段 4：公开只读目录 API（不需要鉴权，但只读已发布版本）
    app.include_router(create_public_router())
    # 阶段 4.2：官方活动投稿（公开投稿 + 管理员收录管理）
    app.include_router(create_submission_router())
    app.include_router(create_admin_submission_router())
    # M1.2：平台报价公开读取（只返回已发布版本快照）
    app.include_router(create_platform_public_router())
    # M1.4：平台报价管理员发布接口
    app.include_router(create_platform_admin_router())
    # M2：自然语言理解层（公开解析端点，限流）
    from .nlu_api import create_nlu_router
    app.include_router(create_nlu_router())

    # ------------------------------------------------------------------
    @app.get("/health", response_model=HealthResponse, tags=["meta"])
    def health() -> HealthResponse:
        try:
            with engine.connect() as conn:
                conn.exec_driver_sql("SELECT 1")
        except Exception as e:
            raise HTTPException(status_code=503, detail=f"db unavailable: {e}") from e
        return HealthResponse(status="ok", db="ok", time=datetime.now(timezone.utc))

    # ------------------------------------------------------------------
    @app.post("/api/collection-tasks", response_model=TaskResponse,
              status_code=201, tags=["collection-tasks"])
    def create_task(body: CreateTaskRequest, response: Response,
                    principal: dict = Depends(require_admin)) -> TaskResponse:
        _validate_url(body.source_url)
        if body.confirmed_category_url:
            _validate_url(body.confirmed_category_url, "confirmed_category_url")
        submitted_by = body.submitted_by or principal["sub"]
        normalized = normalize_url(body.source_url)
        key = dedup_key(body.source_url, body.source_type)

        with session_scope(engine) as session:
            existing = session.scalar(
                select(CollectionTask).where(CollectionTask.dedup_key == key))
            if existing is not None:
                # 重复提交同一官方链接：复用/关联现有任务，不无条件新建
                response.status_code = 200
                return TaskResponse.from_task(existing, deduplicated=True)

            active = session.scalar(
                select(func.count()).select_from(CollectionTask).where(
                    CollectionTask.collection_status.in_(["queued", "collecting"])))
            if active >= settings.max_active_tasks:
                raise HTTPException(status_code=429,
                                    detail=f"too many active tasks (limit {settings.max_active_tasks})")

            task = CollectionTask(
                id=uuid.uuid4().hex,
                source_url=body.source_url,
                normalized_url=normalized,
                dedup_key=key,
                source_type=body.source_type,
                submitted_by=submitted_by,
                confirmed_category_url=body.confirmed_category_url,
                hints=body.hints.model_dump(exclude_none=True) if body.hints else None,
                options=body.options.model_dump(exclude_none=True) if body.options else None,
                collection_status="queued",
                parse_status="not_started",
                max_attempts=settings.max_attempts,
            )
            session.add(task)
            session.flush()  # 立即获得任务 ID 并落库，采集由 worker 异步执行
            task.output_dir = str(task_store.task_dir(task.id, settings.output_root))
            return TaskResponse.from_task(task)

    # ------------------------------------------------------------------
    @app.get("/api/collection-tasks/{task_id}", response_model=TaskResponse,
             tags=["collection-tasks"])
    def get_task(task_id: str) -> TaskResponse:
        with session_scope(engine) as session:
            return TaskResponse.from_task(_get_task_or_404(session, task_id))

    # ------------------------------------------------------------------
    @app.get("/api/collection-tasks/{task_id}/result", response_model=CollectionResult,
             tags=["collection-tasks"])
    def get_result(task_id: str):
        with session_scope(engine) as session:
            task = _get_task_or_404(session, task_id)
            if task.result:
                return task.result
            # 结果索引尚未写库时，尝试读取磁盘 manifest（worker 执行中/中断也可能已有部分）
            manifest = task_store.load_manifest(task_id, settings.output_root)
            if manifest:
                return manifest
            raise HTTPException(
                status_code=409,
                detail=f"result not ready; collection_status={task.collection_status}")

    # ------------------------------------------------------------------
    @app.post("/api/collection-tasks/{task_id}/retry", response_model=TaskResponse,
              tags=["collection-tasks"])
    def retry_task(task_id: str, body: RetryTaskRequest | None = None,
                   principal: dict = Depends(require_admin)) -> TaskResponse:
        with session_scope(engine) as session:
            task = _get_task_or_404(session, task_id)
            if task.collection_status in ("queued", "collecting"):
                raise HTTPException(status_code=409,
                                    detail=f"task is {task.collection_status}; retry not allowed")
            if task.collection_status == "completed":
                raise HTTPException(status_code=409, detail="task already completed")
            if task.attempts >= task.max_attempts:
                raise HTTPException(status_code=409,
                                    detail=f"attempts exhausted ({task.attempts}/{task.max_attempts})")
            if body and body.confirmed_category_url:
                # 支持补充经确认的官方商城链接（X 受阻后的回退入口）
                _validate_url(body.confirmed_category_url, "confirmed_category_url")
                task.confirmed_category_url = body.confirmed_category_url
            if body and body.hints:
                merged = dict(task.hints or {})
                merged.update(body.hints.model_dump(exclude_none=True))
                task.hints = merged
            # 重新入队；保留 output_dir / result / 磁盘图片 -> 重试不会清空已采集文件
            task.collection_status = "queued"
            task.error = None
            task.locked_by = None
            task.locked_at = None
            task.heartbeat_at = None
            task.started_at = None
            task.finished_at = None
            task.updated_at = datetime.now(timezone.utc)
            return TaskResponse.from_task(task)

    # ------------------------------------------------------------------
    # 阶段 2：AI 商品解析（与采集状态独立；失败不清空采集结果）
    # ------------------------------------------------------------------
    def _parse_summary(session, task) -> dict:
        rows = session.scalars(
            select(ProductParse).where(ProductParse.task_id == task.id)
            .order_by(ProductParse.created_at)
        ).all()
        total = len(rows)
        n_completed = sum(1 for r in rows if r.status == "completed")
        n_failed = sum(1 for r in rows if r.status == "failed")
        n_blocked = sum(1 for r in rows if r.status == "blocked")
        n_parsing = sum(1 for r in rows if r.status == "parsing")
        n_pending = sum(1 for r in rows if r.status in ("queued", "not_started"))
        in_tok = sum(r.input_tokens for r in rows)
        out_tok = sum(r.output_tokens for r in rows)
        cost = round(sum(r.cost_estimate for r in rows), 6)
        products = [
            {
                "product_key": r.product_key,
                "official_product_id": r.official_product_id,
                "status": r.status,
                "model": r.model,
                "prompt_version": r.prompt_version,
                "attempts": r.attempts,
                "input_tokens": r.input_tokens,
                "output_tokens": r.output_tokens,
                "cost_estimate": r.cost_estimate,
                "error": r.error,
                "result": r.result,
            }
            for r in rows
        ]
        return {
            "task_id": task.id,
            "parse_status": task.parse_status,
            "collection_status": task.collection_status,
            "total": total,
            "completed": n_completed,
            "failed": n_failed,
            "blocked": n_blocked,
            "pending": n_pending,
            "parsing": n_parsing,
            "input_tokens": in_tok,
            "output_tokens": out_tok,
            "cost_estimate": cost,
            "error": task.parse_error,
            "started_at": task.parse_started_at.isoformat() if task.parse_started_at else None,
            "finished_at": task.parse_finished_at.isoformat() if task.parse_finished_at else None,
            "products": products,
        }

    @app.post("/api/collection-tasks/{task_id}/parse", tags=["parse"])
    def start_parse(task_id: str, body: dict | None = None,
                    principal: dict = Depends(require_admin)):
        with session_scope(engine) as session:
            task = _get_task_or_404(session, task_id)
            if task.collection_status not in ("completed", "partial"):
                raise HTTPException(
                    status_code=409,
                    detail=f"collection not finished (status={task.collection_status})")
            products = parse_worker._load_products(task, settings.output_root)
            if not products:
                raise HTTPException(status_code=409, detail="no collected products to parse")
            force = bool(body and body.get("force"))
            queued = parse_worker.enqueue_parse_for_task(
                session, task, settings, reset=force)
            return {
                "task_id": task_id, "queued": queued, "force": force,
                "parse_status": task.parse_status,
                "model": settings.parse_model,
                "prompt_version": PROMPT_VERSION,
            }

    @app.post("/api/collection-tasks/{task_id}/parse/products/{product_key}/retry",
              tags=["parse"])
    def retry_product_parse(task_id: str, product_key: str,
                            principal: dict = Depends(require_admin)):
        with session_scope(engine) as session:
            _get_task_or_404(session, task_id)
            row = session.scalar(select(ProductParse).where(
                ProductParse.task_id == task_id,
                ProductParse.product_key == product_key))
            if row is None:
                raise HTTPException(status_code=404,
                                    detail=f"product parse not found: {product_key}")
            if row.status == "parsing":
                raise HTTPException(status_code=409, detail="product is currently parsing")
            row.status = "queued"
            row.error = None
            row.locked_by = None
            row.heartbeat_at = None
            row.finished_at = None
            task = session.get(CollectionTask, task_id)
            task.parse_status = "parsing"
            task.parse_finished_at = None
            return {"task_id": task_id, "product_key": product_key,
                    "status": "queued", "attempts": row.attempts}

    @app.get("/api/collection-tasks/{task_id}/parse", tags=["parse"])
    def get_parse(task_id: str):
        with session_scope(engine) as session:
            task = _get_task_or_404(session, task_id)
            return _parse_summary(session, task)

    @app.get("/api/collection-tasks/{task_id}/parse/products/{product_key}",
             tags=["parse"])
    def get_product_parse(task_id: str, product_key: str):
        with session_scope(engine) as session:
            _get_task_or_404(session, task_id)
            row = session.scalar(select(ProductParse).where(
                ProductParse.task_id == task_id,
                ProductParse.product_key == product_key))
            if row is None:
                raise HTTPException(status_code=404,
                                    detail=f"product parse not found: {product_key}")
            attempts = session.scalars(
                select(ParseAttempt).where(ParseAttempt.product_parse_id == row.id)
                .order_by(ParseAttempt.created_at)
            ).all()
            return {
                "product_key": row.product_key,
                "official_product_id": row.official_product_id,
                "status": row.status,
                "model": row.model,
                "prompt_version": row.prompt_version,
                "attempts": row.attempts,
                "input_tokens": row.input_tokens,
                "output_tokens": row.output_tokens,
                "cost_estimate": row.cost_estimate,
                "error": row.error,
                "result": row.result,
                "attempt_log": [
                    {"status": a.status, "model": a.model,
                     "input_tokens": a.input_tokens, "output_tokens": a.output_tokens,
                     "cost_estimate": a.cost_estimate, "error": a.error,
                     "created_at": a.created_at.isoformat() if a.created_at else None}
                    for a in attempts
                ],
            }

    return app


app = create_app()
