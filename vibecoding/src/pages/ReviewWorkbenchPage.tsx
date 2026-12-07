import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, Card, EmptyState, PageHeader, inputClass, textareaClass, cn } from '../components/UI'
import { useToast } from '../components/Toast'
import {
  DEV_ADMIN_TOKEN,
  type FieldDecision,
  type ProductDetail,
  type ReviewField,
  type ReviewMeta,
  type ReviewTaskDetail,
  type ReviewTaskSummary,
  getAdminToken,
  imageUrl,
  reviewApi,
  setAdminToken,
} from '../lib/reviewApi'
import { apiUrl } from '../lib/apiBase'
import { formatFullDateTime, getRoute } from '../utils'

const FIELD_LABELS: Record<ReviewField, string> = {
  name: '商品名称',
  price_krw: '官方参考价 (KRW)',
  package_contents: '商品组成',
  shown_variants: '展示款式',
  random_attribute: '随机属性',
  material_size_spec: '材质 / 尺寸 / 规格',
}

const CATEGORY_LABELS: Record<string, string> = {
  name_error: '商品名称错误',
  price_error: '价格提取错误',
  package_error: '商品组成或数量错误',
  variant_error: '成员款式识别错误',
  random_misjudge: '随机属性误判',
  selection_rule_unsupported: '选择规则无依据推断',
  evidence_missing: '原始证据缺失',
  other: '其他',
}

const STATUS_LABEL: Record<string, string> = {
  pending: '待审核',
  in_review: '审核中',
  approved: '已通过',
  rejected: '已驳回',
  published: '已发布',
  confirmed: '已确认',
  revised: '已修改',
  unverifiable: '无法核实',
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** 把用户输入的字符串还原为字段值：JSON 可解析则解析，否则保留字符串；空串视为 null。 */
function parseInput(raw: string): unknown {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return trimmed
  }
}

interface FieldEditorState {
  open: boolean
  raw: string
  reason: string
  category: string
  evidence: string
}

/**
 * 带服务端鉴权的官方证据图。
 * <img src> 无法携带 X-Admin-Token，因此用 fetch + Blob URL 显示，保持后端严格鉴权。
 */
function EvidenceImage({ path, label, caption, onZoom }: {
  path: string
  label: string
  caption: string
  onZoom: (url: string, label: string) => void
}) {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const token = getAdminToken()
    let created: string | null = null
    let cancelled = false
    setUrl(null)
    setFailed(false)
    fetch(apiUrl(path), { headers: token ? { 'X-Admin-Token': token } : {} })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.blob()
      })
      .then((blob) => {
        if (cancelled) return
        created = URL.createObjectURL(blob)
        setUrl(created)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
    }
  }, [path])

  return (
    <figure className="rounded-xl border border-linen p-2">
      {url ? (
        <button onClick={() => onZoom(url, label)} className="block w-full">
          <img src={url} alt={label} className="w-full rounded-lg" />
        </button>
      ) : (
        <div className="grid h-32 place-items-center rounded-lg bg-cream text-xs text-muted">
          {failed ? '图片加载失败（鉴权或文件不可用）' : '加载中…'}
        </div>
      )}
      <figcaption className="mt-1 truncate text-[11px] text-muted">{caption}</figcaption>
    </figure>
  )
}

export function ReviewWorkbenchPage() {
  const showToast = useToast()
  const [tokenDraft, setTokenDraft] = useState(getAdminToken())
  const [meta, setMeta] = useState<ReviewMeta | null>(null)
  const [needAuth, setNeedAuth] = useState(false)
  const [tasks, setTasks] = useState<ReviewTaskSummary[]>([])
  const [activeTaskId, setActiveTaskId] = useState<string | null>(() => {
    // 支持从“活动收录管理”直接跳转到指定审核任务
    const route = getRoute()
    return route.pathname === '/admin/review' ? route.searchParams.get('task') : null
  })
  const [task, setTask] = useState<ReviewTaskDetail | null>(null)
  const [activeProductKey, setActiveProductKey] = useState<string | null>(null)
  const [product, setProduct] = useState<ProductDetail | null>(null)
  const [busy, setBusy] = useState(false)
  const [zoomSrc, setZoomSrc] = useState<{ src: string; label: string } | null>(null)
  const [showEvidence, setShowEvidence] = useState(true)
  const [editors, setEditors] = useState<Record<string, FieldEditorState>>({})
  const [createTaskId, setCreateTaskId] = useState('')
  const [corrections, setCorrections] = useState<Array<Record<string, unknown>> | null>(null)

  const loadMeta = useCallback(async () => {
    try {
      const m = await reviewApi.meta()
      setMeta(m)
      setNeedAuth(false)
      return true
    } catch {
      setNeedAuth(true)
      return false
    }
  }, [])

  const loadTasks = useCallback(async () => {
    try {
      const r = await reviewApi.listTasks()
      setTasks(r.tasks)
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载审核任务失败', 'error')
    }
  }, [showToast])

  const loadTask = useCallback(async (id: string) => {
    try {
      const t = await reviewApi.getTask(id)
      setTask(t)
      return t
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载审核任务失败', 'error')
      return null
    }
  }, [showToast])

  const loadProduct = useCallback(async (taskId: string, productKey: string) => {
    try {
      const p = await reviewApi.getProduct(taskId, productKey)
      setProduct(p)
      setEditors({})
      return p
    } catch (e) {
      showToast(e instanceof Error ? e.message : '加载商品失败', 'error')
      return null
    }
  }, [showToast])

  useEffect(() => {
    void (async () => {
      const ok = await loadMeta()
      if (ok) await loadTasks()
    })()
  }, [loadMeta, loadTasks])

  useEffect(() => {
    if (!activeTaskId) {
      setTask(null)
      setActiveProductKey(null)
      setProduct(null)
      return
    }
    void (async () => {
      const t = await loadTask(activeTaskId)
      const first = t?.products[0]?.product_key ?? null
      setActiveProductKey(first)
      if (first) await loadProduct(activeTaskId, first)
      else setProduct(null)
    })()
  }, [activeTaskId, loadTask, loadProduct])

  useEffect(() => {
    if (activeTaskId && activeProductKey) void loadProduct(activeTaskId, activeProductKey)
  }, [activeTaskId, activeProductKey, loadProduct])

  const run = useCallback(async (fn: () => Promise<void>, successMsg?: string) => {
    setBusy(true)
    try {
      await fn()
      if (successMsg) showToast(successMsg, 'success')
    } catch (e) {
      showToast(e instanceof Error ? e.message : '操作失败', 'error')
    } finally {
      setBusy(false)
    }
  }, [showToast])

  const refreshAll = useCallback(async () => {
    await loadTasks()
    if (activeTaskId) await loadTask(activeTaskId)
    if (activeTaskId && activeProductKey) await loadProduct(activeTaskId, activeProductKey)
  }, [activeTaskId, activeProductKey, loadTasks, loadTask, loadProduct])

  const submitToken = () => {
    setAdminToken(tokenDraft.trim())
    void (async () => {
      const ok = await loadMeta()
      if (ok) {
        showToast('管理员令牌已保存，服务端鉴权通过', 'success')
        await loadTasks()
      } else {
        showToast('令牌无效或后端不可用', 'error')
      }
    })()
  }

  const applyDecision = (field: ReviewField, decision: FieldDecision) =>
    run(async () => {
      if (!activeTaskId || !activeProductKey) return
      await reviewApi.saveFields(activeTaskId, activeProductKey, [decision])
      await refreshAll()
    }, '已保存并写入审计记录')

  const openEditor = (field: ReviewField) => {
    const current = product?.draft?.[field]
    setEditors((prev) => ({
      ...prev,
      [field]: {
        open: true,
        raw: current === null || current === undefined ? '' : formatValue(current),
        reason: '',
        category: 'other',
        evidence: '',
      },
    }))
  }

  const closeEditor = (field: ReviewField) =>
    setEditors((prev) => ({ ...prev, [field]: { ...prev[field], open: false } }))

  const submitEdit = (field: ReviewField) => {
    const editor = editors[field]
    if (!editor) return
    if (!editor.reason.trim()) {
      showToast('请填写修改原因（用于生成纠错数据）', 'error')
      return
    }
    void applyDecision(field, {
      field_name: field,
      action: 'revise',
      value: parseInput(editor.raw),
      reason: editor.reason.trim(),
      category: editor.category,
      evidence_reference: editor.evidence.trim() || undefined,
    })
  }

  const downloadCorrections = () =>
    run(async () => {
      const r = await reviewApi.exportCorrections(activeTaskId ?? undefined)
      setCorrections(r.corrections)
      const blob = new Blob([JSON.stringify(r.corrections, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `pindao-corrections-${activeTaskId ?? 'all'}.json`
      a.click()
      URL.revokeObjectURL(url)
    }, '纠错数据集已导出')

  const highRisk = useMemo(
    () => new Set<ReviewField>((product?.high_risk_fields ?? meta?.high_risk_fields ?? []) as ReviewField[]),
    [product, meta],
  )

  const lowRisk = useMemo(
    () => new Set<ReviewField>((product?.review_fields ?? []).filter((f) => !highRisk.has(f)) as ReviewField[]),
    [product, highRisk],
  )

  // 高风险字段确认进度（顶部进度条用）
  const highRiskProgress = useMemo<{ done: number; total: number; pct: number }>(() => {
    const hr = Array.from(highRisk)
    if (hr.length === 0) return { done: 0, total: 0, pct: 100 }
    let done = 0
    for (const f of hr) {
      const st = product?.field_states?.[f]?.status
      if (st === 'confirmed' || st === 'revised' || st === 'unverifiable') done++
    }
    return { done, total: hr.length, pct: Math.round((done / hr.length) * 100) }
  }, [highRisk, product])

  // 一键批量确认低风险字段（一次发多个 confirm decisions，后端写审计）
  const batchConfirmLowRisk = () =>
    run(async () => {
      if (!activeTaskId || !activeProductKey || !product) return
      const pending = Array.from(lowRisk).filter((f) => {
        const st = product.field_states?.[f]?.status
        return st === 'pending' || st === undefined
      })
      if (pending.length === 0) {
        showToast('低风险字段已全部确认', 'success')
        return
      }
      const decisions: FieldDecision[] = pending.map((f) => ({ field_name: f, action: 'confirm' }))
      await reviewApi.saveFields(activeTaskId, activeProductKey, decisions)
      await refreshAll()
    }, `已批量确认 ${lowRisk.size} 个低风险字段（写入审计记录）`)

  // 机器校验/质量问题的去重展示列表（failed 绝不能被当作已通过）
  // 改动 2：只展示与审核决策相关的提示（价格冲突、字段缺失、图片覆盖不全）；
  // 纯技术错误（字段类型错误等）不展示在审核界面，只进日志/诊断区。
  const qualityIssues = useMemo(() => {
    const q = product?.ai_quality
    if (!q) return [] as string[]
    const decisionRelevant: string[] = []
    if (q.machine_check_status === 'failed') decisionRelevant.push('机器校验未完全通过，请人工核对关键字段')
    for (const ve of q.validation_errors) {
      // 过滤纯技术错误（"field is not an object" 等），只保留审核相关提示
      if (/incomplete|coverage|no images|no extracted|conflict/i.test(ve)) {
        decisionRelevant.push(ve)
      }
    }
    for (const fe of q.field_errors) {
      if (/conflict|no supporting evidence|unverifiable/i.test(fe)) {
        decisionRelevant.push(fe)
      }
    }
    return Array.from(new Set(decisionRelevant))
  }, [product])

  if (needAuth) {
    return (
      <div className="mx-auto max-w-xl py-10">
        <Card className="p-6">
          <p className="font-serif text-sm italic text-sageDeep">Review Console</p>
          <h1 className="mt-2 font-serif text-2xl font-semibold tracking-tight text-bark">管理员审核工作台</h1>
          <p className="mt-3 text-sm leading-6 text-muted">
            该工作台直接读写正式后端审核接口，权限由服务端 <code className="rounded bg-cream px-1">X-Admin-Token</code> 校验。
            前端的管理员模式开关不作为权限依据。
          </p>
          <label className="mt-5 block">
            <span className="mb-1.5 block text-xs font-bold text-ink">管理员令牌</span>
            <input
              className={inputClass}
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              placeholder={`本地开发默认：${DEV_ADMIN_TOKEN}`}
            />
            <span className="mt-2 block text-xs leading-5 text-muted">
              本地开发可用默认测试令牌；生产必须通过后端环境变量 <code>PINDAO_ADMIN_TOKEN</code> 设置。
            </span>
          </label>
          <div className="mt-5 flex gap-2">
            <Button onClick={submitToken}>连接审核后端</Button>
            <Button variant="ghost" onClick={() => setTokenDraft(DEV_ADMIN_TOKEN)}>填入开发默认令牌</Button>
          </div>
        </Card>
      </div>
    )
  }

  return (
    <>
      <PageHeader
        eyebrow="Review Console · 阶段 3"
        title="管理员审核工作台"
        description="左侧为官方原始证据（图片 + JSON-LD），右侧为 AI 草稿与人工审核稿。所有修改以追加方式记录，发布使用审核稿而非未审 AI 结果。"
        action={
          meta?.dev_mode ? (
            <span className="rounded-full bg-warningSoft px-3 py-1.5 text-xs font-bold text-warning">开发态鉴权（仅本地）</span>
          ) : null
        }
      />

      {!meta && (
        <Card className="p-5 text-sm text-muted">正在连接审核后端… 若长时间无响应，请确认 FastAPI 已启动。</Card>
      )}

      {meta && (
        <div className="grid gap-5 lg:grid-cols-[300px_minmax(0,1fr)]">
          {/* 左：任务与商品导航 */}
          <div className="space-y-4">
            <Card className="p-4">
              <h2 className="text-sm font-bold text-ink">活动审核任务</h2>
              <div className="mt-3 space-y-2">
                {tasks.length ? tasks.map((t) => (
                  <button
                    key={t.review_task_id}
                    onClick={() => setActiveTaskId(t.review_task_id)}
                    className={cn(
                      'w-full rounded-xl border px-3 py-2.5 text-left transition',
                      activeTaskId === t.review_task_id
                        ? 'border-sage bg-sageSoft/50'
                        : 'border-linen bg-paper hover:border-sage/40',
                    )}
                  >
                    <p className="truncate text-sm font-bold text-ink">{t.title ?? t.review_task_id}</p>
                    <p className="mt-0.5 truncate text-xs text-muted">
                      {STATUS_LABEL[t.status] ?? t.status} · {t.approved_count}/{t.product_count} 已审
                      {t.published_version ? ` · v${t.published_version}` : ''}
                    </p>
                  </button>
                )) : <p className="text-xs text-muted">暂无审核任务。</p>}
              </div>
              <div className="mt-4 border-t border-linen pt-3">
                <p className="text-xs font-bold text-ink">从已完成采集创建审核任务</p>
                <input
                  className={`${inputClass} mt-2`}
                  value={createTaskId}
                  onChange={(e) => setCreateTaskId(e.target.value)}
                  placeholder="collection_task_id"
                />
                <Button
                  size="sm"
                  className="mt-2"
                  loading={busy}
                  onClick={() => run(async () => {
                    if (!createTaskId.trim()) return
                    const r = await reviewApi.createTask(createTaskId.trim())
                    setCreateTaskId('')
                    await loadTasks()
                    setActiveTaskId(r.review_task_id)
                  }, '审核任务已创建')}
                >
                  创建审核任务
                </Button>
              </div>
            </Card>

            {task && (
              <Card className="p-4">
                <h2 className="text-sm font-bold text-ink">商品（{task.products.length}）</h2>
                <div className="mt-3 space-y-2">
                  {task.products.map((p) => (
                    <button
                      key={p.product_key}
                      onClick={() => setActiveProductKey(p.product_key)}
                      className={cn(
                        'w-full rounded-xl border px-3 py-2 text-left transition',
                        activeProductKey === p.product_key
                          ? 'border-sage bg-sageSoft/50'
                          : 'border-linen bg-paper hover:border-sage/40',
                      )}
                    >
                      <p className="truncate text-sm font-semibold text-ink">{formatValue(p.name)}</p>
                      <p className="mt-0.5 text-xs text-muted">
                        {STATUS_LABEL[p.status] ?? p.status}
                        {p.conflict_count > 0 && ` · ${p.conflict_count} 处冲突`}
                        {p.needs_review_fields.length > 0 && ` · ${p.needs_review_fields.length} 字段待审`}
                      </p>
                    </button>
                  ))}
                </div>

                <div className="mt-4 space-y-2 border-t border-linen pt-3">
                  <p className="text-xs text-muted">活动状态：{STATUS_LABEL[task.status] ?? task.status}</p>
                  <Button size="sm" loading={busy} onClick={() => run(async () => {
                    await reviewApi.approveTask(task.review_task_id)
                    await refreshAll()
                  }, '活动已通过审核')}>批准活动</Button>
                  <Button size="sm" variant="secondary" loading={busy} onClick={() => run(async () => {
                    const reason = window.prompt('请输入驳回原因')
                    if (!reason) return
                    await reviewApi.rejectTask(task.review_task_id, reason)
                    await refreshAll()
                  }, '活动已驳回')}>驳回活动</Button>
                  <Button size="sm" variant="secondary" loading={busy} onClick={() => run(async () => {
                    const r = await reviewApi.publish(task.review_task_id)
                    await refreshAll()
                    showToast(`已发布 v${r.version}`, 'success')
                  })}>发布审核稿</Button>
                  <Button size="sm" variant="ghost" loading={busy} onClick={() => run(async () => {
                    await reviewApi.unpublish(task.review_task_id)
                    await refreshAll()
                  }, '已取消发布（历史版本保留）')}>取消发布</Button>
                  <Button size="sm" variant="ghost" loading={busy} onClick={downloadCorrections}>导出纠错数据集</Button>
                </div>
              </Card>
            )}
          </div>

          {/* 右：左右对照 */}
          <div>
            {!product && <EmptyState title="选择商品开始审核" description="左侧选择活动与商品后，此处显示官方证据与 AI 草稿对照。" />}
            {product && activeTaskId && (
              <div className="space-y-4">
                <Card className="p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-ink px-2.5 py-1 text-xs font-bold text-cream">
                      {STATUS_LABEL[product.status] ?? product.status}
                    </span>
                    <span className="text-xs text-muted">模型：{product.ai_model ?? '—'} · Prompt：{product.ai_prompt_version ?? '—'}</span>
                    {product.ai_changed_since_snapshot && (
                      <span className="rounded-full bg-warningSoft px-2 py-1 text-xs font-bold text-warning">AI 已重新解析（人工稿未被覆盖）</span>
                    )}
                  </div>
                  <p className="mt-2 text-sm font-bold text-ink">{formatValue(product.draft?.name)}</p>
                  <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted">
                    <span>参考价：{formatValue(product.draft?.price_krw)} KRW</span>
                    {product.detail_page_url && (
                      <a
                        className="text-primary underline"
                        href={product.detail_page_url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        打开官方商品页 ↗
                      </a>
                    )}
                  </div>

                  {/* 改动 2：高风险字段确认进度条（全部确认后才能批准发布） */}
                  <div className="mt-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold text-ink">高风险字段确认进度</span>
                      <span className="text-muted">{String(highRiskProgress.done)} / {String(highRiskProgress.total)} 已确认</span>
                    </div>
                    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-cream">
                      <div
                        className={cn(
                          'h-full rounded-full transition-all',
                          highRiskProgress.pct === 100 ? 'bg-success' : 'bg-warning',
                        )}
                        style={{ width: `${highRiskProgress.pct}%` }}
                      />
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      {highRiskProgress.pct === 100
                        ? '高风险字段已全部确认，可以批准发布。'
                        : '高风险字段（价格 / 随机规则 / 套装组成 / 展示款式）需逐个确认，全部完成后才能发布。'}
                    </p>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" loading={busy} onClick={batchConfirmLowRisk}>
                      一键批量确认低风险字段（{lowRisk.size}）
                    </Button>
                    <Button size="sm" variant="secondary" loading={busy} onClick={() => run(async () => {
                      await reviewApi.approveProduct(activeTaskId, product.product_key)
                      await refreshAll()
                    }, '商品已通过审核')}>通过该商品</Button>
                    <Button size="sm" variant="secondary" loading={busy} onClick={() => run(async () => {
                      const reason = window.prompt('请输入驳回原因')
                      if (!reason) return
                      await reviewApi.rejectProduct(activeTaskId, product.product_key, reason)
                      await refreshAll()
                    }, '商品已驳回')}>驳回该商品</Button>
                  </div>
                </Card>

                <div className="grid gap-4 xl:grid-cols-2">
                  {/* 左侧：官方原始证据 + 内嵌商品页 */}
                  <div className="space-y-4">
                    {/* 分屏布局：iframe 内嵌官方商品页（禁止 iframe 时降级为证据查看器） */}
                    {product.detail_page_url && (
                      <Card className="p-4">
                        <div className="flex items-center justify-between">
                          <h3 className="text-sm font-bold text-ink">官方商品页（内嵌对照）</h3>
                          <a
                            className="text-xs text-primary underline"
                            href={product.detail_page_url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            新窗口打开 ↗
                          </a>
                        </div>
                        <div className="mt-2 h-[420px] overflow-hidden rounded-lg border border-cream bg-white">
                          <iframe
                            src={product.detail_page_url}
                            className="h-full w-full"
                            title="官方商品页"
                            sandbox="allow-same-origin allow-scripts"
                          />
                        </div>
                      </Card>
                    )}

                    <Card className="p-4">
                      <h3 className="text-sm font-bold text-ink">官方详情原图（只读）</h3>
                      <div className="mt-3 max-h-[420px] space-y-3 overflow-y-auto pr-1">
                        {product.images.length ? product.images.map((img) => {
                          const src = imageUrl(activeTaskId, product.product_key, img.index)
                          return (
                            <EvidenceImage
                              key={img.index}
                              path={src}
                              label={`图片 #${img.index}`}
                              caption={`#${img.index} · ${img.width}×${img.height} · sha256 ${img.sha256?.slice(0, 12) ?? '—'}`}
                              onZoom={(url, label) => setZoomSrc({ src: url, label })}
                            />
                          )
                        }) : <p className="text-xs text-muted">无采集图片。</p>}
                      </div>
                    </Card>

                    <Card className="p-4">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold text-ink">JSON-LD 原始证据</h3>
                        <Button size="sm" variant="ghost" onClick={() => setShowEvidence((v) => !v)}>
                          {showEvidence ? '收起' : '展开'}
                        </Button>
                      </div>
                      {showEvidence && (
                        <pre className="mt-2 max-h-72 overflow-auto rounded-xl bg-cream p-3 text-[11px] leading-5 text-bark">
{product.html_evidence ? JSON.stringify(product.html_evidence, null, 2) : '无 JSON-LD 证据'}
                        </pre>
                      )}
                    </Card>
                  </div>

                  {/* 右侧：AI 草稿 / 人工审核稿 */}
                  <div className="space-y-4">
                    {qualityIssues.length > 0 && (
                      <Card className="border border-danger/30 bg-dangerSoft/40 p-4">
                        <h3 className="text-sm font-bold text-danger">
                          机器校验未通过 / 数据质量问题
                        </h3>
                        <p className="mt-1 text-xs leading-5 text-muted">
                          机器校验失败不等于人工已通过；以下问题需人工核对后才能批准发布。
                        </p>
                        <ul className="mt-2 space-y-1 text-xs leading-5 text-danger">
                          {qualityIssues.map((issue, i) => (
                            <li key={`q-${i}`}>{issue}</li>
                          ))}
                        </ul>
                      </Card>
                    )}

                    <Card className="p-4">
                      <h3 className="text-sm font-bold text-ink">字段审核</h3>
                      <p className="mt-1 text-xs leading-5 text-muted">
                        高风险字段（价格 / 随机属性 / 套装组成 / 展示款式）必须逐个人工确认；低风险字段（名称 / 材质尺寸）可用上方「一键批量确认」。
                      </p>
                      <div className="mt-3 space-y-3">
                        {product.review_fields.map((field) => {
                          const state = product.field_states?.[field] ?? { status: 'pending' as const }
                          const aiVal = product.ai_snapshot?.[field]?.value
                          const draftVal = product.draft?.[field]
                          const editor = editors[field]
                          return (
                            <div key={field} className="rounded-xl border border-linen p-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-ink">{FIELD_LABELS[field]}</span>
                                {highRisk.has(field) && (
                                  <span className="rounded-full bg-dangerSoft px-2 py-0.5 text-[10px] font-bold text-danger">高风险</span>
                                )}
                                <span className={cn(
                                  'rounded-full px-2 py-0.5 text-[10px] font-bold',
                                  state.status === 'pending' ? 'bg-warningSoft text-warning'
                                    : state.status === 'revised' ? 'bg-sageSoft text-sageDeep'
                                      : state.status === 'unverifiable' ? 'bg-cream text-muted'
                                        : 'bg-successSoft text-success',
                                )}>{STATUS_LABEL[state.status] ?? state.status}</span>
                              </div>
                              <div className="mt-2 grid gap-1 text-xs">
                                <p className="text-muted">AI 原值：<span className="text-bark">{formatValue(aiVal)}</span></p>
                                {/* M1.1 修复 A：重新解析后显示最新 AI 值（不覆盖人工稿） */}
                                {product.latest_ai?.[field]?.value != null &&
                                  product.latest_ai[field].value !== aiVal && (
                                  <p className="text-sageDeep">
                                    最新 AI 值（重新解析）：<span className="font-semibold">{formatValue(product.latest_ai[field].value)}</span>
                                  </p>
                                )}
                                <p className="text-muted">审核稿：<span className="font-semibold text-ink">{formatValue(draftVal)}</span></p>
                                {product.ai_snapshot?.[field]?.evidence && (
                                  <p className="text-muted">证据：<span className="text-muted">{product.ai_snapshot[field].evidence}</span></p>
                                )}
                              </div>
                              <div className="mt-2 flex flex-wrap gap-2">
                                <Button size="sm" variant="secondary" loading={busy}
                                  onClick={() => applyDecision(field, { field_name: field, action: 'confirm' })}>确认正确</Button>
                                <Button size="sm" variant="ghost" onClick={() => openEditor(field)}>修改</Button>
                                <Button size="sm" variant="ghost" loading={busy}
                                  onClick={() => applyDecision(field, {
                                    field_name: field, action: 'unverifiable',
                                    reason: '证据不足，无法核实', category: 'evidence_missing',
                                  })}>无法核实</Button>
                              </div>

                              {editor?.open && (
                                <div className="mt-3 rounded-lg bg-cream p-3">
                                  <label className="block">
                                    <span className="mb-1 block text-[11px] font-bold text-ink">修正后的值（支持 JSON）</span>
                                    <textarea
                                      className={`${textareaClass} min-h-16`}
                                      value={editor.raw}
                                      onChange={(e) => setEditors((prev) => ({ ...prev, [field]: { ...prev[field], raw: e.target.value } }))}
                                    />
                                  </label>
                                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                                    <label className="block">
                                      <span className="mb-1 block text-[11px] font-bold text-ink">纠错原因分类</span>
                                      <select
                                        className={inputClass}
                                        value={editor.category}
                                        onChange={(e) => setEditors((prev) => ({ ...prev, [field]: { ...prev[field], category: e.target.value } }))}
                                      >
                                        {(meta?.correction_categories ?? []).map((c) => (
                                          <option key={c} value={c}>{CATEGORY_LABELS[c] ?? c}</option>
                                        ))}
                                      </select>
                                    </label>
                                    <label className="block">
                                      <span className="mb-1 block text-[11px] font-bold text-ink">证据引用（可选）</span>
                                      <input
                                        className={inputClass}
                                        value={editor.evidence}
                                        onChange={(e) => setEditors((prev) => ({ ...prev, [field]: { ...prev[field], evidence: e.target.value } }))}
                                        placeholder="例如 详情图#2 / jsonld.hasVariant"
                                      />
                                    </label>
                                  </div>
                                  <label className="mt-2 block">
                                    <span className="mb-1 block text-[11px] font-bold text-ink">修改原因（必填，进入纠错数据集）</span>
                                    <textarea
                                      className={`${textareaClass} min-h-16`}
                                      value={editor.reason}
                                      onChange={(e) => setEditors((prev) => ({ ...prev, [field]: { ...prev[field], reason: e.target.value } }))}
                                      placeholder="例如：官方页面价格实为 15500，AI 误读为 15000。"
                                    />
                                  </label>
                                  <div className="mt-2 flex justify-end gap-2">
                                    <Button size="sm" variant="ghost" onClick={() => closeEditor(field)}>取消</Button>
                                    <Button size="sm" loading={busy} onClick={() => submitEdit(field)}>保存修改</Button>
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </Card>

                    {product.conflicts.length > 0 && (
                      <Card className="p-4">
                        <h3 className="text-sm font-bold text-ink">冲突与风险提示</h3>
                        <ul className="mt-2 space-y-2">
                          {product.conflicts.map((c, i) => (
                            <li key={i} className="rounded-xl bg-warningSoft/70 p-3 text-xs leading-5 text-warning">
                              <span className="font-bold">{String(c.field ?? '')}</span>
                              {' · 模型值：'}{formatValue(c.model_value)}
                              <br />
                              {'HTML 值：'}{formatValue(c.html_value)}
                              {c.reason ? <><br />{'原因：'}{String(c.reason)}</> : null}
                            </li>
                          ))}
                        </ul>
                      </Card>
                    )}

                    <Card className="p-4">
                      <h3 className="text-sm font-bold text-ink">修订与审计历史（{product.revisions.length}）</h3>
                      <div className="mt-2 max-h-72 space-y-2 overflow-y-auto pr-1">
                        {product.revisions.length ? [...product.revisions].reverse().map((r) => (
                          <div key={r.id} className="rounded-xl border border-linen p-3 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-ink">{FIELD_LABELS[r.field_name as ReviewField] ?? r.field_name}</span>
                              <span className="rounded-full bg-cream px-2 py-0.5 font-bold text-muted">{STATUS_LABEL[r.action] ?? r.action}</span>
                              <span className="text-muted">{r.reviewer_id}</span>
                              <span className="text-muted">{r.created_at ? formatFullDateTime(r.created_at) : ''}</span>
                            </div>
                            <p className="mt-1 text-muted">
                              原值：{formatValue(r.ai_original_value)} → 修改前：{formatValue(r.previous_value)} → 修改后：{formatValue(r.revised_value)}
                            </p>
                            {r.correction_reason && <p className="mt-1 text-muted">原因：{r.correction_reason}</p>}
                            <p className="mt-1 text-[11px] text-muted/60">
                              {r.model ?? '—'} · {r.prompt_version ?? '—'} {r.correction_category ? `· ${CATEGORY_LABELS[r.correction_category] ?? r.correction_category}` : ''}
                            </p>
                          </div>
                        )) : <p className="text-xs text-muted">暂无修订记录。</p>}
                      </div>
                    </Card>

                    {corrections && (
                      <Card className="p-4">
                        <h3 className="text-sm font-bold text-ink">纠错数据集（{corrections.length}）</h3>
                        <pre className="mt-2 max-h-56 overflow-auto rounded-xl bg-cream p-3 text-[11px] leading-5 text-bark">
{JSON.stringify(corrections, null, 2)}
                        </pre>
                      </Card>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {zoomSrc && (
        <div
          className="fixed inset-0 z-[90] grid place-items-center bg-ink/70 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setZoomSrc(null)}
        >
          <div className="max-h-full w-full max-w-3xl overflow-auto rounded-2xl bg-white p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-ink">{zoomSrc.label}</span>
              <Button size="sm" variant="ghost" onClick={() => setZoomSrc(null)}>关闭</Button>
            </div>
            <img src={zoomSrc.src} alt={zoomSrc.label} className="w-full" />
          </div>
        </div>
      )}
    </>
  )
}
