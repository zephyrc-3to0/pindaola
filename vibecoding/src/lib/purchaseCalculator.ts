/**
 * 购买推荐计算器（D25）。
 *
 * 确定性计算，无 AI 策略生成、无 RAG。
 * 输入：商品清单（productId + quantity）+ 指定成员要求。
 * 逐平台输出：能否买齐、商品款合计、预计邮费/包裹、满赠状态与差额、结论解释。
 * 口径：
 * - 读官方目录 + 平台发布快照（公开接口 platform-offers）；逐平台固定 offer_version 并标注。
 * - 不读车次 riderPrice，商品款用 group_price。
 * - 费用未知平台（base_amount=null）不进「预计更低」结论。
 * - 无「最优/保证」表述。
 * - WELCOME 为历史活动回测，界面标注「历史活动回测，报价为发布时快照」。
 */
import type { PlatformOffer, PlatformOfferProduct } from './platformOffersApi'

/** 用户输入的一行购买清单 */
export interface CalculatorLine {
  /** 行唯一 id（补项十：双行独立键，同商品可加第二行） */
  rowId: string
  productId: string
  quantity: number
  member?: string
  /** 歧义候选（模型/规则解析命中帽子/玩偶/娃娃时附加，供用户点选） */
  ambiguousCandidates?: Array<{ productId: string; name: string }>
}

/** 单个平台的计算结果 */
export interface PlatformCalculation {
  platformCode: string
  platformName: string
  offerVersion: number
  /** 能否买齐：所有商品在该平台报价快照里有报价，且未超 per_order_limit */
  purchasable: boolean
  /** 不能买齐时缺哪些商品 */
  missingProducts: string[]
  /** 超限商品（per_order_limit 拦截） */
  overLimitProducts: Array<{ name: string; quantity: number; limit: number }>
  /** 商品款合计（group_price × 件数） */
  goodsTotal: number | null
  /** 商品款明细 */
  goodsLines: Array<{ productId: string; name: string; quantity: number; unitPrice: number | null; lineTotal: number | null }>
  /** 预计邮费（per_parcel 平台为 null，不进比较） */
  shippingEstimate: number | null
  /** 邮费/包裹口径说明 */
  shippingBasis: string
  /** 预计合计（商品款 + 邮费；per_parcel 或邮费未知时为 null） */
  grandTotal: number | null
  /** 满赠状态 */
  gift: {
    /** 满赠口径（basis） */
    basis: string | null
    /** 满赠门槛（人民币或韩币，按 basis） */
    threshold: number | null
    reached: boolean | null
    /** 距满赠差额（正数=还差，负数=已超；韩币口径以 ₩ 显示） */
    gap: number | null
    /** 满赠份数（韩币 stackable 口径） */
    copies: number | null
    itemDescription: string | null
  }
  /** 指定成员支持情况 */
  memberStatus: string
  /** 结论解释 */
  conclusion: string
}

/** 商品 key 归一化：取 `|` 后段（尾号）。全键 `m.smtownandstore.com|29741` 与裸键 `29741` 归一化后一致。 */
export function productKeyTail(key: string): string {
  const idx = key.lastIndexOf('|')
  return idx >= 0 ? key.slice(idx + 1) : key
}

/** 两个商品 key 是否指同一商品（归一化尾号比较）。 */
export function sameProductKey(a: string, b: string): boolean {
  return productKeyTail(a) === productKeyTail(b)
}

/** 找某平台某商品的快照行（key 归一化匹配：报价全键 vs NL 裸键） */
function findProduct(offer: PlatformOffer, productId: string): PlatformOfferProduct | null {
  return offer.products.find((p) => sameProductKey(p.product_key, productId)) ?? null
}

/** per_parcel 包裹估算（与 CreatePage 同口径：单 SKU / 混买） */
function estimateParcels(lines: CalculatorLine[], offer: PlatformOffer): number | null {
  if (lines.length === 0) return null
  const perProduct = lines
    .map((line) => {
      const p = findProduct(offer, line.productId)
      return { qty: line.quantity, limit: p?.per_parcel_limit ?? null }
    })
    .filter((item) => item.qty > 0)
  if (perProduct.length === 0) return null

  // 单 SKU
  if (perProduct.length === 1) {
    const only = perProduct[0]
    const limit = only.limit ?? 15
    return Math.max(1, Math.ceil(only.qty / limit))
  }
  // 混买四项最大值
  const total = perProduct.reduce((sum, item) => sum + item.qty, 0)
  let big = 0
  let random = 0
  let rest = 0
  perProduct.forEach((item) => {
    if (item.limit === 1) big += item.qty
    else if (item.limit === 30) random += item.qty
    else rest += item.qty
  })
  return Math.max(Math.ceil(total / 15), Math.ceil(big / 1), Math.ceil(random / 30), Math.ceil(rest / 5))
}

/**
 * 逐平台计算。
 * @param lines 用户输入的商品清单
 * @param offers 各平台已发布快照
 * @param productNameOf productId → 商品名（用于展示与缺失提示）
 * @param krwOf productId → 官方目录韩币原价（K4 满赠用；null=缺失）
 * @param isRandomProduct productId → 是否随机商品（官方目录 randomAttribute）
 */
export function calculateRecommendations(
  lines: CalculatorLine[],
  offers: PlatformOffer[],
  productNameOf: (productId: string) => string,
  krwOf: (productId: string) => number | null = () => null,
  isRandomProduct: (productId: string) => boolean = () => false,
): PlatformCalculation[] {
  return offers.map((offer) => {
    const shipping = offer.shipping
    const giftRule = offer.gift_rule

    // 能否买齐 + 商品款 + 按单限购
    const goodsLines: PlatformCalculation['goodsLines'] = []
    const missingProducts: string[] = []
    const overLimitProducts: PlatformCalculation['overLimitProducts'] = []
    let goodsTotal = 0
    let allPriced = true
    let allWithinLimit = true

    lines.forEach((line) => {
      const p = findProduct(offer, line.productId)
      const name = productNameOf(line.productId)
      if (!p || p.group_price?.amount === null || p.group_price?.amount === undefined) {
        missingProducts.push(name)
        allPriced = false
        goodsLines.push({ productId: line.productId, name, quantity: line.quantity, unitPrice: null, lineTotal: null })
        return
      }
      const unitPrice = Number(p.group_price.amount)
      const lineTotal = unitPrice * line.quantity
      goodsTotal += lineTotal
      goodsLines.push({ productId: line.productId, name, quantity: line.quantity, unitPrice, lineTotal })

      // 按单限购拦截（limit_scope=per_order 才硬拦截；null 只提示不拦截）
      if (p.limit_scope === 'per_order' && p.per_order_limit !== null && p.per_order_limit !== undefined) {
        if (line.quantity > p.per_order_limit) {
          allWithinLimit = false
          overLimitProducts.push({ name, quantity: line.quantity, limit: p.per_order_limit })
        }
      }
    })

    const purchasable = allPriced && missingProducts.length === 0 && allWithinLimit

    // 预计邮费
    let shippingEstimate: number | null = null
    let shippingBasis = '邮费待确认'
    if (shipping && shipping.base_amount !== null && shipping.base_amount !== undefined) {
      const base = Number(shipping.base_amount)
      const perUnit = typeof shipping.per_unit === 'number' ? shipping.per_unit : 0
      const totalPieces = lines.reduce((sum, line) => sum + line.quantity, 0)
      if (shipping.unit === 'per_parcel') {
        // 问题1：per_parcel 平台不给金额、不进比较，只给包裹数估算
        const parcels = estimateParcels(lines, offer)
        shippingEstimate = null
        shippingBasis = parcels !== null ? `预计 ${parcels} 包，邮费以购物车结算为准` : '邮费以购物车结算为准'
      } else {
        shippingEstimate = base + (perUnit > 0 ? perUnit * Math.max(0, totalPieces - 1) : 0)
        shippingBasis = `基础费 ¥${base}${perUnit > 0 ? ` + ¥${perUnit} × ${Math.max(0, totalPieces - 1)} 件加价` : ''}（共 ${totalPieces} 件）`
      }
    }

    // 预计合计（per_parcel 或邮费未知时为 null，不进比较）
    const grandTotal = purchasable && shippingEstimate !== null ? goodsTotal + shippingEstimate : null

    // 满赠按 basis 分流
    const basis = giftRule?.basis ?? null
    const threshold = giftRule?.threshold_amount ?? null
    let reached: boolean | null = null
    let gap: number | null = null
    let copies: number | null = null
    let giftText = ''

    if (basis === 'order_rmb_price') {
      // YETI/艾肯：人民币商品款 vs threshold
      reached = threshold !== null ? goodsTotal >= threshold : null
      gap = threshold !== null ? threshold - goodsTotal : null
      giftText = reached ? `已达满赠档（满 ¥${threshold}）` : `距满赠档还差 ¥${gap}`
    } else if (basis === 'product_krw_list') {
      // K4：韩币原价求和，每满 ₩70,000 得 1 份（stackable）
      // 问题1：韩币原价改取官方目录 officialPriceKrw（平台快照 list_amount 线上为 null）
      const krwItems = lines.map((line) => ({ qty: line.quantity, krw: krwOf(line.productId) }))
      const missingKrw = krwItems.some((item) => item.krw === null)
      if (missingKrw) {
        giftText = '满赠待确认（官方韩币价缺失）'
      } else {
        const krwTotal = krwItems.reduce((sum, item) => sum + (item.krw! * item.qty), 0)
        if (threshold !== null && threshold > 0) {
          copies = Math.floor(krwTotal / threshold)
          reached = copies >= 1
          gap = copies >= 1 ? 0 : threshold - krwTotal
          giftText = copies >= 1 ? `满赠 ${copies} 份（韩币原价 ₩${krwTotal}，每满 ₩${threshold} 1 份）` : `满赠待达（韩币原价 ₩${krwTotal}，还差 ₩${gap}）`
        }
      }
    } else if (basis === 'pending_review') {
      // PINKYPOP：满赠待确认
      giftText = '满赠待确认（单笔/累计口径未明）'
    }

    // 指定成员支持情况
    const hasMemberReq = lines.some((line) => line.member)
    let memberStatus = ''
    if (hasMemberReq) {
      // 问题2：随机判定改取官方目录 randomAttribute（不再用 shipping_exception 代理）
      const randomProducts = lines.filter((line) => line.member && isRandomProduct(line.productId))
      if (randomProducts.length > 0) {
        memberStatus = '随机发货，指定成员待确认'
      } else {
        memberStatus = '指定款成员已支持'
      }
    }

    // 结论解释
    let conclusion = ''
    if (missingProducts.length > 0) {
      conclusion = `该平台缺报价：${missingProducts.join('、')}`
    } else if (overLimitProducts.length > 0) {
      conclusion = `超限：${overLimitProducts.map((item) => `${item.name} × ${item.quantity}（上限 ${item.limit}）`).join('、')}`
    } else if (grandTotal === null) {
      conclusion = `商品款可算（¥${goodsTotal}），但邮费待确认，不进预计更低比较`
    } else {
      conclusion = `预计合计 ¥${grandTotal}（商品款 ¥${goodsTotal} + 邮费 ¥${shippingEstimate}）`
      if (giftText) conclusion += `，${giftText}`
    }

    // 问题4：YETI 纯名展示
    const displayName = offer.platform_code === 'YETI' ? 'YETI' : offer.platform_name

    return {
      platformCode: offer.platform_code,
      platformName: displayName,
      offerVersion: offer.offer_version,
      purchasable,
      missingProducts,
      overLimitProducts,
      goodsTotal: purchasable ? goodsTotal : null,
      goodsLines,
      shippingEstimate,
      shippingBasis,
      grandTotal,
      gift: {
        basis,
        threshold,
        reached,
        gap,
        copies,
        itemDescription: giftRule?.item_description ?? null,
      },
      memberStatus,
      conclusion,
    }
  })
}

/**
 * 汇总结论：在「商品款可算且邮费可算」的平台中找预计合计最低者。
 * 费用未知平台不进比较。无「最优/保证」表述。
 */
export function summarizeConclusion(calcs: PlatformCalculation[]): string {
  const comparable = calcs.filter((c) => c.purchasable && c.grandTotal !== null)
  if (comparable.length === 0) {
    return '无可计算平台（所有平台均缺报价或邮费待确认）'
  }
  const lowest = comparable.reduce((min, c) => (c.grandTotal! < min.grandTotal! ? c : min))
  const others = comparable.filter((c) => c.platformCode !== lowest.platformCode)
  let text = `可计算方案中，${lowest.platformName} 预计合计更低（¥${lowest.grandTotal}）`
  if (others.length > 0) {
    text += `；其余可计算平台：${others.map((c) => `${c.platformName} ¥${c.grandTotal}`).join('、')}`
  }
  const unknownShipping = calcs.filter((c) => c.purchasable && c.grandTotal === null)
  if (unknownShipping.length > 0) {
    text += `；${unknownShipping.map((c) => `${c.platformName} 邮费待确认`).join('、')}并列展示，不进比较`
  }
  return text
}
