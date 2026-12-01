"""阶段 1B 验收测试：FastAPI + PostgreSQL + worker。

包含真实采集（SMTOWN / X 受阻回退）与独立模拟异常测试（崩溃回收、异常、并发去重）。
运行：python tests/test_backend.py
前置：本地 PostgreSQL 运行于 127.0.0.1:55432（python -m backend.localdb start）。
测试使用独立数据库 pindao_test 与独立输出目录 output/backend_test，不影响开发数据。
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

PG_PORT = os.environ.get("PINDAO_PG_PORT", "55432")
TEST_DB = "pindao_test"
os.environ["PINDAO_DATABASE_URL"] = f"postgresql+psycopg://postgres@127.0.0.1:{PG_PORT}/{TEST_DB}"
os.environ["PINDAO_OUTPUT_ROOT"] = str(ROOT / "output" / "backend_test")
os.environ["PINDAO_HEARTBEAT_INTERVAL"] = "1"
os.environ["PINDAO_LEASE_SECONDS"] = "60"

import psycopg  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


def reset_test_db() -> None:
    dsn = f"host=127.0.0.1 port={PG_PORT} user=postgres dbname=postgres"
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute(f'DROP DATABASE IF EXISTS "{TEST_DB}" WITH (FORCE)')
        conn.execute(f'CREATE DATABASE "{TEST_DB}"')


# backend.main 在 import 时即 create_app()（建表），因此必须先建好测试库
reset_test_db()

from backend import worker  # noqa: E402
from backend.config import get_settings  # noqa: E402
from backend.auth import expected_token  # noqa: E402
from backend.db import make_engine, session_scope  # noqa: E402
from backend.main import create_app  # noqa: E402
from backend.models import CollectionTask  # noqa: E402
from pindao_collector import CollectionResult, task_store  # noqa: E402

ADMIN_HEADERS = {"X-Admin-Token": expected_token()}

PASS = 0
FAIL = 0
LOG: list[str] = []
SMTOWN = "https://m.smtownandstore.com/product/list_thumb.html?cate_no=3150"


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


def _fake_result(request, status="completed") -> CollectionResult:
    return CollectionResult(
        task_id=request.task_id, source_url=request.source_url, status=status,
        started_at=_now().isoformat(), finished_at=_now().isoformat(),
        products=[], stats={"discovered": 0}, output_dir=os.environ["PINDAO_OUTPUT_ROOT"])


def main() -> None:
    log(f"test database ready: {TEST_DB}")
    settings = get_settings()
    app = create_app()
    client = TestClient(app)
    client.headers.update(ADMIN_HEADERS)  # 采集接口已改为服务端管理员鉴权
    engine = make_engine(settings.database_url)

    log("\n=== A. 健康检查与 OpenAPI ===")
    h = client.get("/health")
    check("GET /health 200 且 db=ok", h.status_code == 200 and h.json()["db"] == "ok", str(h.json()))
    paths = set(client.get("/openapi.json").json()["paths"].keys())
    check("OpenAPI 注册全部 5 个路由",
          {"/health", "/api/collection-tasks", "/api/collection-tasks/{task_id}",
           "/api/collection-tasks/{task_id}/result", "/api/collection-tasks/{task_id}/retry"} <= paths,
          str(sorted(paths)))

    log("\n=== B. 提交期安全校验 ===")
    for bad, label in [
        ("http://m.smtownandstore.com/product/list_thumb.html?cate_no=3150", "http 被拒绝"),
        ("https://evil.example.com/x", "非白名单域名被拒绝"),
        ("https://127.0.0.1/x", "字面量私有地址被拒绝"),
    ]:
        r = client.post("/api/collection-tasks", json={
            "source_url": bad, "source_type": "official_store_category"})
        check(label, r.status_code == 400, f"status={r.status_code} {r.json().get('detail', '')[:60]}")

    log("\n=== C. 创建任务立即返回 ID / 状态可查 / 结果未就绪 409 ===")
    body = {"source_url": SMTOWN, "source_type": "official_store_category",
            "hints": {"event_name": "WELCOME, DREAMERS"},
            "options": {"request_interval_ms": 400}}
    r = client.post("/api/collection-tasks", json=body)
    check("创建返回 201", r.status_code == 201, f"status={r.status_code}")
    rid = r.json()["task_id"]
    check("立即返回任务 ID 且 queued / parse=not_started",
          bool(rid) and r.json()["collection_status"] == "queued"
          and r.json()["parse_status"] == "not_started", f"task_id={rid}")
    g = client.get(f"/api/collection-tasks/{rid}")
    check("任务状态可持续查询（queued）", g.status_code == 200 and g.json()["collection_status"] == "queued")
    check("结果未就绪返回 409", client.get(f"/api/collection-tasks/{rid}/result").status_code == 409)

    log("\n=== D. 重复提交去重（规范化 URL，保留业务参数） ===")
    r2 = client.post("/api/collection-tasks", json=body)
    check("相同链接复用任务（200 + deduplicated + 同 ID）",
          r2.status_code == 200 and r2.json()["deduplicated"] and r2.json()["task_id"] == rid)
    r3 = client.post("/api/collection-tasks", json={
        "source_url": "https://m.smtownandstore.com/product/list_thumb.html?utm_source=x&cate_no=3150",
        "source_type": "official_store_category"})
    check("utm 追踪参数被剥离 -> 仍复用同一任务", r3.json()["task_id"] == rid and r3.json()["deduplicated"])
    r4 = client.post("/api/collection-tasks", json={
        "source_url": "https://m.smtownandstore.com/product/list_thumb.html?cate_no=3151",
        "source_type": "official_store_category"})
    check("业务参数 cate_no 不同 -> 新任务", r4.status_code == 201 and r4.json()["task_id"] != rid)
    did = r4.json()["task_id"]
    with session_scope(engine) as s:  # 不需要真的执行该任务，标记失败避免被 worker 认领
        t = s.get(CollectionTask, did)
        t.collection_status = "failed"
        t.error = "not exercised in tests"
    check("normalized_url 已保存且不含 utm", "utm" not in r3.json()["normalized_url"]
          and "cate_no=3150" in r3.json()["normalized_url"], r3.json()["normalized_url"])

    log("\n=== E. worker 真实采集（SMTOWN 28 件，约 3-4 分钟） ===")
    t0 = time.time()
    done = worker.run_once(engine, settings, "w-real-1")
    log(f"  run_once -> {done} elapsed={time.time() - t0:.1f}s")
    check("worker 认领并执行了创建的任务", done == rid, f"done={done}")
    g = client.get(f"/api/collection-tasks/{rid}").json()
    check("采集完成 collection_status=completed", g["collection_status"] == "completed", g["collection_status"])
    check("采集完成但 AI 未解析（parse_status=not_started）", g["parse_status"] == "not_started")
    stats = g.get("stats") or {}
    check("真实发现 28 件且全部有图", stats.get("discovered") == 28 and stats.get("with_images") == 28, str(stats))
    res = client.get(f"/api/collection-tasks/{rid}/result")
    check("结果接口返回 200", res.status_code == 200)
    result = res.json()
    prods = result.get("products", [])
    check("结果含 28 件商品", len(prods) == 28, f"products={len(prods)}")
    img_ok = all(any(im.get("sha256") and im.get("bytes", 0) > 0 and im.get("source_url")
                     for im in p.get("images", [])) for p in prods)
    check("每件商品含图片 sha256/字节数/来源 URL", img_ok and len(prods) > 0)
    other_sha_before = next(im["sha256"] for p in prods if p.get("official_product_id") == "29727"
                            for im in p["images"])

    log("\n=== F. API 重启 / 跨进程后历史任务仍可查询 ===")
    client2 = TestClient(create_app())  # 新 app + 新引擎，相当于 API 重启
    client2.headers.update(ADMIN_HEADERS)
    g2 = client2.get(f"/api/collection-tasks/{rid}")
    check("新应用实例仍能查到已完成任务", g2.status_code == 200 and g2.json()["collection_status"] == "completed")
    code = ("import psycopg; c=psycopg.connect('host=127.0.0.1 port=" + PG_PORT +
            " user=postgres dbname=" + TEST_DB + "');"
            " print(c.execute('SELECT collection_status FROM collection_tasks WHERE id=%s', ('" + rid + "',)).fetchone()[0])")
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    check("独立进程经 DB 读取任务状态一致", out.stdout.strip() == "completed",
          f"stdout={out.stdout.strip()} stderr={out.stderr.strip()[:80]}")

    log("\n=== G. 失败重试不清空已采集文件（真实续采） ===")
    manifest = task_store.load_manifest(rid, settings.output_root)
    idx = task_store.product_index(manifest)
    tkey = next(k for k, v in idx.items() if v.get("official_product_id") == "29726")
    for f in task_store.product_image_dir(rid, settings.output_root, tkey).glob("*"):
        f.unlink()
    idx[tkey]["images"] = []
    idx[tkey]["status"] = "discovered"
    manifest["products"] = list(idx.values())
    task_store.save_manifest(rid, settings.output_root, manifest)
    with session_scope(engine) as s:  # 模拟一次中断后的失败状态
        t = s.get(CollectionTask, rid)
        t.collection_status = "failed"
        t.error = "simulated crash after partial download"
    rr = client.post(f"/api/collection-tasks/{rid}/retry", json={})
    check("失败任务可重试并重新入队", rr.status_code == 200 and rr.json()["collection_status"] == "queued",
          f"status={rr.status_code}")
    done = worker.run_once(engine, settings, "w-real-2")
    g = client.get(f"/api/collection-tasks/{rid}").json()
    stats = g.get("stats") or {}
    check("重试执行同一任务", done == rid)
    check("27 件复用未重下", stats.get("products_reused") == 27, str(stats))
    check("仅补采失败商品（2 张图）", stats.get("images_downloaded_this_run") == 2, str(stats))
    result = client.get(f"/api/collection-tasks/{rid}/result").json()
    other_sha_after = next(im["sha256"] for p in result["products"] if p.get("official_product_id") == "29727"
                           for im in p["images"])
    check("未受影响商品图片 sha256 不变", other_sha_before == other_sha_after)

    log("\n=== H. X 受阻记录原因 + 补充确认链接后回退（真实） ===")
    xbody = {"source_url": "https://x.com/NCTsmtown", "source_type": "official_post",
             "hints": {"event_name": "WELCOME, DREAMERS"},
             "options": {"max_products": 3, "request_interval_ms": 200, "page_timeout_ms": 20000}}
    xr = client.post("/api/collection-tasks", json=xbody)
    xid = xr.json()["task_id"]
    check("X 贴文任务可创建（提交期免 DNS 校验）", xr.status_code == 201, f"status={xr.status_code}")
    worker.run_once(engine, settings, "w-real-3")
    xg = client.get(f"/api/collection-tasks/{xid}").json()
    check("X 采集失败并记录原因", xg["collection_status"] == "failed" and xg.get("error"),
          f"error={str(xg.get('error'))[:90]}")
    xres = client.get(f"/api/collection-tasks/{xid}/result").json()
    check("失败结果含 discovery_notes（SSRF 受阻）",
          any("SSRF" in n or "private" in n for n in xres.get("discovery_notes", [])),
          str(xres.get("discovery_notes"))[:100])
    xr2 = client.post(f"/api/collection-tasks/{xid}/retry",
                      json={"confirmed_category_url": SMTOWN})
    check("重试时接受补充的官方商城链接", xr2.status_code == 200
          and xr2.json()["confirmed_category_url"] == SMTOWN, f"status={xr2.status_code}")
    worker.run_once(engine, settings, "w-real-4")
    xg = client.get(f"/api/collection-tasks/{xid}").json()
    xstats = xg.get("stats") or {}
    check("回退后采集完成（max_products=3）", xg["collection_status"] == "completed"
          and xstats.get("discovered") == 3, f"status={xg['collection_status']} stats={xstats}")
    xres = client.get(f"/api/collection-tasks/{xid}/result").json()
    check("结果注明使用了 confirmedCategoryUrl 回退",
          any("confirmedCategoryUrl" in n for n in xres.get("discovery_notes", [])))
    check("商品来自分类页而非人工预置（非 hint 来源）",
          all(not (p.get("discovered_from") or "").startswith("hint:") for p in xres["products"])
          and len(xres["products"]) == 3)

    log("\n=== I. 模拟异常：worker 崩溃后租约过期被回收 ===")
    s1 = client.post("/api/collection-tasks", json={
        "source_url": SMTOWN + "&sim=crash", "source_type": "official_store_category"}).json()
    with session_scope(engine) as s:
        t = s.get(CollectionTask, s1["task_id"])
        t.collection_status = "collecting"
        t.locked_by = "dead-worker"
        t.heartbeat_at = _now() - timedelta(hours=1)  # 模拟崩溃遗留
        t.attempts = 1
    orig = worker.run_collection
    calls: list[str] = []
    lock = threading.Lock()

    def fake_ok(request, output_root=None, page=None):
        with lock:
            calls.append(request.task_id)
        return _fake_result(request)

    worker.run_collection = fake_ok
    try:
        done = worker.run_once(engine, settings, "w-new")
        sg = client.get(f"/api/collection-tasks/{s1['task_id']}").json()
        check("过期 collecting 任务被新 worker 回收执行", done == s1["task_id"])
        check("回收后完成且 attempts 递增为 2", sg["collection_status"] == "completed" and sg["attempts"] == 2,
              f"attempts={sg['attempts']}")
        check("执行结束后锁已释放", sg["collection_status"] != "collecting")

        log("\n=== J. 模拟异常：采集器抛错记录失败原因 ===")
        s2 = client.post("/api/collection-tasks", json={
            "source_url": SMTOWN + "&sim=boom", "source_type": "official_store_category"}).json()

        def fake_boom(request, output_root=None, page=None):
            raise RuntimeError("simulated boom")

        worker.run_collection = fake_boom
        done = worker.run_once(engine, settings, "w-boom")
        s2g = client.get(f"/api/collection-tasks/{s2['task_id']}").json()
        check("异常任务标记 failed", done == s2["task_id"] and s2g["collection_status"] == "failed")
        check("失败原因已记录（simulated boom）", "simulated boom" in (s2g.get("error") or ""),
              str(s2g.get("error"))[:60])

        log("\n=== K. 并发：同一任务不会被两个 worker 重复执行 ===")
        s3 = client.post("/api/collection-tasks", json={
            "source_url": SMTOWN + "&sim=race", "source_type": "official_store_category"}).json()
        calls.clear()

        def fake_slow(request, output_root=None, page=None):
            with lock:
                calls.append(request.task_id)
            time.sleep(1.0)
            return _fake_result(request)

        worker.run_collection = fake_slow
        results: list = [None, None]

        def run_w(i, wid):
            results[i] = worker.run_once(engine, settings, wid)

        th1 = threading.Thread(target=run_w, args=(0, "w-race-1"))
        th2 = threading.Thread(target=run_w, args=(1, "w-race-2"))
        th1.start(); th2.start(); th1.join(); th2.join()
        s3g = client.get(f"/api/collection-tasks/{s3['task_id']}").json()
        check("采集器仅被调用一次", calls == [s3["task_id"]], f"calls={calls}")
        check("只有一个 worker 认领（另一个返回 None）",
              sorted([r is None for r in results]) == [False, True], f"results={results}")
        check("任务 attempts=1 且完成", s3g["attempts"] == 1 and s3g["collection_status"] == "completed")
    finally:
        worker.run_collection = orig

    log("\n=== L. 重试与限流边界 ===")
    check("已完成任务不允许重试（409）",
          client.post(f"/api/collection-tasks/{rid}/retry", json={}).status_code == 409)
    check("不存在任务返回 404", client.get("/api/collection-tasks/nope").status_code == 404)
    app.state.settings.max_active_tasks = 0
    rl = client.post("/api/collection-tasks", json={
        "source_url": SMTOWN.replace("3150", "4000"), "source_type": "official_store_category"})
    check("活跃任务超限返回 429", rl.status_code == 429, f"status={rl.status_code}")
    app.state.settings.max_active_tasks = 50

    log(f"\n=== SUMMARY: PASS={PASS} FAIL={FAIL} ===")
    out_dir = ROOT / "output" / "backend_test"
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "test_backend_log.txt").write_text("\n".join(LOG), encoding="utf-8")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
