/**
 * 阶段 4：公开只读活动/商品目录 API 客户端。
 *
 * 数据来源：pindao_collector_v2 的 /api/public/*（已发布版本，无管理员令牌）。
 * 与管理员审核 API 不同，这些接口不需要鉴权，但只返回已发布数据。
 */
import { apiUrl } from './apiBase'

export interface PublicEvent {
  event_id: string
  title: string
  product_count: number
  published_version: number
  published_at: string | null
}

export interface PublicProductSummary {
  product_key: string
  official_product_id: string | null
  name: string | null
  official_price_krw: number | null
  category: string
  version: number
  /** 官方商品来源页：只用于核对团体归属，不作为猜测成员阵容的依据 */
  detail_page_url?: string | null
  /** D30 知识库字段：随目录返回，供前端规则检索品类。后端可能是字符串或数组（对象），统一按 unknown 透传 */
  material_size_spec?: string | null
  package_contents?: unknown
  shown_variants?: string | null
  random_attribute?: string | null
  selection_rule?: string | null
}

export interface PublicEventDetail {
  event_id: string
  title: string
  published_version: number
  published_at: string | null
  products: PublicProductSummary[]
}

export interface PublicProductDetail extends PublicProductSummary {
  package_contents: Array<{ item: string; quantity: number }> | null
  shown_variants: string | null
  random_attribute: string | null
  selection_rule: string | null
  material_size_spec: string | null
  unknown_fields: string[]
  ai_model: string | null
  ai_prompt_version: string | null
  evidence_hash: string | null
  reviewed_at: string | null
  reviewed_by: string | null
  published_at: string | null
}

export class PublicCatalogApiError extends Error {
  constructor(public readonly status: number) {
    super(`HTTP ${status}`)
    this.name = 'PublicCatalogApiError'
  }
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(apiUrl(path))
  if (!res.ok) throw new PublicCatalogApiError(res.status)
  return res.json()
}

export const publicCatalogApi = {
  listEvents: () => fetchJson<{ events: PublicEvent[] }>('/api/public/events'),
  getEvent: (eventId: string) =>
    fetchJson<PublicEventDetail>(`/api/public/events/${encodeURIComponent(eventId)}`),
  getProduct: (eventId: string, productKey: string) =>
    fetchJson<PublicProductDetail>(
      `/api/public/events/${encodeURIComponent(eventId)}/products/${encodeURIComponent(productKey)}`,
    ),
}

export function publicImageUrl(eventId: string, productKey: string, index: number): string {
  return apiUrl(
    `/api/public/events/${encodeURIComponent(eventId)}/products/${encodeURIComponent(productKey)}/images/${index}`,
  )
}
