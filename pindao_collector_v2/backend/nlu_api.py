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
# product_key -> 别名列表（28 件全量，与前端 frontendNluParser 同一份别名表）
PRODUCT_DICT: dict[str, list[str]] = {
    "29725": ["POSTCARD", "明信片", "POSTCARD SET", "HOLOGRAM"],
    "29726": ["PHOTO SET", "照片套装", "照片", "PHOTO"],
    "29727": ["RANDOM TRADING CARD A", "随机卡A", "随机卡 A", "RANDOM A"],
    "29728": ["RANDOM TRADING CARD B", "随机卡B", "随机卡 B", "RANDOM B"],
    "29729": ["INVITATION KIT", "邀请函套装", "邀请函"],
    "29730": ["PHONE CASE", "手机壳"],
    "29731": ["MAGNETIC GRIPTOK", "磁吸", "GRIPTOK"],
    "29732": ["POUCH", "化妆包"],
    "29733": ["PUFFER JACKET SET", "羽绒服", "PUFFER", "外套"],
    "29734": ["ZIP-UP HOODIE SET", "卫衣", "HOODIE"],
    "29735": ["LONG SLEEVE SET", "长袖"],
    "29736": ["BALL CAP", "帽子", "CAP"],
    "29737": ["BAG", "包", "袋子"],
    "29738": ["POCKET BAG", "小卡册", "卡册", "POCKET", "PHOTOBOOK"],
    "29739": ["3D STICKER", "立体贴纸", "STICKER"],
    "29740": ["GOOD LUCK DOLL", "好运玩偶"],
    "29741": ["40CM DOLL", "40CM玩偶", "40CM娃娃", "40厘米玩偶", "40厘米娃娃"],
    "29742": ["DOLL HAT", "玩偶帽", "娃帽"],
    "29743": ["PEEK-UP FIGURE", "揭面人偶", "FIGURE"],
    "29744": ["STRESS BALL", "压力球", "球"],
    "29745": ["GLOVES SET", "手套", "GLOVES"],
    "29746": ["10CM DOLL", "10CM玩偶", "10CM娃娃"],
    "29747": ["CAKE DOLL", "蛋糕玩偶", "蛋糕娃娃"],
    "29748": ["RANDOM DOLL BADGE", "随机徽章"],
    "29749": ["RANDOM TIN CASE KEYRING", "随机 tin 盒钥匙扣", "RANDOM TIN"],
    "29750": ["MALANG KEYRING", "MALANG钥匙扣"],
    "29751": ["RANDOM MINI BLISTER KEYRING", "随机迷你钥匙扣", "RANDOM MINI"],
    "29752": ["RANDOM SEED KEYRING", "随机种子钥匙扣", "RANDOM SEED"],
}

# 成员名（NCT DREAM 已核实成员）
MEMBERS = ["RENJUN", "仁俊", "JENO", "诺诺", "HAECHAN", "楷灿", "JAEMIN", "渽民",
           "CHENLE", "辰乐", "JISUNG", "志晟", "MARK", "李马克", "DOYOUNG", "道英"]

# 成员别名 → 官方码（Prompt 给模型显式映射，后校验原文别名与返回码一致）
MEMBER_ALIAS_MAP: dict[str, str] = {
    "仁俊": "RENJUN", "黄仁俊": "RENJUN", "RENJUN": "RENJUN",
    "诺诺": "JENO", "帝努": "JENO", "李帝努": "JENO", "JENO": "JENO",
    "楷灿": "HAECHAN", "李楷灿": "HAECHAN", "李东赫": "HAECHAN", "HAECHAN": "HAECHAN",
    "渽民": "JAEMIN", "罗渽民": "JAEMIN", "JAEMIN": "JAEMIN",
    "辰乐": "CHENLE", "钟辰乐": "CHENLE", "CHENLE": "CHENLE",
    "志晟": "JISUNG", "朴志晟": "JISUNG", "JISUNG": "JISUNG",
    "马克": "MARK", "李马克": "MARK", "MARK": "MARK",
    "道英": "DOYOUNG", "金道英": "DOYOUNG", "DOYOUNG": "DOYOUNG",
    "在玹": "JAEHYUN", "JAEHYUN": "JAEHYUN",
    "悠太": "YUTA", "YUTA": "YUTA",
    "泰一": "TAEIL", "TAEIL": "TAEIL",
    "徐英浩": "JOHNNY", "JOHNNY": "JOHNNY",
    "思成": "WINWIN", "WINWIN": "WINWIN",
}


def _member_from_text(text: str) -> Optional[str]:
    """从原文找成员别名，返回官方码；找不到返回 None。"""
    for alias, code in MEMBER_ALIAS_MAP.items():
        if alias in text:
            return code
    return None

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


# ---------------------------------------------------------------------------
# 歧义别名表（不得静默选一，需用户点选确认）
# ---------------------------------------------------------------------------
# 别名 → 候选官方键列表
AMBIGUOUS_ALIASES: dict[str, list[str]] = {
    "帽子": ["29736", "29742"],  # BALL CAP / DOLL HAT
    "玩偶": ["29740", "29741", "29746", "29747"],  # GOOD LUCK / 40CM / 10CM / CAKE DOLL
    "娃娃": ["29740", "29741", "29746", "29747"],
}


def _is_ambiguous(alias: str) -> bool:
    return alias in AMBIGUOUS_ALIASES


# ---------------------------------------------------------------------------
# 模型通道（ModelScope / OpenAI 兼容）
# ---------------------------------------------------------------------------
# 28 件全量官方商品清单（key+英文名+中文别名），给模型当 prompt
PRODUCT_CATALOG_PROMPT = """官方商品清单（product_key 为官方编号）：
29725 POSTCARD + HOLOGRAM PHOTO CARD SET（明信片）
29726 PHOTO SET（照片套装）
29727 RANDOM TRADING CARD A ver.（随机卡A）
29728 RANDOM TRADING CARD B ver.（随机卡B）
29729 INVITATION KIT（邀请函套装）
29730 PHONE CASE（手机壳）
29731 MAGNETIC GRIPTOK（磁吸手机支架）
29732 POUCH（化妆包）
29733 PUFFER JACKET SET（羽绒服）
29734 ZIP-UP HOODIE SET（卫衣）
29735 LONG SLEEVE SET（长袖）
29736 BALL CAP（帽子）
29737 BAG（包）
29738 POCKET BAG（小卡册）
29739 3D STICKER（立体贴纸）
29740 GOOD LUCK DOLL（好运玩偶）
29741 40CM DOLL（40CM玩偶/40CM娃娃）
29742 DOLL HAT（玩偶帽/娃帽）
29743 PEEK-UP FIGURE（揭面人偶）
29744 STRESS BALL（压力球）
29745 GLOVES SET（手套）
29746 10CM DOLL（10CM玩偶/10CM娃娃）
29747 CAKE DOLL（蛋糕玩偶/蛋糕娃娃）
29748 RANDOM DOLL BADGE（随机徽章）
29749 RANDOM TIN CASE KEYRING（随机tin盒钥匙扣）
29750 MALANG KEYRING（MALANG钥匙扣）
29751 RANDOM MINI BLISTER KEYRING（随机迷你钥匙扣）
29752 RANDOM SEED KEYRING（随机种子钥匙扣）
成员名单（中文名->官方码）：仁俊/黄仁俊=RENJUN，诺诺/帝努=JENO，楷灿/李楷灿=HAECHAN，渽民=JAEMIN，辰乐=CHENLE，志晟=JISUNG，马克/李马克=MARK，道英=DOYOUNG"""

SYSTEM_PROMPT = f"""你是追星周边拼车助手的购买需求解析器。根据用户一句话需求，输出 JSON：
{{"lines":[{{"product_key":"官方编号如29726","quantity":正整数,"member":"成员名或null"}}],"preference":"最低价/凑满赠/买齐优先/null","budget_cap":数字或null}}
member 只填用户明确指定成员的那件商品，其余商品 member 为 null。
只输出 JSON，不要解释。{PRODUCT_CATALOG_PROMPT}"""


def _model_parse(text: str) -> Optional[ParseResponse]:
    """调 ModelScope 文本模型解析；失败/超时/校验不过返回 None（回退规则）。"""
    try:
        from pindao_parser.model_client import get_model_client, ModelCallError, ModelNotConfigured
    except ImportError:
        return None
    try:
        client = get_model_client()
    except ModelNotConfigured:
        return None
    try:
        resp = client.complete(system=SYSTEM_PROMPT, user_text=text, images=[], max_tokens=800)
    except ModelCallError:
        return None
    except Exception:
        return None

    # 解析模型输出 JSON
    raw = resp.text.strip()
    # 去 markdown 代码块
    if raw.startswith("```"):
        raw = raw.split("```")[1] if "```" in raw[3:] else raw[3:]
        if raw.startswith("json"):
            raw = raw[4:]
        raw = raw.strip("`").strip()
    try:
        import json as _json
        data = _json.loads(raw)
    except Exception:
        return None

    lines_data = data.get("lines", [])
    if not isinstance(lines_data, list):
        return None

    valid_keys = {str(i) for i in range(29725, 29753)}
    # 原文成员别名 → 官方码（用于校验/修正模型返回的 member）
    text_member = _member_from_text(text)
    lines: list[ParsedLine] = []
    for item in lines_data:
        if not isinstance(item, dict):
            continue
        key = str(item.get("product_key", ""))
        qty = item.get("quantity", 1)
        member = item.get("member")
        # 校验：product_key 合法、quantity 正整数
        if key not in valid_keys:
            continue
        if not isinstance(qty, int) or qty < 1:
            qty = 1
        # 逐行成员绑定：模型该行 member 非空时，用原文别名映射校验/修正（防错配）；
        # 模型该行 member 为空时保持 null（不强制覆盖所有行）。
        model_member = item.get("member")
        if model_member and text_member:
            member = text_member
        elif model_member:
            # 模型给了成员但原文无别名 → 保留模型值（但仅当该行确实指定成员）
            member = model_member
        else:
            member = None
        name = PRODUCT_DICT.get(key, [f"商品#{key}"])[0]
        lines.append(ParsedLine(product_key=key, product_name=name, quantity=qty, member=member))

    if not lines:
        return None

    preference = data.get("preference")
    if preference not in ("最低价", "凑满赠", "买齐优先"):
        preference = None
    budget_cap = data.get("budget_cap")
    if not isinstance(budget_cap, (int, float)) or budget_cap <= 0:
        budget_cap = None

    return ParseResponse(
        lines=lines,
        preference=preference,
        budget_cap=float(budget_cap) if budget_cap else None,
        raw_text=text,
        note="模型解析，结果可编辑，确认后再计算",
    )


def create_nlu_router() -> APIRouter:
    router = APIRouter(prefix="/api/public/nlu", tags=["nlu"])

    @router.post("/parse", response_model=ParseResponse)
    def parse(req: ParseRequest, request: Request):
        _check_rate(request.client.host if request.client else "unknown")
        # 优先模型通道，失败回退规则
        model_result = _model_parse(req.text)
        if model_result is not None:
            return model_result
        return parse_text(req.text)

    @router.get("/health")
    def health():
        try:
            from pindao_parser.model_client import get_model_client, ModelNotConfigured
            try:
                get_model_client()
                engine = "model+rule"
            except ModelNotConfigured:
                engine = "rule-only"
        except ImportError:
            engine = "rule-only"
        return {"status": "ok", "engine": engine}

    return router
