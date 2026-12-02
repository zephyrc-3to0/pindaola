/**
 * 阶段 3 管理员审核 API 客户端。
 *
 * 注意：权限判断完全在服务端（X-Admin-Token）。前端只负责携带令牌，
 * 不使用 React 的 adminMode / 隐藏按钮作为权限依据。
 * 本地开发默认令牌为 dev-admin-token-local-only（后端同样会标记 dev_mode）。
 */

import { apiUrl } from './apiBase'

const TOKEN_KEY = 'pindao-review-admin-token'
export const DEV_ADMIN_TOKEN = 'dev-admin-token-local-only'

export function getAdminToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setAdminToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* ignore quota errors */
  }
}

export class ReviewApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAdminToken()
  const res = await fetch(apiUrl(path), {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-Admin-Token': token } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const text = await res.text()
  let body: unknown = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }
  if (!res.ok) {
    const detail = (body as { detail?: string } | null)?.detail
    throw new ReviewApiError(res.status, detail || `HTTP ${res.status}`)
  }
  return body as T
}

export type ReviewField = 'name' | 'price_krw' | 'package_contents' | 'shown_variants' |
  'random_attribute' | 'chinese_summary' | 'material_size_spec'
export type FieldReviewStatus = 'pending' | 'confirmed' | 'revised' | 'unverifiable'

export interface ReviewMeta {
  review_fields: ReviewField[]
  high_risk_fields: ReviewField[]
  low_risk_fields: ReviewField[]
  correction_categories: string[]
  dev_mode: boolean
  principal: { sub: string; roles: string[]; dev_mode?: boolean }
}

export interface ReviewTaskSummary {
  review_task_id: string
  collection_task_id: string
  title: string | null
  status: string
  reviewer_id: string | null
  published_version: number | null
  product_count: number
  approved_count: number
  pending_count: number
  rejected_count: number
  created_at: string | null
  updated_at: string | null
}

export interface ReviewTaskDetail {
  review_task_id: string
  collection_task_id: string
  title: string | null
  status: string
  reviewer_id: string | null
  reject_reason: string | null
  published_version: number | null
  published_at: string | null
  created_at: string | null
  products: Array<{
    product_key: string
    official_product_id: string | null
    status: string
    name: unknown
    price_krw: unknown
    needs_review_fields: string[]
    conflict_count: number
    ai_model: string | null
    ai_prompt_version: string | null
    approved_at: string | null
  }>
}

export interface FieldSnapshot {
  value: unknown
  source?: string | null
  evidence?: string | null
  confidence?: number | null
  verification_status?: string | null
}

/** 机器校验摘要：failed 表示确定性校验未通过，必须人工确认，不能当作已通过。 */
export interface AiQuality {
  machine_check_status: string | null
  model_status: string | null
  needs_review: boolean
  validation_errors: string[]
  field_errors: string[]
  image_warnings: string[]
}

export interface RevisionRow {
  id: number
  field_name: string
  action: string
  ai_original_value: unknown
  previous_value: unknown
  revised_value: unknown
  correction_reason: string | null
  correction_category: string | null
  evidence_reference: string | null
  reviewer_id: string
  model: string | null
  prompt_version: string | null
  created_at: string | null
}

export interface ProductDetail {
  review_task_id: string
  product_key: string
  official_product_id: string | null
  status: string
  detail_page_url: string | null
  images: Array<{
    index: number
    source_url: string | null
    sha256: string | null
    width: number | null
    height: number | null
    local_path: string | null
  }>
  html_evidence: Record<string, unknown> | null
  ai_snapshot: (Record<string, FieldSnapshot> & { model?: string; prompt_version?: string }) | null
  latest_ai: (Record<string, FieldSnapshot> & { model?: string }) | null
  ai_quality: AiQuality | null
  latest_ai_quality: AiQuality | null
  ai_changed_since_snapshot: boolean
  ai_model: string | null
  ai_prompt_version: string | null
  draft: Record<string, unknown>
  field_states: Record<string, { status: FieldReviewStatus; high_risk?: boolean; updated_at?: string | null }>
  conflicts: Array<Record<string, unknown>>
  high_risk_fields: ReviewField[]
  review_fields: ReviewField[]
  revisions: RevisionRow[]
  approved_at: string | null
  approved_by: string | null
  reject_reason: string | null
}

export interface FieldDecision {
  field_name: ReviewField
  action: 'confirm' | 'revise' | 'unverifiable'
  value?: unknown
  reason?: string
  category?: string
  evidence_reference?: string
}

export function imageUrl(reviewTaskId: string, productKey: string, index: number): string {
  return `/api/review/tasks/${encodeURIComponent(reviewTaskId)}/products/${encodeURIComponent(productKey)}/images/${index}`
}

export const reviewApi = {
  meta: () => request<ReviewMeta>('/api/review/meta'),
  listTasks: () => request<{ tasks: ReviewTaskSummary[] }>('/api/review/tasks'),
  createTask: (collectionTaskId: string, title?: string) =>
    request<{ review_task_id: string }>('/api/review/tasks', {
      method: 'POST',
      body: JSON.stringify({ collection_task_id: collectionTaskId, title }),
    }),
  getTask: (id: string) => request<ReviewTaskDetail>(`/api/review/tasks/${encodeURIComponent(id)}`),
  getProduct: (id: string, productKey: string) =>
    request<ProductDetail>(
      `/api/review/tasks/${encodeURIComponent(id)}/products/${encodeURIComponent(productKey)}`,
    ),
  saveFields: (id: string, productKey: string, decisions: FieldDecision[]) =>
    request<{ draft: Record<string, unknown>; field_states: ProductDetail['field_states']; revisions_added: number }>(
      `/api/review/tasks/${encodeURIComponent(id)}/products/${encodeURIComponent(productKey)}/fields`,
      { method: 'POST', body: JSON.stringify({ decisions }) },
    ),
  approveProduct: (id: string, productKey: string, note?: string) =>
    request<{ status: string }>(
      `/api/review/tasks/${encodeURIComponent(id)}/products/${encodeURIComponent(productKey)}/approve`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),
  rejectProduct: (id: string, productKey: string, reason: string) =>
    request<{ status: string }>(
      `/api/review/tasks/${encodeURIComponent(id)}/products/${encodeURIComponent(productKey)}/reject`,
      { method: 'POST', body: JSON.stringify({ reason }) },
    ),
  approveTask: (id: string, note?: string) =>
    request<{ status: string }>(`/api/review/tasks/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),
  rejectTask: (id: string, reason: string) =>
    request<{ status: string }>(`/api/review/tasks/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  publish: (id: string) =>
    request<{ status: string; version: number; product_count: number }>(
      `/api/review/tasks/${encodeURIComponent(id)}/publish`,
      { method: 'POST' },
    ),
  unpublish: (id: string) =>
    request<{ status: string }>(`/api/review/tasks/${encodeURIComponent(id)}/unpublish`, {
      method: 'POST',
    }),
  history: (id: string) =>
    request<{ logs: Array<Record<string, unknown>> }>(
      `/api/review/tasks/${encodeURIComponent(id)}/history`,
    ),
  published: (id: string) =>
    request<{ published: Array<Record<string, unknown>> }>(
      `/api/review/tasks/${encodeURIComponent(id)}/published`,
    ),
  exportCorrections: (id?: string) =>
    request<{ count: number; corrections: Array<Record<string, unknown>> }>(
      `/api/review/corrections/export${id ? `?review_task_id=${encodeURIComponent(id)}` : ''}`,
    ),
}
