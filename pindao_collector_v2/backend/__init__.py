"""拼到啦 阶段 1B：最小 FastAPI 后端（本地开发）。

- API：backend.main（uvicorn backend.main:app）
- Worker：backend.worker（python -m backend.worker，独立进程轮询）
- 持久化：本地 PostgreSQL（任务表 + 结果索引），图片仍写本地磁盘
- 采集核心完全复用 pindao_collector.run_collection，不重复开发
"""
