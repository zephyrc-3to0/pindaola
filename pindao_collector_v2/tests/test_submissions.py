"""阶段 4.2 验收测试：官方活动链接投稿闭环（FastAPI + PostgreSQL）。

覆盖：
- 公开投稿：URL 校验、落库、返回编号、重复投稿复用、刷新后可查。
- 服务端限速：滑窗上限与最小间隔（429 + Retry-After）。
- 管理员：查看申请、管理员自提留痕、受理创建采集任务、拒绝、补充商城链接、
  启动解析、创建审核任务、发布状态推导。
- 安全：匿名无法创建采集任务 / 启动解析 / 调用管理员审核与收录接口。
- 异常：失败任务的状态与错误可见；被拒绝后可重新投稿且不重复新建记录。

运行：python tests/test_submissions.py
前置：本地 PostgreSQL 运行于 127.0.0.1:55432。使用独立数据库 pindao_submission_test。
"""
from __future__ import annotations

import os
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

PG_PORT = os.environ.get("PINDAO_PG_PORT", "55432")
TEST_DB = "pindao_submission_test"
os.environ["PINDAO_DATABASE_URL"] = f"postgresql+psycopg://postgres@127.0.0.1:{PG_PORT}/{TEST_DB}"
os.environ["PINDAO_OUTPUT_ROOT"] = str(ROOT / "output" / "submission_test")
os.environ.pop("PINDAO_ADMIN_TOKEN", None)  # 使用本地开发令牌

import psycopg  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import func, select, text  # noqa: E402


def reset_test_db() -> None:
    dsn = f"host=127.0.0.1 port={PG_PORT} user=postgres dbname=postgres"
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute(f'DROP DATABASE IF EXISTS "{TEST_DB}" WITH (FORCE)')
        conn.execute(f'CREATE DATABASE "{TEST_DB}"')


reset_test_db()

from backend.auth import expected_token  # noqa: E402
from backend.db import make_engine, session_scope  # noqa: E402
from backend.main import create_app  # noqa: E402
from backend.models import CollectionTask  # noqa: E402
from backend.parse_models import ProductParse  # noqa: E402
from backend.review_models import ReviewAuditLog, ReviewTask  # noqa: E402
from backend.submission_models import EventSubmission  # noqa: E402

PASS = 0
FAIL = 0
LOG: list[str] = []
ADMIN = {"X-Admin-Token": expected_token()}
SMTOWN = "https://m.smtownandstore.com/product/list_thumb.html?cate_no={}"


def log(msg: str) -> None:
    print(msg, flush=True)
    LOG.append(msg)


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        log(f"  [PASS] {name}" + (f" — {detail}" if detail else ""))
    else:
        FAIL += 1
        log(f"  [FAIL] {name}" + (f" — {detail}" if detail else ""))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def main() -> None:
    app = create_app()
    client = TestClient(app)
    engine = make_engine(app.state.settings.database_url)
    app.state.settings.submission_rate_min_interval_seconds = 0
    app.state.settings.submission_rate_max = 100

    log("\n=== A. 迁移与表结构 ===")
    with engine.connect() as c:
        versions = [r[0] for r in c.execute(text(
            "select version from schema_migrations order by version"))]
        tables = [r[0] for r in c.execute(text(
            "select table_name from information_schema.tables where table_schema='public'"))]
    check("0004_submissions.sql 已应用", "0004_submissions.sql" in versions, str(versions))
    check("event_submissions 表存在", "event_submissions" in tables)

    log("\n=== B. 普通用户投稿 ===")
    with session_scope(engine) as s:
        tasks_before_submit = s.scalar(select(func.count()).select_from(CollectionTask))
    url1 = SMTOWN.format(3150)
    r = client.post("/api/submissions", json={
        "source_url": url1, "event_name": "WELCOME, DREAMERS",
        "group_name": "NCT DREAM", "note": "官方活动页"})
    check("合法官方链接投稿返回 201", r.status_code == 201, f"{r.status_code} {r.text[:120]}")
    body = r.json()
    sid = body.get("submission_id", "")
    check("返回投稿编号", bool(sid) and sid.startswith("sub_"), sid)
    check("初始状态 submitted", body.get("status") == "submitted", str(body.get("status")))
    check("响应不暴露内部提交人 ID", "submitter_id" not in body)
    with session_scope(engine) as s:
        row = s.get(EventSubmission, sid)
        check("PostgreSQL 已持久化申请", row is not None and row.source_url == url1)
        check("来源类型已推导", row.source_type == "official_store_category", str(row.source_type))
        check("规范化 URL 已保存", "cate_no=3150" in row.normalized_url, row.normalized_url)
        check("公开投稿不创建采集任务", row.collection_task_id is None)
        count_before = s.scalar(select(func.count()).select_from(EventSubmission))
    with session_scope(engine) as s:
        check("公开投稿未触发采集任务",
              s.scalar(select(func.count()).select_from(CollectionTask)) == tasks_before_submit)

    log("\n=== C. 重复投稿与不支持网站 ===")
    r2 = client.post("/api/submissions", json={"source_url": url1 + "&utm_source=x"})
    check("同一链接重复投稿返回 200 + deduplicated",
          r2.status_code == 200 and r2.json()["deduplicated"], str(r2.json())[:120])
    check("重复投稿复用同一编号", r2.json()["submission_id"] == sid)
    with session_scope(engine) as s:
        check("重复投稿未新增记录",
              s.scalar(select(func.count()).select_from(EventSubmission)) == count_before)
    bad = client.post("/api/submissions", json={"source_url": "https://evil.example.com/x"})
    check("不支持网站返回 400", bad.status_code == 400, str(bad.json())[:100])
    http_url = client.post("/api/submissions", json={"source_url": "http://m.smtownandstore.com/x"})
    check("非 HTTPS 链接返回 400", http_url.status_code == 400, str(http_url.json())[:100])
    private = client.post("/api/submissions", json={"source_url": "https://127.0.0.1/x"})
    check("字面量私有地址返回 400", private.status_code == 400)

    log("\n=== D. 公开查询（刷新后仍可恢复） ===")
    one = client.get(f"/api/submissions/{sid}")
    check("单个投稿可公开查询", one.status_code == 200 and one.json()["submission_id"] == sid)
    public_keys = set(one.json().keys())
    for forbidden in ("submitter_id", "submitter_kind", "admin_note",
                      "collection_task_id", "review_task_id", "normalized_url",
                      "review_status", "published_version"):
        check(f"公开字段最小化：不返回 {forbidden}", forbidden not in public_keys)
    batch = client.get("/api/submissions", params={"ids": f"{sid},nope"})
    check("批量查询忽略不存在的编号", batch.status_code == 200
          and [x["submission_id"] for x in batch.json()["submissions"]] == [sid])
    random_ids = [f"sub_{uuid.uuid4().hex[:20]}" for _ in range(20)]
    statuses = [client.get(f"/api/submissions/{rid}").status_code for rid in random_ids]
    check("随机投稿 ID 不可枚举（全部 404）", all(code == 404 for code in statuses),
          str(sorted(set(statuses))))
    big_ids = ",".join([sid] + [f"sub_{uuid.uuid4().hex[:20]}" for _ in range(59)])
    big = client.get("/api/submissions", params={"ids": big_ids})
    check("批量查询最多处理 50 个编号且只返回已存在记录",
          big.status_code == 200 and len(big.json()["submissions"]) == 1)

    log("\n=== E. 安全：匿名不能调用管理与采集接口 ===")
    for method, path in [
        ("get", "/api/admin/submissions"),
        ("post", "/api/admin/submissions"),
        ("post", f"/api/admin/submissions/{sid}/accept"),
        ("post", "/api/collection-tasks"),
        ("get", "/api/review/tasks"),
    ]:
        resp = (getattr(client, method)(path, json={}) if method == "post"
                else getattr(client, method)(path))
        check(f"匿名 {method.upper()} {path} 返回 401/422", resp.status_code in (401, 422),
              f"status={resp.status_code}")
    anon_parse = client.post("/api/collection-tasks/whatever/parse")
    check("匿名启动 AI 解析返回 401", anon_parse.status_code == 401,
          f"status={anon_parse.status_code}")

    log("\n=== F. 管理员查看与自提留痕 ===")
    admin_list = client.get("/api/admin/submissions", headers=ADMIN)
    check("管理员能看到普通用户的同一条申请",
          admin_list.status_code == 200
          and any(x["submission_id"] == sid for x in admin_list.json()["submissions"]))
    admin_url = SMTOWN.format(3200)
    ar = client.post("/api/admin/submissions",
                     json={"source_url": admin_url, "event_name": "管理员收录活动"},
                     headers=ADMIN)
    check("管理员自提返回 201", ar.status_code == 201, f"{ar.status_code} {ar.text[:100]}")
    admin_sid = ar.json()["submission_id"]
    with session_scope(engine) as s:
        row = s.get(EventSubmission, admin_sid)
        check("管理员投稿 submitter_kind=admin",
              row is not None and row.submitter_kind == "admin", str(row.submitter_kind if row else None))
        audit = s.scalar(select(ReviewAuditLog).where(
            ReviewAuditLog.action == "submission_admin_created"))
        check("管理员自提写入审计日志", audit is not None)

    log("\n=== G. 受理创建采集任务（幂等） ===")
    acc = client.post(f"/api/admin/submissions/{sid}/accept", headers=ADMIN)
    check("受理返回 200", acc.status_code == 200, f"{acc.status_code} {acc.text[:120]}")
    acc_body = acc.json()
    task_id = acc_body.get("collection_task_id") or ""
    check("受理后关联采集任务", bool(task_id), task_id)
    check("受理后状态 accepted", acc_body["status"] == "accepted", acc_body["status"])
    acc2 = client.post(f"/api/admin/submissions/{sid}/accept", headers=ADMIN)
    with session_scope(engine) as s:
        task_count = s.scalar(select(func.count()).select_from(CollectionTask))
    check("重复受理不新建第二个采集任务", acc2.status_code == 200 and task_count == 1,
          f"tasks={task_count}")

    log("\n=== H. 采集完成 → 启动解析 → 审核任务 → 发布状态 ===")
    with session_scope(engine) as s:
        task = s.get(CollectionTask, task_id)
        task.collection_status = "completed"
        task.result = {"products": [
            {"product_key": "m.smtownandstore.com|29726", "official_product_id": "29726"}]}
        task.finished_at = _now()
    sp = client.post(f"/api/admin/submissions/{sid}/start-parse", headers=ADMIN)
    check("采集完成后可启动解析", sp.status_code == 200, f"{sp.status_code} {sp.text[:120]}")
    check("解析入队并进入 parsing", sp.json().get("queued", 0) >= 1
          and sp.json()["status"] == "parsing", str(sp.json().get("queued")))
    with session_scope(engine) as s:
        task = s.get(CollectionTask, task_id)
        row = s.scalar(select(ProductParse).where(
            ProductParse.task_id == task_id,
            ProductParse.product_key == "m.smtownandstore.com|29726"))
        row.status = "completed"
        row.attempts = 1
        row.result = {
            "name": {"value": "PHOTO SET", "source": "image:1"},
            "price_krw": {"value": "6,000", "source": "image:1"},
            "package_contents": {"value": [], "source": "image:1"},
            "shown_variants": {"value": None, "source": "page_text"},
            "random_attribute": {"value": None, "source": "page_text"},
            "selection_rule": {"value": None, "source": "page_text"},
            "material_size_spec": {"value": None, "source": "page_text"},
        }
        task.parse_status = "completed"
        task.parse_finished_at = _now()
    ready = client.get(f"/api/admin/submissions/{sid}", headers=ADMIN)
    check("解析完成后状态 ready_for_review",
          ready.json()["status"] == "ready_for_review", ready.json()["status"])
    rv = client.post(f"/api/admin/submissions/{sid}/review", headers=ADMIN)
    check("可创建审核任务", rv.status_code == 200 and rv.json().get("review_task_id"),
          f"{rv.status_code} {rv.text[:120]}")
    review_id = rv.json()["review_task_id"]
    with session_scope(engine) as s:
        rt = s.get(ReviewTask, review_id)
        rt.status = "published"
        rt.published_at = _now()
        rt.published_version = 1
    pub = client.get(f"/api/admin/submissions/{sid}", headers=ADMIN)
    check("发布后投稿状态为 published", pub.json()["status"] == "published", pub.json()["status"])
    check("发布后返回审核任务 ID", pub.json()["review_task_id"] == review_id)
    pub_public = client.get(f"/api/submissions/{sid}")
    check("公开状态不暴露内部采集/审核任务 ID",
          "collection_task_id" not in pub_public.json()
          and "review_task_id" not in pub_public.json())
    check("公开已发布状态返回活动入口 ID",
          pub_public.json().get("published_event_id") == review_id,
          str(pub_public.json().get("published_event_id")))

    log("\n=== I. 拒绝、重新投稿与失败状态 ===")
    rej = client.post(f"/api/admin/submissions/{admin_sid}/reject",
                      json={"reason": "活动已结束，链接无效"}, headers=ADMIN)
    check("管理员可拒绝申请", rej.status_code == 200 and rej.json()["status"] == "rejected",
          f"{rej.status_code} {rej.text[:100]}")
    again = client.post("/api/submissions", json={"source_url": admin_url})
    check("被拒绝后同一链接可重新投稿",
          again.status_code == 201 and again.json()["submission_id"] == admin_sid,
          f"{again.status_code} {again.text[:120]}")
    check("重新投稿后状态回到 submitted", again.json()["status"] == "submitted")

    fail_url = SMTOWN.format(3300)
    fr = client.post("/api/submissions", json={"source_url": fail_url})
    fail_sid = fr.json()["submission_id"]
    fa = client.post(f"/api/admin/submissions/{fail_sid}/accept", headers=ADMIN)
    fail_task = fa.json()["collection_task_id"]
    with session_scope(engine) as s:
        task = s.get(CollectionTask, fail_task)
        task.collection_status = "failed"
        task.error = "官方 X 贴文无法访问，请补充商城分类页链接"
    fg = client.get(f"/api/submissions/{fail_sid}")
    check("失败投稿状态为 failed", fg.json()["status"] == "failed", fg.json()["status"])
    check("失败原因对投稿人可见", "无法访问" in (fg.json().get("error") or ""),
          str(fg.json().get("error"))[:60])
    sup = client.post(f"/api/admin/submissions/{fail_sid}/supplement-url",
                      json={"confirmed_category_url": SMTOWN.format(3301)}, headers=ADMIN)
    check("补充确认商城链接后重新入队",
          sup.status_code == 200 and sup.json()["confirmed_category_url"].endswith("3301"),
          f"{sup.status_code} {sup.text[:120]}")
    check("补充链接后状态不再是 failed", sup.json()["status"] in ("accepted", "collecting"),
          sup.json()["status"])

    log("\n=== J. 服务端限速 ===")
    app.state.settings.submission_rate_min_interval_seconds = 0
    with session_scope(engine) as s:
        user_count = s.scalar(select(func.count()).select_from(EventSubmission).where(
            EventSubmission.submitter_kind == "user"))
    app.state.settings.submission_rate_max = user_count or 1
    rl = client.post("/api/submissions", json={"source_url": SMTOWN.format(3400)})
    check("超过滑窗上限返回 429", rl.status_code == 429, f"status={rl.status_code}")
    check("429 携带 Retry-After", "retry-after" in {k.lower() for k in rl.headers.keys()})
    app.state.settings.submission_rate_max = 100
    app.state.settings.submission_rate_min_interval_seconds = 60
    mi = client.post("/api/submissions", json={"source_url": SMTOWN.format(3401)})
    check("小于最小间隔返回 429", mi.status_code == 429, f"status={mi.status_code}")
    app.state.settings.submission_rate_min_interval_seconds = 0

    log("\n=== K. 管理动作审计 ===")
    with session_scope(engine) as s:
        actions = [r[0] for r in s.execute(select(ReviewAuditLog.action)).all()]
    for act in ("submission_admin_created", "submission_accepted",
                "submission_rejected", "submission_parse_started",
                "submission_review_opened", "submission_supplement_url"):
        check(f"审计动作 {act} 已记录", act in actions, str(actions[:10]))

    log("\n=== L. 采集→解析自动衔接、幂等与预算控制 ===")
    from backend.worker import maybe_enqueue_parse_after_collection

    # L1 已进入解析流程的任务不会被自动重复入队（避免重复消耗模型额度）
    with session_scope(engine) as s:
        task = s.get(CollectionTask, task_id)
        repeat = maybe_enqueue_parse_after_collection(s, task, app.state.settings)
    check("已启动解析的任务不会自动重复入队", repeat == 0, str(repeat))

    # L2 采集完成后自动入队解析
    auto_url = SMTOWN.format(3500)
    auto = client.post("/api/submissions", json={"source_url": auto_url})
    auto_sid = auto.json()["submission_id"]
    auto_acc = client.post(f"/api/admin/submissions/{auto_sid}/accept", headers=ADMIN)
    auto_task = auto_acc.json()["collection_task_id"]
    with session_scope(engine) as s:
        t = s.get(CollectionTask, auto_task)
        t.collection_status = "completed"
        t.result = {"products": [
            {"product_key": "m.smtownandstore.com|3500", "official_product_id": "3500"},
            {"product_key": "m.smtownandstore.com|3501", "official_product_id": "3501"},
        ]}
        t.finished_at = _now()
    with session_scope(engine) as s:
        t = s.get(CollectionTask, auto_task)
        n1 = maybe_enqueue_parse_after_collection(s, t, app.state.settings)
    check("采集完成后自动入队解析", n1 == 2, str(n1))
    with session_scope(engine) as s:
        t = s.get(CollectionTask, auto_task)
        n2 = maybe_enqueue_parse_after_collection(s, t, app.state.settings)
        rows = s.scalar(select(func.count()).select_from(ProductParse).where(
            ProductParse.task_id == auto_task))
    check("自动衔接幂等：二次调用不重复入队", n2 == 0, str(n2))
    check("每个商品仅一条解析任务", rows == 2, str(rows))
    auto_get = client.get(f"/api/admin/submissions/{auto_sid}", headers=ADMIN)
    check("自动入队后投稿状态推进为 parsing",
          auto_get.json()["status"] == "parsing", auto_get.json()["status"])
    check("管理员视图包含解析汇总",
          (auto_get.json().get("parse_summary") or {}).get("total") == 2,
          str(auto_get.json().get("parse_summary")))

    # L3 商品数超过自动上限：不自动消耗模型额度，并保留可见原因
    cap_url = SMTOWN.format(3600)
    cap = client.post("/api/submissions", json={"source_url": cap_url})
    cap_sid = cap.json()["submission_id"]
    cap_acc = client.post(f"/api/admin/submissions/{cap_sid}/accept", headers=ADMIN)
    cap_task = cap_acc.json()["collection_task_id"]
    with session_scope(engine) as s:
        t = s.get(CollectionTask, cap_task)
        t.collection_status = "completed"
        t.result = {"products": [
            {"product_key": "m.smtownandstore.com|3600"},
            {"product_key": "m.smtownandstore.com|3601"},
        ]}
    old_cap = app.state.settings.auto_parse_max_products
    app.state.settings.auto_parse_max_products = 1
    try:
        with session_scope(engine) as s:
            t = s.get(CollectionTask, cap_task)
            n3 = maybe_enqueue_parse_after_collection(s, t, app.state.settings)
            cap_note = t.parse_error or ""
        check("超过商品上限时不自动入队", n3 == 0, str(n3))
        check("跳过原因对管理员可见", "超过自动解析上限" in cap_note, cap_note[:80])
    finally:
        app.state.settings.auto_parse_max_products = old_cap

    log(f"\n=== SUMMARY: PASS={PASS} FAIL={FAIL} ===")
    out = ROOT / "output" / "submission_test"
    out.mkdir(parents=True, exist_ok=True)
    (out / "test_submissions_log.txt").write_text("\n".join(LOG), encoding="utf-8")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
