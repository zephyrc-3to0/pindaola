"""V2: collect product-specific full-page detail images, exclude shared boilerplate.
Install: python -m pip install playwright pillow
         python -m playwright install chromium
Run: python collect.py
"""
import csv, hashlib, json, pathlib, re
from collections import Counter
from io import BytesIO
from urllib.parse import urljoin, urlparse
from PIL import Image
from playwright.sync_api import sync_playwright

BASE=pathlib.Path(__file__).resolve().parent
CFG=json.loads((BASE/'catalog.json').read_text(encoding='utf-8'))
OUT=BASE/'downloaded_images_v2'; OUT.mkdir(exist_ok=True)
RAW=BASE/'_candidates_v2'; RAW.mkdir(exist_ok=True)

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
    results=[];errors=[]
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
        sources=image_sources(page)
        for src in sources:
          if not store_url(target):continue
          try:
            resp=page.request.get(urljoin(target,src),timeout=25000,headers={'Referer':target})
            if not resp.ok or 'image/' not in resp.headers.get('content-type',''):continue
            data=resp.body()
            if len(data)<30000:continue
            im=Image.open(BytesIO(data));width,height=im.size
            # Exclude headers/icons and most galleries; cross-product dedupe removes shared tall images.
            if width<500 or height<900 or height/width<1.25:continue
            digest=hashlib.sha256(data).hexdigest()
            ext='.png' if im.format=='PNG' else '.webp' if im.format=='WEBP' else '.jpg'
            results.append({'hash':digest,'data':data,'ext':ext,'width':width,'height':height,'source':src,'page':target})
          except Exception as e:errors.append('image: '+str(e)[:100])
        if results:break
      except Exception as e:errors.append('page: '+str(e)[:160])
    unique={x['hash']:x for x in results}
    return list(unique.values()),errors

urls=dict(CFG['verified_detail_pages'])
records=[];all_images={}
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
        records.append({'product':name,'status':'missing_product_link','images':0,'source_url':'','details':'No product link'});continue
      imgs,errors=collect_one(page,name,url)
      all_images[name]=imgs
      records.append({'product':name,'status':'pending_review','images':0,'source_url':mobile_link(url),'details':'; '.join(errors[:2])})
      print('Candidate',name,len(imgs))
    browser.close()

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
    if r['status']!='missing_product_link':
        r['images']=len(imgs)
        r['status']='downloaded_unverified' if imgs else 'missing_detail_images'
    print('Final',name,r['status'],r['images'])
with (BASE/'collection_result_v2.csv').open('w',encoding='utf-8-sig',newline='') as f:
    w=csv.DictWriter(f,fieldnames=list(records[0]));w.writeheader();w.writerows(records)
print('Saved:',OUT)
print('Audit:',BASE/'collection_result_v2.csv')
