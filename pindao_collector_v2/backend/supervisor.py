"""本地自动流水线：串行执行采集 worker 与解析 worker。

用法：
    python -m backend.supervisor          # 常驻轮询
    python -m backend.supervisor --once   # 执行一轮后退出（便于测试/手动推进）

设计：
- 复用 backend.worker / backend.parse_worker 既有的认领、租约与幂等机制；
- 只推进采集与 AI 解析，不自动创建审核任务、不自动批准、不自动发布；
- 与单独运行的 worker 进程可并存（PostgreSQL SKIP LOCKED 保证同一任务不被重复认领）；
- 模型调用次数由 PINDAO_AUTO_PARSE / PINDAO_AUTO_PARSE_MAX_PRODUCTS 控制。
"""
from __future__ import annotations

import argparse
import time
import traceback

from . import parse_worker, worker
from .config import get_settings
from .db import make_engine


def run_cycle(engine, settings, *, task_id: str | None = None) -> bool:
    """执行一次采集轮询 + 一次解析轮询。返回是否有任务被处理。

    task_id 非空时只定向认领该采集任务（不影响其他排队任务）。
    """
    did = False
    try:
        if worker.run_once(engine, settings,
                           worker_id=f"{settings.worker_id}-collect",
                           task_id=task_id) is not None:
            did = True
    except Exception:
        traceback.print_exc()
    try:
        if parse_worker.run_once(engine, settings,
                                 worker_id=f"{settings.worker_id}-parse") is not None:
            did = True
    except Exception:
        traceback.print_exc()
    return did


def main() -> None:
    parser = argparse.ArgumentParser(description="pindao collection+parse supervisor")
    parser.add_argument("--once", action="store_true", help="只执行一轮")
    parser.add_argument("--task-id", default=None,
                        help="只推进指定采集任务（仍执行其自动解析入队）")
    args = parser.parse_args()

    settings = get_settings()
    engine = make_engine(settings.database_url)
    print(f"[supervisor] output={settings.output_root} "
          f"auto_parse={settings.auto_parse_enabled} "
          f"auto_parse_max_products={settings.auto_parse_max_products} "
          f"task={args.task_id or 'queue'}", flush=True)

    if args.once:
        print(f"[supervisor] did_work={run_cycle(engine, settings, task_id=args.task_id)}",
              flush=True)
        return

    interval = min(settings.poll_interval_seconds, settings.parse_poll_interval_seconds)
    try:
        while True:
            did = run_cycle(engine, settings, task_id=args.task_id)
            if not did:
                time.sleep(interval)
    except KeyboardInterrupt:
        print("[supervisor] stopped", flush=True)


if __name__ == "__main__":
    main()
