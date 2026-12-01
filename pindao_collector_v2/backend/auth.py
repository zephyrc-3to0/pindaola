"""管理员服务端鉴权（阶段 3）。

要求：权限判定必须在服务端完成，绝不依赖前端 adminMode / 隐藏按钮。
本地开发使用明确标记的测试管理员令牌；生产必须以 PINDAO_ADMIN_TOKEN 覆盖，
且不得把开发态鉴权用于公网。
"""
from __future__ import annotations

import hmac
import os
from typing import Optional

from fastapi import Header, HTTPException

# 本地开发默认令牌：仅在未设置 PINDAO_ADMIN_TOKEN 时生效，并在响应中标记 dev_mode
DEV_ADMIN_TOKEN = "dev-admin-token-local-only"


def is_dev_auth() -> bool:
    return not os.environ.get("PINDAO_ADMIN_TOKEN")


def expected_token() -> str:
    return os.environ.get("PINDAO_ADMIN_TOKEN", DEV_ADMIN_TOKEN)


def require_admin(x_admin_token: Optional[str] = Header(default=None)) -> dict:
    """FastAPI 依赖：校验 X-Admin-Token 头。未通过返回 401。"""
    token = x_admin_token or ""
    if not token or not hmac.compare_digest(token, expected_token()):
        raise HTTPException(status_code=401, detail="admin authorization required")
    return {
        "sub": os.environ.get("PINDAO_ADMIN_USER", "local-admin"),
        "roles": ["admin"],
        "dev_mode": is_dev_auth(),
    }
