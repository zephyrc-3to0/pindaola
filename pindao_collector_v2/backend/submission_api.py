"""官方活动链接投稿 API。

- `/api/submissions*`：公开接口，普通用户无需管理员令牌即可投稿与查询自己的申请；
  服务端按客户端指纹限速，并只返回投稿自身状态，不暴露采集/解析内部成本信息。
- `/api/admin/submissions*`：全部需要 X-Admin-Token 服务端鉴权；管理员可查看、受理、
  拒绝、补充商城链接、触发解析与进入审核工作台。管理员自提同样落库并写审计。
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from .auth import require_admin
from .config import Settings
from .db import session_scope
from .submission_schemas import (
    AdminCreateSubmissionRequest,
    CreateSubmissionRequest,
    RejectSubmissionRequest,
    StartParseRequest,
    SupplementUrlRequest,
    UpdateKeywordRequest,
)
from .submission_service import (
    SubmissionError,
    SubmissionRateLimited,
    accept_submission,
    get_public_submissions,
    get_submission,
    list_submissions,
    open_review,
    reject_submission,
    serialize_submission,
    start_parse,
    submit_event_link,
    supplement_category_url,
    update_discovery_keyword,
)

_PUBLIC_FIELDS_MESSAGE = "投稿已提交，编号 {sid}。管理员受理后将启动官方采集与 AI 解析。"


def _settings(request: Request) -> Settings:
    return request.app.state.settings


def _engine(request: Request):
    return request.app.state.engine


def _client_key(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _fail(exc: SubmissionError):
    if isinstance(exc, SubmissionRateLimited):
        raise HTTPException(status_code=429, detail=str(exc),
                            headers={"Retry-After": str(exc.retry_after)})
    raise HTTPException(status_code=exc.status_code, detail=str(exc))


def _submit_response(payload: dict, deduplicated: bool):
    sid = payload["submission_id"]
    if deduplicated:
        message = (f"该官方链接已投稿（编号 {sid}，当前状态 {payload['status']}），"
                   "不会重复启动采集或 AI 解析。")
    else:
        message = _PUBLIC_FIELDS_MESSAGE.format(sid=sid)
    return {**payload, "submission_id": sid,
            "deduplicated": deduplicated, "message": message}


def create_submission_router() -> APIRouter:
    """公开投稿路由（无需管理员令牌）。"""
    router = APIRouter(prefix="/api", tags=["submissions"])

    @router.post("/submissions", status_code=201)
    def create_submission(body: CreateSubmissionRequest, request: Request,
                          response: Response):
        try:
            with session_scope(_engine(request)) as session:
                row, duplicated = submit_event_link(
                    session, _settings(request),
                    source_url=body.source_url,
                    event_name=body.event_name,
                    group_name=body.group_name,
                    note=body.note,
                    submitter_kind="user",
                    submitter_id="local-user",
                    client_key=_client_key(request),
                )
                payload = serialize_submission(session, row, public=True)
                if duplicated:
                    response.status_code = 200
                return _submit_response(payload, duplicated)
        except SubmissionError as exc:
            _fail(exc)

    @router.get("/submissions")
    def list_my_submissions(request: Request, ids: str = Query(default="")):
        wanted = [i.strip() for i in ids.split(",") if i.strip()][:50]
        if not wanted:
            raise HTTPException(status_code=400, detail="ids 参数不能为空")
        with session_scope(_engine(request)) as session:
            return {"submissions": get_public_submissions(session, wanted)}

    @router.get("/submissions/{submission_id}")
    def get_one_submission(submission_id: str, request: Request):
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                return serialize_submission(session, row, public=True)
        except SubmissionError as exc:
            _fail(exc)

    return router


def create_admin_submission_router() -> APIRouter:
    """管理员活动收录管理路由（服务端鉴权）。"""
    router = APIRouter(prefix="/api/admin/submissions", tags=["admin-submissions"],
                       dependencies=[Depends(require_admin)])

    @router.get("")
    def admin_list(request: Request, status: Optional[str] = None,
                   limit: int = 200):
        with session_scope(_engine(request)) as session:
            return {"submissions": list_submissions(
                session, status=status, limit=max(1, min(limit, 500)))}

    @router.post("", status_code=201)
    def admin_create(body: AdminCreateSubmissionRequest, request: Request,
                     response: Response,
                     principal: dict = Depends(require_admin)):
        try:
            with session_scope(_engine(request)) as session:
                row, duplicated = submit_event_link(
                    session, _settings(request),
                    source_url=body.source_url,
                    event_name=body.event_name,
                    group_name=body.group_name,
                    note=body.note,
                    submitter_kind="admin",
                    submitter_id=principal["sub"],
                    client_key=_client_key(request),
                    admin_note=body.admin_note,
                )
                payload = serialize_submission(session, row)
                if duplicated:
                    response.status_code = 200
                return _submit_response(payload, duplicated)
        except SubmissionError as exc:
            _fail(exc)

    @router.get("/{submission_id}")
    def admin_get(submission_id: str, request: Request):
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                return serialize_submission(session, row)
        except SubmissionError as exc:
            _fail(exc)

    @router.post("/{submission_id}/accept")
    def admin_accept(submission_id: str, request: Request,
                     principal: dict = Depends(require_admin)):
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                payload = accept_submission(session, _settings(request),
                                            row, principal["sub"])
                return {**payload, "message": "已受理该投稿并创建/复用采集任务。"}
        except SubmissionError as exc:
            _fail(exc)

    @router.post("/{submission_id}/reject")
    def admin_reject(submission_id: str, body: RejectSubmissionRequest,
                     request: Request,
                     principal: dict = Depends(require_admin)):
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                payload = reject_submission(session, row, principal["sub"],
                                            body.reason, body.admin_note)
                return {**payload, "message": "已拒绝该投稿。"}
        except SubmissionError as exc:
            _fail(exc)

    @router.post("/{submission_id}/supplement-url")
    def admin_supplement(submission_id: str, body: SupplementUrlRequest,
                         request: Request,
                         principal: dict = Depends(require_admin)):
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                payload = supplement_category_url(
                    session, _settings(request), row,
                    body.confirmed_category_url, principal["sub"])
                return {**payload, "message": "已补充确认商城链接，采集任务将使用该地址重试。"}
        except SubmissionError as exc:
            _fail(exc)

    @router.post("/{submission_id}/update-keyword")
    def admin_update_keyword(submission_id: str, body: UpdateKeywordRequest,
                             request: Request,
                             principal: dict = Depends(require_admin)):
        """改动 5：调整活动范围关键词，按新关键词重算 filter_status 与 stats（复用已下载图片）。"""
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                payload = update_discovery_keyword(
                    session, _settings(request), row,
                    body.discovery_keyword, principal["sub"], body.admin_note)
                return {**payload, "message": "已更新活动范围关键词并重算过滤统计。"}
        except SubmissionError as exc:
            _fail(exc)

    @router.post("/{submission_id}/start-parse")
    def admin_start_parse(submission_id: str,
                          body: Optional[StartParseRequest] = None,
                          request: Request = None,
                          principal: dict = Depends(require_admin)):
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                payload = start_parse(session, _settings(request), row,
                                      principal["sub"],
                                      force=bool(body and body.force))
                return {**payload, "message": "已启动 AI 解析（由独立解析 worker 执行）。"}
        except SubmissionError as exc:
            _fail(exc)

    @router.post("/{submission_id}/review")
    def admin_open_review(submission_id: str, request: Request,
                          principal: dict = Depends(require_admin)):
        try:
            with session_scope(_engine(request)) as session:
                row = get_submission(session, submission_id)
                payload = open_review(session, row, principal["sub"])
                return {**payload, "message": "已创建/复用审核任务，可进入审核工作台。"}
        except SubmissionError as exc:
            _fail(exc)

    return router
