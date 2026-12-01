"""单商品冒烟测试：PHOTO SET 29726。

验证：
1. 真实图片切片 → 模型输入数据格式正确
2. 模型返回 JSON → Pydantic 校验通过
3. 产出字段级错误表
4. 真 API 额度/鉴权/模型可用性

使用方法：
    cd pindao_collector
    set OLLAMA_API_KEY=sk-xxxx
    set OLLAMA_MODEL=llama3.2-vision
    python run_single_test.py

无密钥时明确 BLOCKED，绝不伪造结果。
"""
from __future__ import annotations

import json
import os
import sys
import time
from pathlib import Path

# 把当前目录加到 sys.path，pindao_parser 可 import
sys.path.insert(0, str(Path(__file__).resolve().parent))

from pindao_parser import (
    parse_product,
    probe_cloud_model_list,
    parse_ref_components,
    ParsedProduct,
)

BASE = Path(__file__).resolve().parent
OUT_DIR = BASE / "output" / "single_test"
OUT_DIR.mkdir(parents=True, exist_ok=True)

IMAGE_PATH = BASE / "downloaded_images_v2" / "PHOTO_SET" / "01.jpg"
PRODUCT_NAME_HINT = "PHOTO_SET"
REF_JSON_PATH = BASE / "pindao_nct_dream_28_product_rules_draft.json"
OFFICIAL_PRODUCT_ID = 29726


def check_preconditions() -> tuple[bool, str]:
    """检查前置条件，返回 (ok, msg)。

    支持 4 条路（按顺序）：
    1. ModelScope（魔搭） OpenAI 兼容端点 — MODELSCOPE_API_KEY (+ MODELSCOPE_MODEL)
    2. Google Gemini 免费层 — GOOGLE_API_KEY
    3. 本地 Ollama — OLLAMA_LOCAL=1 或 localhost:11434 响应
    4. 其他付费云端 — API Key + Model
    """
    if not IMAGE_PATH.exists():
        return False, f"图片不存在: {IMAGE_PATH}"

    ms_key = os.environ.get("MODELSCOPE_API_KEY")
    ms_model = os.environ.get("MODELSCOPE_MODEL")
    if ms_key:
        return True, f"MODELSCOPE_API_KEY=SET  model={ms_model or '(default)'}"

    google_key = os.environ.get("GOOGLE_API_KEY")
    ollama_local = os.environ.get("OLLAMA_LOCAL", "").strip().lower() in ("1", "true", "yes")
    ollama_local_url = os.environ.get("OLLAMA_LOCAL_URL", "http://localhost:11434")

    if google_key:
        model = os.environ.get("GOOGLE_MODEL") or "gemini-2.0-flash"
        return True, f"GOOGLE_API_KEY=SET  model={model}  (零成本免费层)"

    if ollama_local or _local_ollama_responding(ollama_local_url):
        model = os.environ.get("OLLAMA_LOCAL_MODEL") or "llava:latest"
        return True, f"本地 Ollama {ollama_local_url}  model={model}  (完全零成本)"

    # 付费云端 fallback
    api_key = (
        os.environ.get("OLLAMA_API_KEY")
        or os.environ.get("PINDAO_OLLAMA_KEY")
        or os.environ.get("OPENAI_API_KEY")
        or os.environ.get("DASHSCOPE_API_KEY")
    )
    model = (
        os.environ.get("OLLAMA_MODEL")
        or os.environ.get("PINDAO_OLLAMA_MODEL")
        or os.environ.get("OPENAI_MODEL")
    )
    if api_key and model:
        return True, f"付费云端 key=SET model={model}"

    # 什么都没有 → BLOCKED，给出路线
    hints = [
        "路线 A：魔搭 ModelScope（推荐）",
        "  1. https://modelscope.cn/my/console/token 申请 Token",
        "  2. set MODELSCOPE_API_KEY=ms-xxx",
        "  3. set MODELSCOPE_MODEL=Qwen/Qwen3.5-35B-A3B",
        "",
        "路线 B：Google Gemini 免费层",
        "  1. https://aistudio.google.com/apikey 免费申请",
        "  2. set GOOGLE_API_KEY=你的key",
        "",
        "路线 C：本地 Ollama",
        "  1. https://ollama.com/download 安装",
        "  2. ollama pull llava:latest",
        "  3. set OLLAMA_LOCAL=1",
    ]
    return False, "\n".join(hints)


def _local_ollama_responding(url: str) -> bool:
    try:
        import httpx
        with httpx.Client(timeout=2) as c:
            return c.get(url.rstrip("/") + "/api/tags").status_code == 200
    except Exception:
        return False


def load_ref() -> dict:
    data = json.loads(REF_JSON_PATH.read_text(encoding="utf-8"))
    for p in data.get("products", []):
        if p.get("official_product_id") == OFFICIAL_PRODUCT_ID:
            return p
    raise RuntimeError(f"ref not found for oid={OFFICIAL_PRODUCT_ID}")


def main() -> int:
    print("=" * 60)
    print("单商品冒烟测试：PHOTO SET (official_product_id=29726)")
    print("=" * 60)

    # 1. 前置检查
    ok, msg = check_preconditions()
    print(f"前置条件: {msg}")
    if not ok:
        print("\n[BLOCKED]", msg)
        blocked_md = OUT_DIR / "BLOCKED.md"
        blocked_md.write_text(
            f"# 单商品测试 BLOCKED\n\n"
            f"原因：{msg}\n\n"
            f"图片路径：{IMAGE_PATH}\n"
            f"模型：{os.environ.get('OLLAMA_MODEL', '(未设置)')}\n\n"
            f"请先设置环境变量后重试：\n"
            f"```\nset OLLAMA_API_KEY=sk-xxx\nset OLLAMA_MODEL=<vision-model-name>\npython run_single_test.py\n```\n",
            encoding="utf-8",
        )
        print(f"BLOCKED 报告已写入: {blocked_md}")
        return 2

    # 2. probe 逻辑（仅 Ollama Cloud 需要；Google / Ollama Local 跳过）
    google_key = os.environ.get("GOOGLE_API_KEY")
    ollama_local = os.environ.get("OLLAMA_LOCAL", "").strip().lower() in ("1", "true", "yes")
    if google_key:
        print("\n[1/3] Google Gemini 免费层 — 跳过 Ollama Cloud probe")
    elif ollama_local:
        print("\n[1/3] 本地 Ollama — 跳过 Ollama Cloud probe")
    else:
        print("\n[1/3] 探测 Ollama Cloud 模型列表...")
        probe_ok, probe_msg = probe_cloud_model_list()
        print(f"  结果: ok={probe_ok}")
        if not probe_ok:
            print(f"  失败原因: {probe_msg[:300]}")
            if any(k in probe_msg.lower() for k in ["unauthorized", "http_401", "http_403", "invalid api key"]):
                print("\n[BLOCKED] API 鉴权失败，请检查密钥。")
                return 3
            if "quota" in probe_msg.lower() or "insufficient" in probe_msg.lower():
                print("\n[BLOCKED] 额度不足，请充值后重试。")
                return 4
            print("\n[WARN] 无法探测模型列表，但继续尝试直接调用...")

    # 3. 解析
    print("\n[2/3] 调用模型解析 (endpoint=auto)...")
    t0 = time.time()
    parsed, call_result = parse_product(
        product_id=1,
        official_product_id=OFFICIAL_PRODUCT_ID,
        product_name_hint=PRODUCT_NAME_HINT,
        image_paths=[IMAGE_PATH],
        tile_height=1100,
        tile_overlap=120,
        max_tiles=10,
        preferred_endpoint="auto",
    )
    elapsed_ms = int((time.time() - t0) * 1000)

    print(f"  模型: {call_result.model}")
    print(f"  端点: {call_result.endpoint_used} (json_mode={call_result.json_mode})")
    print(f"  耗时: {elapsed_ms}ms")
    print(f"  结果: ok={call_result.ok} model_status={parsed.model_status}")
    if call_result.usage:
        print(f"  token: prompt={call_result.usage.get('prompt_tokens')} comp={call_result.usage.get('completion_tokens')} total={call_result.usage.get('total_tokens')}")
    if not call_result.ok:
        print(f"  错误: {call_result.error}")

    # 4. 输出
    raw_out = OUT_DIR / "parsed_result.json"
    # dataclass 不可直接 json 化——用 ParsedProduct.model_dump()
    raw_out.write_text(
        ParsedProduct.model_dump_json(parsed, indent=2),
        encoding="utf-8",
    )
    print(f"\n[3/3] 结果已写入 {raw_out}")

    # 成本记录（初步——Ollama Cloud 可能返回 usage，成本算 0 除非模型自己有定价）
    cost_record = {
        "product": "PHOTO_SET",
        "official_product_id": OFFICIAL_PRODUCT_ID,
        "model": call_result.model,
        "endpoint": call_result.endpoint_used,
        "json_mode": call_result.json_mode,
        "elapsed_ms": elapsed_ms,
        "usage": call_result.usage,
        "cost_usd": None,  # 需要查 Ollama Cloud 定价表手动填
    }
    (OUT_DIR / "cost_record.json").write_text(
        json.dumps(cost_record, indent=2, ensure_ascii=False), encoding="utf-8",
    )

    # 5. 简单准确率评估（只用参考的关键字段）
    ref = load_ref()
    ref_comps = parse_ref_components(ref.get("package_contents", ""))
    parsed_comps = parsed.components or []
    print(f"\n=== 参考 vs 解析 ===")
    print(f"  name:     ref={ref.get('name')!r} parsed={parsed.name!r}")
    print(f"  price:    ref={ref.get('price_krw')} parsed={parsed.price_krw}")
    print(f"  ref comps ({len(ref_comps)}): {ref_comps}")
    print(f"  parsed comps ({len(parsed_comps)}): {parsed_comps}")
    print(f"  machine_check_status: {parsed.machine_check_status}")
    print(f"  validation_errors: {parsed.validation_errors}")
    print(f"  image_warnings: {parsed.image_warnings}")

    # 覆盖率（图块）
    cov = parsed.image_coverage
    print(f"\n  tiling: tiles={cov.get('total_tiles')} complete={cov.get('complete')}")
    for fld, fj in parsed.fields.items():
        if fj.machine_check_status != "not_applicable":
            print(f"    {fld}: machine_check={fj.machine_check_status}")

    if parsed.model_status in ("blocked", "invalid"):
        return 5
    return 0


if __name__ == "__main__":
    sys.exit(main())
