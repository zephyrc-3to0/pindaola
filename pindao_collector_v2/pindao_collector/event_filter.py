"""活动范围关键词匹配（改动 5）。

背景：投稿 aespa 分类页后采集器抓整个类目 96 件，目标活动只有 14 件。
以活动名称为爬取范围——链接只决定入口，爬取范围由活动名称（关键词）决定。

匹配规则（柔 2026-12-02 明确）：
- 关键词来自投稿的 event_name（系统识别或用户填写），如「2026 aespa FAN MEETING [MY 보고싶다 ae가]」
- 标题变体需处理：大小写、[PRE-ORDER]/[SOLD OUT] 等前缀后缀、韩文部分、多余空格
- 三档分类：kept（命中）/ pending_confirmation（疑似，进待确认清单）/ filtered（明确不相关）
- 匹配不上的商品进「待确认」而不是直接丢弃
"""
from __future__ import annotations

import re
import unicodedata
from typing import Optional

# 常见电商页面前缀/后缀标签（匹配前剥离，避免干扰）
_NOISE_PREFIX = re.compile(
    r"^\s*[\[\(【]\s*(PRE-?ORDER|SOLD\s*OUT|품절|입고예정|예약|주중|주말|스마트\s*픽업|해외배송)"
    r"\s*[\]\)】]\s*",
    re.IGNORECASE,
)
_NOISE_SUFFIX = re.compile(
    r"\s*[\[\(【]\s*(PRE-?ORDER|SOLD\s*OUT|품절|입고예정|예약|주중|주말|스마트\s*픽업|해외배송)"
    r"\s*[\]\)】]\s*$",
    re.IGNORECASE,
)
_WS = re.compile(r"\s+")


def _norm(text: str) -> str:
    """归一化：NFC + 小写 + 折叠空白。韩文不转写（保留原字符）。"""
    if not text:
        return ""
    t = unicodedata.normalize("NFC", text)
    t = _NOISE_PREFIX.sub("", t)
    t = _NOISE_SUFFIX.sub("", t)
    t = _WS.sub(" ", t).strip().casefold()
    return t


def _keyword_tokens(keyword: str) -> list[str]:
    """把关键词切分为有意义的 token（英文单词 / 韩文词）。

    按空格切分，过滤掉纯符号与过短噪音词（如 단、의 等无独立意义的虚词）。
    """
    if not keyword:
        return []
    t = _norm(keyword)
    # 去掉方括号内容（如 [MY 보고싶다 ae가] 里的活动副标，单独保留韩文 token）
    bracket_parts = re.findall(r"\[([^\]]+)\]", t)
    t_no_bracket = re.sub(r"\[[^\]]+\]", " ", t)
    tokens = re.split(r"[\s,/|·•]+", t_no_bracket)
    for b in bracket_parts:
        tokens += re.split(r"[\s,/|·•]+", b)
    out = []
    for tok in tokens:
        tok = tok.strip(" ()[]【】·•|/")
        if not tok:
            continue
        # 过滤过短虚词噪音
        if tok in {"의", "단", "및", "과", "와", "로", "을", "를", "이", "가", "은", "는", "의"}:
            continue
        if len(tok) < 2 and not re.search(r"[가-힣a-z]", tok):
            continue
        out.append(tok)
    return out


def classify_product_title(
    title: Optional[str],
    keyword: Optional[str],
) -> str:
    """把商品标题按关键词分类为三档。

    返回：
    - "kept"：标题命中关键词（含 token 全部命中或关键词整体是标题子串）
    - "pending_confirmation"：标题疑似相关（命中部分关键 token，或标题为空）
    - "filtered"：标题明确不相关（完全无关键词 token 命中）

    无关键词时返回 "kept"（保持现行为全收），由调用方在受理页给出数量提示。
    """
    if not keyword or not keyword.strip():
        return "kept"

    norm_title = _norm(title or "")
    if not norm_title:
        # 标题为空：无法判断，进待确认（不丢弃）
        return "pending_confirmation"

    tokens = _keyword_tokens(keyword)
    if not tokens:
        # 关键词归一化后为空（纯噪音），保持全收
        return "kept"

    # 1) 整体子串命中（最强信号）
    norm_kw = _norm(keyword)
    if norm_kw and norm_kw in norm_title:
        return "kept"

    # 2) token 命中统计
    hits = sum(1 for tok in tokens if tok in norm_title)
    if hits == 0:
        return "filtered"
    if hits == len(tokens):
        return "kept"
    # 部分命中：按命中比例判定疑似
    ratio = hits / len(tokens)
    if ratio >= 0.5:
        return "kept"
    return "pending_confirmation"


def match_stats(titles: list[str], keyword: Optional[str]) -> dict:
    """批量分类，返回三档计数与清单。

    返回 {"kept": [...], "pending_confirmation": [...], "filtered": [...]}
    每项为 (title, product_key) 元组。调用方按需取计数。
    """
    kept: list[tuple[str, str]] = []
    pending: list[tuple[str, str]] = []
    filtered: list[tuple[str, str]] = []
    for title, pkey in titles:
        c = classify_product_title(title, keyword)
        if c == "kept":
            kept.append((title, pkey))
        elif c == "pending_confirmation":
            pending.append((title, pkey))
        else:
            filtered.append((title, pkey))
    return {"kept": kept, "pending_confirmation": pending, "filtered": filtered}
