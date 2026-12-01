"""阶段 2 验收测试：AI 商品信息结构化解析。

覆盖（与需求第七节对齐）：
- Test C 异常：图片不可读、文本缺失、模型超时、非法 JSON、字段冲突、重复请求幂等、
  单商品重试、模型未配置→blocked（不伪造成功）、成本上限、并发认领、解析失败不清空采集结果。
- Test B 新商品：对不在参考 JSON 中的商品独立解析，证明没有把 28 件参考数据硬编码进运行时。
- Test A 固定案例：当且仅当配置了真实模型 API 密钥时，对 NCT DREAM 28 件商品执行真实解析，
  与人工核对参考数据按明确分母计算逐字段准确率；未配置密钥时清晰标记 BLOCKED，不伪造准确率。

运行：python tests/test_parse.py
前置：本地 PostgreSQL 运行于 127.0.0.1:55432。
所有模型调用均注入 StubClient（测试替身），绝不访问网络；仅 Test A 在显式配置密钥时走真实接口。
"""
from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

PG_PORT = os.environ.get("PINDAO_PG_PORT", "55432")
TEST_DB = "pindao_test"
os.environ["PINDAO_DATABASE_URL"] = f"postgresql+psycopg://postgres@127.0.0.1:{PG_PORT}/{TEST_DB}"
os.environ["PINDAO_OUTPUT_ROOT"] = str(ROOT / "output" / "backend_test")
# 让 worker 心跳/轮询更敏捷，避免测试等待
os.environ["PINDAO_PARSE_HEARTBEAT_INTERVAL"] = "1"
os.environ["PINDAO_PARSE_POLL_INTERVAL"] = "1"

import psycopg  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


def reset_test_db() -> None:
    dsn = f"host=127.0.0.1 port={PG_PORT} user=postgres dbname=postgres"
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute(f'DROP DATABASE IF EXISTS "{TEST_DB}" WITH (FORCE)')
        conn.execute(f'CREATE DATABASE "{TEST_DB}"')


# backend.main 在 import 时即 create_app()（建表/迁移），必须先建好测试库
reset_test_db()

from backend import parse_worker  # noqa: E402
from backend.config import get_settings  # noqa: E402
from backend.db import make_engine, session_scope  # noqa: E402
from backend.main import create_app  # noqa: E402
from backend.models import CollectionTask  # noqa: E402
from backend.parse_models import ParseAttempt, ProductParse  # noqa: E402
from sqlalchemy import select  # noqa: E402

from pindao_parser import (  # noqa: E402
    InvalidModelOutput,
    ModelCallError,
    ModelClient,
    ModelNotConfigured,
    PROMPT_VERSION,
    StubClient,
    get_model_client,
    parse_product,
    prepare_images,
    validate_product,
    validate_task_products,
)
from pindao_parser import accuracy  # noqa: E402
from pindao_parser.model_client import ImageInput  # noqa: E402

PASS = 0
FAIL = 0
LOG: list[str] = []

PARSE_TEST_OUT = ROOT / "output" / "parse_test"
PARSE_TEST_OUT.mkdir(parents=True, exist_ok=True)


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


# ---------------------------------------------------------------------------
# 测试替身响应
# ---------------------------------------------------------------------------
def _valid_fields(**over) -> dict:
    base = {
        "name": {"value": "PHOTO SET", "source": "image:1",
                 "evidence": "PHOTO SET", "confidence": 0.95},
        "price_krw": {"value": "6,000", "source": "image:1",
                      "evidence": "6,000원", "confidence": 0.92},
        "package_contents": {"value": [{"item": "小卡", "quantity": 1}],
                             "source": "image:1", "evidence": "小卡 1장",
                             "confidence": 0.9},
        "shown_variants": {"value": None, "source": "page_text",
                           "evidence": "", "confidence": 0.0},
        "random_attribute": {"value": None, "source": "page_text",
                             "evidence": "", "confidence": 0.0},
        "selection_rule": {"value": None, "source": "page_text",
                           "evidence": "", "confidence": 0.0},
        "material_size_spec": {"value": None, "source": "page_text",
                               "evidence": "", "confidence": 0.0},
        "detail_image_refs": {"value": [1], "source": "image:1",
                              "evidence": "商品详情图", "confidence": 1.0},
    }
    base.update(over)
    return base


VALID_JSON = json.dumps({"fields": _valid_fields()}, ensure_ascii=False)

CONFLICT_JSON = json.dumps({"fields": _valid_fields(
    price_krw={"value": 5000, "source": "image:1", "evidence": "", "confidence": 0.9}
)}, ensure_ascii=False)

SELECT_HALLUC_JSON = json.dumps({"fields": _valid_fields(
    selection_rule={"value": "可指定成员", "source": "image:1",
                    "evidence": "展示六位成员", "confidence": 0.9}
)}, ensure_ascii=False)

COMPLETE_SET_HALLUC_JSON = json.dumps({"fields": _valid_fields(
    random_attribute={"value": "购买六份保证集齐", "source": "image:1",
                      "evidence": "六款随机", "confidence": 0.9}
)}, ensure_ascii=False)


def _prepared(n: int = 2) -> list[ImageInput]:
    return [ImageInput(index=i + 1, data_url="data:image/jpeg;base64,AA",
                       source_url=f"https://x/{i}.jpg", sha256=f"sha{i}")
            for i in range(n)]


def _fake_product(oid="29727", name="PHOTO SET") -> dict:
    return {"product_key": f"m.smtownandstore.com|{oid}",
            "official_product_id": oid, "name": name,
            "detail_page_url": f"https://x/{oid}", "images": []}


# ---------------------------------------------------------------------------
# 造图 / 造任务
# ---------------------------------------------------------------------------
def _make_jpeg(path: str, color=(120, 80, 160)) -> str:
    from PIL import Image
    Image.new("RGB", (160, 100), color).save(path, "JPEG")
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def _seed_task(task_id: str, defs: list[dict], tmpdir: str,
               collection_status: str = "completed") -> list[dict]:
    """defs: [{oid, name, detail_note, n_images, corrupt, no_images}]"""
    products = []
    for i, d in enumerate(defs):
        imgs = []
        n = 0 if d.get("no_images") else d.get("n_images", 2)
        for j in range(n):
            fpath = os.path.join(tmpdir, f"{task_id}_{i}_{j}.jpg")
            if d.get("corrupt") and j == 0:
                with open(fpath, "w", encoding="utf-8") as f:
                    f.write("this is not a valid image binary")
                sha = "deadbeefdeadbeef"
            else:
                sha = _make_jpeg(fpath, (80 + i * 15, 60, 100 + j * 20))
            imgs.append({"index": j + 1, "local_path": fpath, "sha256": sha,
                         "source_url": f"https://example.com/{task_id}_{i}_{j}.jpg",
                         "status": "downloaded"})
        products.append({
            "product_key": f"{task_id}__p{i}",
            "official_product_id": d.get("oid") or str(90000 + i),
            "name": d.get("name", f"商品 {i}"),
            "detail_page_url": f"https://example.com/product/{task_id}/{i}",
            "detail_note": d.get("detail_note", ""),
            "images": imgs,
        })
    with session_scope(make_engine(get_settings().database_url)) as session:
        session.add(CollectionTask(
            id=task_id,
            source_url=f"https://example.com/{task_id}",
            normalized_url=f"https://example.com/{task_id}",
            dedup_key=f"parse-test-{task_id}",
            source_type="smtown",
            collection_status=collection_status,
            parse_status="not_started",
            result={"status": collection_status, "products": products,
                    "event_name": "PARSE_TEST"},
            output_dir=None,
        ))
    return products


def _run_until_idle(engine, settings, model_client, max_iters=300) -> int:
    n = 0
    for _ in range(max_iters):
        pid = parse_worker.run_once(engine, settings, model_client=model_client)
        if pid is None:
            break
        n += 1
    return n


def _summary(client: TestClient, task_id: str) -> dict:
    r = client.get(f"/api/collection-tasks/{task_id}/parse")
    assert r.status_code == 200, r.text
    return r.json()


# ===========================================================================
# Section A：确定性校验器（纯单元，不碰 DB）
# ===========================================================================
def section_validator() -> None:
    log("\n=== Section A: validator unit tests ===")
    prod = _fake_product()

    # A1 合法输出：name/price/package/detail 为 confirmed（有 evidence + 高置信）
    p = validate_product(json.loads(VALID_JSON), prod, _prepared(2),
                         task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    check("A1 price '6,000' coerced to int 6000", p.price_krw.value == 6000,
          f"got {p.price_krw.value}")
    check("A1 name confirmed (evidence+confidence)", p.name.verification_status == "confirmed")
    check("A1 price confirmed", p.price_krw.verification_status == "confirmed")
    check("A1 detail_image_refs [1] valid -> confirmed",
          p.detail_image_refs.verification_status == "confirmed")
    check("A1 null fields stay pending_review (not guessed)",
          p.shown_variants.verification_status == "pending_review"
          and p.random_attribute.value is None)
    check("A1 overall completed", p.overall_status == "completed")
    check("A1 official_product_id from collection (not model)",
          p.official_product_id == "29727")

    # A2 非法价格 -> null + conflict
    bad = _valid_fields(price_krw={"value": "abc", "source": "image:1",
                                   "evidence": "abc원", "confidence": 0.9})
    p = validate_product({"fields": bad}, prod, _prepared(2),
                         task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    check("A2 invalid price -> null", p.price_krw.value is None)
    check("A2 invalid price -> conflict", p.price_krw.verification_status == "conflict")
    check("A2 field_errors recorded", any("price" in e for e in p.price_krw.field_errors))

    # A3 价格字符串 "6,000원" -> 6000
    p = validate_product({"fields": _valid_fields(
        price_krw={"value": "6,000원", "source": "image:1", "evidence": "6,000원",
                    "confidence": 0.9})}, prod, _prepared(2),
        task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    check("A3 '6,000원' -> 6000", p.price_krw.value == 6000)

    # A4 detail_image_refs 指向不存在的序号 -> conflict
    p = validate_product({"fields": _valid_fields(
        detail_image_refs={"value": [9], "source": "image:9", "evidence": "x",
                           "confidence": 1.0})}, prod, _prepared(2),
        task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    check("A4 bad image ref 9 -> conflict",
          p.detail_image_refs.verification_status == "conflict")
    check("A4 bad ref dropped (empty list, not kept)",
          p.detail_image_refs.value == [])

    # A5 套装数量有值但无 evidence -> conflict
    p = validate_product({"fields": _valid_fields(
        package_contents={"value": [{"item": "小卡", "quantity": 2}],
                          "source": "image:1", "evidence": "", "confidence": 0.9})},
        prod, _prepared(2), task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    check("A5 quantity without evidence -> conflict",
          p.package_contents.verification_status == "conflict")

    # A6 "展示六位成员" 不得解释为 "可指定成员购买"
    p = validate_product(json.loads(SELECT_HALLUC_JSON), prod, _prepared(2),
                         task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    check("A6 selectability claim without evidence -> conflict",
          p.selection_rule.verification_status == "conflict",
          f"got {p.selection_rule.verification_status}")

    # A7 "六款随机" 不得解释为 "购买保证集齐"
    p = validate_product(json.loads(COMPLETE_SET_HALLUC_JSON), prod, _prepared(2),
                         task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    check("A7 complete-set claim -> conflict",
          p.random_attribute.verification_status == "conflict")

    # A8 顶层结构缺失 -> 抛错（由 parser 转 InvalidModelOutput）
    try:
        validate_product({"not_fields": {}}, prod, _prepared(2),
                         task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
        check("A8 missing fields raises", False)
    except (ValueError, KeyError):
        check("A8 missing top-level 'fields' raises", True)

    # A9 任务级重复 official_product_id 校验
    a = validate_product(json.loads(VALID_JSON),
                         _fake_product(oid="100"), _prepared(2),
                         task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    b = validate_product(json.loads(VALID_JSON),
                         _fake_product(oid="100", name="X"), _prepared(2),
                         task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
    errs = validate_task_products([a, b])
    check("A9 duplicate official_product_id detected", len(errs) == 1, str(errs))
    errs2 = validate_task_products([a])
    check("A9 unique id -> no error", len(errs2) == 0)


# ===========================================================================
# Section B：parser + 测试替身（不碰 DB）
# ===========================================================================
def section_parser_stub(tmpdir: str) -> None:
    log("\n=== Section B: parser + stub (no DB) ===")
    # 造 1 张正常图 + 1 张损坏图
    good = os.path.join(tmpdir, "good.jpg")
    bad = os.path.join(tmpdir, "bad.jpg")
    sha = _make_jpeg(good)
    with open(bad, "w", encoding="utf-8") as f:
        f.write("corrupt")
    product = {
        "product_key": "k", "official_product_id": "777",
        "name": "TEST 상품", "detail_page_url": "https://x/777",
        "images": [
            {"index": 1, "local_path": good, "sha256": sha,
             "source_url": "https://x/good.jpg", "status": "downloaded"},
            {"index": 2, "local_path": bad, "sha256": "x",
             "source_url": "https://x/bad.jpg", "status": "downloaded"},
        ],
    }

    # B1 正常 stub 解析
    p = parse_product(product, StubClient(VALID_JSON), task_id="t",
                      model_name="stub", prompt_version=PROMPT_VERSION)
    check("B1 stub valid parse -> ParsedProduct price 6000",
          p.price_krw.value == 6000 and p.overall_status == "completed")

    # B2 损坏图片被跳过（只编码了 1 张），不中断解析
    imgs, warns = prepare_images(product, max_images=2)
    check("B2 corrupt image skipped (1 prepared)", len(imgs) == 1,
          f"warnings={warns}")
    check("B2 warning recorded for unreadable image",
          any("unreadable" in w for w in warns), str(warns))

    # B3 非法 JSON -> InvalidModelOutput
    try:
        parse_product(product, StubClient("not json {"), task_id="t",
                      model_name="stub", prompt_version=PROMPT_VERSION)
        check("B3 invalid JSON raises InvalidModelOutput", False)
    except InvalidModelOutput:
        check("B3 invalid JSON raises InvalidModelOutput", True)

    # B4 模型调用失败 -> ModelCallError 透传
    try:
        parse_product(product, StubClient(error=ModelCallError("timeout")),
                      task_id="t", model_name="stub", prompt_version=PROMPT_VERSION)
        check("B4 model error raises ModelCallError", False)
    except ModelCallError:
        check("B4 model error raises ModelCallError", True)

    # B5 未配置密钥 -> ModelNotConfigured（不伪造成功）
    saved = {k: os.environ.pop(k, None) for k in
             ("OPENAI_API_KEY", "PINDAO_LLM_API_KEY", "PINDAO_LLM_USE_STUB")}
    try:
        try:
            get_model_client()
            check("B5 no key -> ModelNotConfigured", False)
        except ModelNotConfigured:
            check("B5 no key -> ModelNotConfigured", True)
    finally:
        for k, v in saved.items():
            if v is not None:
                os.environ[k] = v


# ===========================================================================
# Section C：worker 端到端（DB + stub）— Test C 异常 + Test B 新商品
# ===========================================================================
def section_worker_e2e(engine, settings, client: TestClient, tmpdir: str) -> None:
    log("\n=== Section C: worker e2e (Test C exceptions + Test B new product) ===")

    # ---- C1: 触发 -> 完成；采集结果不被解析改动 ----
    tid = "c1-task"
    prods = _seed_task(tid, [{"oid": "29727", "name": "PHOTO SET"},
                              {"oid": "29728", "name": "RANDOM KEYRING"}], tmpdir)
    r = client.post(f"/api/collection-tasks/{tid}/parse")
    check("C1 trigger returns 200", r.status_code == 200, r.text)
    check("C1 queued=2", r.json()["queued"] == 2, str(r.json()))

    processed = _run_until_idle(engine, settings, StubClient(VALID_JSON))
    check("C1 worker processed 2 products", processed == 2, f"got {processed}")

    s = _summary(client, tid)
    check("C1 task parse_status completed", s["parse_status"] == "completed",
          f"got {s['parse_status']}")
    check("C1 completed=2 total=2", s["completed"] == 2 and s["total"] == 2, str(s))

    # 采集结果保持不变（解析失败/成功都不清空 collection result）
    with session_scope(engine) as sess:
        t = sess.get(CollectionTask, tid)
        check("C1 collection_status still completed", t.collection_status == "completed")
        check("C1 result.products preserved (2)", len(t.result["products"]) == 2)
        check("C1 parse_stats written", t.parse_stats is not None
              and t.parse_stats.get("completed") == 2)

    # 单商品详情 + attempt_log
    d = client.get(f"/api/collection-tasks/{tid}/parse/products/{prods[0]['product_key']}")
    check("C1 product detail 200", d.status_code == 200, d.text)
    dj = d.json()
    check("C1 product price=6000 in result",
          dj["result"]["price_krw"]["value"] == 6000)
    check("C1 attempt_log has 1 success",
          len(dj["attempt_log"]) == 1 and dj["attempt_log"][0]["status"] == "success")

    # ---- C2: 幂等——重复触发不新增 ----
    r2 = client.post(f"/api/collection-tasks/{tid}/parse")
    check("C2 idempotent re-trigger queued=0", r2.json()["queued"] == 0, str(r2.json()))
    s2 = _summary(client, tid)
    check("C2 total still 2 (no duplicate rows)", s2["total"] == 2)

    # ---- C3: 单商品重试——重置后 attempts 自增、结果刷新 ----
    pkey = prods[1]["product_key"]
    before = client.get(f"/api/collection-tasks/{tid}/parse/products/{pkey}").json()
    r3 = client.post(f"/api/collection-tasks/{tid}/parse/products/{pkey}/retry")
    check("C3 retry returns queued", r3.status_code == 200 and r3.json()["status"] == "queued",
          r3.text)
    _run_until_idle(engine, settings, StubClient(VALID_JSON))
    after = client.get(f"/api/collection-tasks/{tid}/parse/products/{pkey}").json()
    check("C3 attempts incremented after retry",
          after["attempts"] == before["attempts"] + 1,
          f"before={before['attempts']} after={after['attempts']}")
    check("C3 attempt_log has 2 entries", len(after["attempt_log"]) == 2)
    check("C3 task back to completed", _summary(client, tid)["parse_status"] == "completed")

    # ---- C4: 模型未配置 -> blocked，不伪造成功 ----
    tid4 = "c4-blocked"
    _seed_task(tid4, [{"oid": "40001"}, {"oid": "40002"}], tmpdir)
    client.post(f"/api/collection-tasks/{tid4}/parse")
    saved = {k: os.environ.pop(k, None) for k in
             ("OPENAI_API_KEY", "PINDAO_LLM_API_KEY", "PINDAO_LLM_USE_STUB")}
    try:
        _run_until_idle(engine, settings, None)  # None -> get_model_client() raises
    finally:
        for k, v in saved.items():
            if v is not None:
                os.environ[k] = v
    s4 = _summary(client, tid4)
    check("C4 no-key -> 2 blocked", s4["blocked"] == 2 and s4["completed"] == 0,
          f"got {s4}")
    check("C4 no-key -> parse_status failed (not completed)",
          s4["parse_status"] == "failed", f"got {s4['parse_status']}")
    with session_scope(engine) as sess:
        t4 = sess.get(CollectionTask, tid4)
        check("C4 collection result NOT cleared on blocked",
              len(t4.result["products"]) == 2)

    # ---- C5: 成本上限 ----
    tid5 = "c5-costcap"
    _seed_task(tid5, [{"oid": "50001"}, {"oid": "50002"}], tmpdir)
    client.post(f"/api/collection-tasks/{tid5}/parse")
    old_cap = settings.parse_max_cost_per_task
    # 单次调用 est ≈ 0.00175；cap 设在 (0, 0.00175] → p1 通过，p2 起 blocked
    settings.parse_max_cost_per_task = 0.001
    try:
        _run_until_idle(engine, settings, StubClient(VALID_JSON))
    finally:
        settings.parse_max_cost_per_task = old_cap
    s5 = _summary(client, tid5)
    check("C5 cost cap: 1 completed + 1 blocked",
          s5["completed"] == 1 and s5["blocked"] == 1, f"got {s5}")
    check("C5 cost cap -> parse_status partial",
          s5["parse_status"] == "partial", f"got {s5['parse_status']}")

    # ---- C6: 模型超时/失败 -> failed，记录 attempt；重试可恢复 ----
    tid6 = "c6-fail"
    prods6 = _seed_task(tid6, [{"oid": "60001"}], tmpdir)
    client.post(f"/api/collection-tasks/{tid6}/parse")
    _run_until_idle(engine, settings, StubClient(error=ModelCallError("timeout")))
    s6 = _summary(client, tid6)
    check("C6 model error -> failed", s6["failed"] == 1, f"got {s6}")
    dj6 = client.get(f"/api/collection-tasks/{tid6}/parse/products/{prods6[0]['product_key']}").json()
    check("C6 failed attempt logged",
          any(a["status"] == "failed" and "ModelCallError" in (a["error"] or "")
              for a in dj6["attempt_log"]))
    # 重试改用正常 stub -> 恢复 completed，attempts 增加
    client.post(f"/api/collection-tasks/{tid6}/parse/products/{prods6[0]['product_key']}/retry")
    _run_until_idle(engine, settings, StubClient(VALID_JSON))
    dj6b = client.get(f"/api/collection-tasks/{tid6}/parse/products/{prods6[0]['product_key']}").json()
    check("C6 retry recovers to completed",
          dj6b["status"] == "completed" and len(dj6b["attempt_log"]) == 2)

    # ---- C7: 非法 JSON -> failed（不是 conflict 掩盖）----
    tid7 = "c7-badjson"
    prods7 = _seed_task(tid7, [{"oid": "70001"}], tmpdir)
    client.post(f"/api/collection-tasks/{tid7}/parse")
    _run_until_idle(engine, settings, StubClient("<<<not json>>>"))
    s7 = _summary(client, tid7)
    check("C7 invalid JSON -> failed", s7["failed"] == 1, f"got {s7}")
    dj7 = client.get(f"/api/collection-tasks/{tid7}/parse/products/{prods7[0]['product_key']}").json()
    check("C7 InvalidModelOutput recorded in attempt",
          any("InvalidModelOutput" in (a["error"] or "") for a in dj7["attempt_log"]))

    # ---- C8: 字段冲突 -> 商品仍 completed（校验失败不丢结果，交人工审核）----
    tid8 = "c8-conflict"
    prods8 = _seed_task(tid8, [{"oid": "80001"}], tmpdir)
    client.post(f"/api/collection-tasks/{tid8}/parse")
    _run_until_idle(engine, settings, StubClient(CONFLICT_JSON))
    s8 = _summary(client, tid8)
    check("C8 field conflict -> product completed (not failed)",
          s8["completed"] == 1, f"got {s8}")
    dj8 = client.get(f"/api/collection-tasks/{tid8}/parse/products/{prods8[0]['product_key']}").json()
    check("C8 conflict recorded in result (price conflict + field_errors)",
          dj8["result"]["price_krw"]["verification_status"] == "conflict"
          and dj8["result"]["price_krw"]["field_errors"])

    # ---- C9: 并发认领（SKIP LOCKED）——两个 worker 顺序认领不同商品 ----
    tid9 = "c9-skip"
    _seed_task(tid9, [{"oid": "90001"}, {"oid": "90002"}, {"oid": "90003"}], tmpdir)
    client.post(f"/api/collection-tasks/{tid9}/parse")
    id1 = parse_worker.claim_next_product_parse(engine, "w1", settings.parse_lease_seconds)
    id2 = parse_worker.claim_next_product_parse(engine, "w2", settings.parse_lease_seconds)
    check("C9 two claims return distinct ids",
          id1 and id2 and id1 != id2, f"{id1} {id2}")
    # 已被认领为 parsing 且心跳新鲜的行不会被再次认领
    id3 = parse_worker.claim_next_product_parse(engine, "w3", settings.parse_lease_seconds)
    check("C9 third claim gets the remaining product (not a re-claim)",
          id3 is not None and id3 not in (id1, id2), f"id3={id3}")
    # 手动认领后行处于 parsing（带心跳），把它们重置回 queued 再让 worker 跑完
    with session_scope(engine) as sess:
        for row in sess.scalars(
                select(ProductParse).where(ProductParse.task_id == tid9)).all():
            row.status = "queued"
            row.locked_by = None
            row.heartbeat_at = None
            row.attempts = 0
    _run_until_idle(engine, settings, StubClient(VALID_JSON))
    check("C9 all 3 completed after drain",
          _summary(client, tid9)["completed"] == 3)

    # ---- C10: 对未完成采集的任务触发解析 -> 409 ----
    tid10 = "c10-notdone"
    _seed_task(tid10, [{"oid": "101"}], tmpdir, collection_status="collecting")
    r10 = client.post(f"/api/collection-tasks/{tid10}/parse")
    check("C10 trigger on unfinished collection -> 409", r10.status_code == 409, r10.text)

    # ---- C11: 重试不存在商品 -> 404 ----
    r11 = client.post(f"/api/collection-tasks/{tid10}/parse/products/nope/retry")
    check("C11 retry missing product -> 404", r11.status_code == 404, r11.text)

    # ---- C12: force 重解析 ----
    s_before = _summary(client, tid)["completed"]
    rf = client.post(f"/api/collection-tasks/{tid}/parse", json={"force": True})
    check("C12 force re-parse queued=2", rf.json()["queued"] == 2, str(rf.json()))
    _run_until_idle(engine, settings, StubClient(VALID_JSON))
    check("C12 force re-parse still completed=2",
          _summary(client, tid)["completed"] == 2 and _summary(client, tid)["total"] == 2)

    # ---- Test B: 不在参考 JSON 中的新商品能独立解析 ----
    log("\n--- Test B: new product not in reference 28 ---")
    ref = accuracy.load_reference(ROOT / "pindao_nct_dream_28_product_rules_draft.json")
    new_oid = "999999"  # 一定不在 28 件参考里
    assert new_oid not in ref, "sanity: new oid must not be in reference"
    tidB = "tb-new"
    prodsB = _seed_task(tidB, [{"oid": new_oid, "name": "全新未收录商品 FANLIGHT"}], tmpdir)
    client.post(f"/api/collection-tasks/{tidB}/parse")
    _run_until_idle(engine, settings, StubClient(VALID_JSON))
    sB = _summary(client, tidB)
    check("B new product parsed independently", sB["completed"] == 1, f"got {sB}")
    djB = client.get(f"/api/collection-tasks/{tidB}/parse/products/{prodsB[0]['product_key']}").json()
    check("B result carries the new oid (not hardcoded to reference)",
          djB["result"]["official_product_id"] == new_oid)


# ===========================================================================
# Test A：28 件商品真实解析 + 准确率（仅当配置密钥时；否则 BLOCKED 不伪造）
# ===========================================================================
def _export_cost_record(engine, task_id: str, path: Path) -> dict:
    with session_scope(engine) as sess:
        rows = sess.scalars(
            select(ParseAttempt).where(ParseAttempt.task_id == task_id)
            .order_by(ParseAttempt.created_at)).all()
        by_status: dict[str, int] = {}
        in_tok = out_tok = 0
        cost = 0.0
        for a in rows:
            by_status[a.status] = by_status.get(a.status, 0) + 1
            in_tok += a.input_tokens or 0
            out_tok += a.output_tokens or 0
            cost += a.cost_estimate or 0
        rec = {"task_id": task_id, "attempts": len(rows), "by_status": by_status,
               "input_tokens": in_tok, "output_tokens": out_tok,
               "cost_estimate_usd": round(cost, 6),
               "note": "cost_estimate 为本地按 token 单价估算，不代表真实账单"}
    path.write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
    return rec


def section_test_a(engine, settings, client: TestClient) -> None:
    log("\n=== Test A: 28-product real-model parse + accuracy ===")
    manifest_path = (ROOT / "output" / "backend_test"
                     / "267dace7d92d48c3b930627757948fd5" / "manifest.json")
    ref_path = ROOT / "pindao_nct_dream_28_product_rules_draft.json"

    # 载入真实采集 manifest 并规整图片路径，作为已完成采集任务入库（不重新采集）
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    for p in manifest.get("products", []):
        for im in p.get("images", []):
            lp = im.get("local_path")
            if lp and not os.path.isabs(lp):
                im["local_path"] = str(ROOT / lp)
    task_id = "testA-28"
    with session_scope(engine) as sess:
        sess.add(CollectionTask(
            id=task_id, source_url=manifest.get("source_url", "https://x/A"),
            normalized_url=manifest.get("source_url", "https://x/A"),
            dedup_key="testA-28-dedup", source_type="smtown",
            collection_status="completed", parse_status="not_started",
            result=manifest, output_dir=None,
        ))

    has_key = bool(os.environ.get("OPENAI_API_KEY") or os.environ.get("PINDAO_LLM_API_KEY"))
    client.post(f"/api/collection-tasks/{task_id}/parse")

    if has_key:
        log("Test A: real model API key detected — running REAL parse on 28 products...")
        real_client = get_model_client()
        t0 = time.time()
        n = _run_until_idle(engine, settings, real_client, max_iters=200)
        log(f"Test A: real parse done, processed={n} elapsed={time.time()-t0:.1f}s")
        model_label = f"real:{real_client.model}"
    else:
        log("Test A: NO model API key configured -> BLOCKED. "
            "Running STUB pipeline on the real 28-product collected data "
            "to validate image loading & persistence (结果明确标注为 STUB，非真实模型解析).")
        n = _run_until_idle(engine, settings, StubClient(VALID_JSON), max_iters=200)
        model_label = "STUB (NOT a real model parse)"
        log(f"Test A: stub pipeline drained {n} products on real collected data.")

    s = _summary(client, task_id)
    # 导出解析结果
    results = [p["result"] for p in s["products"] if p.get("result")]
    suffix = "real" if has_key else "stub"
    out_file = PARSE_TEST_OUT / f"parse_result_28_{suffix}.json"
    out_file.write_text(json.dumps({
        "task_id": task_id, "model": model_label,
        "prompt_version": PROMPT_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "real_model": has_key,
        "summary": {k: s[k] for k in ("total", "completed", "failed", "blocked",
                                      "parse_status", "input_tokens", "output_tokens",
                                      "cost_estimate")},
        "products": results,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    log(f"Test A: parse results -> {out_file}")

    cost_rec = _export_cost_record(engine, task_id,
                                   PARSE_TEST_OUT / f"cost_record_28_{suffix}.json")
    log(f"Test A: attempts={cost_rec['attempts']} "
        f"in_tok={cost_rec['input_tokens']} out_tok={cost_rec['output_tokens']} "
        f"est_cost=${cost_rec['cost_estimate_usd']}")

    if has_key:
        ref = accuracy.load_reference(ref_path)
        report = accuracy.evaluate(results, ref)
        report_md = accuracy.format_report(report)
        (PARSE_TEST_OUT / "accuracy_report.md").write_text(report_md, encoding="utf-8")
        (PARSE_TEST_OUT / "accuracy_report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        log("\n" + report_md)
        log(f"Test A: accuracy report -> {PARSE_TEST_OUT / 'accuracy_report.md'}")
        check("Test A real parse: all 28 products processed",
              s["total"] == 28 and len(results) == 28,
              f"total={s['total']} results={len(results)}")
        check("Test A real parse: accuracy computed (verified denominators > 0)",
              all(d["denominator"] > 0 for d in report["fields"].values()),
              str({f: d["denominator"] for f, d in report["fields"].items()}))
    else:
        blocked = (f"# Test A 准确率报告：BLOCKED\n\n"
                   f"未配置真实模型 API 密钥（OPENAI_API_KEY / PINDAO_LLM_API_KEY）。\n"
                   f"为遵守『未配置不得伪造 AI 解析成功』原则，未计算准确率。\n"
                   f"已用 StubClient 在真实采集的 28 件商品数据上跑通解析管线，"
                   f"结果见 parse_result_28_stub.json（明确标注 STUB，不可作为准确率依据）。\n\n"
                   f"配置密钥后重跑 `python tests/test_parse.py` 即可生成真实准确率。\n")
        (PARSE_TEST_OUT / "accuracy_report.md").write_text(blocked, encoding="utf-8")
        log("\n" + blocked)
        check("Test A: pipeline runs on real 28-product data (stub-labeled)",
              s["total"] == 28 and len(results) == 28,
              f"total={s['total']} results={len(results)}")


def _load_real_products(oids: list[str]) -> dict[str, dict]:
    manifest_path = (ROOT / "output" / "backend_test"
                     / "267dace7d92d48c3b930627757948fd5" / "manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    out = {}
    for p in manifest.get("products", []):
        for im in p.get("images", []):
            lp = im.get("local_path")
            if lp and not os.path.isabs(lp):
                im["local_path"] = str(ROOT / lp)
        oid = str(p.get("official_product_id"))
        if oid in oids:
            out[oid] = p
    return out


def section_tiling_and_status() -> None:
    from pindao_parser.image_prep import prepare_tiles, plan_segments

    log("\n=== Section T: image tiling + three-status separation ===")
    prods = _load_real_products(["29726", "29727", "29749"])
    check("T0 found 3 real target products", len(prods) == 3, str(list(prods)))

    for oid, p in prods.items():
        tiles, warns, cov = prepare_tiles(p)
        check(f"T[{oid}] long image split into multiple tiles", len(tiles) >= 2,
              f"tiles={len(tiles)}")
        check(f"T[{oid}] coverage complete (no silent drop)", cov["complete"] is True,
              str(cov))
        check(f"T[{oid}] sent_tiles == planned_tiles",
              cov["sent_tiles"] == cov["planned_tiles"], str(cov))
        ok_trace = all(
            t.source_image_index is not None and isinstance(t.crop, dict)
            and t.crop.get("h", 0) > 0 and t.crop.get("w", 0) > 0
            for t in tiles)
        check(f"T[{oid}] every tile records source image id + crop box", ok_trace)
        ok_width = all(t.crop.get("w") == t.crop.get("original_width") for t in tiles)
        check(f"T[{oid}] tile width preserves original width (not squashed)", ok_width,
              str([t.crop.get("w") for t in tiles]))

    segs = plan_segments(2091, 1100, 120)
    check("T plan_segments overlap 120", segs == [(0, 1100), (980, 2091)], str(segs))
    check("T plan_segments no-gap coverage",
          segs[0][0] == 0 and segs[-1][1] == 2091 and segs[0][1] > segs[1][0])

    p = prods["29749"]
    tiles2, warns2, cov2 = prepare_tiles(p, max_tiles=2)
    check("T budget cap sent<=max_tiles", len(tiles2) <= 2, f"sent={len(tiles2)}")
    check("T budget cap marks coverage incomplete (not silent)", cov2["complete"] is False,
          str(cov2))
    check("T budget cap records uncovered regions", len(cov2["uncovered"]) > 0,
          f"uncovered={len(cov2['uncovered'])}")
    check("T budget cap raises explicit warning",
          any("未送入" in w or "超出预算" in w for w in warns2), str(warns2))

    p = prods["29726"]
    valid = json.dumps({"fields": {
        "name": {"value": "PHOTO SET", "source": "image:1",
                 "evidence": "PHOTO SET", "confidence": 0.99},
        "price_krw": {"value": "15,000", "source": "image:1",
                      "evidence": "15,000원", "confidence": 0.99},
        "package_contents": {"value": [{"item": "明信片", "quantity": 8}],
                             "source": "image:2", "evidence": "明信片8张",
                             "confidence": 0.9},
        "shown_variants": {"value": None, "source": "page_text",
                           "evidence": "", "confidence": 0},
        "random_attribute": {"value": None, "source": "page_text",
                             "evidence": "", "confidence": 0},
        "selection_rule": {"value": None, "source": "page_text",
                           "evidence": "", "confidence": 0},
        "material_size_spec": {"value": None, "source": "page_text",
                               "evidence": "", "confidence": 0},
        "detail_image_refs": {"value": [1, 2], "source": "image:1",
                              "evidence": "依据图块1,2", "confidence": 1.0},
    }}, ensure_ascii=False)
    pp = parse_product(p, StubClient(valid), task_id="t",
                       model_name="stub", prompt_version=PROMPT_VERSION)
    check("T3 model_status parsed", pp.model_status == "parsed", pp.model_status)
    check("T3 machine_check_status passed (all evidence present)",
          pp.machine_check_status == "passed", pp.machine_check_status)
    check("T3 product human_review_status stays pending",
          pp.human_review_status == "pending", pp.human_review_status)
    check("T3 field confidence 0.99 but human still pending",
          pp.price_krw.confidence == 0.99
          and pp.price_krw.human_review_status == "pending")
    check("T3 field machine passed separate from human pending",
          pp.price_krw.machine_check_status == "passed"
          and pp.price_krw.human_review_status == "pending")
    check("T3 tile_manifest persisted (original id + crop)",
          len(pp.tile_manifest) >= 2
          and all("source_image_index" in t and "crop" in t for t in pp.tile_manifest))


def _pf(value, evidence="ev", conf=0.9, errs=None) -> dict:
    return {"value": value, "source": "image:1", "evidence": evidence,
            "confidence": conf, "field_errors": errs or [],
            "verification_status": "confirmed", "machine_check_status": "passed",
            "human_review_status": "pending"}


def _synth_product(oid: str, **fields) -> dict:
    base = {k: _pf(None, "", 0.0) for k in (
        "name", "price_krw", "package_contents", "shown_variants",
        "random_attribute", "selection_rule", "material_size_spec",
        "detail_image_refs")}
    base.update(fields)
    base["official_product_id"] = oid
    base["tile_manifest"] = []
    base["image_coverage"] = {}
    return base


def section_strict_accuracy() -> None:
    log("\n=== Section S: strict accuracy (itemized + 4 categories + coverage) ===")
    ref = {"P1": {
        "name": "RANDOM TRADING CARD A ver.", "price_krw": 6000,
        "package_contents": "概念小卡1张＋自拍小卡1张",
        "shown_variants": "A版", "selection_rule": "两张分别随机",
    }}

    def eval_pkg(comps):
        p = _synth_product("P1", package_contents=_pf(comps, "ev", 0.9))
        return accuracy.evaluate([p], ref)["fields"]["package_contents"]

    d = eval_pkg([{"item": "概念小卡", "quantity": 1},
                  {"item": "自拍小卡", "quantity": 1}])
    check("S exact: item name+qty all match", d["exact"] == 1 and d["accuracy"] == 1.0, str(d))

    d = eval_pkg([{"item": "概念小卡", "quantity": 1}])
    check("S partial: missing one component", d["partial"] == 1 and d["exact"] == 0, str(d))

    d = eval_pkg([{"item": "手机壳", "quantity": 1}])
    check("S wrong: no component matches", d["wrong"] == 1, str(d))

    d = eval_pkg([{"item": "概念小卡", "quantity": 2},
                  {"item": "自拍小卡", "quantity": 1}])
    check("S qty mismatch NOT exact (no <=1 leniency)",
          d["exact"] == 0 and d["partial"] == 1, str(d))

    d = eval_pkg([{"item": "概念小卡", "quantity": 1},
                  {"item": "自拍小卡", "quantity": 1},
                  {"item": "赠品卡", "quantity": 1}])
    check("S extra component NOT exact (count leniency removed)",
          d["exact"] == 0, str(d))

    p = _synth_product("P1", package_contents=_pf(None, "", 0.0))
    d = accuracy.evaluate([p], ref)["fields"]["package_contents"]
    check("S empty parse on verified ref -> wrong (missed)", d["wrong"] == 1, str(d))

    ref_unv = {"P2": {"name": "X", "price_krw": None, "package_contents": "",
                      "shown_variants": "A版", "selection_rule": ""}}
    p = _synth_product("P2", price_krw=_pf(6000, "ev", 0.9))
    d = accuracy.evaluate([p], ref_unv)["fields"]["price_krw"]
    check("S unverified ref field -> unknown, excluded from denominator",
          d["unknown"] >= 1 and d["denominator"] == 0, str(d))

    p = _synth_product("P1", price_krw=_pf(9999, "ev", 0.9))
    d = accuracy.evaluate([p], ref)["fields"]["price_krw"]
    check("S accuracy vs coverage separated (wrong value: cov=1, acc=0)",
          d["accuracy"] == 0.0 and d["coverage"] == 1.0, str(d))

    d = accuracy.evaluate([_synth_product("P1")], ref)["fields"]["name"]
    check("S report has 4 categories + accuracy + coverage",
          all(k in d for k in ("exact", "partial", "wrong", "unknown",
                               "accuracy", "coverage")), str(d.keys()))


def section_regressions() -> None:
    """回归：detail_image_refs 归一化/恢复 + HTML 注入 list 兼容。"""
    log("\n=== Section R: detail_image_refs / html evidence regressions ===")
    from pindao_parser.html_injection import apply_html_structured

    product = {"product_key": "demo|1", "official_product_id": "1",
               "name": "DEMO", "detail_page_url": "https://example.com/p/1"}
    imgs = [
        ImageInput(index=1, data_url="data:image/jpeg;base64,AA==", source_image_index=1),
        ImageInput(index=2, data_url="data:image/jpeg;base64,AA==", source_image_index=1),
        ImageInput(index=3, data_url="data:image/jpeg;base64,AA==", source_image_index=2),
    ]

    def run(fields, images=None):
        return validate_product(
            {"fields": fields}, product, imgs if images is None else images,
            task_id="t", model_name="stub", prompt_version="test")

    # R1 模型直接输出裸数组 → 安全归一化（本次真实任务的缺陷）
    pp = run(_valid_fields(detail_image_refs=[1, 3]))
    check("R1 bare list detail_image_refs accepted",
          pp.detail_image_refs.value == [1, 3]
          and pp.detail_image_refs.source == "model_output_list",
          str(pp.detail_image_refs))
    check("R1 no 'field is not an object' error",
          all("field is not an object" not in e for e in pp.validation_errors),
          str(pp.validation_errors))
    check("R1 machine_check passed", pp.machine_check_status == "passed",
          pp.machine_check_status)

    # R2 JSON 字符串数组（模型有时把数组序列化成字符串）
    pp = run(_valid_fields(detail_image_refs="[2]"))
    check("R2 JSON string array accepted", pp.detail_image_refs.value == [2],
          str(pp.detail_image_refs))

    # R3 缺失 → 由采集清单确定性恢复
    fields = _valid_fields()
    fields.pop("detail_image_refs")
    pp = run(fields)
    check("R3 missing refs recovered from collection manifest",
          pp.detail_image_refs.value == [1, 2, 3]
          and pp.detail_image_refs.source == "collection_manifest",
          str(pp.detail_image_refs))
    check("R3 recovery is a warning, not a validation error",
          any("recovered from collection manifest" in w for w in pp.image_warnings)
          and not any("detail_image_refs" in e for e in pp.validation_errors),
          f"warnings={pp.image_warnings} errors={pp.validation_errors}")

    # R4 无采集图片且缺失 → 保留明确错误，不能假装通过
    fields = _valid_fields()
    fields.pop("detail_image_refs")
    pp = run(fields, images=[])
    check("R4 unrecoverable keeps explicit error",
          pp.detail_image_refs.machine_check_status == "failed"
          and any("field is not an object" in e for e in pp.detail_image_refs.field_errors),
          str(pp.detail_image_refs))

    # R5 HTML 注入：模型 variants 为 list 时不得崩溃（本次 warning 根因）
    pp = run(_valid_fields(shown_variants={
        "value": ["83z Ver.", "SJ Ver."], "source": "image:1,image:2",
        "evidence": "83z Ver. / SJ Ver.", "confidence": 0.9}))
    html = {"type": "Product", "member_names_short": [],
            "name_clean": "DEMO SET [A Ver. + B Ver.]",
            "description": "SET purchase only"}
    try:
        pp2 = apply_html_structured(pp, html)
        ok = True
    except Exception as e:  # noqa: BLE001
        ok = False
        pp2 = pp
        log(f"  apply_html_structured raised: {type(e).__name__}: {e}")
    check("R5 html injection tolerates list variants", ok)
    if ok:
        check("R5 variants conflict recorded (no hasVariant)",
              any(c.get("field") == "shown_variants" for c in pp2.conflicts))
        check("R5 machine status downgraded, not falsely passed",
              pp2.machine_check_status == "failed"
              and pp2.shown_variants.machine_check_status == "failed",
              f"{pp2.machine_check_status}/{pp2.shown_variants.machine_check_status}")
        check("R5 selection rule missing trigger recorded",
              any("has_variants_but_selection_rule_missing" in w
                  for w in pp2.image_warnings), str(pp2.image_warnings))

    # R6 ProductGroup：字符串 variants 仍可比较且不覆盖错误
    pp = run(_valid_fields(shown_variants={
        "value": "X / Y", "source": "image:1",
        "evidence": "X / Y", "confidence": 0.9}))
    pp3 = apply_html_structured(pp, {
        "type": "ProductGroup", "member_names_short": ["X", "Y"],
        "name_clean": "DEMO", "price_consistent": True, "price_krw": 6000})
    check("R6 ProductGroup variants string/list compatible",
          pp3.html_variants_source == "hasVariant"
          and pp3.shown_variants.value == "X / Y", str(pp3.shown_variants.value))


def main() -> None:
    log(f"test database ready: {TEST_DB}")
    settings = get_settings()
    engine = make_engine(settings.database_url)
    app = create_app()
    client = TestClient(app)
    # 阶段 4.2：采集/解析接口改为服务端管理员鉴权，测试使用本地开发令牌
    from backend.auth import expected_token  # noqa: E402
    client.headers.update({"X-Admin-Token": expected_token()})

    tmpdir = tempfile.mkdtemp(prefix="pindao_parse_test_")

    section_validator()
    section_parser_stub(tmpdir)
    section_tiling_and_status()
    section_strict_accuracy()
    section_regressions()
    section_worker_e2e(engine, settings, client, tmpdir)
    section_test_a(engine, settings, client)

    log(f"\n=== TOTAL: PASS={PASS} FAIL={FAIL} ===")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
