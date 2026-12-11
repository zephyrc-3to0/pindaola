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


def _alias_to_code(alias: str) -> Optional[str]:
    """把模型返回的成员名（中英文别名）映射为官方码；找不到返回 None。"""
    if not alias:
        return None
    alias_norm = alias.strip()
    if alias_norm in MEMBER_ALIAS_MAP:
        return MEMBER_ALIAS_MAP[alias_norm]
    # 大小写兜底
    for k, v in MEMBER_ALIAS_MAP.items():
        if k.lower() == alias_norm.lower():
            return v
    return None


def _product_key_from_text(text: str) -> Optional[str]:
    """从原文找商品别名，返回 product_key；找不到返回 None。按别名长度从长到短。"""
    candidates: list[tuple[int, str]] = []
    for key, aliases in PRODUCT_DICT.items():
        for alias in aliases:
            if alias.lower() in text.lower():
                candidates.append((len(alias), key))
    if not candidates:
        return None
    candidates.sort(reverse=True)
    return candidates[0][1]


# 补项十三修复1：偏好短语特征（「<商品>要<成员>的」）
# 「要」后抓连续中英文到「的/吧/呢/！」前；product 抓「要」前的连续非标点。
_PREFERENCE_MEMBER_RE = re.compile(
    r"(?P<product>[^\s，,、和与。!！?？;；]+?)\s*要\s*(?P<member>[\u4e00-\u9fa5A-Za-z]+?)\s*(?:的|吧|呢|！|!)"
)

# 补项十四修复2：成员前置句式（「楷灿 PHOTO SET×3」/「HAECHAN 蛋糕娃娃」）
# 成员紧邻商品名前出现，成员绑该商品行。同一成员只绑一处提及行，不全局覆盖。
_MEMBER_PREFIX_PRODUCT_RE = re.compile(
    r"(?P<member>[\u4e00-\u9fa5A-Za-z]{1,15}?)\s+(?P<product>[A-Za-z][A-Za-z0-9 ]+|[^\s，,、和与。!！?？;；]{2,})"
)


def _find_product_key(product_frag: str) -> Optional[str]:
    """从 product_frag 找 product_key——双向包含判断（「蛋糕娃」命中「蛋糕娃娃」别名）。"""
    product_frag = product_frag.strip()
    if not product_frag:
        return None
    for key, aliases in PRODUCT_DICT.items():
        for alias in aliases:
            alias_lower = alias.lower()
            frag_lower = product_frag.lower()
            if alias_lower in frag_lower or frag_lower in alias_lower:
                return key
    return None


def _apply_preference_bindings(text: str, lines: list[ParsedLine]) -> None:
    """「<商品>要<成员>」类偏好短语：把成员绑到对应 productKey 已有行（不改数量、不新增行）。
    就地修改 lines。例：「PHOTO SET 3个，INVITATION KIT 1个，PHOTO 要楷灿的」→ PHOTO 行绑 HAECHAN。
    """
    for m in _PREFERENCE_MEMBER_RE.finditer(text):
        product_frag = m.group("product").strip()
        member_alias = m.group("member").strip()
        member_code = _alias_to_code(member_alias)
        if not member_code:
            continue
        target_key = _find_product_key(product_frag)
        if not target_key:
            continue
        # 绑定到已有行的 member（若该行原本没 member）
        for line in lines:
            if line.product_key == target_key and not line.member:
                line.member = member_code
                break


def _apply_member_prefix_bindings(text: str, lines: list[ParsedLine]) -> None:
    """「<成员><商品>」句式（「楷灿 PHOTO SET×3」/「HAECHAN 蛋糕娃娃」）：成员紧邻商品名前出现，
    绑该商品行的 member。同一成员只绑一处提及行，不全局覆盖。就地修改 lines。"""
    bound_keys: set[str] = set()  # 已绑过 member 的 (product_key)，避免同一商品多行被绑同一成员
    for m in _MEMBER_PREFIX_PRODUCT_RE.finditer(text):
        member_alias = m.group("member").strip()
        product_frag = m.group("product").strip()
        member_code = _alias_to_code(member_alias)
        if not member_code:
            continue
        target_key = _find_product_key(product_frag)
        if not target_key:
            continue
        # 同一商品键只绑一次（第一处提及生效），避免把后面行也绑了
        if target_key in bound_keys:
            continue
        for line in lines:
            if line.product_key == target_key and not line.member:
                line.member = member_code
                bound_keys.add(target_key)
                break


# 补项十三修复2：多成员枚举句式——「<成员1>，<成员2>和<成员3>的<商品>」
# 整句以「的<商品>」结尾；members 段含至少一个分隔符「，、和与」
_ENUM_MEMBERS_RE = re.compile(
    r"(?P<members>[\u4e00-\u9fa5A-Za-z]+(?:[，,、和与][\u4e00-\u9fa5A-Za-z]+)+)\s*的\s*(?P<product>[^\s，,、和与。!！?？;；]+)\s*$"
)


def _expand_member_enumeration(text: str, lines: list[ParsedLine]) -> list[ParsedLine]:
    """多成员枚举句（「渽民，楷灿和帝努的蛋糕娃」）按成员逐个展开行，成员取自原文枚举。
    若原文命中枚举句式，且 lines 中存在对应 productKey（模型已识别商品），则用展开的 N 行替换原 productKey 行。
    其他 productKey 行保持不变。
    """
    m = _ENUM_MEMBERS_RE.match(text.strip())
    if not m:
        return lines
    members_frag = m.group("members")
    product_frag = m.group("product").strip()
    # 拆成员：「，、和与」分隔
    member_aliases = re.split(r"[，,、和与]", members_frag)
    member_codes: list[str] = []
    for alias in member_aliases:
        code = _alias_to_code(alias.strip())
        if code:
            member_codes.append(code)
    if len(member_codes) < 2:
        return lines  # 至少两个成员才算枚举
    target_key = _find_product_key(product_frag)
    if not target_key:
        return lines
    name = PRODUCT_DICT.get(target_key, [f"商品#{target_key}"])[0]
    # 构造展开行（quantity=1，每个成员一行）
    expanded = [ParsedLine(product_key=target_key, product_name=name, quantity=1, member=code) for code in member_codes]
    # 替换 lines 中所有 target_key 行
    kept = [line for line in lines if line.product_key != target_key]
    return kept + expanded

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
    # 弱证据待确认候选（守卫分级补入）：用户确认后才计价
    candidates: Optional[list[dict]] = None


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


# ---------------------------------------------------------------------------
# D30 事件级商品知识库：把已发布商品详情作为模型推理的知识库
# ---------------------------------------------------------------------------
def get_event_product_knowledge(
    products: list[dict],
    query: Optional[str] = None,
) -> list[dict]:
    """事件级商品详情知识集（按 event_id 隔离，调用方已按 event 过滤）。
    返回每件商品的知识库字段：product_key / name / material_size_spec /
    package_contents / shown_variants / random_attribute。
    当前实现=全量返回；query 预留——规模触发时内部切换为活动内检索（关键词+向量），
    调用方不变。禁止跨活动取数（由调用方保证 event 隔离）。"""
    fields = ("product_key", "name", "material_size_spec",
              "package_contents", "shown_variants", "random_attribute")
    knowledge: list[dict] = []
    for p in products:
        item = {k: p.get(k) for k in fields}
        knowledge.append(item)
    if query:
        # 预留：当前规模（≤28 件）全量注入；规模触发时按 query 在活动内检索裁剪。
        pass
    return knowledge


def build_catalog_prompt(knowledge: list[dict]) -> str:
    """把结构化商品详情渲染为模型 prompt 的知识库段（开放品类推理，不靠枚举规则）。"""
    lines = [
        "官方商品知识库（product_key 为官方编号。据每件商品的材质/规格、构成、随机属性推理开放品类）：",
        "品类判定原则（示例性、非枚举）：",
        "- 毛绒类=毛绒面料（如 POLYESTER/涤纶）制成的玩偶及其配件（娃衣/娃帽/毛绒徽章）；PVC、亚克力、纸质、金属制品不算毛绒（解压球、贴纸、钥匙扣即使可爱也不算）。",
        "- 构成类品类（如有小卡）只看「构成」字段标配内含；套装内含算，满赠/图片出现/展示款式不算。",
        "- 品类本体商品也算：小卡品类含小卡套装与随机小卡本身，不只算「附带该品类」的套装。",
        "- 逐件核对：推理时逐件检查知识库每件商品的构成/材质字段，别凭名称印象跳过；同类商品（如随机卡 A/B 两版本）逐个判断，命中一版时检查另一版是否同样命中。",
        "- 证据不足的商品不要猜，宁可少选；拿不准的标 null 或省略，由校验/歧义机制承接。",
    ]
    for p in knowledge:
        key = p.get("product_key") or ""
        name = p.get("name") or ""
        mat = p.get("material_size_spec") or ""
        pkg = p.get("package_contents") or ""
        var = p.get("shown_variants") or ""
        rand = p.get("random_attribute") or ""
        seg = f"{key} {name}"
        detail = "；".join(x for x in (
            f"材质/规格:{mat}" if mat else "",
            f"构成:{pkg}" if pkg else "",
            f"展示款式:{var}" if var else "",
            f"随机属性:{rand}" if rand else "",
        ) if x)
        if detail:
            seg += f"（{detail}）"
        lines.append(seg)
    return "\n".join(lines)


def _model_parse(text: str, knowledge: Optional[list[dict]] = None) -> Optional[ParseResponse]:
    """调 ModelScope 文本模型解析；失败/超时/校验不过返回 None（回退规则）。
    knowledge 为事件级商品知识库（D30）；非空时 prompt 用结构化详情替代硬编码目录，
    让模型据材质/构成/随机属性推理开放品类。"""
    try:
        from pindao_parser.model_client import get_model_client, ModelCallError, ModelNotConfigured
    except ImportError:
        return None
    try:
        client = get_model_client()
    except ModelNotConfigured:
        return None
    system_prompt = SYSTEM_PROMPT
    if knowledge:
        catalog = build_catalog_prompt(knowledge)
        system_prompt = (
            "你是追星周边拼车助手的购买需求解析器。根据用户一句话需求，输出 JSON："
            '{"lines":[{"product_key":"官方编号如29726","quantity":正整数,"member":"成员名或null"}],"preference":"最低价/凑满赠/买齐优先/null","budget_cap":数字或null}\n'
            "member 只填用户明确指定成员的那件商品，其余商品 member 为 null。\n"
            "品类是开放的（毛绒、小卡、随机、钥匙扣、服饰……），据知识库材质/构成/随机属性推理，不靠枚举。\n"
            "毛绒按材质判定（毛绒面料玩偶+配件），PVC/纸质/金属不算；有小卡只看构成标配内含，不算满赠/图片；证据不足宁可少选别猜。\n"
            "「所有/全部」展开命中的整个品类集合。只输出 JSON，不要解释。\n"
            f"{catalog}\n成员名单（中文名->官方码）：仁俊/黄仁俊=RENJUN，诺诺/帝努=JENO，楷灿/李楷灿=HAECHAN，渽民=JAEMIN，辰乐=CHENLE，志晟=JISUNG"
        )
    try:
        resp = client.complete(system=system_prompt, user_text=text, images=[], max_tokens=800)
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
        # 补项十三修复1：不再做「text_member 全局覆盖」——模型每行 member 非空才用原文别名映射校验，
        # 模型该行 member 为空保持 null（不强制给所有行打全局成员）。
        model_member = item.get("member")
        if model_member:
            # 模型给了成员：用原文别名映射校验/修正（「楷灿」→ HAECHAN）
            member = _alias_to_code(model_member) or model_member
        else:
            member = None
        name = PRODUCT_DICT.get(key, [f"商品#{key}"])[0]
        lines.append(ParsedLine(product_key=key, product_name=name, quantity=qty, member=member))

    # 补项十四修复2：主案例成员绑行——清空模型给出的所有 member，按原文规则重新绑定。
    # 模型经常错绑成员（如「楷灿 PHOTO×3 + INV×1」把 HAECHAN 绑到 INV 行）；
    # 成员绑定是确定性规则可解决的，不交给模型判断。
    for line in lines:
        line.member = None

    # 补项十三修复1：偏好短语后处理——「<商品>要<成员>」类，把成员绑到对应 productKey 已有行。
    # 例：「PHOTO SET 3个，INVITATION KIT 1个，PHOTO 要楷灿的」→ PHOTO 行绑 HAECHAN，INV 行保持 null。
    _apply_preference_bindings(text, lines)

    # 补项十四修复2：成员前置句式——「楷灿 PHOTO SET×3」成员紧邻商品名前出现，绑该商品行。
    # 例：「楷灿 PHOTO SET×3 + INVITATION×1」→ PHOTO 行绑 HAECHAN，INV 行保持 null。
    _apply_member_prefix_bindings(text, lines)

    # 补项十三修复2：多成员枚举展开——「<成员1>，<成员2>和<成员3>的<商品>」按成员逐个展开行。
    # 例：「渽民，楷灿和帝努的蛋糕娃」→ 三行（JAEMIN/HAECHAN/JENO 各×1）。
    lines = _expand_member_enumeration(text, lines)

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


# ---------------------------------------------------------------------------
# 解释生成（M2 解释轮）：金额永远来自计算器输入，模型只组织语言
# ---------------------------------------------------------------------------
class ExplainGift(BaseModel):
    basis: Optional[str] = None
    threshold: Optional[float] = None
    reached: Optional[bool] = None
    gap: Optional[float] = None
    copies: Optional[int] = None


class ExplainCalculation(BaseModel):
    platformCode: str
    platformName: str
    purchasable: bool
    goodsTotal: Optional[float] = None
    shippingEstimate: Optional[float] = None
    grandTotal: Optional[float] = None
    gift: Optional[ExplainGift] = None
    memberStatus: str = ""
    overLimitProducts: list[str] = []


class ExplainRequest(BaseModel):
    calculations: list[ExplainCalculation]
    summary: str = ""
    preference: Optional[str] = None
    tags: list[str] = []


class ExperienceRef(BaseModel):
    id: str
    condition: str
    strategy: str
    reason: str
    source: str
    credibility: str
    tone: str


class ExplainResponse(BaseModel):
    explanation: str
    source: str  # model | template
    fallback_reason: Optional[str] = None
    experiences: list[ExperienceRef] = []


def _money_numbers(calcs: list[ExplainCalculation]) -> set[float]:
    """从计算器输入抽取全部人民币金额（元），作为解释文本金额白名单。"""
    nums: set[float] = set()
    for c in calcs:
        for v in (c.goodsTotal, c.shippingEstimate, c.grandTotal):
            if v is not None:
                nums.add(round(float(v), 2))
        g = c.gift
        if g is not None:
            # 人民币满赠门槛与差额才进白名单；韩币口径（basis=product_krw_list）不进
            if g.basis == "order_rmb_price":
                if g.threshold is not None:
                    nums.add(round(float(g.threshold), 2))
                if g.reached is False and g.gap is not None:
                    nums.add(round(float(g.gap), 2))
    # 补入「各平台合计与最低合计的差额」——模型复述「高 ¥N」时不误杀
    comparable = [c for c in calcs if c.purchasable and c.grandTotal is not None]
    if comparable:
        lowest = min(c.grandTotal for c in comparable if c.grandTotal is not None)
        for c in comparable:
            if c.grandTotal is not None and c.grandTotal > lowest:
                nums.add(round(float(c.grandTotal) - lowest, 2))
    return nums


def _template_explain(calcs: list[ExplainCalculation], preference: Optional[str]) -> str:
    """模板解释：全部金额直接取自计算器字段，恒一致；不写「最优/保证」。"""
    comparable = [c for c in calcs if c.purchasable and c.grandTotal is not None]
    if not comparable:
        return "各平台暂无可完整计算的方案（缺报价或邮费待确认），先看逐平台明细，邮费口径待确认后再比。"

    lowest = min(comparable, key=lambda c: c.grandTotal)
    others = [c for c in comparable if c.platformCode != lowest.platformCode]
    parts: list[str] = []

    parts.append(
        f"可计算方案里，{lowest.platformName} 预计更低：商品款 ¥{lowest.goodsTotal:.0f} + 邮费 ¥{lowest.shippingEstimate:.0f}，合计 ¥{lowest.grandTotal:.0f}。"
    )
    if others:
        diff = lowest.grandTotal
        other_texts = []
        for o in others:
            gap = (o.grandTotal or 0) - (lowest.grandTotal or 0)
            other_texts.append(f"{o.platformName} ¥{o.grandTotal:.0f}（高 ¥{gap:.0f}）")
        parts.append("其余可计算平台：" + "；".join(other_texts) + "。")

    # 满赠状态：挑最低平台 + 未达门槛的平台各说一句
    gift_notes: list[str] = []
    for c in (lowest, *[o for o in others if o.platformCode != lowest.platformCode]):
        g = c.gift
        if g is None or g.basis is None:
            continue
        if g.basis == "order_rmb_price":
            if g.reached:
                gift_notes.append(f"{c.platformName} 商品款 ¥{c.goodsTotal:.0f} 已达满赠档（满 ¥{g.threshold:.0f}）")
            elif g.reached is False and g.gap is not None:
                gift_notes.append(f"{c.platformName} 距满赠还差 ¥{g.gap:.0f}（满 ¥{g.threshold:.0f}）")
        elif g.basis == "product_krw_list":
            if g.copies and g.copies >= 1:
                gift_notes.append(f"{c.platformName} 韩币口径满赠 {g.copies} 份")
            else:
                gift_notes.append(f"{c.platformName} 韩币口径满赠待达")
        elif g.basis == "pending_review":
            gift_notes.append(f"{c.platformName} 满赠口径待确认")
    if gift_notes:
        parts.append("满赠：" + "；".join(gift_notes[:3]) + "。")

    # 待确认提醒（邮费未知 / 随机成员 / 超限）
    pending: list[str] = []
    for c in calcs:
        if c.purchasable and c.grandTotal is None:
            pending.append(f"{c.platformName} 邮费待确认，先按商品款参考")
        if c.memberStatus:
            pending.append(f"{c.platformName}：{c.memberStatus}")
        if c.overLimitProducts:
            pending.append(f"{c.platformName} 有商品超限：{'、'.join(c.overLimitProducts)}")
    if pending:
        parts.append("待确认：" + "；".join(pending[:3]) + "。")

    if preference == "凑满赠":
        parts.append("你在意满赠，注意上面各平台满赠档位再下单。")
    elif preference == "最低价":
        parts.append("你选的是预算优先，参考上面的差额即可，满赠品按各平台口径算。")

    return "".join(parts)


# 模型解释 prompt：结论句（平台+金额+满赠状态）已由模板生成拼在前面，模型只补理解与取舍
# 注意：不用编号清单（1. 2.）——实测模型把输出理解成编号引用只回「[1]」
EXPLAIN_SYSTEM_PROMPT = """你是追星周边拼车助手的购买解释助手。模板结论句已给出（平台名、金额、满赠状态以模板为准，禁止改动），你只需直接输出一两句中文取舍建议。

建议内容可以包括：为什么选这个平台（规则确定性、凑套、速度等，不要重复金额）；按用户预算或满赠偏好怎么选；提醒待确认项（邮费口径、随机指定成员待确认、超限）。

要求：直接输出一两句连贯中文，不要编号、不要 [1] 这类引用标记、不要列表；不要写任何金额数字（不要重复 ¥金额、不要换算）；不要「最优」「保证」「最便宜」，用「预计更低」「可参考」。"""


def _conclusion_sentence(calcs: list[ExplainCalculation], preference: Optional[str]) -> str:
    """结论句：平台+金额+满赠状态全部由计算器字段拼装，恒正确；模型不得改写。"""
    comparable = [c for c in calcs if c.purchasable and c.grandTotal is not None]
    if not comparable:
        return "各平台暂无可完整计算的方案（缺报价或邮费待确认），先看逐平台明细。"
    lowest = min(comparable, key=lambda c: c.grandTotal)
    others = [c for c in comparable if c.platformCode != lowest.platformCode]
    parts = [
        f"可计算方案里，{lowest.platformName} 预计更低：商品款 ¥{lowest.goodsTotal:.0f} + 邮费 ¥{lowest.shippingEstimate:.0f}，合计 ¥{lowest.grandTotal:.0f}。"
    ]
    if others:
        texts = [f"{o.platformName} ¥{o.grandTotal:.0f}（高 ¥{(o.grandTotal or 0) - (lowest.grandTotal or 0):.0f}）" for o in others]
        parts.append(f"其余可计算平台：{'；'.join(texts)}。")
    gift_notes: list[str] = []
    for c in (lowest, *others):
        g = c.gift
        if g is None or g.basis is None:
            continue
        if g.basis == "order_rmb_price":
            if g.reached:
                gift_notes.append(f"{c.platformName} 商品款 ¥{c.goodsTotal:.0f} 已达满赠档（满 ¥{g.threshold:.0f}）")
            elif g.reached is False and g.gap is not None:
                gift_notes.append(f"{c.platformName} 距满赠还差 ¥{g.gap:.0f}（满 ¥{g.threshold:.0f}）")
        elif g.basis == "product_krw_list":
            gift_notes.append(f"{c.platformName} 韩币口径满赠 {g.copies or 0} 份")
        elif g.basis == "pending_review":
            gift_notes.append(f"{c.platformName} 满赠口径待确认")
    if gift_notes:
        parts.append(f"满赠：{'；'.join(gift_notes[:3])}。")
    return "".join(parts)


def _model_explain(calcs: list[ExplainCalculation], summary: str, preference: Optional[str]) -> Optional[str]:
    """调模型生成补充解释；结论句已由模板生成拼在前面。不可用/异常返回 None（带日志）。"""
    try:
        from pindao_parser.model_client import get_model_client, ModelCallError, ModelNotConfigured
    except ImportError:
        print("[nlu_explain] model_client 未安装，回退模板", flush=True)
        return None
    try:
        client = get_model_client()
    except ModelNotConfigured:
        print("[nlu_explain] 模型未配置（MODELSCOPE_API_KEY 缺失），回退模板", flush=True)
        return None

    lines: list[str] = []
    for c in calcs:
        seg = f"- {c.platformName}: 可买齐={c.purchasable}"
        if c.grandTotal is not None:
            seg += f", 预计合计=¥{c.grandTotal:.0f}"
        g = c.gift
        if g is not None and g.basis:
            if g.basis == "order_rmb_price":
                seg += f", 满赠={('已达' if g.reached else '待达')}"
            elif g.basis == "product_krw_list" and g.copies is not None:
                seg += f", 韩币口径满赠{g.copies}份"
            elif g.basis == "pending_review":
                seg += ", 满赠待确认"
        if c.memberStatus:
            seg += f", 成员状态={c.memberStatus}"
        lines.append(seg)
    user_text = f"计算结果：\n" + "\n".join(lines) + f"\n偏好：{preference or '无'}"

    def _call(text: str) -> Optional[str]:
        try:
            resp = client.complete(system=EXPLAIN_SYSTEM_PROMPT, user_text=text, images=[], max_tokens=1200, json_mode=False)
        except ModelCallError as e:
            print(f"[nlu_explain] 模型调用失败（ModelCallError）: {type(e).__name__}: {e}", flush=True)
            return None
        except Exception as e:
            print(f"[nlu_explain] 模型调用异常: {type(e).__name__}: {e}", flush=True)
            return None
        out = resp.text.strip()
        if out.startswith("```"):
            out = out.strip("`").strip()
        return out.strip().strip('"「」')

    text = _call(user_text)
    # 兜底重试一次：正文过短（如模型只回「[1]」引用标记）时用更直白的 user_text 重试
    if text is not None and len(text) < 10:
        print(f"[nlu_explain] 首次返回过短（len={len(text)}），原文前80字：{text[:80]!r}，重试一次", flush=True)
        text = _call(user_text + "\n\n请直接写一两句连贯的取舍建议，不要编号、不要引用标记。")
    if text is None:
        return None
    if len(text) < 10:
        print(f"[nlu_explain] 重试后正文仍过短（len={len(text)}），回退模板；原文前80字：{text[:80]!r}", flush=True)
        return None
    return text


def _platform_amount_bindings(calcs: list[ExplainCalculation]) -> dict[str, set[float]]:
    """平台名（含 code/name）→ 该平台允许出现的金额集合（人民币元）。逐平台绑定校验用。"""
    bindings: dict[str, set[float]] = {}
    comparable = [c for c in calcs if c.purchasable and c.grandTotal is not None]
    lowest = min((c.grandTotal for c in comparable if c.grandTotal is not None), default=None)
    for c in calcs:
        nums: set[float] = set()
        for v in (c.goodsTotal, c.shippingEstimate, c.grandTotal):
            if v is not None:
                nums.add(round(float(v), 2))
        g = c.gift
        if g is not None and g.basis == "order_rmb_price":
            if g.threshold is not None:
                nums.add(round(float(g.threshold), 2))
            if g.reached is False and g.gap is not None:
                nums.add(round(float(g.gap), 2))
        # 补入本平台合计与最低合计的差额（模型复述「高 ¥N」时归属校验通过）
        if lowest is not None and c.grandTotal is not None and c.grandTotal > lowest:
            nums.add(round(float(c.grandTotal) - lowest, 2))
        # 平台名与 code 都可作为绑定键（前端传 platformCode，展示用 platformName）
        for key in (c.platformName, c.platformCode):
            if key:
                bindings.setdefault(key, set()).update(nums)
    return bindings


def _amounts_match(text: str, whitelist: set[float]) -> bool:
    """解释文本中每个人民币金额都在计算器白名单内（全局兜底）。"""
    found = re.findall(r"¥\s*(\d+(?:\.\d+)?)", text)
    for raw in found:
        v = round(float(raw), 2)
        if v not in whitelist:
            return False
    return True


def _platform_bindings_match(text: str, bindings: dict[str, set[float]]) -> bool:
    """逐平台绑定校验：出现「平台名/code + ¥金额」时，该金额必须在该平台白名单内。
    挡「金额说反平台」（如 YETI ¥307、艾肯 ¥301，金额都在全局白名单但归属错误）。
    关键：金额必须跟在平台名「紧邻」位置，中间若出现其他平台名则视为不属于本平台（避免「YETI；艾肯高¥6」把¥6误绑给YETI）。"""
    # 所有平台名/code 的出现区间，用于判断某平台名后是否「紧邻」金额
    platform_spans: list[tuple[int, int]] = []
    for key in bindings:
        for m in re.finditer(re.escape(key), text):
            platform_spans.append((m.start(), m.end()))
    platform_spans.sort()

    platform_hits: list[tuple[int, str, float]] = []
    for key in bindings:
        for m in re.finditer(re.escape(key), text):
            # 本平台名结束位置
            own_end = m.end()
            # 紧随其后的下一个平台名开始位置（若有）
            next_platform_start = min(
                (s for (s, _) in platform_spans if s >= own_end),
                default=len(text),
            )
            # 只在「本平台名结束 ~ 下一个平台名开始」区间内取第一个 ¥金额
            window = text[own_end:next_platform_start]
            amt_m = re.search(r"¥\s*(\d+(?:\.\d+)?)", window)
            if amt_m:
                platform_hits.append((m.start(), key, round(float(amt_m.group(1)), 2)))
    # 校验每个平台绑定的金额是否在该平台白名单
    for _, key, amt in platform_hits:
        if amt not in bindings.get(key, set()):
            return False
    return True


# ---------------------------------------------------------------------------
# 经验引用（情境标签检索；素材库未配置时返回空，不编造案例）
# ---------------------------------------------------------------------------
def _load_experience_library() -> list[dict]:
    """从后端 data/experience_library.json 读取结构化案例；缺失/损坏返回空表。"""
    import json as _json
    from pathlib import Path
    path = Path(__file__).resolve().parent.parent / "data" / "experience_library.json"
    if not path.exists():
        return []
    try:
        data = _json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return []
    return data if isinstance(data, list) else []


def _match_experiences(tags: list[str], limit: int = 2) -> list[ExperienceRef]:
    """按情境标签检索至多 limit 条案例；低可信案例参考语气由前端按 credibility 渲染。"""
    library = _load_experience_library()
    if not library or not tags:
        return []
    tagged = set(t.strip() for t in tags if t and t.strip())
    scored: list[tuple[int, dict]] = []
    for case in library:
        case_tags = case.get("tags", [])
        if not isinstance(case_tags, list):
            continue
        overlap = sum(1 for t in case_tags if t in tagged)
        if overlap > 0:
            scored.append((overlap, case))
    scored.sort(key=lambda item: item[0], reverse=True)
    refs: list[ExperienceRef] = []
    for _, case in scored[:limit]:
        credibility = case.get("credibility", "低")
        refs.append(
            ExperienceRef(
                id=str(case.get("id", "")),
                condition=str(case.get("condition", "")),
                strategy=str(case.get("strategy", "")),
                reason=str(case.get("reason", "")),
                source=str(case.get("source", "经验库")),
                credibility=str(credibility),
                tone="参考" if str(credibility) != "高" else "可参考",
            )
        )
    return refs


def _event_knowledge_from_request(event_id: Optional[str], request: Request) -> Optional[list[dict]]:
    """按 event_id 从已发布目录取商品详情知识库（D30）。DB 不可用/事件未发布返回 None。
    严格按 event_id 隔离——只查该 review_task 下的 published 商品，不跨活动取数。"""
    if not event_id:
        return None
    engine = getattr(request.app.state, "engine", None)
    if engine is None:
        return None
    try:
        from sqlalchemy import func, select
        from .db import session_scope
        from .review_models import PublishedProduct
    except Exception:
        return None
    try:
        with session_scope(engine) as s:
            max_version = s.scalar(
                select(func.max(PublishedProduct.version)).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.status == "published",
                )
            )
            if not max_version:
                return None
            products = s.scalars(
                select(PublishedProduct).where(
                    PublishedProduct.review_task_id == event_id,
                    PublishedProduct.version == max_version,
                    PublishedProduct.status == "published",
                )
            ).all()
            rows: list[dict] = []
            for p in products:
                payload = p.payload or {}
                rows.append({
                    "product_key": p.product_key,
                    "name": payload.get("name"),
                    "material_size_spec": payload.get("material_size_spec"),
                    "package_contents": payload.get("package_contents"),
                    "shown_variants": payload.get("shown_variants"),
                    "random_attribute": payload.get("random_attribute"),
                })
            return get_event_product_knowledge(rows)
    except Exception:
        return None


def create_nlu_router() -> APIRouter:
    router = APIRouter(prefix="/api/public/nlu", tags=["nlu"])

    @router.post("/parse", response_model=ParseResponse)
    def parse(req: ParseRequest, request: Request):
        _check_rate(request.client.host if request.client else "unknown")
        # 补项十四修复1：原文不含任何商品别名时，跳过模型直接走规则解析——
        # 避免模型对「xyzxyz」类无意义文本误识别成默认商品（前端表现为失败态仍显示示例三卡）。
        if _detect_product(req.text) is None:
            return parse_text(req.text)
        # 优先模型通道（注入事件级商品知识库，D30），失败回退规则
        knowledge = _event_knowledge_from_request(req.event_id, request)
        model_result = _model_parse(req.text, knowledge)
        if model_result is not None:
            # 柔定：品类识别只靠模型读商品知识库推理，不加程序守卫层；
            # 模型漏选作为已知限制，清单可编辑兜底。
            return model_result
        return parse_text(req.text)

    @router.post("/explain", response_model=ExplainResponse)
    def explain(req: ExplainRequest, request: Request):
        _check_rate(request.client.host if request.client else "unknown")
        calcs = req.calculations
        whitelist = _money_numbers(calcs)
        bindings = _platform_amount_bindings(calcs)
        experiences = _match_experiences(req.tags)
        # 结论句模板生成（平台+金额+满赠状态恒正确），模型只补理解与取舍
        conclusion = _conclusion_sentence(calcs, req.preference)
        template_full = _template_explain(calcs, req.preference)

        # 模型补充：结论句是模板生成、恒可信，不参与校验；
        # 只对模型补充文本 model_text 做全局白名单 + 逐平台绑定双重校验。
        # 校验通过才把 model_text 拼在结论句后返回（拼接后文本不变）。
        model_text = _model_explain(calcs, req.summary, req.preference)
        if model_text is not None:
            if _amounts_match(model_text, whitelist) and _platform_bindings_match(model_text, bindings):
                return ExplainResponse(
                    explanation=conclusion + model_text, source="model", experiences=experiences,
                )
            return ExplainResponse(
                explanation=template_full,
                source="template",
                fallback_reason="模型解释金额归属或集合外校验未过，已回退模板解释",
                experiences=experiences,
            )
        return ExplainResponse(
            explanation=template_full,
            source="template",
            fallback_reason="模型通道不可用，使用模板解释",
            experiences=experiences,
        )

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
