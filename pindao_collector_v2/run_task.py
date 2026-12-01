"""命令行入口：python run_task.py <task.json>

任务输入为 JSON 文件，符合 schemas/collection_request.schema.json。
输出：控制台打印摘要 + <output_dir>/result.json 完整结果 + <output_dir>/manifest.json 状态。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

# 允许从本目录直接运行（python run_task.py）
sys.path.insert(0, str(Path(__file__).resolve().parent))

from pindao_collector import CollectionRequest, run_collection  # noqa: E402


def main() -> None:
    args = sys.argv[1:]
    if not args or args[0] in ("-h", "--help"):
        print("usage: python run_task.py <task.json>")
        print("       python run_task.py --schema   # 输出输入/输出 JSON Schema")
        sys.exit(0)

    if args[0] == "--schema":
        from pindao_collector import CollectionResult
        from pindao_collector.contract import CollectionOptions, Hints
        schemas_dir = Path(__file__).resolve().parent / "schemas"
        schemas_dir.mkdir(exist_ok=True)
        (schemas_dir / "collection_request.schema.json").write_text(
            json.dumps(CollectionRequest.model_json_schema(), ensure_ascii=False, indent=2),
            encoding="utf-8")
        (schemas_dir / "collection_result.schema.json").write_text(
            json.dumps(CollectionResult.model_json_schema(), ensure_ascii=False, indent=2),
            encoding="utf-8")
        (schemas_dir / "collection_options.schema.json").write_text(
            json.dumps(CollectionOptions.model_json_schema(), ensure_ascii=False, indent=2),
            encoding="utf-8")
        (schemas_dir / "hints.schema.json").write_text(
            json.dumps(Hints.model_json_schema(), ensure_ascii=False, indent=2),
            encoding="utf-8")
        print("schemas written to:", schemas_dir)
        return

    task_path = Path(args[0])
    data = json.loads(task_path.read_text(encoding="utf-8"))
    req = CollectionRequest(**data)
    result = run_collection(req)

    out_dir = Path(result.output_dir)
    (out_dir / "result.json").write_text(
        json.dumps(result.model_dump(), ensure_ascii=False, indent=2), encoding="utf-8")

    summary = {
        "task_id": result.task_id,
        "status": result.status,
        "stats": result.stats,
        "discovery_notes": result.discovery_notes,
        "errors": result.errors,
        "output_dir": str(out_dir),
        "manifest": str(out_dir / "manifest.json"),
        "products": [
            {"key": p.product_key, "name": p.name, "pid": p.official_product_id,
             "status": p.status, "images": len(p.images), "parse": p.parse_status}
            for p in result.products
        ],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
