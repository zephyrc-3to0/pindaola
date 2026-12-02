/**
 * 阶段 4.2 官方活动投稿 API 客户端。
 *
 * - 公开投稿：无需管理员令牌，服务端校验 URL、限速并持久化到 PostgreSQL。
 * - 管理员操作：复用 reviewApi 的 X-Admin-Token 本地存储；权限判定始终在服务端。
 * - 仅在 localStorage 保存投稿编号，用于刷新后从服务端恢复状态（不保存业务数据副本）。
 */
import { getAdminToken } from './reviewApi'
import { apiUrl } from './apiBase'

export type SubmissionStatus =
  | 'submitted'
  | 'accepted'
  | 'collecting'
  | 'parsing'
  | 'ready_for_review'
  | 'published'
  | 'rejected'
  | 'failed'

export const SUBMISSION_STATUS_LABELS: Record<SubmissionStatus, string> = {
  submitted: '已提交',
  accepted: '已受理',
  collecting: '采集中',
  parsing: 'AI 解析中',
  ready_for_review: '待审核',
  published: '已发布',
  rejected: '已拒绝',
  failed: '处理失败',
}

export interface SubmissionRecord {
  submission_id: string
  status: SubmissionStatus
  source_url: string
  normalized_url?: string
  source_type?: string
  event_name: string | null
  group_name: string | null
  note: string | null
  reject_reason: string | null
  confirmed_category_url: string | null
  error: string | null
  created_at: string | null
  updated_at: string | null
  accepted_at: string | null
  collected_at: string | null
  parsed_at: string | null
  published_at: string | null
  collection_task_id: string | null
  collection_status: string | null
  parse_status: string | null
  review_task_id: string | null
  review_status: string | null
  published_version: number | null
  /** 面向投稿人的流程说明（后端根据真实任务状态生成） */
  status_detail?: string | null
  /** 已发布后的公开活动 ID（与 /api/public/events 一致） */
  published_event_id?: string | null
  /** 管理员视图：采集任务真实统计（商品数、图片数等） */
  collection_stats?: Record<string, unknown> & {
    /** 改动 5：发现总数（关键词过滤前） */
    discovered?: number
    /** 改动 5：关键词命中收录数 */
    kept?: number
    /** 改动 5：疑似待确认数（不丢弃，不下载图片） */
    pending_confirmation?: number
    /** 改动 5：明确过滤掉的商品数 */
    filtered?: number
  } | null
  /** 改动 5：活动范围过滤关键词 */
  discovery_keyword?: string | null
  /** 管理员视图：解析任务真实汇总（总数/完成/失败/阻塞等） */
  parse_summary?: {
    total?: number
    completed?: number
    failed?: number
    blocked?: number
    parsing?: number
    queued?: number
    input_tokens?: number
    output_tokens?: number
    model?: string | null
  } | null
  collection_error?: string | null
  parse_error?: string | null
  submitter_kind?: 'user' | 'admin'
  submitter_id?: string
  admin_note?: string | null
}

export interface SubmissionSubmitResult extends SubmissionRecord {
  deduplicated: boolean
  message: string
}

const IDS_KEY = 'pindao-event-submission-ids'
const MAX_SAVED_IDS = 20

export function rememberSubmissionId(id: string): void {
  if (!id) return
  const ids = loadSavedSubmissionIds().filter((item) => item !== id)
  ids.unshift(id)
  try {
    localStorage.setItem(IDS_KEY, JSON.stringify(ids.slice(0, MAX_SAVED_IDS)))
  } catch {
    /* ignore quota errors */
  }
}

export function loadSavedSubmissionIds(): string[] {
  try {
    const raw = localStorage.getItem(IDS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string').slice(0, MAX_SAVED_IDS)
  } catch {
    return []
  }
}

export class SubmissionApiError extends Error {
  readonly status: number
  readonly retryAfter: number | null

  constructor(status: number, message: string, retryAfter: number | null = null) {
    super(message)
    this.name = 'SubmissionApiError'
    this.status = status
    this.retryAfter = retryAfter
  }
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function detailOf(body: unknown, fallback: string): string {
  if (body && typeof body === 'object' && 'detail' in body) {
    const detail = (body as { detail: unknown }).detail
    if (typeof detail === 'string') return detail
    if (Array.isArray(detail) && detail.length) {
      const first = detail[0] as { msg?: unknown }
      if (typeof first?.msg === 'string') return first.msg
    }
  }
  return fallback
}

async function publicRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(apiUrl(path), {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    })
  } catch {
    throw new SubmissionApiError(0, '无法连接审核后端，请确认本地 FastAPI 服务已启动。')
  }
  const body = await readBody(res)
  if (!res.ok) {
    const retryAfter = Number(res.headers.get('Retry-After'))
    throw new SubmissionApiError(
      res.status,
      detailOf(body, `请求失败（HTTP ${res.status}）`),
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
    )
  }
  return body as T
}

async function adminRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAdminToken()
  let res: Response
  try {
    res = await fetch(apiUrl(path), {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'X-Admin-Token': token } : {}),
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new SubmissionApiError(0, '无法连接审核后端，请确认本地 FastAPI 服务已启动。')
  }
  const body = await readBody(res)
  if (!res.ok) {
    throw new SubmissionApiError(res.status, detailOf(body, `请求失败（HTTP ${res.status}）`))
  }
  return body as T
}

export interface SubmitEventLinkInput {
  url: string
  eventName?: string
  groupName?: string
  note?: string
}

export async function submitOfficialEvent(
  input: SubmitEventLinkInput,
): Promise<SubmissionSubmitResult> {
  const result = await publicRequest<SubmissionSubmitResult>('/api/submissions', {
    method: 'POST',
    body: JSON.stringify({
      source_url: input.url.trim(),
      event_name: input.eventName?.trim() || null,
      group_name: input.groupName?.trim() || null,
      note: input.note?.trim() || null,
    }),
  })
  rememberSubmissionId(result.submission_id)
  return result
}

export async function fetchSavedSubmissions(): Promise<SubmissionRecord[]> {
  const ids = loadSavedSubmissionIds()
  if (!ids.length) return []
  const data = await publicRequest<{ submissions: SubmissionRecord[] }>(
    `/api/submissions?ids=${encodeURIComponent(ids.join(','))}`,
  )
  return data.submissions
}

export async function fetchSubmission(id: string): Promise<SubmissionRecord> {
  return publicRequest<SubmissionRecord>(`/api/submissions/${encodeURIComponent(id)}`)
}

export const submissionAdminApi = {
  list: (status?: SubmissionStatus) =>
    adminRequest<{ submissions: SubmissionRecord[] }>(
      `/api/admin/submissions${status ? `?status=${encodeURIComponent(status)}` : ''}`,
    ),
  get: (id: string) =>
    adminRequest<SubmissionRecord>(`/api/admin/submissions/${encodeURIComponent(id)}`),
  create: (input: SubmitEventLinkInput & { adminNote?: string }) =>
    adminRequest<SubmissionSubmitResult>('/api/admin/submissions', {
      method: 'POST',
      body: JSON.stringify({
        source_url: input.url.trim(),
        event_name: input.eventName?.trim() || null,
        group_name: input.groupName?.trim() || null,
        note: input.note?.trim() || null,
        admin_note: input.adminNote?.trim() || null,
      }),
    }),
  accept: (id: string) =>
    adminRequest<SubmissionRecord & { message: string }>(
      `/api/admin/submissions/${encodeURIComponent(id)}/accept`,
      { method: 'POST' },
    ),
  reject: (id: string, reason: string, adminNote?: string) =>
    adminRequest<SubmissionRecord & { message: string }>(
      `/api/admin/submissions/${encodeURIComponent(id)}/reject`,
      { method: 'POST', body: JSON.stringify({ reason, admin_note: adminNote || null }) },
    ),
  supplementUrl: (id: string, url: string) =>
    adminRequest<SubmissionRecord & { message: string }>(
      `/api/admin/submissions/${encodeURIComponent(id)}/supplement-url`,
      { method: 'POST', body: JSON.stringify({ confirmed_category_url: url }) },
    ),
  updateKeyword: (id: string, keyword: string, adminNote?: string) =>
    adminRequest<SubmissionRecord & {
      message: string
      discovery_keyword: string | null
      kept: number
      pending_confirmation: number
      filtered: number
    }>(
      `/api/admin/submissions/${encodeURIComponent(id)}/update-keyword`,
      { method: 'POST', body: JSON.stringify({ discovery_keyword: keyword, admin_note: adminNote || null }) },
    ),
  startParse: (id: string, force = false) =>
    adminRequest<SubmissionRecord & { message: string; queued: number }>(
      `/api/admin/submissions/${encodeURIComponent(id)}/start-parse`,
      { method: 'POST', body: JSON.stringify({ force }) },
    ),
  openReview: (id: string) =>
    adminRequest<SubmissionRecord & { message: string }>(
      `/api/admin/submissions/${encodeURIComponent(id)}/review`,
      { method: 'POST' },
    ),
}

export function submissionStatusLabel(status: string): string {
  return SUBMISSION_STATUS_LABELS[status as SubmissionStatus] ?? status
}
