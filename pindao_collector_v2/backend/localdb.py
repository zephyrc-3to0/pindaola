"""本地开发 PostgreSQL 生命周期管理（免安装服务、免密码 trust，仅 127.0.0.1）。

用法：
  python -m backend.localdb init     # 初始化数据目录（首次）
  python -m backend.localdb start    # 启动并确保 pindao 数据库存在
  python -m backend.localdb stop
  python -m backend.localdb status

路径均可通过环境变量覆盖：
  PINDAO_PG_BIN   initdb/pg_ctl 所在目录（默认自动探测，含 conda pindao-pg 环境）
  PINDAO_PG_DATA  数据目录（默认 <repo>/.dev/pgdata）
  PINDAO_PG_PORT  端口（默认 55432）
  PINDAO_DB_NAME  数据库名（默认 pindao）
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

from .config import REPO_ROOT

CONDA_PG_BIN = Path(r"C:\Users\Lenovo\miniconda3\envs\pindao-pg\Library\bin")


def pg_bin() -> Path:
    if os.environ.get("PINDAO_PG_BIN"):
        return Path(os.environ["PINDAO_PG_BIN"])
    which = shutil.which("initdb")
    if which:
        return Path(which).parent
    if (CONDA_PG_BIN / "initdb.exe").exists():
        return CONDA_PG_BIN
    raise SystemExit("未找到 PostgreSQL 二进制，请设置 PINDAO_PG_BIN")


def pg_data() -> Path:
    return Path(os.environ.get("PINDAO_PG_DATA", str(REPO_ROOT / ".dev" / "pgdata")))


def port() -> str:
    return os.environ.get("PINDAO_PG_PORT", "55432")


def db_name() -> str:
    return os.environ.get("PINDAO_DB_NAME", "pindao")


def _run(cmd: list[str]) -> int:
    print("+", " ".join(str(c) for c in cmd), flush=True)
    return subprocess.call([str(c) for c in cmd])


def init() -> None:
    data = pg_data()
    data.mkdir(parents=True, exist_ok=True)
    rc = _run([pg_bin() / "initdb", "-D", data, "-U", "postgres", "-A", "trust",
               "--encoding=UTF8", "--locale=C"])
    if rc != 0:
        raise SystemExit(rc)


def start() -> None:
    data = pg_data()
    if not (data / "PG_VERSION").exists():
        init()
    log = data.parent / "pg.log"
    rc = _run([pg_bin() / "pg_ctl", "-D", data, "-l", log,
               "-o", f"-p {port()} -c listen_addresses=127.0.0.1", "-w", "start"])
    if rc != 0:
        raise SystemExit(rc)
    _ensure_database()


def _ensure_database() -> None:
    import psycopg  # 延迟导入，仅启动时需要

    dsn = f"host=127.0.0.1 port={port()} user=postgres dbname=postgres"
    with psycopg.connect(dsn, autocommit=True) as conn:
        exists = conn.execute("SELECT 1 FROM pg_database WHERE datname=%s", (db_name(),)).fetchone()
        if not exists:
            conn.execute(f'CREATE DATABASE "{db_name()}"')
            print(f"database created: {db_name()}")


def stop() -> None:
    raise SystemExit(_run([pg_bin() / "pg_ctl", "-D", pg_data(), "-m", "fast", "stop"]))


def status() -> None:
    raise SystemExit(_run([pg_bin() / "pg_ctl", "-D", pg_data(), "status"]))


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
    {"init": init, "start": start, "stop": stop, "status": status}.get(
        cmd, lambda: SystemExit(f"unknown command: {cmd}"))()
