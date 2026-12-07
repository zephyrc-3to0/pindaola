"""M1.2 WELCOME 平台报价样本导入（人工核对起点，可重复执行）。

数据来自简报提供的原始证据（YETI/艾肯/PINKYPOP/K4 四平台）。
导入为 pending_review 状态，需管理员审核后才发布。

幂等：重复执行不产生重复记录（按 platform_code + product_key upsert）。
"""
from __future__ import annotations

import sys
import uuid
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from .db import session_scope
from .platform_models import PlatformEvent, PlatformEvidence, PlatformOfferVersion, PlatformProduct
from . import review_models  # noqa: F401  (register review_tasks in metadata so platform_events FK resolves)
from .config import get_settings
from .db import make_engine


def _uid(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


# ---------------------------------------------------------------------------
# WELCOME 样本数据（按简报原始证据逐条）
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
            {"product_key": "PHOTO_SET", "platform_name": "PHOTO SET", "group_price": 57, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "INVITATION_KIT", "platform_name": "INVITATION KIT", "group_price": 95, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "RANDOM_CARD_A", "platform_name": "随机卡 A", "group_price": 22, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "RANDOM_CARD_B", "platform_name": "随机卡 B", "group_price": 22, "currency": "CNY", "per_order_limit": 30, "limit_scope": "per_order"},
            {"product_key": "BAG", "platform_name": "BAG", "group_price": 139, "currency": "CNY", "per_order_limit": 3, "limit_scope": "per_order"},
        ],
        "evidence_url": "https://x.com/yeti_post_sample",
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
            {"product_key": "PHOTO_SET", "platform_name": "PHOTO SET", "group_price": 56, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "INVITATION_KIT", "platform_name": "INVITATION KIT", "group_price": 95, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "RANDOM_CARD_A", "platform_name": "随机卡 A", "group_price": 21, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "RANDOM_CARD_B", "platform_name": "随机卡 B", "group_price": 21, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
        ],
        "evidence_url": "https://x.com/aiken_post_sample",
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
            {"product_key": "PHOTO_SET", "platform_name": "PHOTO SET", "group_price": 59, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "INVITATION_KIT", "platform_name": "INVITATION KIT", "group_price": 99, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "RANDOM_CARD_A", "platform_name": "随机卡 A", "group_price": 24, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "RANDOM_CARD_B", "platform_name": "随机卡 B", "group_price": 24, "currency": "CNY", "per_parcel_limit": 15, "limit_scope": "per_parcel"},
            {"product_key": "BAG", "platform_name": "BAG", "group_price": 140, "currency": "CNY", "per_parcel_limit": 1, "limit_scope": "per_parcel"},
        ],
        "evidence_url": "https://x.com/pinkypop_post_sample",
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
            {"product_key": "PHOTO_SET", "platform_name": "PHOTO SET", "group_price": 60, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "INVITATION_KIT", "platform_name": "INVITATION KIT", "group_price": 100, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "RANDOM_CARD_A", "platform_name": "随机卡 A", "group_price": 24, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
            {"product_key": "RANDOM_CARD_B", "platform_name": "随机卡 B", "group_price": 24, "currency": "CNY", "per_order_limit": None, "limit_scope": None},
        ],
        "evidence_url": "https://x.com/k4_post_sample",
    }


SAMPLES = [_yeti_sample(), _aiken_sample(), _pinkypop_sample(), _k4_sample()]


def import_welcome_samples(engine, review_task_id: str) -> dict[str, Any]:
    """导入 WELCOME 四平台样本到指定活动。返回导入结果摘要。"""
    results: dict[str, Any] = {"imported": [], "skipped": []}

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

                # 证据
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

            # upsert PlatformProducts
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
                    link_status="unlinked",  # 待关联到已发布官方商品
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


if __name__ == "__main__":
    main()
