"""极简 SQL 迁移执行器：按文件名顺序应用 backend/migrations/*.sql。

已应用的版本记录在 schema_migrations(version PK)，重复执行幂等。
用法：python -m backend.migrate
"""
from __future__ import annotations

from pathlib import Path

from sqlalchemy import text
from sqlalchemy.engine import Engine

from .config import get_settings
from .db import make_engine

MIGRATIONS_DIR = Path(__file__).resolve().parent / "migrations"


def run_migrations(engine: Engine) -> list[str]:
    applied: list[str] = []
    with engine.begin() as conn:
        conn.execute(text(
            "CREATE TABLE IF NOT EXISTS schema_migrations ("
            " version VARCHAR(64) PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"))
        done = {r[0] for r in conn.execute(text("SELECT version FROM schema_migrations")).all()}
        for sql_file in sorted(MIGRATIONS_DIR.glob("*.sql")):
            version = sql_file.name
            if version in done:
                continue
            raw = sql_file.read_text(encoding="utf-8")
            # 按分号切分语句（本迁移集无存储过程/函数体），逐条去掉注释行后执行
            for stmt in (s.strip() for s in raw.split(";")):
                lines = [l for l in stmt.splitlines() if not l.strip().startswith("--")]
                cleaned = "\n".join(lines).strip()
                if cleaned:
                    conn.execute(text(cleaned))
            conn.execute(text("INSERT INTO schema_migrations(version) VALUES (:v)"), {"v": version})
            applied.append(version)
    return applied


def main() -> None:
    settings = get_settings()
    engine = make_engine(settings.database_url)
    applied = run_migrations(engine)
    print("migrations applied:", applied or "(none, up to date)")


if __name__ == "__main__":
    main()
