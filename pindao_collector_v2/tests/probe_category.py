"""Quick probe: how many WELCOME/DREAM product links are auto-discoverable on the SMTOWN category page."""
from playwright.sync_api import sync_playwright
from urllib.parse import urlparse
import re

URL = "https://m.smtownandstore.com/product/list_thumb.html?cate_no=3150"

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    pg = b.new_page(viewport={"width": 1280, "height": 900})
    pg.goto(URL, wait_until="domcontentloaded", timeout=45000)
    pg.wait_for_timeout(1500)
    for i in range(15):
        btn = pg.locator('a:has-text("더보기"),button:has-text("더보기"),[class*="more"]:has-text("더보기")').first
        if btn.count() == 0 or not btn.is_visible():
            break
        try:
            btn.scroll_into_view_if_needed()
            btn.click(timeout=6000)
            pg.wait_for_timeout(1500)
        except Exception as e:
            print("more err", str(e)[:80])
            break
    found = pg.locator('a[href*="/product/"]').evaluate_all(
        "els=>els.map(e=>({text:(e.innerText||e.title||''),url:e.href}))"
    )
    ids = {}
    for a in found:
        m = re.search(r"/product/.*?/(\d+)", a["url"])
        if not m:
            continue
        pid = m.group(1)
        txt = re.sub(r"\s+", " ", a["text"]).strip()
        if "WELCOME" in txt.upper():
            ids.setdefault(pid, txt[:80])
    print("total anchors:", len(found))
    print("unique WELCOME product_ids:", len(ids))
    for pid in sorted(ids, key=int):
        print(pid, "|", ids[pid])
    b.close()
