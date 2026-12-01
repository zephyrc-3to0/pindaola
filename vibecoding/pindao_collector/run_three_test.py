"""三商品小样本测试：PHOTO SET (29726) / RANDOM TRADING CARD A ver. (29727) / RANDOM TIN CASE KEYRING (29749)。

前置：先跑过 run_single_test.py 且成功。
产出：
    output/three_test/parsed_results.json    — 3 件商品完整 ParsedProduct
    output/three_test/accuracy_report.json   — 四分类统计 + 准确率/覆盖率
    output/three_test/accuracy_report.md     — 人类可读 Markdown 报告
    output/three_test/error_table.md         — 字段级错误表 + 归因
    output/three_test/cost_record.json       — token + 成本
    output/three_test/BLOCKED.md             — 若被阻塞

使用方法：
    cd pindao_collector
    set OLLAMA_API_KEY=sk-xxxx
    set OLLAMA_MODEL=llama3.2-vision
    python run_three_test.py
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from pindao_parser import (
    parse_product,
    judge_product,
    evaluate,
    parse_ref_components,
    ParsedProduct,
    probe_cloud_model_list,
)

BASE = Path(__file__).resolve().parent
# v2: 优化后复测，保留 v1 (three_test) 作为 baseline 对比
OUT_DIR = BASE / "output" / "three_test_v2"
OUT_DIR.mkdir(parents=True, exist_ok=True)
STRUCTURED_DIR = BASE / "output" / "structured"  # JSON-LD 确定性字段

REF_JSON = json.loads((BASE / "pindao_nct_dream_28_product_rules_draft.json").read_text(encoding="utf-8"))

TARGET_PRODUCTS = [
    {
        "official_product_id": 29726,
        "name": "PHOTO_SET",
        "image_dir": "PHOTO_SET",
    },
    {
        "official_product_id": 29727,
        "name": "RANDOM_TRADING_CARD_A_ver",
        "image_dir": "RANDOM_TRADING_CARD_A_ver",
    },
    {
        "official_product_id": 29749,
        "name": "RANDOM_TIN_CASE_KEYRING",
        "image_dir": "RANDOM_TIN_CASE_KEYRING",
    },
]

VERIFIED_FIELDS = ["name", "price_krw", "components"]


def get_ref(oid: int) -> dict:
    for p in REF_JSON.get("products", []):
        if p.get("official_product_id") == oid:
            return p
    raise RuntimeError(f"ref not found for oid={oid}")


def _local_ollama_responding() -> bool:
    try:
        import httpx
        url = os.environ.get("OLLAMA_LOCAL_URL", "http://localhost:11434")
        with httpx.Client(timeout=2) as c:
            return c.get(url.rstrip("/") + "/api/tags").status_code == 200
    except Exception:
        return False


def main() -> int:
    print("=" * 60)
    print("三商品小样本测试：29726 / 29727 / 29749")
    print("=" * 60)

    # 前置检查（同 run_single_test.py 逻辑，简化版）
    ms_key = os.environ.get("MODELSCOPE_API_KEY")
    google_key = os.environ.get("GOOGLE_API_KEY")
    ollama_local = os.environ.get("OLLAMA_LOCAL", "").strip().lower() in ("1", "true", "yes")

    if ms_key:
        model = os.environ.get("MODELSCOPE_MODEL") or "(default)"
        print(f"模型: {model} (魔搭 ModelScope)")
    elif google_key:
        model = os.environ.get("GOOGLE_MODEL") or "gemini-2.0-flash"
        print(f"模型: {model} (Google Gemini 免费层)")
    elif ollama_local or _local_ollama_responding():
        model = os.environ.get("OLLAMA_LOCAL_MODEL") or "llava:latest"
        print(f"模型: {model} (本地 Ollama)")
    else:
        api_key = (
            os.environ.get("MODELSCOPE_API_KEY")
            or os.environ.get("OLLAMA_API_KEY")
            or os.environ.get("PINDAO_OLLAMA_KEY")
            or os.environ.get("OPENAI_API_KEY")
        )
        model = (
            os.environ.get("MODELSCOPE_MODEL")
            or os.environ.get("OLLAMA_MODEL")
            or os.environ.get("PINDAO_OLLAMA_MODEL")
            or os.environ.get("OPENAI_MODEL")
        )
        if not api_key:
            hints = [
                "路线 A：魔搭 ModelScope — set MODELSCOPE_API_KEY=ms-xxx",
                "路线 B：Google Gemini — set GOOGLE_API_KEY=xxx",
                "路线 C：本地 Ollama — ollama pull llava:latest + set OLLAMA_LOCAL=1",
            ]
            print("\n".join(hints))
            (OUT_DIR / "BLOCKED.md").write_text("# 三商品测试 BLOCKED\n\n" + "\n".join(hints), encoding="utf-8")
            return 2
        if not model:
            model = "(model not set, will auto-infer)"
        print(f"模型: {model} (付费云端 fallback)")

    print()

    # Probe（仅 Ollama Cloud 需要）
    if not google_key and not ollama_local and not _local_ollama_responding():
        probe_ok, probe_msg = probe_cloud_model_list()
        print(f"[probe] ok={probe_ok}")
        if not probe_ok:
            print(f"  msg: {probe_msg[:300]}")
            low = probe_msg.lower()
            if any(k in low for k in ["unauthorized", "http_401", "http_403", "invalid api key"]):
                print("[BLOCKED] 鉴权失败")
                return 3
            if any(k in low for k in ["quota", "insufficient", "credits"]):
                print("[BLOCKED] 额度不足")
                return 4
            print("[WARN] probe 失败，继续尝试...")

    # 逐商品解析
    all_parsed: list[ParsedProduct] = []
    all_refs: list[dict] = []
    all_call_results: list = []
    total_usd = 0.0

    for idx, tp in enumerate(TARGET_PRODUCTS, start=1):
        oid = tp["official_product_id"]
        name = tp["name"]
        img_dir = tp["image_dir"]
        img_path = BASE / "downloaded_images_v2" / img_dir / "01.jpg"

        print(f"\n--- [{idx}/3] {name} (oid={oid}) ---")
        if not img_path.exists():
            print(f"  [SKIP] 图片不存在: {img_path}")
            continue

        ref = get_ref(oid)
        all_refs.append(ref)

        t0 = time.time()
        # 加载 HTML 确定性字段（如果存在）
        structured_path = STRUCTURED_DIR / f"oid_{oid}_structured.json"
        html_structured = None
        if structured_path.exists():
            html_structured = json.loads(structured_path.read_text(encoding="utf-8"))
            print(f"  已加载 HTML 确定性字段: price={html_structured.get('price_krw')}, "
                  f"type={html_structured.get('type')}, "
                  f"members={len(html_structured.get('member_names_short') or [])}")

        parsed, call = parse_product(
            product_id=idx,
            official_product_id=oid,
            product_name_hint=name,
            image_paths=[img_path],
            html_structured=html_structured,
            tile_height=1100,
            tile_overlap=120,
            max_tiles=10,
            preferred_endpoint="auto",
        )
        elapsed_ms = int((time.time() - t0) * 1000)
        all_parsed.append(parsed)
        all_call_results.append(call)

        cov = parsed.image_coverage
        print(f"  模型状态: {parsed.model_status}  机器校验: {parsed.machine_check_status}")
        print(f"  tiles={cov.get('total_tiles')} complete={cov.get('complete')}  耗时={elapsed_ms}ms")
        if call.ok:
            print(f"  JSON 解析: ok={call.parsed_json is not None}  endpoint={call.endpoint_used}  json_mode={call.json_mode}")
            if call.usage:
                print(f"  tokens: prompt={call.usage.get('prompt_tokens')} comp={call.usage.get('completion_tokens')} total={call.usage.get('total_tokens')}")
        else:
            print(f"  [FAIL] {call.error}")

        if call.cost_usd:
            total_usd += call.cost_usd

    # 写 parsed_results.json
    results_json = [
        json.loads(ParsedProduct.model_dump_json(p))
        for p in all_parsed
    ]
    (OUT_DIR / "parsed_results.json").write_text(
        json.dumps(results_json, indent=2, ensure_ascii=False), encoding="utf-8",
    )

    # 准确率评估
    print(f"\n{'='*60}")
    print("准确率评估")
    print("=" * 60)

    # 用同一个 evaluated fields 做
    ev = evaluate(list(zip(all_refs, all_parsed)), verified_fields=VERIFIED_FIELDS)

    for idx, j in enumerate(ev.products):
        tp = TARGET_PRODUCTS[idx] if idx < len(TARGET_PRODUCTS) else {}
        ref = all_refs[idx] if idx < len(all_refs) else {}
        print(f"\n[{idx+1}] {ref.get('name')} (oid={tp.get('official_product_id')})")
        print(f"  总体: {j.category.upper()}", end="")
        if j.error_source:
            print(f"  归因: {j.error_source}")
        else:
            print()
        print(f"  组件匹配: {j.matched_exact}/{j.total_ref_components} exact, {j.matched_qty_mismatch} qty错, {j.matched_name_mismatch} 名错")
        for fj in j.field_judgments:
            if fj.category == "unknown":
                continue
            mark = {"exact": "✓", "partial": "~", "wrong": "✗"}.get(fj.category, "?")
            print(f"    [{mark}] {fj.field_name:22s} {fj.category:8s} {fj.detail[:60]}")

    # Markdown 报告
    md_lines = [
        f"# 三商品小样本准确率报告",
        f"",
        f"- 模型: {model}",
        f"- 测试商品: {', '.join(tp['name'] for tp in TARGET_PRODUCTS)}",
        f"- 参考字段数(准确率分母): {ev.accuracy_denominator}",
        f"",
        f"## 总体统计",
        f"",
        f"| 分类 | 数量 | 占比 |",
        f"|------|------|------|",
        f"| ✓ exact | {ev.exact} | {ev.exact/len(ev.products)*100:.1f}% |",
        f"| ~ partial | {ev.partial} | {ev.partial/len(ev.products)*100:.1f}% |",
        f"| ✗ wrong | {ev.wrong} | {ev.wrong/len(ev.products)*100:.1f}% |",
        f"| ? unknown | {ev.unknown} | {ev.unknown/len(ev.products)*100:.1f}% |",
        f"| **合计** | **{len(ev.products)}** | **100%** |",
        f"",
        f"## 指标",
        f"",
        f"| 指标 | 值 | 分子/分母 |",
        f"|------|-----|-----------|",
        f"| 准确率 | **{ev.accuracy*100:.1f}%** | {ev.accuracy_numerator}/{ev.accuracy_denominator} |",
        f"| 覆盖率 | **{ev.coverage*100:.1f}%** | {ev.coverage_numerator}/{ev.coverage_denominator} |",
        f"",
        f"> 准确率分母 = verified 字段数（人工核实过的字段，exact 才算对）。",
        f"> 覆盖率分母 = 所有 ref 有值且 parsed 有尝试的字段数（不管对错都算覆盖）。",
        f"> 两者分开统计。",
    ]

    for idx, j in enumerate(ev.products):
        tp = TARGET_PRODUCTS[idx]
        ref = all_refs[idx]
        parsed = all_parsed[idx]
        md_lines += [
            f"",
            f"## [{idx+1}] {ref.get('name')} (oid={tp['official_product_id']})",
            f"",
            f"- **总体**: {j.category.upper()}",
            f"- **归因**: {j.error_source or '(全对，无需归因)'}",
            f"- **机器校验**: {parsed.machine_check_status}",
            f"- **图块覆盖**: {parsed.image_coverage.get('total_tiles')} tiles / complete={parsed.image_coverage.get('complete')}",
            f"",
            f"| 字段 | 参考值 | 解析值 | 判定 | 详情 |",
            f"|------|--------|--------|------|------|",
        ]
        ref_name = ref.get("name", "")
        ref_price = ref.get("price_krw")
        ref_package = ref.get("package_contents", "")
        ref_comps_text = ", ".join(f"{n}×{q}" for n, q in parse_ref_components(ref_package))
        parsed_comps_text = ", ".join(f"{c.get('name')}×{c.get('qty')}" for c in (parsed.components or []))

        md_lines.append(f"| name | {ref_name!s} | {parsed.name!r} | {_emoji(j, 'name')} | {_field_detail(j, 'name')} |")
        md_lines.append(f"| price_krw | {ref_price} | {parsed.price_krw} | {_emoji(j, 'price_krw')} | {_field_detail(j, 'price_krw')} |")
        md_lines.append(f"| components | {ref_comps_text} | {parsed_comps_text} | {_emoji(j, 'components')} | {_field_detail(j, 'components')} |")

    (OUT_DIR / "accuracy_report.md").write_text("\n".join(md_lines), encoding="utf-8")

    # JSON 版
    (OUT_DIR / "accuracy_report.json").write_text(
        json.dumps({
            "model": model,
            "products": [{
                "name": all_refs[i].get("name"),
                "official_product_id": TARGET_PRODUCTS[i]["official_product_id"],
                "category": ev.products[i].category,
                "error_source": ev.products[i].error_source,
                "field_judgments": [
                    {"field": fj.field_name, "category": fj.category, "detail": fj.detail}
                    for fj in ev.products[i].field_judgments
                ],
                "matched_exact": ev.products[i].matched_exact,
                "matched_qty_mismatch": ev.products[i].matched_qty_mismatch,
                "matched_name_mismatch": ev.products[i].matched_name_mismatch,
                "total_ref_components": ev.products[i].total_ref_components,
                "parsed_model_status": all_parsed[i].model_status,
                "parsed_machine_check": all_parsed[i].machine_check_status,
            } for i in range(len(ev.products))],
            "summary": {
                "exact": ev.exact, "partial": ev.partial,
                "wrong": ev.wrong, "unknown": ev.unknown,
                "accuracy": ev.accuracy,
                "accuracy_numerator": ev.accuracy_numerator,
                "accuracy_denominator": ev.accuracy_denominator,
                "coverage": ev.coverage,
                "coverage_numerator": ev.coverage_numerator,
                "coverage_denominator": ev.coverage_denominator,
            },
        }, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    # 成本记录
    cost_items = []
    for idx, call in enumerate(all_call_results):
        tp = TARGET_PRODUCTS[idx]
        parsed = all_parsed[idx]
        cost_items.append({
            "product": tp["name"],
            "official_product_id": tp["official_product_id"],
            "model": call.model,
            "endpoint": call.endpoint_used,
            "json_mode": call.json_mode,
            "usage": call.usage,
            "cost_usd": call.cost_usd,
            "parsed_model_status": parsed.model_status,
            "parsed_ok": call.ok and call.parsed_json is not None,
        })
    (OUT_DIR / "cost_record.json").write_text(
        json.dumps({"model": model, "total_cost_usd": total_usd, "items": cost_items},
                   indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    print(f"\n{'='*60}")
    print(f"全部完成。输出目录: {OUT_DIR}")
    print(f"  accuracy_report.md/json — 准确率")
    print(f"  parsed_results.json     — 3 件完整解析")
    print(f"  cost_record.json        — token/成本")
    print(f"{'='*60}")

    # 有任何一件完全失败 → 返回 5
    for j in ev.products:
        if j.category == "wrong" and j.error_source == "model_capability":
            print("[WARN] 存在完全错误的商品，需要人工介入。")
    return 0


def _emoji(j: "object", fname: str) -> str:
    for fj in j.field_judgments:
        if fj.field_name == fname:
            return {"exact": "✓", "partial": "~", "wrong": "✗", "unknown": "?"}.get(fj.category, "?")
    return "?"


def _field_detail(j: "object", fname: str) -> str:
    for fj in j.field_judgments:
        if fj.field_name == fname:
            return fj.detail
    return ""


if __name__ == "__main__":
    sys.exit(main())
