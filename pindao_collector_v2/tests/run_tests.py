"""阶段 1A 本地验收测试驱动（真实联网，不使用任何预置商品清单作为发现结果）。

运行：python tests/run_tests.py
需要关闭文件沙箱（采集器需向项目目录写 output/），见 README。
"""
from __future__ import annotations

import json
import re
import shutil
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from pindao_collector import CollectionRequest, run_collection  # noqa: E402
from pindao_collector import task_store  # noqa: E402

LEGACY_JSON = ROOT / "pindao_nct_dream_28_product_rules_draft.json"
TASKS = ROOT / "tasks"
OUTPUT = ROOT / "output"

PASS = 0
FAIL = 0
LOG: list[str] = []


def log(msg: str) -> None:
    print(msg, flush=True)
    LOG.append(msg)


def _name_matches(legacy: str, discovered: str) -> bool:
    """名称匹配：子串包含，或 legacy 的全部词元都出现在 discovered 中。"""
    l = (legacy or "").casefold()
    d = (discovered or "").casefold()
    if not l or not d:
        return False
    if l in d:
        return True
    lt = {t for t in re.split(r"[^a-z0-9가-힣]+", l) if len(t) >= 2}
    dt = {t for t in re.split(r"[^a-z0-9가-힣]+", d) if len(t) >= 2}
    return bool(lt) and lt.issubset(dt)


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        log(f"  [PASS] {name}" + (f" — {detail}" if detail else ""))
    else:
        FAIL += 1
        log(f"  [FAIL] {name}" + (f" — {detail}" if detail else ""))


def load_legacy() -> dict[str, dict]:
    data = json.loads(LEGACY_JSON.read_text(encoding="utf-8"))
    return {str(p["official_product_id"]): p for p in data["products"]}


def clean_task(task_id: str) -> None:
    d = OUTPUT / task_id
    if d.exists():
        shutil.rmtree(d)


def run_task_file(name: str) -> dict:
    req = CollectionRequest(**json.loads((TASKS / name).read_text(encoding="utf-8")))
    t0 = time.time()
    result = run_collection(req)
    dt = time.time() - t0
    log(f"  task={req.task_id} status={result.status} elapsed={dt:.1f}s stats={result.stats}")
    return result.model_dump()


def test_a_regression() -> None:
    log("\n=== Test A: 旧案例回归（自动发现 28 件 + 详情图）===")
    legacy = load_legacy()
    clean_task("test_a_regression")
    res = run_task_file("test_a_regression.json")

    prods = {p["official_product_id"]: p for p in res["products"] if p.get("official_product_id")}
    legacy_ids = set(legacy.keys())
    found_ids = set(prods.keys())
    check("发现商品数量=28", len(found_ids) == 28, f"found={len(found_ids)}")
    check("发现的 pid 集合与既有 28 件一致", found_ids == legacy_ids,
          f"only_in_found={found_ids - legacy_ids} only_in_legacy={legacy_ids - found_ids}")

    name_ok = 0
    link_ok = 0
    img_ok = 0
    mismatches: list[str] = []
    for pid, lp in legacy.items():
        p = prods.get(pid)
        if not p:
            continue
        if _name_matches(lp.get("name"), p.get("name")):
            name_ok += 1
        else:
            mismatches.append(f"{pid}: legacy='{lp.get('name')}' discovered='{(p.get('name') or '')[:50]}'")
        if pid in (p.get("detail_page_url") or ""):
            link_ok += 1
        if p.get("status") == "images_ok" and len(p.get("images") or []) >= 1:
            img_ok += 1
    for m in mismatches[:5]:
        log(f"    name mismatch: {m}")
    check("28 件名称均能在自动发现结果中匹配", name_ok == 28, f"matched={name_ok}/28")
    check("28 件来源链接均含官方 product_id", link_ok == 28, f"matched={link_ok}/28")
    check("28 件均成功下载详情长图", img_ok == 28, f"with_images={img_ok}/28")
    check("任务状态 completed", res["status"] == "completed", f"status={res['status']}")
    check("未伪造解析（parse_status=parse_not_run）",
          all(p.get("parse_status") == "parse_not_run" for p in res["products"]), "")


def test_b_no_preset() -> None:
    log("\n=== Test B: 移除预置清单，纯页面自动发现 ===")
    legacy = load_legacy()
    # 断言任务输入未携带任何预置商品清单
    task = json.loads((TASKS / "test_b_no_preset.json").read_text(encoding="utf-8"))
    hints = task.get("hints") or {}
    check("任务输入不含 expected_product_names", not hints.get("expected_product_names"), "")
    check("任务输入不含 known_detail_urls", not hints.get("known_detail_urls"), "")

    clean_task("test_b_no_preset")
    res = run_task_file("test_b_no_preset.json")
    prods = {p["official_product_id"] for p in res["products"] if p.get("official_product_id")}
    legacy_ids = set(legacy.keys())
    check("无预置清单仍从真实页面发现 28 件", len(prods) == 28, f"found={len(prods)}")
    check("发现集合与既有 28 件 pid 完全一致", prods == legacy_ids,
          f"diff={prods ^ legacy_ids}")
    check("任务状态 completed", res["status"] == "completed", f"status={res['status']}")


def test_x_post_graceful() -> None:
    log("\n=== Test X-post: 无法访问的贴文应明确报告需人工补充，不崩溃不伪造 ===")
    clean_task("test_x_post_graceful")
    res = run_task_file("test_x_post_graceful.json")
    check("任务未崩溃并返回结果", res is not None and isinstance(res.get("products"), list), "")
    check("无 confirmedCategoryUrl 时不伪造商品", len(res["products"]) == 0,
          f"products={len(res['products'])}")
    check("discovery_notes 记录了需人工补充/受阻",
          any(("manual" in n.lower() or "block" in n.lower() or "inaccessible" in n.lower()
               or "needs" in n.lower()) for n in res.get("discovery_notes", [])),
          f"notes={res.get('discovery_notes')}")


def test_c_recovery() -> None:
    log("\n=== Test C: 异常恢复——单商品失败后重跑，不全量重下 ===")
    legacy = load_legacy()
    # 依赖 Test A 已完成的 output/test_a_regression
    manifest = task_store.load_manifest("test_a_regression", str(OUTPUT))
    if not manifest:
        check("Test A 产物存在用于恢复测试", False, "run test_a first")
        return
    idx = task_store.product_index(manifest)
    target_pid = "29726"  # PHOTO SET
    other_pid = "29727"   # RANDOM TRADING CARD A ver.
    target_key = next((k for k, v in idx.items() if v.get("official_product_id") == target_pid), None)
    other_key = next((k for k, v in idx.items() if v.get("official_product_id") == other_pid), None)
    if not target_key or not other_key:
        check("恢复测试所需商品存在", False, f"target={target_key} other={other_key}")
        return

    other_sha_before = (idx[other_key].get("images") or [{}])[0].get("sha256")

    # 模拟 target 商品图片丢失 + 状态回退（模拟中断/失败）
    img_dir = task_store.product_image_dir("test_a_regression", str(OUTPUT), target_key)
    for f in img_dir.glob("*"):
        f.unlink()
    idx[target_key]["images"] = []
    idx[target_key]["status"] = "discovered"
    manifest["products"] = list(idx.values())
    task_store.save_manifest("test_a_regression", str(OUTPUT), manifest)
    check("模拟失败：已清空 target 图片并回退状态",
          not list(img_dir.glob("*")) and idx[target_key]["status"] == "discovered", "")

    # 重跑（同 task_id），应只补 target，复用其余
    req = CollectionRequest(**json.loads((TASKS / "test_a_regression.json").read_text(encoding="utf-8")))
    res = run_collection(req).model_dump()
    stats = res["stats"]
    check("其余 27 件复用未重下（products_reused=27）",
          stats.get("products_reused") == 27, f"reused={stats.get('products_reused')}")
    r_idx = {p["official_product_id"]: p for p in res["products"]}
    target_img_count = len(r_idx.get(target_pid, {}).get("images") or [])
    check("仅重下失败商品（downloaded == 该商品图片数，且远小于全量 56）",
          0 < stats.get("images_downloaded_this_run", -1) <= 5
          and stats["images_downloaded_this_run"] == target_img_count,
          f"downloaded_this_run={stats.get('images_downloaded_this_run')} target_imgs={target_img_count}")
    check("失败商品已恢复（status=images_ok 且有图）",
          r_idx.get(target_pid, {}).get("status") == "images_ok" and target_img_count >= 1,
          f"status={r_idx.get(target_pid, {}).get('status')}")
    other_sha_after = (r_idx.get(other_pid, {}).get("images") or [{}])[0].get("sha256")
    check("未受影响商品图片未被重新下载（sha256 不变）",
          other_sha_before and other_sha_before == other_sha_after,
          f"before={other_sha_before[:12]} after={str(other_sha_after)[:12]}")


def main() -> None:
    only = (sys.argv[1].upper() if len(sys.argv) > 1 else "")
    log(f"legacy products: {len(load_legacy())}  (filter={only or 'all'})")
    if not only or "A" in only:
        test_a_regression()
    if not only or "B" in only:
        test_b_no_preset()
    if not only or "X" in only:
        test_x_post_graceful()
    if not only or "C" in only:
        test_c_recovery()
    log(f"\n=== SUMMARY: PASS={PASS} FAIL={FAIL} ===")
    # 写日志文件
    (ROOT / "output").mkdir(exist_ok=True)
    (ROOT / "output" / "test_run_log.txt").write_text("\n".join(LOG), encoding="utf-8")
    sys.exit(1 if FAIL else 0)


if __name__ == "__main__":
    main()
