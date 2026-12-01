"""第四件独立商品测试 v2：INVITATION KIT (oid=29729)

简化版：跳过 HTML 实时提取（避免 Playwright 依赖），只跑视觉模型。
html_structured=None 时 parser 正常运行（不注入，纯视觉）。
"""
from __future__ import annotations
import json, os, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from pindao_parser.parser import parse_product
from pindao_parser.accuracy import evaluate

BASE = Path(__file__).resolve().parent
OUT_DIR = BASE / "output" / "fourth_test"
OUT_DIR.mkdir(parents=True, exist_ok=True)

TARGET_OID = 29729
TARGET_NAME = "INVITATION KIT"
IMG_DIR = BASE / "downloaded_images_v2" / "INVITATION_KIT"
REF_JSON = json.loads((BASE / "pindao_nct_dream_28_product_rules_draft.json").read_text(encoding="utf-8"))
REF = next(p for p in REF_JSON["products"] if p["official_product_id"] == TARGET_OID)

print("=" * 60)
print(f"第四件独立商品(纯视觉): {TARGET_NAME} (oid={TARGET_OID})")
print("=" * 60)

imgs = sorted(IMG_DIR.glob("*.jpg")) + sorted(IMG_DIR.glob("*.png"))
if not imgs:
    print(f"✗ 没图片！{IMG_DIR}"); sys.exit(1)
print(f"图片: {len(imgs)} 张 → tile 切分")

print(f"\n【参考字段（仅评估用，不喂模型）】")
for k in ["name", "price_krw", "package_contents", "shown_variants", "selection_rule", "material_size_weight"]:
    print(f"  {k}: {REF.get(k)}")

# 纯视觉（无 HTML 注入）
print(f"\n{'─'*60}")
print("调用 ModelScope ...")
t0 = time.time()
parsed, call = parse_product(
    product_id=4,
    official_product_id=TARGET_OID,
    product_name_hint=TARGET_NAME,
    image_paths=[str(p) for p in imgs],
    html_structured=None,  # 纯视觉，不注入
    tile_height=1100,
    tile_overlap=120,
    max_tiles=10,
    preferred_endpoint="auto",
)
elapsed = time.time() - t0
print(f"{'─'*60}")

print(f"耗时: {elapsed*1000:.0f}ms")
print(f"model_status: {parsed.model_status}")
print(f"machine_check_status: {parsed.machine_check_status}")
print(f"needs_review: {parsed.needs_review}")
print(f"tiles: {len(parsed.tile_manifest)}  coverage.complete={parsed.image_coverage.get('complete')}")
print(f"tokens: prompt={parsed.prompt_tokens} comp={parsed.completion_tokens}")

print(f"\n【字段对比】")
for field in ["name", "price_krw", "package_contents", "shown_variants", "selection_rule"]:
    ref_v = REF.get(field)
    model_v = getattr(parsed, field, None)
    print(f"  {field}:")
    print(f"    参考:  {ref_v}")
    print(f"    模型:  {model_v}")

print(f"\nconflicts: {len(parsed.conflicts)}")

acc = evaluate(results=[(parsed.model_dump(), REF)])
print(f"\n{'─'*60}")
print(f"核心准确率: {acc.accuracy*100:.1f}% ({acc.accuracy_numerator}/{acc.accuracy_denominator})")
print(f"覆盖率: {acc.coverage*100:.1f}% ({acc.coverage_numerator}/{acc.coverage_denominator})")
print(f"四分类: exact={acc.exact} partial={acc.partial} wrong={acc.wrong} unknown={acc.unknown}")
try:
    for pj in acc.products:
        for fj in pj.field_judgments:
            try:
                cat = fj.category.value.upper()
            except AttributeError:
                cat = str(fj.category).upper()
            fname = getattr(fj, "field", None) or getattr(fj, "name", "?")
            detail = getattr(fj, "detail", "")
            print(f"  [{cat:7s}] {fname:22s} {detail}")
except Exception as e:
    print(f"(field judgments print skipped: {e})")

(OUT_DIR / "parsed_result.json").write_text(json.dumps(parsed.model_dump(), ensure_ascii=False, indent=2), encoding="utf-8")
print(f"\n✓ 已保存 parsed_result.json → {OUT_DIR}")
