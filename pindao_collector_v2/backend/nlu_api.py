"""M2 自然语言理解层（D26）：把用户一句话解析为结构化购买条件。

定位：购买决策的 AI 层。金额永远由前端确定性计算器算，本端点不碰数字生成。
原则：
- 首版用确定性规则解析（中文量词/成员/偏好），不依赖模型密钥，可离线测试。
- 模型通道（ModelScope/OpenAI 兼容）为未来升级路径：PINDAO_LLM_* 配置后走模型，失败回退规则。
- 解析结果以可编辑清单返回，用户确认/修改后才计算——AI 理解错了用户能改。
- 限流（单 IP 演示口径）：内存计数器，非生产级但满足演示防滥用。
"""
from __future__ import annotations

import re
import time
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field


# ---------------------------------------------------------------------------
# 限流（演示口径：单 IP 每分钟 20 次）
# ---------------------------------------------------------------------------
_RATE_BUCKET: dict[str, list[float]] = {}
_RATE_WINDOW_SEC = 60
_RATE_MAX = 20


def _check_rate(ip: str):
    now = time.time()
    hits = _RATE_BUCKET.get(ip, [])
    hits = [t for t in hits if now - t < _RATE_WINDOW_SEC]
    if len(hits) >= _RATE_MAX:
        raise HTTPException(status_code=429, detail="请求过频，请稍后再试")
    hits.append(now)
    _RATE_BUCKET[ip] = hits


# ---------------------------------------------------------------------------
# 官方商品词典（与前端 publishedCatalog 官方键一致；解析用名称/别名映射）
# ---------------------------------------------------------------------------
# product_key -> (中文名/别名列表, 默认件数)
PRODUCT_DICT: dict[str, list[str]] = {
    "29725": ["POSTCARD", "明信片", "POSTCARD SET"],
    "29726": ["PHOTO SET", "照片套装", "照片", "PHOTO"],
    "29727": ["RANDOM TRADING CARD A", "随机卡A", "随机卡 A", "随机卡a", "RANDOM A"],
    "29728": ["RANDOM TRADING CARD B", "随机卡B", "随机卡 B", "RANDOM B"],
    "29729": ["INVITATION KIT", "邀请函套装", "邀请函", "invitation"],
    "29737": ["BAG", "包", "袋子"],
}

# 成员名（NCT DREAM 已核实成员）
MEMBERS = ["RENJUN", "仁俊", "JENO", "诺诺", "HAECHAN", "楷灿", "JAEMIN", "渽民",
           "CHENLE", "辰乐", "JISUNG", "志晟", "MARK", "李马克", "DOYOUNG", "道英"]

# 偏好关键词
PREFERENCE_KEYWORDS = {
    "最低价": ["预算低", "便宜", "最省", "少花钱", "尽量低", "预算尽量低", "划算"],
    "凑满赠": ["满赠", "拿到满赠", "满赠卡", "赠品", "拿赠品"],
    "买齐优先": ["买齐", "凑齐", "都要", "全部都"],
}


class ParsedLine(BaseModel):
    product_key: str
    product_name: str
    quantity: int
    member: Optional[str] = None


class ParseRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=500)
    event_id: Optional[str] = None


class ParseResponse(BaseModel):
    lines: list[ParsedLine]
    preference: Optional[str] = None
    budget_cap: Optional[float] = None
    raw_text: str
    note: str = "解析结果可编辑，确认后再计算"


# ---------------------------------------------------------------------------
# 规则解析器
# ---------------------------------------------------------------------------
_CN_NUM = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5,
           "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def _to_int(token: str) -> Optional[int]:
    """把 '3' / '三' / '二十' 转成 int；失败返回 None。"""
    token = token.strip()
    if token.isdigit():
        return int(token)
    if token in _CN_NUM:
        return _CN_NUM[token]
    # 二十 / 十二
    m = re.fullmatch(r"十([一二两三四五六七八九])?", token)
    if m:
        return 10 + (_CN_NUM.get(m.group(1), 0) if m.group(1) else 0)
    m = re.fullmatch(r"([一二两三四五六七八九])十", token)
    if m:
        return _CN_NUM[m.group(1)] * 10
    return None


def _detect_product(text: str) -> Optional[tuple[str, str]]:
    """返回 (product_key, matched_alias)。按别名长度从长到短匹配。"""
    candidates: list[tuple[int, str, str]] = []
    for key, aliases in PRODUCT_DICT.items():
        for alias in aliases:
            if alias.lower() in text.lower():
                candidates.append((len(alias), key, alias))
    if not candidates:
        return None
    candidates.sort(reverse=True)
    _, key, alias = candidates[0]
    name = PRODUCT_DICT[key][0]
    return key, name


def _detect_quantity(chunk: str, product_alias: str) -> int:
    """在商品别名同句找数量；找不到默认 1。
    取商品别名之前最近的一个数量（如「3 套 PHOTO」「随机卡A二十张」）。
    """
    # 「N 张/件/套/个/本/盒」（中文/数字量词）
    m = re.search(r"(\d+|[一二两三四五六七八九十]+)\s*(件|张|套|个|本|盒)", chunk)
    if m:
        q = _to_int(m.group(1))
        if q:
            return q
    return 1


def _detect_member(text: str) -> Optional[str]:
    for member in MEMBERS:
        if member in text:
            return member
    return None


def _detect_preference(text: str) -> Optional[str]:
    for pref, keywords in PREFERENCE_KEYWORDS.items():
        for kw in keywords:
            if kw in text:
                return pref
    return None


def _detect_budget(text: str) -> Optional[float]:
    m = re.search(r"预算[^\d]*(\d+)", text)
    if m:
        return float(m.group(1))
    return None


def parse_text(text: str) -> ParseResponse:
    """把一句话解析为结构化条件。首版按「每个商品 + 邻近数量」切分。"""
    lines: list[ParsedLine] = []

    # 按「和/与/、」分句，逐句找商品
    chunks = re.split(r"[和与、,，;；]", text)
    for chunk in chunks:
        found = _detect_product(chunk)
        if not found:
            continue
        key, name = found
        qty = _detect_quantity(chunk, name)
        member = _detect_member(chunk)
        # 同一商品键合并（如「随机卡A二十张」）：首块定数量，后续块只补成员
        existing = next((l for l in lines if l.product_key == key), None)
        if existing:
            if member and not existing.member:
                existing.member = member
        else:
            lines.append(ParsedLine(product_key=key, product_name=name, quantity=qty, member=member))

    preference = _detect_preference(text)
    budget = _detect_budget(text)

    note = "解析结果可编辑，确认后再计算"
    if not lines:
        note = "未识别到商品，请改用手动清单或换一种说法"

    return ParseResponse(
        lines=lines,
        preference=preference,
        budget_cap=budget,
        raw_text=text,
        note=note,
    )


def create_nlu_router() -> APIRouter:
    router = APIRouter(prefix="/api/public/nlu", tags=["nlu"])

    @router.post("/parse", response_model=ParseResponse)
    def parse(req: ParseRequest, request: Request):
        _check_rate(request.client.host if request.client else "unknown")
        result = parse_text(req.text)
        return result

    @router.get("/health")
    def health():
        return {"status": "ok", "engine": "rule-based-v1"}

    return router
