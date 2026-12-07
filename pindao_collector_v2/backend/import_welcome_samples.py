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

def _yeti_sample() -> dict:
    return {
        "platform_code": "YETI",
        "platform_name": "YETI（椰岛）",
        "shipping": {"base_amount": 26, "per_unit": 3, "unit": "per_order"},
        "gift_rule": {
            "threshold_amount": 266, "threshold_currency": "CNY",
            "basis": "order_rmb_price", "item_description": "单笔商品满 ¥266 一张随机卡",
            "per_order_limit": 1, "stackable": False,
        },
        "products": [
            {"product_key": "m.smtownandstore.com|29726", "platform_name": "PHOTO SET", "group_price": 57, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "m.smtownandstore.com|29729", "platform_name": "INVITATION KIT", "group_price": 95, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "m.smtownandstore.com|29727", "platform_name": "随机卡 A", "group_price": 22, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "m.smtownandstore.com|29728", "platform_name": "随机卡 B", "group_price": 22, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "m.smtownandstore.com|29737", "platform_name": "BAG", "group_price": 139, "currency": "CNY", "per_order_limit": 3, "limit_scope": "per_order"},
        ],
        "evidence_url": "https://weibo.com/7361093297/RrEjECgjl",
        "placeholder_url": "https://x.com/yeti_post_sample",
    }


def _aiken_sample() -> dict:
    return {
        "platform_code": "AIKEN",
        "platform_name": "艾肯音乐",
        "shipping": {"base_amount": 26, "per_unit": 6, "unit": "per_order"},
        "gift_rule": {
            "threshold_amount": 360, "threshold_currency": "CNY",
            "basis": "order_rmb_price", "item_description": "单笔商品金额满 ¥360 给一张随机卡",
            "per_order_limit": 1, "stackable": False,
        },
        "products": [
            {"product_key": "m.smtownandstore.com|29726", "platform_name": "PHOTO SET", "group_price": 56, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "m.smtownandstore.com|29729", "platform_name": "INVITATION KIT", "group_price": 95, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "m.smtownandstore.com|29727", "platform_name": "随机卡 A", "group_price": 21, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "m.smtownandstore.com|29728", "platform_name": "随机卡 B", "group_price": 21, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
        ],
        "evidence_url": "https://weibo.com/7361093297/RrELNwg11",
        "placeholder_url": "https://x.com/aiken_post_sample",
    }


def _pinkypop_sample() -> dict:
    return {
        "platform_code": "PINKYPOP",
        "platform_name": "PINKYPOP",
        "shipping": {"base_amount": 26, "per_unit": 3, "unit": "per_parcel"},
        "gift_rule": {
            "threshold_amount": 70000, "threshold_currency": "KRW",
            "basis": "pending_review", "item_description": "满 ₩70,000 送一张随机卡",
            "per_order_limit": None, "stackable": None,
        },
        "products": [
            {"product_key": "m.smtownandstore.com|29726", "platform_name": "PHOTO SET", "group_price": 59, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "m.smtownandstore.com|29729", "platform_name": "INVITATION KIT", "group_price": 99, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "m.smtownandstore.com|29727", "platform_name": "随机卡 A", "group_price": 24, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "m.smtownandstore.com|29728", "platform_name": "随机卡 B", "group_price": 24, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "m.smtownandstore.com|29737", "platform_name": "BAG", "group_price": 140, "currency": "CNY", "per_parcel_limit": 1, "limit_scope": "per_parcel"},
        ],
        "evidence_url": "https://weibo.com/7361093297/RrEzb7Zc5",
        "placeholder_url": "https://x.com/pinkypop_post_sample",
    }


def _k4_sample() -> dict:
    return {
        "platform_code": "K4",
        "platform_name": "K4TOWN",
        "shipping": {"base_amount": None, "per_unit": None, "unit": "pending_review"},  # 邮费以购物车为准=未知
        "gift_rule": {
            "threshold_amount": 70000, "threshold_currency": "KRW",
            "basis": "product_krw_list", "item_description": "同单商品韩币销售原价每满 ₩70,000 送一张随机卡，可累计",
            "per_order_limit": None, "stackable": True,
        },
        "products": [
            {"product_key": "m.smtownandstore.com|29726", "platform_name": "PHOTO SET", "group_price": 60, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "m.smtownandstore.com|29729", "platform_name": "INVITATION KIT", "group_price": 100, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "m.smtownandstore.com|29727", "platform_name": "随机卡 A", "group_price": 24, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "m.smtownandstore.com|29728", "platform_name": "随机卡 B", "group_price": 24, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
        ],
        "evidence_url": "https://weibo.com/7361093297/RrEkkzS3j",
        "placeholder_url": "https://x.com/k4_post_sample",
    }


SAMPLES = [_yeti_sample(), _aiken_sample(), _pinkypop_sample(), _k4_sample()]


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
            for p in sample["products"]:
                existing = s.scalar(
                    select(PlatformProduct).where(
                        PlatformProduct.platform_event_id == pe.id,
                        PlatformProduct.product_key == p["product_key"],
                    )
                )
                if existing is not None:
                    continue  # 幂等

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


if __name__ == "__main__":
    main()
