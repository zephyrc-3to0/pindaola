"""阶段 2 补充验收：真实模型小样本测试（3 件商品）。

范围（严格）：
- 只解析 3 件商品：PHOTO SET(29726)、RANDOM TRADING CARD A ver.(29727)、
  RANDOM TIN CASE KEYRING(29749)——使用本次真实采集的官方详情长图。
- **不把既有人工参考 JSON 作为模型输入**（参考 JSON 仅用于事后评估）。
- 保存模型版本、提示词版本、原始解析结果、真实 token 用量、成本估算与异常。
- 密钥只能通过环境变量配置（OPENAI_API_KEY / PINDAO_LLM_API_KEY）。
- 未配置密钥时保持 **BLOCKED**，禁止用 Stub 冒充真实模型结果（本脚本绝不注入 StubClient）。

附带：无论是否有密钥，都先执行「图片预处理检查」（tiling），把每件商品的图块清单
（原图 ID + 裁切位置）写入 preprocess_report.json，证明长图未被整体压扁。

运行：python tests/test_parse_real_sample.py
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

PG_PORT = os.environ.get("PINDAO_PG_PORT", "55432")
TEST_DB = "pindao_test"
os.environ["PINDAO_DATABASE_URL"] = f"postgresql+psycopg://postgres@127.0.0.1:{PG_PORT}/{TEST_DB}"
os.environ["PINDAO_OUTPUT_ROOT"] = str(ROOT / "output" / "backend_test")
os.environ["PINDAO_PARSE_HEARTBEAT_INTERVAL"] = "1"
os.environ["PINDAO_PARSE_POLL_INTERVAL"] = "1"

import psycopg  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

MANIFEST_DIR = ROOT / "output" / "backend_test" / "267dace7d92d48c3b930627757948fd5"
REF_PATH = ROOT / "pindao_nct_dream_28_product_rules_draft.json"
OUT_DIR = ROOT / "output" / "parse_test" / "real_sample"

TARGETS = [
    ("29726", "PHOTO SET"),
    ("29727", "RANDOM TRADING CARD A ver."),
    ("29749", "RANDOM TIN CASE KEYRING"),
]

PASS = 0
FAIL = 0


def log(msg: str) -> None:
    print(msg, flush=True)


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        log(f"  [PASS] {name}" + (f" — {detail}" if detail else ""))
    else:
        FAIL += 1
        log(f"  [FAIL] {name}" + (f" — {detail}" if detail else ""))


def reset_test_db() -> None:
    dsn = f"host=127.0.0.1 port={PG_PORT} user=postgres dbname=postgres"
    with psycopg.connect(dsn, autocommit=True) as conn:
        conn.execute(f'DROP DATABASE IF EXISTS "{TEST_DB}" WITH (FORCE)')
        conn.execute(f'CREATE DATABASE "{TEST_DB}"')


reset_test_db()

from backend import parse_worker  # noqa: E402
from backend.config import get_settings  # noqa: E402
from backend.db import make_engine, session_scope  # noqa: E402
from backend.main import create_app  # noqa: E402
from backend.models import CollectionTask  # noqa: E402
from backend.parse_models import ParseAttempt  # noqa: E402
from sqlalchemy import select  # noqa: E402

from pindao_parser import PROMPT_VERSION, get_model_client  # noqa: E402
from pindao_parser import accuracy  # noqa: E402
from pindao_parser.image_prep import prepare_tiles  # noqa: E402


def load_targets() -> dict[str, dict]:
    manifest = json.loads((MANIFEST_DIR / "manifest.json").read_text(encoding="utf-8"))
    by_oid = {str(p.get("official_product_id")): p for p in manifest.get("products", [])}
    out: dict[str, dict] = {}
    for oid, _label in TARGETS:
        p = by_oid.get(oid)
        if not p:
            continue
        for im in p.get("images", []):
            lp = im.get("local_path")
            if lp and not os.path.isabs(lp):
                im["local_path"] = str(ROOT / lp)
        out[oid] = p
    return out


def run_until_idle(engine, settings, model_client, max_iters=60) -> int:
    n = 0
    for _ in range(max_iters):
        pid = parse_worker.run_once(engine, settings, model_client=model_client)
        if pid is None:
            break
        n += 1
    return n


def summarize(client, task_id) -> dict:
    r = client.get(f"/api/collection-tasks/{task_id}/parse")
    assert r.status_code == 200, r.text
    return r.json()


def attempts_record(engine, task_id) -> dict:
    with session_scope(engine) as sess:
        rows = sess.scalars(select(ParseAttempt)
                            .where(ParseAttempt.task_id == task_id)
                            .order_by(ParseAttempt.created_at)).all()
        by_status: dict[str, int] = {}
        in_tok = out_tok = 0
        cost = 0.0
        detail = []
        for a in rows:
            by_status[a.status] = by_status.get(a.status, 0) + 1
            in_tok += a.input_tokens or 0
            out_tok += a.output_tokens or 0
            cost += a.cost_estimate or 0
            detail.append({"product_key": a.product_key, "status": a.status,
                           "model": a.model, "prompt_version": a.prompt_version,
                           "input_tokens": a.input_tokens, "output_tokens": a.output_tokens,
                           "cost_estimate": a.cost_estimate, "error": a.error})
    return {"attempts": len(rows), "by_status": by_status,
            "input_tokens": in_tok, "output_tokens": out_tok,
            "cost_estimate_usd": round(cost, 6),
            "note": "cost_estimate 为本地按 token 单价估算，不代表真实账单",
            "detail": detail}


def preprocess_check(prods: dict[str, dict]) -> dict:
    """图片预处理检查：真实长图分段裁切，记录图块->原图/裁切位置。"""
    log("=== 一、图片预处理检查（分段裁切）===")
    report = {"generated_at": datetime.now(timezone.utc).isoformat(),
              "products": {}}
    for oid, label in TARGETS:
        p = prods[oid]
        tiles, warns, cov = prepare_tiles(p)
        check(f"P[{oid}] {label}: 长图切为多块", len(tiles) >= 2, f"tiles={len(tiles)}")
        check(f"P[{oid}] 无静默丢弃（覆盖率完整）", cov.get("complete") is True, str(cov))
        check(f"P[{oid}] 图块记录原图ID+裁切位置",
              all(t.source_image_index is not None and isinstance(t.crop, dict)
                  for t in tiles))
        check(f"P[{oid}] 保持原始宽度未被整体压扁",
              all(t.crop.get("w") == t.crop.get("original_width") for t in tiles),
              str([t.crop.get("w") for t in tiles]))
        report["products"][oid] = {
            "label": label,
            "tiles": [
                {"tile_index": t.index, "source_image_index": t.source_image_index,
                 "crop": t.crop, "label": t.label}
                for t in tiles
            ],
            "coverage": cov,
            "warnings": warns,
            "data_url_bytes": [len(t.data_url) for t in tiles],
        }
    (OUT_DIR / "preprocess_report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    log(f"  预处理报告 -> {OUT_DIR / 'preprocess_report.json'}")
    return report


def write_error_table(results: list[dict], report: dict) -> None:
    by_oid = {str(r.get("official_product_id")): r for r in results}
    lines = ["# 字段级错误表（真实模型小样本）", ""]
    lines.append("| 字段 | 商品 | 判定 | 详情 | 归因(启发式) |")
    lines.append("|---|---|---|---|---|")
    any_row = False
    for field, d in list(report["fields"].items()) + \
            [("detail_image_refs", report["detail_image_refs"])]:
        for m in d["mismatches"]:
            any_row = True
            parsed = by_oid.get(m["official_product_id"], {})
            cause = accuracy.diagnose_error(field, m["category"], m["detail"], parsed)
            lines.append(f"| {field} | {m['official_product_id']} | {m['category']} | "
                         f"{m['detail']} | {cause} |")
    if not any_row:
        lines.append("| - | - | - | 无错误 | - |")
    (OUT_DIR / "error_table.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    settings = get_settings()
    engine = make_engine(settings.database_url)
    app = create_app()
    client = TestClient(app)

    prods = load_targets()
    check("找到 3 件目标商品", len(prods) == 3, str(list(prods)))

    # 一、图片预处理检查（不依赖模型，永远执行）
    preprocess_check(prods)

    # 二、灌入仅含 3 件商品的已完成采集任务（不重新采集、不批量 28 件）
    tmpdir = tempfile.mkdtemp(prefix="pindao_real_sample_")
    task_id = "real-sample-3"
    _ = tmpdir
    with session_scope(engine) as sess:
        sess.add(CollectionTask(
            id=task_id, source_url="https://m.smtownandstore.com/sample",
            normalized_url="https://m.smtownandstore.com/sample",
            dedup_key="real-sample-3", source_type="smtown",
            collection_status="completed", parse_status="not_started",
            result={"status": "completed",
                    "event_name": "NCT DREAM WELCOME, DREAMERS",
                    "products": [prods[oid] for oid, _ in TARGETS]},
            output_dir=None,
        ))

    r = client.post(f"/api/collection-tasks/{task_id}/parse")
    check("触发 3 件商品解析", r.status_code == 200 and r.json().get("queued") == 3, r.text)

    has_key = bool(os.environ.get("OPENAI_API_KEY") or os.environ.get("PINDAO_LLM_API_KEY"))

    if has_key:
        log("\n=== 二、真实模型调用（检测到 API 密钥）===")
        real_client = get_model_client()
        model_label = real_client.model
        t0 = time.time()
        processed = run_until_idle(engine, settings, real_client)
        elapsed = time.time() - t0
        log(f"  已处理 {processed} 件，用时 {elapsed:.1f}s，模型={model_label}")
        s = summarize(client, task_id)
        results = [p["result"] for p in s["products"] if p.get("result")]
        check("三件商品均经真实模型完成", s["completed"] == 3 and len(results) == 3,
              f"completed={s['completed']} results={len(results)}")

        # 原始解析结果 + 模型/提示词版本
        (OUT_DIR / "raw_results_real.json").write_text(json.dumps({
            "task_id": task_id, "model": model_label, "prompt_version": PROMPT_VERSION,
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "real_model": True,
            "targets": [{"official_product_id": oid, "label": lbl} for oid, lbl in TARGETS],
            "products": results,
        }, ensure_ascii=False, indent=2), encoding="utf-8")

        # token/成本
        cost = attempts_record(engine, task_id)
        (OUT_DIR / "cost_record.json").write_text(
            json.dumps(cost, ensure_ascii=False, indent=2), encoding="utf-8")
        log(f"  token: in={cost['input_tokens']} out={cost['output_tokens']} "
            f"est=${cost['cost_estimate_usd']}")

        # 对照人工核实字段逐项评估（参考 JSON 仅用于评估，未喂给模型）
        ref_all = accuracy.load_reference(REF_PATH)
        ref = {oid: ref_all[oid] for oid, _ in TARGETS if oid in ref_all}
        report = accuracy.evaluate(results, ref)
        (OUT_DIR / "accuracy_report.md").write_text(accuracy.format_report(report),
                                                    encoding="utf-8")
        (OUT_DIR / "accuracy_report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        write_error_table(results, report)
        log("\n" + accuracy.format_report(report))
        log(f"  准确率报告 -> {OUT_DIR / 'accuracy_report.md'}")
        log(f"  字段级错误表 -> {OUT_DIR / 'error_table.md'}")
    else:
        log("\n=== 二、真实模型调用：BLOCKED（未配置 API 密钥）===")
        # 绝不注入 StubClient：让 worker 走“未配置 -> blocked”真实分支
        processed = run_until_idle(engine, settings, None)
        s = summarize(client, task_id)
        log(f"  worker 处理 {processed} 件；各状态: "
            f"completed={s['completed']} blocked={s['blocked']} failed={s['failed']}")
        check("无密钥时三件商品均为 blocked（非伪造成功）",
              s["blocked"] == 3 and s["completed"] == 0,
              f"completed={s['completed']} blocked={s['blocked']}")
        check("无密钥时任务 parse_status 非 completed",
              s["parse_status"] != "completed", s["parse_status"])

        blocked_md = (
            "# 真实模型小样本测试：BLOCKED\n\n"
            "未配置真实模型 API 密钥（OPENAI_API_KEY / PINDAO_LLM_API_KEY）。\n\n"
            "为遵守『未配置不得伪造 AI 解析成功』原则，本脚本**未调用任何模型、未使用 Stub 冒充**，"
            "三件商品在数据库中均为 blocked。\n\n"
            "已完成的准备工作：\n"
            "1. 图片预处理检查：3 件商品真实长图已分段裁切，图块清单（原图 ID + 裁切位置）见 "
            "preprocess_report.json。\n"
            "2. 解析管线已就绪，配置密钥后重跑本脚本即对 3 件商品执行真实模型解析并生成：\n"
            "   - raw_results_real.json（原始解析结果 + 模型/提示词版本）\n"
            "   - accuracy_report.md/json（对照人工核实字段的准确率与覆盖率）\n"
            "   - error_table.md（字段级错误 + 归因：图片预处理/提示词/模型能力）\n"
            "   - cost_record.json（真实 token 用量与成本估算）\n\n"
            "配置方式：`set OPENAI_API_KEY=...`（或 PINDAO_LLM_API_KEY），可选 OPENAI_BASE_URL / OPENAI_MODEL。\n"
        )
        (OUT_DIR / "BLOCKED.md").write_text(blocked_md, encoding="utf-8")
        log("\n" + blocked_md)
        log(f"  BLOCKED 说明 -> {OUT_DIR / 'BLOCKED.md'}")

    log(f"\n=== TOTAL: PASS={PASS} FAIL={FAIL} ===")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
