/**
 * M1.3 平台报价 API 客户端。
 *
 * 调用 GET /api/public/events/{event_id}/platform-offers 获取活动已发布的平台报价快照。
 * 前端只读，不写入；切换活动或平台时重置本地状态。
 */
import { apiUrl } from './apiBase'

/** 运费规则快照 */
export interface ShippingRule {
  base_amount: number | null
  per_unit: number | null
  unit: string | null
}

/** 满赠规则快照 */
export interface GiftRule {
  threshold_amount: number | null
  threshold_currency: string | null
  basis: string | null
  item_description: string | null
  per_order_limit: number | null
  stackable: boolean | null
}

/** 平台商品快照 */
export interface PlatformOfferProduct {
  product_key: string
  platform_product_name: string | null
  list_price: { amount: number | null; currency: string | null } | null
  group_price: { amount: number | null; currency: string | null } | null
  price_unit: string | null
  per_order_limit: number | null
  per_parcel_limit: number | null
  limit_scope: string | null
  shipping_exception: Record<string, unknown> | null
  evidence: Array<{ type: string; source_url: string; location?: string | null }>
}

/** 单个平台的报价快照 */
export interface PlatformOffer {
  platform_code: string
  platform_name: string
  offer_version: number
  published_at: string | null
  shipping: ShippingRule | null
  gift_rule: GiftRule | null
  rule_status: string
  products: PlatformOfferProduct[]
  event_evidence: Array<{ type: string; source_url: string; location?: string | null }>
}

/** GET /api/public/events/{event_id}/platform-offers 返回 */
export interface PlatformOfferResponse {
  event_id: string
  platforms: PlatformOffer[]
  published_version?: number | null
}

/** 加载失败时抛出 */
export class PlatformOffersApiError extends Error {
  constructor(public readonly status: number, message?: string) {
    super(message ?? `HTTP ${status}`)
    this.name = 'PlatformOffersApiError'
  }
}

/**
 * 拉取某活动的平台报价列表。
 * 无已发布报价时返回 platforms: []；接口 404 时也按空列表处理，避免阻塞发布流程。
 */
export async function fetchPlatformOffers(eventId: string): Promise<PlatformOfferResponse> {
  const path = `/api/public/events/${encodeURIComponent(eventId)}/platform-offers`
  const res = await fetch(apiUrl(path))
  if (res.status === 404) {
    return { event_id: eventId, platforms: [], published_version: null }
  }
  if (!res.ok) {
    throw new PlatformOffersApiError(res.status)
  }
  const data = (await res.json()) as PlatformOfferResponse
  return {
    event_id: data.event_id ?? eventId,
    platforms: Array.isArray(data.platforms) ? data.platforms : [],
    published_version: data.published_version ?? null,
  }
}