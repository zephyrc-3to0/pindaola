"""SMTOWN &STORE 适配器：分类页发现 + 详情页长图提取。

保留已验证有效的动态加载（더보기 点击）与 #prdDetail 长图提取逻辑；
但不再依赖预设 28 件商品清单，商品名称/数量完全来自真实页面。
"""
from __future__ import annotations

import re
from typing import TYPE_CHECKING

from ..security import extract_product_id, host_of
from .base import BaseAdapter, DiscoveryItem, DiscoverContext, scroll_lazy_load

if TYPE_CHECKING:
    from playwright.sync_api import Page

_PRD_DETAIL_JS = r"""() => {
  const roots = [
    document.querySelector('#prdDetail'),
    document.querySelector('.prdDetail'),
    document.querySelector('[id*=prdDetail]')
  ].filter(Boolean);
  const seen = new Set(), results = [];
  for (const root of roots) {
    for (const im of root.querySelectorAll('img')) {
      for (const src of [im.getAttribute('data-original'), im.getAttribute('data-src'),
                         im.getAttribute('data-lazy'), im.currentSrc, im.getAttribute('src')]) {
        if (!src || src.startsWith('data:')) continue;
        const full = new URL(src, document.baseURI).href;
        if (!seen.has(full)) { seen.add(full); results.push(full); }
      }
    }
  }
  return results;
}"""

# 分类页「更多」按钮（韩文 더보기 = more）
_MORE_BTN = 'a:has-text("더보기"),button:has-text("더보기"),[class*="more"]:has-text("더보기")'

# 列表锚点富文本提取：SMTOWN 商品缩略图的 innerText 常为空，名称可能在 img alt 或子元素
_LIST_ANCHOR_JS = r"""els=>els.map(e=>{
  const imgs=[...e.querySelectorAll('img')];
  let childName='';
  for(const s of ['.name','.prdName','.product-name','.goods-name','[class*="Name"]','[class*="name"]']){
    const n=e.querySelector(s); if(n && (n.innerText||'').trim()){childName=n.innerText.trim();break;}
  }
  const alt=imgs.map(i=>i.getAttribute('alt')||'').find(Boolean)||'';
  return {
    text:(e.innerText||e.title||e.getAttribute('aria-label')||'').trim(),
    imgAlt:alt, childName, url:e.href
  };
})"""


def _best_name(a: dict) -> str:
    for k in ("text", "imgAlt", "childName"):
        v = (a.get(k) or "").strip()
        if v:
            return re.sub(r"\s+", " ", v)
    return ""


class SmtownAdapter(BaseAdapter):
    domain = "smtownandstore.com"

    def can_handle(self, url: str) -> bool:
        host = host_of(url)
        return host.endswith("smtownandstore.com")

    # ------------------------------------------------------------------
    def normalize_product_url(self, url: str) -> str:
        """英文店链接按商品 ID 转到 m 店，保留原 URL 作为回退。"""
        from urllib.parse import urlparse
        p = urlparse(url)
        m = re.search(r"/product/(.*?)/(\d+)(?:/|$)", p.path)
        if not m:
            return url
        return f"https://m.smtownandstore.com/product/{m.group(1)}/{m.group(2)}/category/3150/display/1/"

    # ------------------------------------------------------------------
    def discover(self, page: "Page", url: str, ctx: DiscoverContext) -> list[DiscoveryItem]:
        pid = extract_product_id(url)
        if pid:
            # 已是商品详情页
            return [DiscoveryItem(
                kind="product", url=self.normalize_product_url(url),
                product_id=pid, found_at=url,
            )]

        # 分类/列表页：动态加载后提取全部商品链接
        return self._discover_from_category(page, url, ctx)

    def _discover_from_category(self, page: "Page", url: str, ctx: DiscoverContext) -> list[DiscoveryItem]:
        page.goto(url, wait_until="domcontentloaded", timeout=45000)
        page.wait_for_timeout(2500)
        found = page.locator('a[href*="/product/"]').evaluate_all(_LIST_ANCHOR_JS)
        before = len(found)
        for _ in range(15):
            btn = page.locator(_MORE_BTN).first
            if btn.count() == 0 or not btn.is_visible():
                break
            try:
                btn.scroll_into_view_if_needed()
                btn.click(timeout=6000)
                page.wait_for_timeout(1500)
            except Exception as e:
                ctx.note(f"SMTOWN category '더보기' click failed: {str(e)[:100]}")
                break
            found = page.locator('a[href*="/product/"]').evaluate_all(_LIST_ANCHOR_JS)
            if len(found) <= before:
                break
            before = len(found)

        # 去重（按官方 product_id），保留每个锚点的最佳名称
        candidates: list[tuple[str, str, str]] = []
        seen_ids: set[str] = set()
        for a in found:
            pid = extract_product_id(a["url"])
            if not pid or pid in seen_ids:
                continue
            seen_ids.add(pid)
            candidates.append((pid, _best_name(a), a["url"]))

        # 关键词过滤：仅当列表项确实带文本时才过滤；若全部无文本，则分类 URL 本身即作用域，不过滤
        kw = (ctx.event_keyword or "").strip().casefold()
        if kw:
            named = [c for c in candidates if c[1]]
            if named:
                filtered = [c for c in named if kw in c[1].casefold()]
                if filtered:
                    candidates = filtered
                else:
                    ctx.note(f"SMTOWN keyword '{kw}' matched no named list items; keeping full category scope")
            else:
                ctx.note("SMTOWN category list items expose no text; skipping keyword filter (category URL is the scope)")

        items: list[DiscoveryItem] = []
        for pid, name, a_url in candidates:
            items.append(DiscoveryItem(
                kind="product",
                url=self.normalize_product_url(a_url),
                name=name[:200] or None,
                product_id=pid,
                found_at=url,
            ))
            if len(items) >= ctx.max_products:
                break
        return items

    # ------------------------------------------------------------------
    def extract_image_sources(self, page: "Page") -> list[str]:
        try:
            return page.evaluate(_PRD_DETAIL_JS) or []
        except Exception:
            return []
