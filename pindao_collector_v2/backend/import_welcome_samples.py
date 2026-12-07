"""M1.2/M1.4 WELCOME 平台报价样本导入（人工核对起点，可重复执行）。

数据来自简报提供的原始证据（YETI/艾肯/PINKYPOP/K4 四平台）。
导入为 pending_review 状态，需管理员审核后才发布。

幂等：重复执行不产生重复记录（按 platform_code + product_key upsert）。

2026-12-07 修正：
- 商品键从短键（PHOTO_SET 等）升级为官方键（m.smtownandstore.com|<id>），
  使 M1.4 发布接口可按 product_key 精确匹配已发布官方商品。
- 证据 URL 从占位（x.com/..._sample）替换为造梦微博原帖。
- 存量修正：已有平台活动时，先把短键行原地改为官方键，保留 id/报价/关联状态，
  再进入正常 upsert 流程；占位证据 URL 原地更新，不重复插入。
"""
from __future__ import annotations

import sys
import uuid
from typing import Any, Optional

from sqlalchemy import select

from .db import session_scope
from .platform_models import PlatformEvent, PlatformEvidence, PlatformOfferVersion, PlatformProduct
from . import review_models  # noqa: F401  (register review_tasks in metadata so platform_events FK resolves)
from .config import get_settings
from .db import make_engine


def _uid(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


# ---------------------------------------------------------------------------
# 短键 → 官方商品键映射（2026-12-07 交叉核对自 collection_result_v2.csv）
# ---------------------------------------------------------------------------
SHORT_TO_OFFICIAL = {
    "PHOTO_SET":      "m.smtownandstore.com|29726",
    "INVITATION_KIT": "m.smtownandstore.com|29729",
    "RANDOM_CARD_A":  "m.smtownandstore.com|29727",
    "RANDOM_CARD_B":  "m.smtownandstore.com|29728",
    "BAG":            "m.smtownandstore.com|29737",
}

# 旧占位 URL → 正确微博原帖
PLACEHOLDER_EVIDENCE = {
    "https://x.com/yeti_post_sample":     "https://weibo.com/7361093297/RrEjECgjl",
    "https://x.com/aiken_post_sample":  "https://weibo.com/7361093297/RrELNwg11",
    "https://x.com/pinkypop_post_sample": "https://weibo.com/7361093297/RrEzb7Zc5",
    "https://x.com/k4_post_sample":      "https://weibo.com/7361093297/RrEkkzS3j",
}


# ---------------------------------------------------------------------------
# WELCOME 样本数据（已修正为官方键 + 微博原帖）
# ---------------------------------------------------------------------------

# ---------------------------------------------------------------------------
# WELCOME 四平台报价矩阵（2026-12-07 按 WELCOME-四平台报价对照.csv 全量补齐）
#
# 数据源：用户提供的 WELCOME-四平台报价对照.csv（28 个官方商品键 × 4 平台）。
# 单元格含义：CNY 团购价；None 表示「表里留空」（如 29730 YETI/AIKEN 公告未列价）。
#
# 数量核算：
#   - 28 官方键 × 4 平台 = 112 单元格
#   - 4 个空价格格（29730 YETI、29730 AIKEN、29733 AIKEN、29734 AIKEN）→ 108 条非空报价
#   - 已有 18 条（YETI 5 + AIKEN 4 + PINKYPOP 5 + K4 4）走幂等跳过
#   - 新增 90 条；幂等复跑不产生重复记录
# ---------------------------------------------------------------------------

# 28 个官方商品键（按 CSV 顺序：29725 ~ 29752）
WELCOME_PRODUCTS: list[dict[str, str]] = [
    {"product_key": "m.smtownandstore.com|29725", "platform_name": "POSTCARD + HOLOGRAM PHOTO CARD SET"},
    {"product_key": "m.smtownandstore.com|29726", "platform_name": "PHOTO SET"},
    {"product_key": "m.smtownandstore.com|29727", "platform_name": "RANDOM TRADING CARD A ver."},
    {"product_key": "m.smtownandstore.com|29728", "platform_name": "RANDOM TRADING CARD B ver."},
    {"product_key": "m.smtownandstore.com|29729", "platform_name": "INVITATION KIT"},
    {"product_key": "m.smtownandstore.com|29730", "platform_name": "PHONE CASE"},
    {"product_key": "m.smtownandstore.com|29731", "platform_name": "MAGNETIC GRIPTOK"},
    {"product_key": "m.smtownandstore.com|29732", "platform_name": "POUCH"},
    {"product_key": "m.smtownandstore.com|29733", "platform_name": "PUFFER JACKET SET"},
    {"product_key": "m.smtownandstore.com|29734", "platform_name": "ZIP-UP HOODIE SET"},
    {"product_key": "m.smtownandstore.com|29735", "platform_name": "LONG SLEEVE SET"},
    {"product_key": "m.smtownandstore.com|29736", "platform_name": "BALL CAP"},
    {"product_key": "m.smtownandstore.com|29737", "platform_name": "BAG"},
    {"product_key": "m.smtownandstore.com|29738", "platform_name": "POCKET BAG"},
    {"product_key": "m.smtownandstore.com|29739", "platform_name": "PEEK-UP FIGURE"},
    {"product_key": "m.smtownandstore.com|29740", "platform_name": "GOOD LUCK DOLL"},
    {"product_key": "m.smtownandstore.com|29741", "platform_name": "40CM DOLL"},
    {"product_key": "m.smtownandstore.com|29742", "platform_name": "DOLL HAT"},
    {"product_key": "m.smtownandstore.com|29743", "platform_name": "3D STICKER"},
    {"product_key": "m.smtownandstore.com|29744", "platform_name": "STRESS BALL"},
    {"product_key": "m.smtownandstore.com|29745", "platform_name": "GLOVES SET"},
    {"product_key": "m.smtownandstore.com|29746", "platform_name": "10CM DOLL"},
    {"product_key": "m.smtownandstore.com|29747", "platform_name": "CAKE DOLL"},
    {"product_key": "m.smtownandstore.com|29748", "platform_name": "RANDOM DOLL BADGE"},
    {"product_key": "m.smtownandstore.com|29749", "platform_name": "RANDOM TIN CASE KEYRING"},
    {"product_key": "m.smtownandstore.com|29750", "platform_name": "RANDOM MALANG KEYRING"},
    {"product_key": "m.smtownandstore.com|29751", "platform_name": "RANDOM MINI BLISTER KEYRING"},
    {"product_key": "m.smtownandstore.com|29752", "platform_name": "RANDOM SEED KEYRING"},
]

# 平台级元数据（shipping / gift_rule / evidence）按既有样本保留
# 限购规则：YETI/BAG 维持 per_order=3；PINKYPOP/BAG 维持 per_parcel=1；
# 其余商品限购保持 pending_review（None 限购 + None scope），与 round 9 口径一致。
PLATFORM_RULES: dict[str, dict[str, Any]] = {
    "YETI": {
        "platform_name": "YETI（椰岛）",
        "shipping": {"base_amount": 26, "per_unit": 3, "unit": "per_order"},
        "gift_rule": {
            "threshold_amount": 266, "threshold_currency": "CNY",
            "basis": "order_rmb_price", "item_description": "单笔商品满 ¥266 一张随机卡",
            "per_order_limit": 1, "stackable": False,
        },
        "evidence_url": "https://www.sina.cn/news/detail/5365893794366103.html",
        "placeholder_url": "https://x.com/yeti_post_sample",
    },
    "AIKEN": {
        "platform_name": "艾肯音乐",
        "shipping": {"base_amount": 26, "per_unit": 6, "unit": "per_order"},
        "gift_rule": {
            "threshold_amount": 360, "threshold_currency": "CNY",
            "basis": "order_rmb_price", "item_description": "单笔商品金额满 ¥360 给一张随机卡",
            "per_order_limit": 1, "stackable": False,
        },
        "evidence_url": "https://www.sina.cn/news/detail/5365938636721365.html",
        "placeholder_url": "https://x.com/aiken_post_sample",
    },
    "PINKYPOP": {
        "platform_name": "PINKYPOP",
        "shipping": {"base_amount": 26, "per_unit": 3, "unit": "per_parcel"},
        "gift_rule": {
            "threshold_amount": 70000, "threshold_currency": "KRW",
            "basis": "pending_review", "item_description": "满 ₩70,000 送一张随机卡",
            "per_order_limit": None, "stackable": None,
        },
        "evidence_url": "https://www.sina.cn/news/detail/5365916180153497.html",
        "placeholder_url": "https://x.com/pinkypop_post_sample",
    },
    "K4": {
        "platform_name": "K4TOWN",
        "shipping": {"base_amount": None, "per_unit": None, "unit": "pending_review"},
        "gift_rule": {
            "threshold_amount": 70000, "threshold_currency": "KRW",
            "basis": "product_krw_list", "item_description": "同单商品韩币销售原价每满 ₩70,000 送一张随机卡，可累计",
            "per_order_limit": None, "stackable": True,
        },
        "evidence_url": "https://www.sina.cn/news/detail/5365887089248011.html",
        "placeholder_url": "https://x.com/k4_post_sample",
    },
}

# 报价矩阵：platform_code -> product_key -> (price_cny, per_order_limit, per_parcel_limit, limit_scope)
# per_order_limit / per_parcel_limit / limit_scope 沿用既有样本与公告核对结论；None 表示未约束。
#
# PINKYPOP 打包口径（2026-12-07 按公告原文纠正，公告原文三组；29748 从随机小物组挪到其余）：
#   - 09/10/11/12/13（29733/29734/29735/29736/29737）大件组 → per_parcel_limit=1
#   - 03/04/25/26/27/28（29727/29728/29749/29750/29751/29752）随机小物组 → per_parcel_limit=30
#   - 其余 17 个（29725/29726/29729/29730/29731/29732/29738/29739/29740/29741/
#     29742/29743/29744/29745/29746/29747/29748）→ per_parcel_limit=5
#   （「混合购买时一个包裹最多 15 件」是混合购买上限，不是单品打包数，不写入 per_parcel_limit。）
#
# YETI：29726/29727/29728/29729 per_order=30；29737 per_order=3；其余不限购。
PLATFORM_PRICES: dict[str, dict[str, tuple[Optional[float], Optional[int], Optional[int], Optional[str]]]] = {
    "YETI": {
        "m.smtownandstore.com|29725": (38, None, None, None),
        "m.smtownandstore.com|29726": (57, 30, None, "per_order"),
        "m.smtownandstore.com|29727": (22, 30, None, "per_order"),
        "m.smtownandstore.com|29728": (22, 30, None, "per_order"),
        "m.smtownandstore.com|29729": (95, 30, None, "per_order"),
        "m.smtownandstore.com|29730": (None, None, None, None),  # YETI 公告未列价
        "m.smtownandstore.com|29731": (68, None, None, None),
        "m.smtownandstore.com|29732": (193, None, None, None),
        "m.smtownandstore.com|29733": (512, None, None, None),
        "m.smtownandstore.com|29734": (369, None, None, None),
        "m.smtownandstore.com|29735": (192, None, None, None),
        "m.smtownandstore.com|29736": (167, None, None, None),
        "m.smtownandstore.com|29737": (139, 3, None, "per_order"),
        "m.smtownandstore.com|29738": (61, None, None, None),
        "m.smtownandstore.com|29739": (57, None, None, None),
        "m.smtownandstore.com|29740": (65, None, None, None),
        "m.smtownandstore.com|29741": (240, None, None, None),
        "m.smtownandstore.com|29742": (65, None, None, None),
        "m.smtownandstore.com|29743": (30, None, None, None),
        "m.smtownandstore.com|29744": (68, None, None, None),
        "m.smtownandstore.com|29745": (109, None, None, None),
        "m.smtownandstore.com|29746": (87, None, None, None),
        "m.smtownandstore.com|29747": (76, None, None, None),
        "m.smtownandstore.com|29748": (38, None, None, None),
        "m.smtownandstore.com|29749": (19, None, None, None),
        "m.smtownandstore.com|29750": (11, None, None, None),
        "m.smtownandstore.com|29751": (27, None, None, None),
        "m.smtownandstore.com|29752": (30, None, None, None),
    },
    "AIKEN": {
        "m.smtownandstore.com|29725": (37, None, None, None),
        "m.smtownandstore.com|29726": (56, None, None, None),
        "m.smtownandstore.com|29727": (21, None, None, None),
        "m.smtownandstore.com|29728": (21, None, None, None),
        "m.smtownandstore.com|29729": (95, None, None, None),
        "m.smtownandstore.com|29730": (None, None, None, None),  # 艾肯公告未列价
        "m.smtownandstore.com|29731": (67, None, None, None),
        "m.smtownandstore.com|29732": (190, None, None, None),
        "m.smtownandstore.com|29733": (None, None, None, None),  # 艾肯公告未列价
        "m.smtownandstore.com|29734": (None, None, None, None),  # 艾肯公告未列价
        "m.smtownandstore.com|29735": (190, None, None, None),
        "m.smtownandstore.com|29736": (165, None, None, None),
        "m.smtownandstore.com|29737": (138, None, None, None),
        "m.smtownandstore.com|29738": (60, None, None, None),
        "m.smtownandstore.com|29739": (55, None, None, None),
        "m.smtownandstore.com|29740": (63, None, None, None),
        "m.smtownandstore.com|29741": (239, None, None, None),
        "m.smtownandstore.com|29742": (63, None, None, None),
        "m.smtownandstore.com|29743": (29, None, None, None),
        "m.smtownandstore.com|29744": (67, None, None, None),
        "m.smtownandstore.com|29745": (109, None, None, None),
        "m.smtownandstore.com|29746": (84, None, None, None),
        "m.smtownandstore.com|29747": (74, None, None, None),
        "m.smtownandstore.com|29748": (35, None, None, None),
        "m.smtownandstore.com|29749": (17, None, None, None),
        "m.smtownandstore.com|29750": (10, None, None, None),
        "m.smtownandstore.com|29751": (26, None, None, None),
        "m.smtownandstore.com|29752": (29, None, None, None),
    },
    "PINKYPOP": {
        # 其余 17 个：每包最多 5 件
        "m.smtownandstore.com|29725": (39, None, 5, "per_parcel"),
        "m.smtownandstore.com|29726": (59, None, 5, "per_parcel"),
        # 随机小物组（03/04/25/26/27/28）：每包最多 30 件
        "m.smtownandstore.com|29727": (24, None, 30, "per_parcel"),
        "m.smtownandstore.com|29728": (24, None, 30, "per_parcel"),
        "m.smtownandstore.com|29729": (99, None, 5, "per_parcel"),
        "m.smtownandstore.com|29730": (110, None, 5, "per_parcel"),
        "m.smtownandstore.com|29731": (71, None, 5, "per_parcel"),
        "m.smtownandstore.com|29732": (189, None, 5, "per_parcel"),
        # 大件组（09/10/11/12/13）：每包最多 1 件
        "m.smtownandstore.com|29733": (519, None, 1, "per_parcel"),
        "m.smtownandstore.com|29734": (369, None, 1, "per_parcel"),
        "m.smtownandstore.com|29735": (189, None, 1, "per_parcel"),
        "m.smtownandstore.com|29736": (166, None, 1, "per_parcel"),
        "m.smtownandstore.com|29737": (140, None, 1, "per_parcel"),
        # 其余：每包最多 5 件
        "m.smtownandstore.com|29738": (63, None, 5, "per_parcel"),
        "m.smtownandstore.com|29739": (59, None, 5, "per_parcel"),
        "m.smtownandstore.com|29740": (67, None, 5, "per_parcel"),
        "m.smtownandstore.com|29741": (236, None, 5, "per_parcel"),
        "m.smtownandstore.com|29742": (67, None, 5, "per_parcel"),
        "m.smtownandstore.com|29743": (32, None, 5, "per_parcel"),
        "m.smtownandstore.com|29744": (71, None, 5, "per_parcel"),
        "m.smtownandstore.com|29745": (110, None, 5, "per_parcel"),
        "m.smtownandstore.com|29746": (91, None, 5, "per_parcel"),
        "m.smtownandstore.com|29747": (79, None, 5, "per_parcel"),
        "m.smtownandstore.com|29748": (39, None, 5, "per_parcel"),
        # 随机小物组（25/26/27/28）：每包最多 30 件
        "m.smtownandstore.com|29749": (20, None, 30, "per_parcel"),
        "m.smtownandstore.com|29750": (12, None, 30, "per_parcel"),
        "m.smtownandstore.com|29751": (28, None, 30, "per_parcel"),
        "m.smtownandstore.com|29752": (32, None, 30, "per_parcel"),
    },
    "K4": {
        "m.smtownandstore.com|29725": (40, None, None, None),
        "m.smtownandstore.com|29726": (60, None, None, None),
        "m.smtownandstore.com|29727": (24, None, None, None),
        "m.smtownandstore.com|29728": (24, None, None, None),
        "m.smtownandstore.com|29729": (100, None, None, None),
        "m.smtownandstore.com|29730": (112, None, None, None),
        "m.smtownandstore.com|29731": (72, None, None, None),
        "m.smtownandstore.com|29732": (192, None, None, None),
        "m.smtownandstore.com|29733": (519, None, None, None),
        "m.smtownandstore.com|29734": (367, None, None, None),
        "m.smtownandstore.com|29735": (188, None, None, None),
        "m.smtownandstore.com|29736": (168, None, None, None),
        "m.smtownandstore.com|29737": (140, None, None, None),
        "m.smtownandstore.com|29738": (64, None, None, None),
        "m.smtownandstore.com|29739": (60, None, None, None),
        "m.smtownandstore.com|29740": (68, None, None, None),
        "m.smtownandstore.com|29741": (235, None, None, None),
        "m.smtownandstore.com|29742": (68, None, None, None),
        "m.smtownandstore.com|29743": (32, None, None, None),
        "m.smtownandstore.com|29744": (72, None, None, None),
        "m.smtownandstore.com|29745": (112, None, None, None),
        "m.smtownandstore.com|29746": (92, None, None, None),
        "m.smtownandstore.com|29747": (80, None, None, None),
        "m.smtownandstore.com|29748": (40, None, None, None),
        "m.smtownandstore.com|29749": (20, None, None, None),
        "m.smtownandstore.com|29750": (12, None, None, None),
        "m.smtownandstore.com|29751": (28, None, None, None),
        "m.smtownandstore.com|29752": (32, None, None, None),
    },
}


def _build_samples() -> list[dict]:
    """从矩阵构造 SAMPLES：每个平台一个 dict，products 列表只含非空价格。"""
    samples: list[dict] = []
    for code, rules in PLATFORM_RULES.items():
        prices = PLATFORM_PRICES[code]
        products: list[dict] = []
        for prod in WELCOME_PRODUCTS:
            key = prod["product_key"]
            entry = prices.get(key)
            if entry is None:
                continue
            price, per_order_limit, per_parcel_limit, limit_scope = entry
            if price is None:
                # 表里留空 → 不创建报价行
                continue
            products.append({
                "product_key": key,
                "platform_name": prod["platform_name"],
                "group_price": price,
                "currency": "CNY",
                "per_order_limit": per_order_limit,
                "per_parcel_limit": per_parcel_limit,
                "limit_scope": limit_scope,
            })
        samples.append({
            "platform_code": code,
            "platform_name": rules["platform_name"],
            "shipping": rules["shipping"],
            "gift_rule": rules["gift_rule"],
            "evidence_url": rules["evidence_url"],
            "placeholder_url": rules["placeholder_url"],
            "products": products,
        })
    return samples


SAMPLES = _build_samples()


def _migrate_short_keys(s, pe: PlatformEvent, sample: dict) -> list[str]:
    """存量修正：把该平台下短键行原地改为官方键，保留 id/报价/关联状态。

    若同一平台短键和官方键已同时存在 → 回滚报错，避免覆盖报价或误删关联。
    返回升级的短键列表。
    """
    upgraded: list[str] = []
    for short_key, official_key in SHORT_TO_OFFICIAL.items():
        # 查短键行
        short_row = s.scalar(
            select(PlatformProduct).where(
                PlatformProduct.platform_event_id == pe.id,
                PlatformProduct.product_key == short_key,
            )
        )
        if short_row is None:
            continue

        # 检查官方键行是否已存在（冲突检测）
        official_row = s.scalar(
            select(PlatformProduct).where(
                PlatformProduct.platform_event_id == pe.id,
                PlatformProduct.product_key == official_key,
            )
        )
        if official_row is not None:
            # 同时存在 → 回滚报错
            s.rollback()
            raise RuntimeError(
                f"conflict: platform {pe.platform_code} has both short_key '{short_key}' "
                f"(row_id={short_row.id}) and official_key '{official_key}' "
                f"(row_id={official_row.id}); aborting to avoid overwriting"
            )

        # 原地升级短键 → 官方键（保留 id、报价、关联状态）
        short_row.product_key = official_key
        upgraded.append(f"{short_key}->{official_key}")

    s.flush()
    return upgraded


def _fix_evidence_urls(s, pe: PlatformEvent, sample: dict) -> int:
    """存量修正：占位证据 URL 原地替换为微博原帖。

    更新 platform_events.evidence_ref、platform_evidence.source_url、
    platform_products.evidence_refs。不重复插入证据行。
    返回更新的 URL 数。
    """
    placeholder = sample.get("placeholder_url", "")
    correct = sample["evidence_url"]
    if not placeholder:
        return 0

    updated = 0

    # 1) platform_events.evidence_ref
    if pe.evidence_ref and placeholder in pe.evidence_ref:
        pe.evidence_ref = pe.evidence_ref.replace(placeholder, correct)
        updated += 1

    # 2) platform_evidence.source_url（平台级 + 商品级）
    ev_rows = s.scalars(
        select(PlatformEvidence).where(PlatformEvidence.platform_event_id == pe.id)
    ).all()
    for ev in ev_rows:
        if ev.source_url and placeholder in ev.source_url:
            ev.source_url = ev.source_url.replace(placeholder, correct)
            updated += 1

    # 3) platform_products.evidence_refs（JSON 字段）
    pp_rows = s.scalars(
        select(PlatformProduct).where(PlatformProduct.platform_event_id == pe.id)
    ).all()
    for pp in pp_rows:
        if pp.evidence_refs:
            changed = False
            for ref in pp.evidence_refs:
                if isinstance(ref, dict) and ref.get("url") and placeholder in ref["url"]:
                    ref["url"] = ref["url"].replace(placeholder, correct)
                    changed = True
            if changed:
                # SQLAlchemy JSONB 需要显式标记更新
                pp.evidence_refs = pp.evidence_refs  # type: ignore[assignment]
                updated += 1

    s.flush()
    return updated


def import_welcome_samples(engine, review_task_id: str) -> dict[str, Any]:
    """导入 WELCOME 四平台样本到指定活动。返回导入结果摘要。"""
    results: dict[str, Any] = {
        "imported": [], "skipped": [], "upgraded": [], "evidence_fixed": 0,
        "products_added": 0, "products_corrected": 0,
    }

    with session_scope(engine) as s:
        for sample in SAMPLES:
            code = sample["platform_code"]

            # upsert PlatformEvent（按 review_task_id + platform_code）
            pe = s.scalar(
                select(PlatformEvent).where(
                    PlatformEvent.review_task_id == review_task_id,
                    PlatformEvent.platform_code == code,
                )
            )
            if pe is None:
                pe = PlatformEvent(
                    id=_uid("pe"),
                    review_task_id=review_task_id,
                    platform_code=code,
                    platform_name=sample["platform_name"],
                    status="pending_review",
                    shipping_base_amount=sample["shipping"]["base_amount"],
                    shipping_per_unit=sample["shipping"]["per_unit"],
                    shipping_unit=sample["shipping"]["unit"],
                    gift_threshold_amount=sample["gift_rule"]["threshold_amount"],
                    gift_threshold_currency=sample["gift_rule"]["threshold_currency"],
                    gift_basis=sample["gift_rule"]["basis"],
                    gift_item_description=sample["gift_rule"]["item_description"],
                    gift_per_order_limit=sample["gift_rule"]["per_order_limit"],
                    gift_stackable=sample["gift_rule"]["stackable"],
                    rule_status="verified",
                    evidence_ref=sample["evidence_url"],
                )
                s.add(pe)
                s.flush()

                # 证据（首次导入用真实链接）
                s.add(PlatformEvidence(
                    platform_event_id=pe.id,
                    evidence_type="post",
                    source_url=sample["evidence_url"],
                    location="原帖正文",
                    content_excerpt=f"{sample['platform_name']} 报价与规则",
                ))
                results["imported"].append(code)
            else:
                results["skipped"].append(f"{code} (already exists)")

                # 存量修正 1：短键 → 官方键原地升级
                upgraded = _migrate_short_keys(s, pe, sample)
                if upgraded:
                    results["upgraded"].extend(upgraded)

                # 存量修正 2：占位证据 URL → 微博原帖
                fixed = _fix_evidence_urls(s, pe, sample)
                results["evidence_fixed"] += fixed

            # upsert PlatformProducts（用官方键）
            # 已有行：同步纠正 per_parcel_limit / per_order_limit / limit_scope / 价格 / 平台名
            # （PINKYPOP 打包数按公告三组纠正；其余平台限购口径同步）
            # 新增行：按矩阵创建。两种情况都不产生重复记录。
            for p in sample["products"]:
                existing = s.scalar(
                    select(PlatformProduct).where(
                        PlatformProduct.platform_event_id == pe.id,
                        PlatformProduct.product_key == p["product_key"],
                    )
                )
                if existing is not None:
                    changed = False
                    if existing.platform_product_name != p["platform_name"]:
                        existing.platform_product_name = p["platform_name"]
                        changed = True
                    if existing.group_price_amount != p["group_price"]:
                        existing.group_price_amount = p["group_price"]
                        changed = True
                    if existing.group_price_currency != p["currency"]:
                        existing.group_price_currency = p["currency"]
                        changed = True
                    if existing.per_order_limit != p.get("per_order_limit"):
                        existing.per_order_limit = p.get("per_order_limit")
                        changed = True
                    if existing.per_parcel_limit != p.get("per_parcel_limit"):
                        existing.per_parcel_limit = p.get("per_parcel_limit")
                        changed = True
                    if existing.limit_scope != p.get("limit_scope"):
                        existing.limit_scope = p.get("limit_scope")
                        changed = True
                    if changed:
                        results["products_corrected"] += 1
                    continue

                s.add(PlatformProduct(
                    id=_uid("pp"),
                    platform_event_id=pe.id,
                    product_key=p["product_key"],
                    platform_product_name=p["platform_name"],
                    group_price_amount=p["group_price"],
                    group_price_currency=p["currency"],
                    price_unit="per_piece",
                    per_order_limit=p.get("per_order_limit"),
                    per_parcel_limit=p.get("per_parcel_limit"),
                    limit_scope=p.get("limit_scope"),
                    link_status="unlinked",
                    evidence_refs=[{"type": "post", "url": sample["evidence_url"]}],
                ))
                results["products_added"] += 1

    return results


def main():
    """命令行入口：python -m backend.import_welcome_samples <review_task_id>"""
    if len(sys.argv) < 2:
        print("usage: python -m backend.import_welcome_samples <review_task_id>")
        sys.exit(1)
    review_task_id = sys.argv[1]
    settings = get_settings()
    engine = make_engine(settings.database_url)
    result = import_welcome_samples(engine, review_task_id)
    print(f"imported: {result['imported']}")
    print(f"skipped: {result['skipped']}")
    print(f"upgraded: {result['upgraded']}")
    print(f"evidence_fixed: {result['evidence_fixed']}")
    print(f"products_added: {result['products_added']}")
    print(f"products_corrected: {result['products_corrected']}")


if __name__ == "__main__":
    main()
