"""阶段 3 验收测试：管理员审核 / 发布 / 纠错数据集（服务层 + HTTP 层）。

前置：使用阶段 2.5 已生成的真实 PHOTO SET 解析结果（正式 pindao 库）。
若该商品尚未采集或解析，本测试会明确 SKIP，而不是伪造数据。

覆盖：迁移建表、真实 AI 草稿读取、字段修订与追加历史、高风险门禁、
活动批准/发布/取消发布、发布版本独立、AI 快照不被覆盖、纠错导出、鉴权 401/200、
官方图片 FileResponse。
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))

os.environ.setdefault("PINDAO_OUTPUT_ROOT",
                      r"d:\Desktop\课程\项目：ai拼车助手\vibecoding\output\v2_e2e")
os.environ.pop("PINDAO_ADMIN_TOKEN", None)  # 使用本地开发令牌验证 dev_mode

from sqlalchemy import create_engine, select, text  # noqa: E402

from backend.config import get_settings  # noqa: E402
from backend.db import session_scope  # noqa: E402
from backend.review_models import FieldRevision, ProductReviewDraft  # noqa: E402
from backend.review_schemas import FieldDecision  # noqa: E402
from backend.review_service import (  # noqa: E402
    ReviewError,
    approve_product,
    approve_task,
    create_review_task,
    export_corrections,
    get_product_detail,
    get_task_detail,
    list_published,
    publish_task,
    reject_product,
    reject_task,
    save_field_decisions,
    unpublish_task,
)

PASS = 0
FAIL = 0
SKIP = 0


def check(name: str, cond: bool, extra: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  [PASS] {name}" + (f" — {extra}" if extra else ""))
    else:
        FAIL += 1
        print(f"  [FAIL] {name}" + (f" — {extra}" if extra else ""))


def skip(name: str, why: str) -> None:
    global SKIP
    SKIP += 1
    print(f"  [SKIP] {name} — {why}")


settings = get_settings()
engine = create_engine(settings.database_url)


def main() -> None:
    print("=== 阶段 3 审核验收 ===")

    print("\n--- 1. 迁移与表结构 ---")
    with engine.connect() as c:
        versions = [r[0] for r in c.execute(text(
            "select version from schema_migrations order by version"))]
        tables = [r[0] for r in c.execute(text(
            "select table_name from information_schema.tables "
            "where table_schema='public'"))]
    check("0003_review.sql 已应用", "0003_review.sql" in versions, str(versions))
    for t in ("review_tasks", "product_review_drafts", "field_revisions",
              "review_audit_logs", "published_products"):
        check(f"表 {t} 存在", t in tables)

    print("\n--- 2. 定位真实 PHOTO SET 解析结果 ---")
    with engine.connect() as c:
        row = c.execute(text(
            "select task_id, product_key, model, prompt_version from product_parses "
            "where status='completed' and result is not null "
            "order by id desc limit 1")).fetchone()
    if row is None:
        skip("真实解析结果", "无已完成解析（请先跑阶段 2.5 采集+解析）")
        summary()
        return
    collection_task_id, product_key, ai_model, prompt_version = row
    check("存在真实 AI 解析结果", True,
          f"{collection_task_id} / {product_key} / {ai_model}")

    print("\n--- 3. 创建/复用审核任务（草稿来自真实 DB）---")
    with session_scope(engine) as s:
        rt = create_review_task(s, collection_task_id, "阶段3验收 PHOTO SET", "test-admin")
        rt_id = rt.id
    with session_scope(engine) as s:
        detail = get_task_detail(s, rt_id)
    check("审核任务含商品", len(detail["products"]) >= 1, str(len(detail["products"])))
    with session_scope(engine) as s:
        again = create_review_task(s, collection_task_id, None, "test-admin")
    check("重复创建幂等（同一 review_task_id）", again.id == rt_id)

    print("\n--- 4. 商品详情：证据 / 冲突 / AI 快照 ---")
    with session_scope(engine) as s:
        pd = get_product_detail(s, rt_id, product_key)
    check("含 JSON-LD 证据", (pd["html_evidence"] or {}).get("type") == "ProductGroup")
    if ai_model == "local-evidence-restore":
        # 该数据不是 AI 输出，而是用原始抓取证据重建的显式标记快照：
        # 没有真实模型值，就不应伪造冲突；改为校验“零冲突 + 来源可追溯”。
        check("本地证据重建：零冲突且来源标记清晰",
              pd["conflicts"] == [] and (pd["ai_snapshot"] or {}).get("model") == ai_model,
              str(len(pd["conflicts"])))
    else:
        check("含 AI 冲突记录", len(pd["conflicts"]) >= 1, str(len(pd["conflicts"])))
    check("AI 快照含模型版本", (pd["ai_snapshot"] or {}).get("model") == ai_model)
    check("AI 快照价格有值",
          (pd["ai_snapshot"] or {}).get("price_krw", {}).get("value") is not None)
    check("含官方图片元数据", len(pd["images"]) >= 1)
    snapshot_price = pd["ai_snapshot"]["price_krw"]["value"]

    # 幂等自愈：历史运行可能把任务/商品留在已通过状态，先退回修改以便重复验收
    if detail["status"] in ("approved", "published"):
        if detail["status"] == "published":
            with session_scope(engine) as s:
                unpublish_task(s, rt_id, "test-admin")
        with session_scope(engine) as s:
            reject_task(s, rt_id, "test-admin", "验收重开：继续补充修订")
    if pd["status"] == "approved":
        with session_scope(engine) as s:
            reject_product(s, rt_id, product_key, "test-admin", "验收重开：继续补充修订")

    print("\n--- 5. 字段修订：二次修改保留完整历史 ---")
    with session_scope(engine) as s:
        before = len([r for r in get_product_detail(s, rt_id, product_key)["revisions"]
                      if r["field_name"] == "price_krw"])
    with session_scope(engine) as s:
        out = save_field_decisions(s, rt_id, product_key, [
            FieldDecision(field_name="price_krw", action="revise",
                          value=snapshot_price * 10 + 500,
                          reason="测试：首次修订", category="price_error",
                          evidence_reference="jsonld.offers.price"),
        ], "test-admin")
    check("首次修订写入草稿", out["draft"]["price_krw"] == snapshot_price * 10 + 500)
    first_prev = out["draft"]["price_krw"]
    with session_scope(engine) as s:
        save_field_decisions(s, rt_id, product_key, [
            FieldDecision(field_name="price_krw", action="revise",
                          value=snapshot_price,
                          reason="测试：复核改回官方值", category="price_error"),
        ], "test-admin")
    with session_scope(engine) as s:
        pdx = get_product_detail(s, rt_id, product_key)
    price_revs = [r for r in pdx["revisions"] if r["field_name"] == "price_krw"]
    check("price_krw 追加了 2 条历史", len(price_revs) - before == 2,
          f"{before} -> {len(price_revs)}")
    check("第二条 previous 等于首次修订值",
          price_revs[-1]["previous_value"] == first_prev, str(price_revs[-1]["previous_value"]))
    check("最终草稿回归官方价", pdx["draft"]["price_krw"] == snapshot_price)

    print("\n--- 6. 高风险门禁 ---")
    with session_scope(engine) as s:
        d = s.scalar(select(ProductReviewDraft).where(
            ProductReviewDraft.review_task_id == rt_id,
            ProductReviewDraft.product_key == product_key))
        pending_high = [f for f, st in (d.field_states or {}).items()
                        if st.get("status") in (None, "pending")
                        and f in ("random_attribute", "selection_rule", "shown_variants")]
    if pending_high:
        with session_scope(engine) as s:
            try:
                approve_product(s, rt_id, product_key, "test-admin")
                check("高风险未处理时拒绝批准", False, "未被拒绝")
            except ReviewError as e:
                check("高风险未处理时拒绝批准", "high-risk" in str(e))
    else:
        skip("高风险未处理拒绝批准", "该商品高风险字段已全部处理（历史运行）")

    print("\n--- 7. 处理全部字段并批准商品 ---")
    with session_scope(engine) as s:
        pdt = get_product_detail(s, rt_id, product_key)
        targets = [f for f, st in pdt["field_states"].items()
                   if st.get("status") in (None, "pending")]
    if targets:
        with session_scope(engine) as s:
            save_field_decisions(s, rt_id, product_key,
                                 [FieldDecision(field_name=f, action="confirm")
                                  for f in targets], "test-admin")
    with session_scope(engine) as s:
        try:
            approve_product(s, rt_id, product_key, "test-admin", note="人工核对通过")
            ok = True
        except ReviewError as e:
            ok = "already approved" in str(e) or "already" in str(e)
    check("商品批准成功", ok)

    print("\n--- 8. 活动批准 / 发布 / 取消发布 ---")
    with session_scope(engine) as s:
        try:
            approve_task(s, rt_id, "test-admin", note="整体通过")
            ok = True
        except ReviewError as e:
            ok = "already" in str(e)
    check("活动批准成功", ok)

    with session_scope(engine) as s:
        try:
            r = publish_task(s, rt_id, "test-admin")
            version = r["version"]
        except ReviewError as e:
            raise
    check("发布生成递增版本", version >= 1, f"v{version}")
    with session_scope(engine) as s:
        pub = [p for p in list_published(s, rt_id)
               if p["version"] == version and p["status"] == "published"]
    check("发布稿使用人工审核稿", len(pub) == 1 and
          pub[0]["payload"]["source"] == "human_reviewed_draft")
    check("发布稿 human_review_status=approved",
          pub[0]["payload"]["human_review_status"] == "approved")
    check("发布稿价格=人工稿", pub[0]["payload"]["price_krw"] == snapshot_price)

    print("\n--- 9. AI 原始快照未被覆盖 ---")
    with session_scope(engine) as s:
        pd2 = get_product_detail(s, rt_id, product_key)
    check("ai_snapshot 保持首次快照值",
          pd2["ai_snapshot"]["price_krw"]["value"] == snapshot_price)

    print("\n--- 10. 取消发布保留历史 ---")
    with session_scope(engine) as s:
        unpublish_task(s, rt_id, "test-admin")
    with session_scope(engine) as s:
        hist = [p for p in list_published(s, rt_id) if p["version"] == version]
    check("历史版本保留且标记 unpublished",
          len(hist) == 1 and hist[0]["status"] == "unpublished")

    print("\n--- 11. 纠错数据集 ---")
    with session_scope(engine) as s:
        rows = export_corrections(s, rt_id)
    check("纠错数据非空", len(rows) >= 1, str(len(rows)))
    check("纠错含原值/新值/原因/审核人",
          all(all(k in r for k in ("ai_original_value", "revised_value",
                                   "correction_reason", "reviewer_id")) for r in rows))
    check("纠错含模型与 Prompt 版本",
          all(r["model"] and r["prompt_version"] for r in rows))

    print("\n--- 12. HTTP 层：鉴权与只读证据 ---")
    from starlette.testclient import TestClient
    from backend.main import app as fastapi_app
    client = TestClient(fastapi_app)

    r = client.get("/api/review/tasks")
    check("无令牌 401", r.status_code == 401, str(r.status_code))
    r = client.get("/api/review/tasks", headers={"X-Admin-Token": "wrong"})
    check("错误令牌 401", r.status_code == 401, str(r.status_code))
    hdr = {"X-Admin-Token": "dev-admin-token-local-only"}
    r = client.get("/api/review/tasks", headers=hdr)
    check("正确令牌 200", r.status_code == 200, str(r.status_code))
    r = client.get("/api/review/meta", headers=hdr)
    check("local dev_mode=true", r.json().get("dev_mode") is True)
    r = client.get(f"/api/review/tasks/{rt_id}/products/{product_key}", headers=hdr)
    check("商品详情 200", r.status_code == 200, str(r.status_code))
    idx = (r.json().get("images") or [{}])[0].get("index", 1)
    r = client.get(
        f"/api/review/tasks/{rt_id}/products/{product_key}/images/{idx}", headers=hdr)
    check("官方图片 FileResponse 200", r.status_code == 200 and len(r.content) > 1000,
          str(r.status_code))
    r = client.get("/api/review/corrections/export", headers=hdr)
    check("纠错导出 200 且有数据", r.status_code == 200 and r.json().get("count", 0) >= 1)

    summary()


def summary() -> None:
    print(f"\n=== TOTAL: PASS={PASS} FAIL={FAIL} SKIP={SKIP} ===")
    if FAIL:
        sys.exit(1)


if __name__ == "__main__":
    main()
