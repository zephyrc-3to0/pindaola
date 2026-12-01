"""V2: collect product-specific full-page detail images, exclude shared boilerplate.
同时提取 JSON-LD 结构化证据（Product/ProductGroup/offers/hasVariant）。
Install: python -m pip install playwright pillow
         python -m playwright install chromium
Run: python collect.py
"""
import csv, hashlib, json, pathlib, re
from collections import Counter
from datetime import datetime, timezone
from io import BytesIO
from urllib.parse import urljoin, urlparse
from PIL import Image
from playwright.sync_api import sync_playwright

BASE=pathlib.Path(__file__).resolve().parent
CFG=json.loads((BASE/'catalog.json').read_text(encoding='utf-8'))
OUT=BASE/'downloaded_images_v2'; OUT.mkdir(exist_ok=True)
RAW=BASE/'_candidates_v2'; RAW.mkdir(exist_ok=True)
EVIDENCE=BASE/'jsonld_evidence_v2'; EVIDENCE.mkdir(exist_ok=True)

def safe(s):
    return re.sub(r'[^\w\-. ]+', '_', s).strip().replace(' ', '_')[:90].rstrip('.')

def product_name(text):
    for name in sorted(CFG['expected_products'],key=len,reverse=True):
        if name.casefold() in re.sub(r'\s+',' ',text).casefold():return name
    return None

def store_url(url):
    p=urlparse(url)
    return p.scheme=='https' and (p.hostname in ('m.smtownandstore.com','en.smtownandstore.com','smtownandstore.com'))

def mobile_link(url):
    # Reuse the product ID, not fuzzy product name. Preserve original URL as a fallback.
    p=urlparse(url); m=re.search(r'/product/(.*?)/(\d+)(?:/|$)',p.path)
    if not m:return url
    return f'https://m.smtownandstore.com/product/{m.group(1)}/{m.group(2)}/category/3150/display/1/'

def image_sources(page):
    return page.evaluate(r"""() => {
      const roots = [document.querySelector('#prdDetail'), document.querySelector('.prdDetail'),document.querySelector('[id*=prdDetail]')].filter(Boolean);
      const seen=new Set(),results=[];
      for (const root of roots) for(const im of root.querySelectorAll('img')){
        for(const src of [im.getAttribute('data-original'),im.getAttribute('data-src'),im.getAttribute('data-lazy'),im.currentSrc,im.getAttribute('src')]) {
          if(!src || src.startsWith('data:'))continue;
          const full=new URL(src,document.baseURI).href;
          if(!seen.has(full)){seen.add(full);results.push(full)}
        }
      }
      return results;
    }""")

def collect_one(page,name,url):
    results=[];errors=[]; structured=None
    for target in dict.fromkeys([mobile_link(url),url]):
      if not store_url(target):continue
      try:
        page.goto(target,wait_until='domcontentloaded',timeout=45000)
        page.wait_for_timeout(1000)
        # Trigger lazy loading of all long images.
        height=page.evaluate('document.body.scrollHeight')
        for y in range(0,min(int(height),40000),900):
            page.evaluate('(y)=>window.scrollTo(0,y)',y)
            page.wait_for_timeout(80)
        page.wait_for_timeout(600)
        # --- 新增：JSON-LD 结构化提取 ---
        try:
          html = page.content()
          structured = extract_jsonld_evidence(html, target, name)
          if structured:
            structured['hash'] = hashlib.sha256(json.dumps(structured, sort_keys=True, default=str).encode()).hexdigest()[:12]
            structured['collected_at'] = datetime.now(timezone.utc).isoformat()
        except Exception as e:
          errors.append('jsonld: '+str(e)[:100])
        # --- 原有图片采集 ---
        sources=image_sources(page)
        for src in sources:
          if not store_url(target):continue
          try:
            resp=page.request.get(urljoin(target,src),timeout=25000,headers={'Referer':target})
            if not resp.ok or 'image/' not in resp.headers.get('content-type',''):continue
            data=resp.body()
            if len(data)<30000:continue
            im=Image.open(BytesIO(data));width,height=im.size
            if width<500 or height<900 or height/width<1.25:continue
            digest=hashlib.sha256(data).hexdigest()
            ext='.png' if im.format=='PNG' else '.webp' if im.format=='WEBP' else '.jpg'
            results.append({'hash':digest,'data':data,'ext':ext,'width':width,'height':height,'source':src,'page':target})
          except Exception as e:errors.append('image: '+str(e)[:100])
        if results:break
      except Exception as e:errors.append('page: '+str(e)[:160])
    unique={x['hash']:x for x in results}
    return list(unique.values()), structured, errors


def extract_jsonld_evidence(html: str, url: str, product_name: str) -> dict | None:
    """从 HTML 提取 JSON-LD 结构化证据。

    只提取经过验证的确定性字段：
    - price_krw:         Product.offers[].price / ProductGroup.hasVariant[].offers[].price
    - has_variants:      ProductGroup.hasVariant[]（成员款式枚举）
    - product_group:     是否 ProductGroup（多成员版本）
    - type:              "Product" / "ProductGroup"

    不提取：selection_rule / random_attribute / 详细描述（这些需要文本理解）。
    """
    blocks = re.findall(
        r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>',
        html, re.IGNORECASE)
    if not blocks:
        return None

    def _strip_tags(s):
        if not s: return ""
        s = re.sub(r'<[^>]+>', ' ', s)
        s = s.replace('\u200b', '')
        return re.sub(r'\s+', ' ', s).strip()

    def _price_from_offers(offers) -> int | None:
        if isinstance(offers, dict): offers = [offers]
        if not isinstance(offers, list): return None
        prices = []
        for o in offers:
            if isinstance(o, dict):
                p = o.get('price')
                if p is not None:
                    try: prices.append(int(float(str(p).replace(',', ''))))
                    except ValueError: pass
        if not prices: return None
        # 所有 offers 价格一致 → 直接返回；不一致 → 返回第一个但标记
        if len(set(prices)) == 1:
            return prices[0]
        return prices[0]  # 记录第一个，variant_prices 会保留完整列表

    result = {
        'source': url,
        'product_name': product_name,
        'type': None,           # "Product" / "ProductGroup"
        'name_raw': None,
        'name_clean': None,
        'price_krw': None,
        'variants_count': 0,
        'member_names': [],
        'member_names_short': [],
        'variant_prices': [],
        'price_consistent': True,
        'offers_prices': [],
    }

    for block in blocks:
        try:
            j = json.loads(block)
        except Exception:
            continue
        if not isinstance(j, dict):
            continue

        t = j.get('@type', '')

        if t == 'ProductGroup':
            result['type'] = 'ProductGroup'
            raw_name = j.get('name')
            result['name_raw'] = raw_name
            result['name_clean'] = _strip_tags(raw_name) if raw_name else None
            variants = j.get('hasVariant', []) or []
            result['variants_count'] = len(variants)
            member_names = []
            member_short = []
            variant_prices = []
            all_prices = []
            for v in variants:
                if not isinstance(v, dict): continue
                vname = _strip_tags(v.get('name', ''))
                if vname:
                    member_names.append(vname)
                    # 提取短名（SM Town 规范："... PHOTO SET RENJUN"）
                    short = vname.split()[-1]
                    if short.isupper() and len(short) <= 12:
                        member_short.append(short)
                offers = v.get('offers') or []
                if isinstance(offers, dict): offers = [offers]
                for o in offers:
                    if isinstance(o, dict):
                        p = o.get('price')
                        if p is not None:
                            try:
                                price_int = int(float(str(p).replace(',', '')))
                                variant_prices.append({'variant': member_short[-1] if member_short else member_names[-1], 'price': price_int})
                                all_prices.append(price_int)
                            except ValueError: pass
            result['member_names'] = member_names
            result['member_names_short'] = member_short
            result['variant_prices'] = variant_prices
            result['offers_prices'] = all_prices
            result['price_krw'] = all_prices[0] if all_prices else None
            result['price_consistent'] = len(set(all_prices)) <= 1 if all_prices else True

        elif t == 'Product':
            if result['type'] is not None: continue  # 已被 ProductGroup 覆盖
            result['type'] = 'Product'
            raw_name = j.get('name')
            result['name_raw'] = raw_name
            result['name_clean'] = _strip_tags(raw_name) if raw_name else None
            offers = j.get('offers') or []
            if isinstance(offers, dict): offers = [offers]
            all_prices = []
            for o in offers:
                if isinstance(o, dict):
                    p = o.get('price')
                    if p is not None:
                        try: all_prices.append(int(float(str(p).replace(',', ''))))
                        except ValueError: pass
            result['offers_prices'] = all_prices
            result['price_krw'] = all_prices[0] if all_prices else None
            result['price_consistent'] = True  # 单一 Product 没多价问题

    if result['type'] is None:
        return None  # 没提取到有效 Product / ProductGroup
    return result

urls=dict(CFG['verified_detail_pages'])
records=[];all_images={};all_structured={}
with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True)
    page=browser.new_page(viewport={'width':1280,'height':900})
    try:
      page.goto(CFG['category_url'],wait_until='domcontentloaded',timeout=45000)
      for _ in range(10):
        found=page.locator('a[href*="/product/"]').evaluate_all("els=>els.map(e=>({text:e.innerText||e.title||'',url:e.href}))")
        for a in found:
          if 'WELCOME' not in a['text'].upper() or not store_url(a['url']):continue
          n=product_name(a['text'])
          if n and n not in urls:urls[n]=a['url']
        before=len(found)
        btn=page.locator('a:has-text("더보기"),button:has-text("더보기"),[class*="more"]:has-text("더보기")').first
        if btn.count()==0 or not btn.is_visible():break
        try:
          btn.scroll_into_view_if_needed();btn.click(timeout=6000);page.wait_for_timeout(1800)
        except Exception as e: print('Load more:',str(e)[:120]);break
        if page.locator('a[href*="/product/"]').count()<=before:break
    except Exception as e:print('Category scan:',str(e)[:200])
    for name in CFG['expected_products']:
      url=urls.get(name)
      if not url:
        records.append({'product':name,'status':'missing_product_link','images':0,'source_url':'','jsonld_path':'','details':'No product link'});continue
      imgs, structured, errors = collect_one(page,name,url)
      all_images[name]=imgs
      all_structured[name]=structured
      # 保存 JSON-LD 证据（如果有）
      jsonld_path = ''
      if structured:
        jpath = EVIDENCE / f"{safe(name)}.json"
        jpath.write_text(json.dumps(structured, ensure_ascii=False, indent=2), encoding='utf-8')
        jsonld_path = str(jpath.relative_to(BASE))
      records.append({'product':name,'status':'pending_review','images':0,'source_url':mobile_link(url),'jsonld_path':jsonld_path,'details':'; '.join(errors[:2])})
      print('Candidate',name,len(imgs),'structured' if structured else 'no structured')
    browser.close()

# 历史数据恢复：如果之前已经采集了图片但没 JSON-LD（旧版运行留下的），
# 且没有现成 JSON-LD 文件 → 记录提示手动补采
existing_jsonld = set(p.stem for p in EVIDENCE.glob('*.json'))
for r in records:
    if r['status'] != 'missing_product_link':
        # 检查是否有历史遗留的图片文件夹但无 JSON-LD
        folder = OUT / safe(r['product'])
        if folder.exists() and r['jsonld_path'] == '' and safe(r['product']) not in existing_jsonld:
            r['details'] = (r.get('details', '') + '; HISTORY: has images but no JSON-LD evidence').strip('; ')
            r['status'] = 'needs_jsonld_backfill'

# Identical photos found in unrelated product detail pages are store banners/boilerplate.
hash_owners={}
for name,imgs in all_images.items():
    for img in imgs:hash_owners.setdefault(img['hash'],set()).add(name)
shared={h for h,owners in hash_owners.items() if len(owners)>=2}
print('Shared images filtered:',len(shared))
for r in records:
    name=r['product'];imgs=[i for i in all_images.get(name,[]) if i['hash'] not in shared]
    folder=OUT/safe(name);folder.mkdir(exist_ok=True)
    # On re-run, remove stale files for this product only.
    for old in folder.glob('*'):old.unlink()
    for n,img in enumerate(imgs,1):
        (folder/(f'{n:02d}'+img['ext'])).write_bytes(img['data'])
    if r['status'] not in ('missing_product_link', 'needs_jsonld_backfill'):
        r['images']=len(imgs)
        r['status']='downloaded_unverified' if imgs else 'missing_detail_images'
    print('Final',name,r['status'],r['images'])

# CSV 写出（含 jsonld_path 新列）
fieldnames = ['product','status','images','source_url','jsonld_path','details']
with (BASE/'collection_result_v2.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.DictWriter(f,fieldnames=fieldnames)
    w.writeheader();w.writerows(records)
print('Saved:',OUT)
print('JSON-LD evidence:',EVIDENCE)
print('Audit:',BASE/'collection_result_v2.csv')
