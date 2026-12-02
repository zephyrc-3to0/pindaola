"""Cafe24 通用适配器：覆盖 YG/JYP/STARSHIP/CUBE/FNC/RBW(BIZENT)/KQ/VLAST 等 Cafe24 建站商店。

背景（2026-12-02 YG 泛化测试）：这些站点商品链接同为
/product/<slug>/<id>/category/<n>/display/<n>/ 形态，商品详情图区与详情长图结构
通用（#prdDetail / #contents），适合一个通用适配器。

注意：白名单只解决「能投稿」，各站页面结构差异（多语种重复块等）在 product_info
提取器侧处理，采集侧宁多勿少，解析侧有证据门禁兜底。
"""
from __future__ import annotations

import re
from typing import TYPE_CHECKING

from ..security import extract_product_id, host_of
from .base import BaseAdapter, DiscoveryItem, DiscoverContext, scroll_lazy_load

if TYPE_CHECKING:
    from playwright.sync_api import Page

# Cafe24 建站的 K-pop 官方商店主域（含子域由 can_handle 匹配）
CAFE24_DOMAINS = frozenset({
    "ygselect.com",        # YG SELECT
    "thejypshop.com",      # JYP SHOP
    "starship-square.com", # STARSHIP SQUARE
    "cubee.co.kr",         # CUBEE (CUBE)
    "fncstore.com",        # FNC STORE
    "bizent.co.kr",       # BIZENT (RBW)
    "kqshop.kr",           # KQ SHOP
    "vlast.com",           # VLAST (PLAVE)
})

# 详情图区通用选择器（Cafe24 模板常见）
_PRD_DETAIL_JS = r"""() => {
  const roots = [
    document.querySelector('#prdDetail'),
    document.querySelector('#contents'),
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
        // 过滤站点 logo/图标类小图（按 URL 关键词粗筛，宁多勿少）
        if (/logo|icon|banner|btn|button|ico|sprite|flag|\.svg(\?|$)/i.test(full)) continue;
        if (!seen.has(full)) { seen.add(full); results.push(full); }
      }
    }
  }
  return results;
}"""

# 分类页「더보기 / 더보기+」按钮（Cafe24 通用）
_MORE_BTN = 'a:has-text("더보기"),button:has-text("더보기"),[class*="more"]:has-text("더보기")'

# 列表锚点富文本提取（与 SMTOWN 同构：名称可能在 img alt 或子元素）
_LIST_ANCHOR_JS = r"""els=>els.map(e=>{
  const imgs=[...e.querySelectorAll('img')];
  let childName='';
  for(const s of '.name,.prdName,.product-name,.goods-name,[class*=Name],[class*=name]'.split(',')){
    const n=e.querySelector(s.trim()); if(n && (n.innerText||'').trim()){childName=n.innerText.trim();break;}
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


class Cafe24Adapter(BaseAdapter):
    """Cafe24 通用适配器（多域名）。"""

    domain = ""  # 多域名，用 can_handle 覆盖

    def can_handle(self, url: str) -> bool:
        host = host_of(url)
        if not host:
            return False
        return any(host == d or host.endswith("." + d) for d in CAFE24_DOMAINS)

    # ------------------------------------------------------------------
    def normalize_product_url(self, url: str) -> str:
        """统一到可访问的详情页 URL：保留 product id，去掉 category/display 后缀差异。"""
        from urllib.parse import urlparse
        p = urlparse(url)
        m = re.search(r"/product/(.*?)/(\d+)(?:/|$)", p.path)
        if not m:
            return url
        # 统一为 https://<原host>/product/<slug>/<id>/ （去掉 category/display 后缀）
        return f"{p.scheme}://{p.netloc}/product/{m.group(1)}/{m.group(2)}/"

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
                ctx.note(f"Cafe24 category '더보기' click failed: {str(e)[:100]}")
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

        # 关键词过滤：仅当列表项确实带文本时才过滤；若全部无文本，则分类 URL 本身即作用域
        kw = (ctx.event_keyword or "").strip().casefold()
        if kw:
            named = [c for c in candidates if c[1]]
            if named:
                filtered = [c for c in named if kw in c[1].casefold()]
                if filtered:
                    candidates = filtered
                else:
                    ctx.note(f"Cafe24 keyword '{kw}' matched no named list items; keeping full category scope")
            else:
                ctx.note("Cafe24 category list items expose no text; skipping keyword filter (category URL is the scope)")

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
        scroll_lazy_load(page)
        try:
            return page.evaluate(_PRD_DETAIL_JS) or []
        except Exception:
            return []
