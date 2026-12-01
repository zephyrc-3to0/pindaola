"""从官方商品页 HTML 提取 JSON-LD 结构化证据（阶段 2.5 新增）。

只提取确定性字段：Product / ProductGroup 类型、hasVariant 成员枚举、offers 价格、
多价一致性、description。不推断 selection_rule / random_attribute。

无 JSON-LD 时返回 None，**不影响**原有图片采集流程的任何环节。
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from typing import Optional


def _strip_tags(s: Optional[str]) -> str:
    if not s:
        return ""
    s = re.sub(r"<[^>]+>", " ", s)
    s = s.replace("\u200b", "")
    return re.sub(r"\s+", " ", s).strip()


def _price_from_offers(offers) -> Optional[int]:
    if isinstance(offers, dict):
        offers = [offers]
    if not isinstance(offers, list):
        return None
    prices: list[int] = []
    for o in offers:
        if isinstance(o, dict):
            p = o.get("price")
            if p is not None:
                try:
                    prices.append(int(float(str(p).replace(",", "").replace("원", "").replace("KRW", ""))))
                except ValueError:
                    pass
    if not prices:
        return None
    return prices[0]  # 多价时记第一个，variant_prices 保留完整


def extract_jsonld_evidence(html: str, url: str, product_name: str = "") -> Optional[dict]:
    """返回结构化证据 dict；无 JSON-LD 或无有效 Product/ProductGroup 时返回 None。"""
    blocks = re.findall(
        r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',
        html, re.IGNORECASE,
    )
    if not blocks:
        return None

    raw_digest = hashlib.sha256(html.encode("utf-8")).hexdigest()
    collected_at = datetime.now(timezone.utc).isoformat()

    result: dict = {
        "source": url,
        "source_hash": raw_digest,
        "collected_at": collected_at,
        "product_name_hint": product_name,
        "type": None,             # "Product" / "ProductGroup"
        "name_raw": None,
        "name_clean": None,
        "price_krw": None,
        "variants_count": 0,
        "member_names": [],
        "member_names_short": [],
        "variant_prices": [],
        "price_consistent": None,  # None = unknown, True/False = known
        "offers_prices": [],
        "description": None,
    }

    found_any = False
    for block in blocks:
        try:
            j = json.loads(block)
        except Exception:
            continue
        if not isinstance(j, dict):
            continue

        t = j.get("@type", "")
        if isinstance(t, list):
            t = t[0] if t else ""

        if t == "ProductGroup":
            found_any = True
            result["type"] = "ProductGroup"
            raw_name = j.get("name")
            result["name_raw"] = raw_name
            result["name_clean"] = _strip_tags(raw_name) if raw_name else None
            desc = j.get("description")
            if desc:
                result["description"] = _strip_tags(desc)[:500]

            variants = j.get("hasVariant", []) or []
            result["variants_count"] = len(variants)
            member_names: list[str] = []
            member_short: list[str] = []
            variant_prices: list[dict] = []
            all_prices: list[int] = []
            for v in variants:
                if not isinstance(v, dict):
                    continue
                vname = _strip_tags(v.get("name", ""))
                if vname:
                    member_names.append(vname)
                    # SM Town 规范："... PHOTO SET RENJUN" → 取最后一个词（大写 ≤12 字母）
                    last_word = vname.split()[-1] if vname.split() else ""
                    if last_word and last_word.isupper() and len(last_word) <= 12:
                        member_short.append(last_word)
                offers = v.get("offers") or []
                if isinstance(offers, dict):
                    offers = [offers]
                for o in offers:
                    if isinstance(o, dict):
                        p = o.get("price")
                        if p is not None:
                            try:
                                price_int = int(float(str(p).replace(",", "").replace("원", "").replace("KRW", "")))
                                variant_prices.append({
                                    "variant": member_short[-1] if member_short else member_names[-1] if member_names else "?",
                                    "price": price_int,
                                })
                                all_prices.append(price_int)
                            except ValueError:
                                pass
            result["member_names"] = member_names
            result["member_names_short"] = member_short
            result["variant_prices"] = variant_prices
            result["offers_prices"] = all_prices
            result["price_krw"] = all_prices[0] if all_prices else None
            if all_prices:
                result["price_consistent"] = len(set(all_prices)) <= 1

        elif t == "Product":
            # 仅当没被 ProductGroup 覆盖时才采纳
            if result["type"] is not None:
                continue
            found_any = True
            result["type"] = "Product"
            raw_name = j.get("name")
            result["name_raw"] = raw_name
            result["name_clean"] = _strip_tags(raw_name) if raw_name else None
            desc = j.get("description")
            if desc:
                result["description"] = _strip_tags(desc)[:500]
            offers = j.get("offers") or []
            if isinstance(offers, dict):
                offers = [offers]
            all_prices: list[int] = []
            for o in offers:
                if isinstance(o, dict):
                    p = o.get("price")
                    if p is not None:
                        try:
                            all_prices.append(int(float(str(p).replace(",", "").replace("원", "").replace("KRW", ""))))
                        except ValueError:
                            pass
            result["offers_prices"] = all_prices
            result["price_krw"] = all_prices[0] if all_prices else None
            if all_prices:
                result["price_consistent"] = len(set(all_prices)) <= 1

    if not found_any:
        return None
    return result
