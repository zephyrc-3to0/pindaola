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
  productId: string
  quantity: number
  member?: string
}

/** 单个平台的计算结果 */
export interface PlatformCalculation {
  platformCode: string
  platformName: string
  offerVersion: number
  /** 能否买齐：所有商品在该平台报价快照里有报价 */
  purchasable: boolean
  /** 不能买齐时缺哪些商品 */
  missingProducts: string[]
  /** 商品款合计（group_price × 件数） */
  goodsTotal: number | null
  /** 商品款明细 */
  goodsLines: Array<{ productId: string; name: string; quantity: number; unitPrice: number | null; lineTotal: number | null }>
  /** 预计邮费（费用未知时为 null） */
  shippingEstimate: number | null
  /** 邮费/包裹口径说明 */
  shippingBasis: string
  /** 预计合计（商品款 + 邮费；邮费未知时为 null） */
  grandTotal: number | null
  /** 满赠状态 */
  gift: {
    threshold: number | null
    reached: boolean | null
    /** 距满赠差额（正数=还差，负数=已超） */
    gap: number | null
    itemDescription: string | null
  }
  /** 结论解释 */
  conclusion: string
}

/** 找某平台某商品的快照行 */
function findProduct(offer: PlatformOffer, productId: string): PlatformOfferProduct | null {
  return offer.products.find((p) => p.product_key === productId) ?? null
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
 */
export function calculateRecommendations(
  lines: CalculatorLine[],
  offers: PlatformOffer[],
  productNameOf: (productId: string) => string,
): PlatformCalculation[] {
  return offers.map((offer) => {
    const shipping = offer.shipping
    const giftRule = offer.gift_rule

    // 能否买齐 + 商品款
    const goodsLines: PlatformCalculation['goodsLines'] = []
    const missingProducts: string[] = []
    let goodsTotal = 0
    let allPriced = true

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
    })

    const purchasable = allPriced && missingProducts.length === 0

    // 预计邮费
    let shippingEstimate: number | null = null
    let shippingBasis = '邮费待确认'
    if (shipping && shipping.base_amount !== null && shipping.base_amount !== undefined) {
      const base = Number(shipping.base_amount)
      const perUnit = typeof shipping.per_unit === 'number' ? shipping.per_unit : 0
      const totalPieces = lines.reduce((sum, line) => sum + line.quantity, 0)
      if (shipping.unit === 'per_parcel') {
        const parcels = estimateParcels(lines, offer)
        shippingEstimate = base + (perUnit > 0 && parcels ? perUnit * (parcels - 1) : 0)
        shippingBasis = `预计 ${parcels} 包（${offer.platform_name} 按包裹计费，base ¥${base}${perUnit > 0 ? ` + ¥${perUnit}/包加价` : ''}）`
      } else {
        shippingEstimate = base + (perUnit > 0 ? perUnit * Math.max(0, totalPieces - 1) : 0)
        shippingBasis = `基础费 ¥${base}${perUnit > 0 ? ` + ¥${perUnit} × ${Math.max(0, totalPieces - 1)} 件加价` : ''}（共 ${totalPieces} 件）`
      }
    }

    // 预计合计
    const grandTotal = purchasable && shippingEstimate !== null ? goodsTotal + shippingEstimate : null

    // 满赠
    const threshold = giftRule?.threshold_amount ?? null
    const reached = threshold !== null ? goodsTotal >= threshold : null
    const gap = threshold !== null ? threshold - goodsTotal : null

    // 结论解释
    let conclusion = ''
    if (!purchasable) {
      conclusion = `该平台缺报价：${missingProducts.join('、')}`
    } else if (grandTotal === null) {
      conclusion = `商品款可算（¥${goodsTotal}），但邮费待确认，不进预计更低比较`
    } else {
      conclusion = `预计合计 ¥${grandTotal}（商品款 ¥${goodsTotal} + 邮费 ¥${shippingEstimate}）`
      if (threshold !== null) {
        conclusion += reached ? `，已达满赠档（满 ¥${threshold}）` : `，距满赠档还差 ¥${gap}`
      }
    }

    return {
      platformCode: offer.platform_code,
      platformName: offer.platform_name,
      offerVersion: offer.offer_version,
      purchasable,
      missingProducts,
      goodsTotal: purchasable ? goodsTotal : null,
      goodsLines,
      shippingEstimate,
      shippingBasis,
      grandTotal,
      gift: {
        threshold,
        reached,
        gap,
        itemDescription: giftRule?.item_description ?? null,
      },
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
