/**
 * 管理员「活动收录管理」面板。
 *
 * 数据全部来自 FastAPI /api/admin/submissions（X-Admin-Token 服务端鉴权）。
 * 该面板只负责展示与发起动作，不直接修改采集/解析/审核状态。
 */
import { useCallback, useEffect, useState } from 'react'
import { Button, Card, EmptyState, cn, inputClass, textareaClass } from './UI'
import { useToast } from './Toast'
import { formatFullDateTime, navigate } from '../utils'
import {
  SubmissionApiError,
  submissionAdminApi,
  submissionStatusLabel,
  type SubmissionRecord,
  type SubmissionStatus,
} from '../lib/submissionApi'

const FILTERS: Array<{ key: 'all' | SubmissionStatus; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'submitted', label: '待受理' },
  { key: 'accepted', label: '已受理' },
  { key: 'collecting', label: '采集中' },
  { key: 'parsing', label: '解析中' },
  { key: 'ready_for_review', label: '待审核' },
  { key: 'published', label: '已发布' },
  { key: 'rejected', label: '已拒绝' },
  { key: 'failed', label: '失败' },
]

const tone = (status: SubmissionStatus) => {
  if (status === 'failed') return 'bg-dangerSoft text-danger'
  if (status === 'rejected') return 'bg-cream text-muted'
  if (status === 'published') return 'bg-successSoft text-success'
  if (status === 'ready_for_review') return 'bg-warningSoft text-warning'
  return 'bg-sageSoft text-sageDeep'
}

const errorText = (error: unknown) =>
  error instanceof SubmissionApiError ? error.message : '操作失败，请稍后重试。'

export function SubmissionAdminPanel() {
  const showToast = useToast()
  const [items, setItems] = useState<SubmissionRecord[]>([])
  const [filter, setFilter] = useState<'all' | SubmissionStatus>('all')
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [authError, setAuthError] = useState(false)
  const [form, setForm] = useState({ url: '', eventName: '', groupName: '', note: '' })
  const [rejecting, setRejecting] = useState<{ id: string; reason: string } | null>(null)
  const [supplement, setSupplement] = useState<{ id: string; url: string } | null>(null)

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const data = await submissionAdminApi.list()
      setItems(data.submissions)
      setAuthError(false)
    } catch (error) {
      if (error instanceof SubmissionApiError && error.status === 401) setAuthError(true)
      if (!silent) showToast(errorText(error), 'error')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // 有任务在自动推进时，按真实后端状态轮询刷新（不模拟状态）
  useEffect(() => {
    const active = items.some((item) => ['accepted', 'collecting', 'parsing'].includes(item.status))
    if (!active) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(true)
    }, 10000)
    return () => window.clearInterval(timer)
  }, [items, refresh])

  const run = async (id: string, action: () => Promise<unknown>, success: string) => {
    setBusyId(id)
    try {
      await action()
      showToast(success, 'success')
      await refresh()
    } catch (error) {
      if (error instanceof SubmissionApiError && error.status === 401) setAuthError(true)
      showToast(errorText(error), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const createAsAdmin = async () => {
    if (!form.url.trim()) {
      showToast('请填写官方活动链接。', 'error')
      return
    }
    setBusyId('create')
    try {
      const result = await submissionAdminApi.create({
        url: form.url,
        eventName: form.eventName,
        groupName: form.groupName,
        note: form.note,
        adminNote: '管理员后台自行提交',
      })
      showToast(result.message, 'success')
      setForm({ url: '', eventName: '', groupName: '', note: '' })
      await refresh()
    } catch (error) {
      if (error instanceof SubmissionApiError && error.status === 401) setAuthError(true)
      showToast(errorText(error), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const openReview = async (item: SubmissionRecord) => {
    setBusyId(item.submission_id)
    try {
      const result = await submissionAdminApi.openReview(item.submission_id)
      const reviewId = result.review_task_id
      showToast(result.message, 'success')
      navigate(`/admin/review${reviewId ? `?task=${encodeURIComponent(reviewId)}` : ''}`)
    } catch (error) {
      showToast(errorText(error), 'error')
    } finally {
      setBusyId(null)
    }
  }

  const visible = filter === 'all' ? items : items.filter((item) => item.status === filter)

  return (
    <div className="space-y-5">
      {authError && (
        <Card className="border-warning/25 bg-warningSoft p-4">
          <p className="font-serif text-sm font-semibold text-warning">管理员令牌无效或后端不可用</p>
          <p className="mt-1 text-xs leading-6 text-warning/85">
            活动收录管理接口需要服务端 X-Admin-Token 鉴权。请先到「AI 商品审核工作台」保存本地管理员令牌后重试。
          </p>
          <Button size="sm" className="mt-3" onClick={() => navigate('/admin/review')}>前往审核工作台</Button>
        </Card>
      )}

      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-ink">管理员提交官方活动</h2>
            <p className="mt-1 text-xs leading-5 text-muted">管理员自提同样写入投稿表与审计日志，不会绕过留痕。</p>
          </div>
          <Button variant="secondary" onClick={() => void refresh()} disabled={loading}>
            {loading ? '加载中…' : '刷新列表'}
          </Button>
        </div>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-xs font-bold text-ink">官方活动链接 *</span>
            <input
              className={inputClass}
              value={form.url}
              onChange={(event) => setForm((current) => ({ ...current, url: event.target.value }))}
              placeholder="https://x.com/... 或官方商城活动分类页"
              inputMode="url"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-ink">活动名称</span>
            <input className={inputClass} value={form.eventName} onChange={(event) => setForm((current) => ({ ...current, eventName: event.target.value }))} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-bold text-ink">所属团体</span>
            <input className={inputClass} value={form.groupName} onChange={(event) => setForm((current) => ({ ...current, groupName: event.target.value }))} />
          </label>
          <label className="block sm:col-span-2">
            <span className="mb-1 block text-xs font-bold text-ink">备注</span>
            <textarea className={`${textareaClass} min-h-20`} value={form.note} onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))} />
          </label>
        </div>
        <div className="mt-3 flex justify-end">
          <Button onClick={() => void createAsAdmin()} disabled={busyId === 'create'}>
            {busyId === 'create' ? '提交中…' : '创建投稿记录'}
          </Button>
        </div>
      </Card>

      <div className="flex flex-wrap gap-1 rounded-xl border border-linen bg-paper p-1 shadow-sm">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setFilter(item.key)}
            className={cn(
              'min-h-9 rounded-lg px-3 text-xs font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/60',
              filter === item.key ? 'bg-ink text-cream' : 'text-muted hover:bg-cream hover:text-bark',
            )}
          >
            {item.label}
            <span className={cn('ml-1', filter === item.key ? 'text-cream/70' : 'text-muted/60')}>
              {item.key === 'all' ? items.length : items.filter((x) => x.status === item.key).length}
            </span>
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <EmptyState
          title={items.length ? '当前筛选下没有投稿' : '还没有活动投稿'}
          description="普通用户在拼车广场提交官方活动链接后会出现在这里；管理员也可以在上方自行提交。"
        />
      ) : (
        <div className="space-y-3">
          {visible.map((item) => {
            const busy = busyId === item.submission_id
            const canAccept = item.status === 'submitted' || item.status === 'failed'
            const canReject = !['published', 'rejected', 'collecting', 'parsing'].includes(item.status)
            const canParse = item.status === 'accepted'
              && ['completed', 'partial'].includes(item.collection_status ?? '')
            const canSupplement = item.status === 'failed'
            const canReview = item.status === 'ready_for_review'
            return (
              <Card key={item.submission_id} className="p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cn('rounded-full px-2.5 py-1 text-[11px] font-bold', tone(item.status))}>
                    {submissionStatusLabel(item.status)}
                  </span>
                  <span className="font-mono text-[11px] text-muted">{item.submission_id}</span>
                  <span className="rounded-full bg-cream px-2 py-0.5 text-[11px] font-bold text-muted">
                    {item.submitter_kind === 'admin' ? '管理员自提' : '普通用户投稿'}
                  </span>
                  <span className="text-[11px] text-muted">
                    {item.created_at ? formatFullDateTime(item.created_at) : '时间未知'}
                  </span>
                </div>

                <p className="mt-2 text-sm font-bold text-ink">
                  {item.event_name || item.group_name || '未命名活动'}
                </p>
                <a
                  href={item.source_url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-0.5 block break-all text-xs text-primary underline-offset-2 hover:underline"
                >
                  {item.source_url}
                </a>
                {item.note && <p className="mt-2 text-xs leading-5 text-muted">补充说明：{item.note}</p>}

                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted">
                  <span>采集：{item.collection_status ?? '未创建任务'}</span>
                  <span>解析：{item.parse_status ?? '未开始'}</span>
                  {item.collection_stats?.discovered != null && (
                    <span>商品：{String(item.collection_stats.discovered)}</span>
                  )}
                  {item.parse_summary?.total != null && (
                    <span>
                      解析结果：{item.parse_summary.completed ?? 0}/{item.parse_summary.total} 完成
                      {(item.parse_summary.failed ?? 0) > 0 ? ` · 失败 ${item.parse_summary.failed}` : ''}
                      {(item.parse_summary.blocked ?? 0) > 0 ? ` · 阻塞 ${item.parse_summary.blocked}` : ''}
                    </span>
                  )}
                  {item.updated_at && <span>更新：{formatFullDateTime(item.updated_at)}</span>}
                  {item.review_task_id && <span>审核任务：{item.review_task_id}</span>}
                  {item.published_version && <span>发布版本：v{item.published_version}</span>}
                  {item.collection_task_id && <span className="font-mono">采集任务：{item.collection_task_id}</span>}
                </div>
                {item.error && <p className="mt-2 rounded-lg bg-dangerSoft px-3 py-2 text-xs leading-5 text-danger">失败原因：{item.error}</p>}
                {item.parse_error && (
                  <p className="mt-2 rounded-lg bg-warningSoft px-3 py-2 text-xs leading-5 text-warning">解析提示：{item.parse_error}</p>
                )}
                {item.reject_reason && <p className="mt-2 rounded-lg bg-cream px-3 py-2 text-xs leading-5 text-muted">拒绝原因：{item.reject_reason}</p>}
                {item.confirmed_category_url && (
                  <p className="mt-2 break-all text-[11px] text-muted">已补充商城链接：{item.confirmed_category_url}</p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {canAccept && (
                    <Button size="sm" disabled={busy} onClick={() => void run(item.submission_id, () => submissionAdminApi.accept(item.submission_id), '已受理并创建/复用采集任务。')}>
                      批准并启动采集
                    </Button>
                  )}
                  {canParse && (
                    <Button size="sm" disabled={busy} onClick={() => void run(item.submission_id, () => submissionAdminApi.startParse(item.submission_id), '已启动 AI 解析。')}>
                      启动 AI 解析
                    </Button>
                  )}
                  {canReview && (
                    <Button size="sm" disabled={busy} onClick={() => void openReview(item)}>
                      进入审核工作台
                    </Button>
                  )}
                  {canSupplement && (
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => setSupplement({ id: item.submission_id, url: item.confirmed_category_url ?? '' })}>
                      补充商城链接
                    </Button>
                  )}
                  {canReject && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRejecting({ id: item.submission_id, reason: '' })}>
                      拒绝申请
                    </Button>
                  )}
                  {item.status === 'collecting' || item.status === 'parsing' ? (
                    <span className="self-center text-[11px] text-muted">处理中，可点击右上角「刷新列表」查看进度。</span>
                  ) : null}
                </div>
              </Card>
            )
          })}
        </div>
      )}

      {rejecting && (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-ink/35 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
          <Card className="modal-enter w-full max-w-md p-6 shadow-float">
            <h3 className="text-lg font-bold text-ink">拒绝投稿申请</h3>
            <p className="mt-1 text-xs text-muted">拒绝原因会展示给投稿人；被拒绝的链接允许重新投稿。</p>
            <label className="mt-4 block">
              <span className="mb-1 block text-xs font-bold text-ink">拒绝原因 *</span>
              <textarea
                className={`${textareaClass} min-h-24`}
                value={rejecting.reason}
                onChange={(event) => setRejecting((current) => current ? { ...current, reason: event.target.value } : current)}
                placeholder="例如：非官方活动链接 / 活动已结束"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRejecting(null)}>取消</Button>
              <Button
                variant="danger"
                disabled={busyId === rejecting.id}
                onClick={() => {
                  const target = rejecting
                  if (!target.reason.trim()) {
                    showToast('请填写拒绝原因。', 'error')
                    return
                  }
                  void run(target.id, () => submissionAdminApi.reject(target.id, target.reason.trim()), '已拒绝该投稿。')
                    .then(() => setRejecting(null))
                }}
              >
                确认拒绝
              </Button>
            </div>
          </Card>
        </div>
      )}

      {supplement && (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-ink/35 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
          <Card className="modal-enter w-full max-w-md p-6 shadow-float">
            <h3 className="text-lg font-bold text-ink">补充已确认商城地址</h3>
            <p className="mt-1 text-xs leading-5 text-muted">
              官方 X 贴文无法访问时，可补充经人工确认的官方商城分类页；该地址会写入采集任务并重新入队。
            </p>
            <label className="mt-4 block">
              <span className="mb-1 block text-xs font-bold text-ink">官方商城分类页 *</span>
              <input
                className={inputClass}
                value={supplement.url}
                onChange={(event) => setSupplement((current) => current ? { ...current, url: event.target.value } : current)}
                placeholder="https://m.smtownandstore.com/... 或 https://www.ygselect.com/... 等官方商城分类页"
                inputMode="url"
              />
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setSupplement(null)}>取消</Button>
              <Button
                disabled={busyId === supplement.id}
                onClick={() => {
                  const target = supplement
                  if (!target.url.trim()) {
                    showToast('请填写已确认的商城链接。', 'error')
                    return
                  }
                  void run(target.id, () => submissionAdminApi.supplementUrl(target.id, target.url.trim()), '已补充商城链接并重新入队。')
                    .then(() => setSupplement(null))
                }}
              >
                保存并重试采集
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  )
}
