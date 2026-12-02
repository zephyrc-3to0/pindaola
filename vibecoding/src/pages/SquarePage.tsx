import { useEffect, useMemo, useState } from 'react'
import { Button, Card, EmptyState, PageHeader, cn, inputClass } from '../components/UI'
import { GroupCover } from '../components/GroupCover'
import { useToast } from '../components/Toast'
import { useAppStore } from '../store'
import { eventPath, formatDateTime, groupPath, navigate } from '../utils'
import { eventsOf, filterGroupsByName, groupOf, groupsOf, posterEventsOf, productCategoriesOf } from '../lib/catalog'
import {
  SubmissionApiError,
  fetchSavedSubmissions,
  loadSavedSubmissionIds,
  submissionStatusLabel,
  submitOfficialEvent,
  type SubmissionRecord,
} from '../lib/submissionApi'

/**
 * 拼车广场首页。
 * 页面结构自上而下：海报轮播（第一张是网站简介，其后是热门活动） → 艺人团体目录（团名搜索 + 团体卡片）。
 * 活动海报点击后直接进入该活动的拼车页；团体主页从下方团体目录进入。
 */
const submissionTone = (status: string) => {
  if (status === 'failed') return 'bg-dangerSoft text-danger'
  if (status === 'rejected') return 'bg-linen text-muted'
  if (status === 'published') return 'bg-sageSoft text-sageDeep'
  return 'bg-terracottaSoft text-barkDark'
}

export function SquarePage({ initialQuery = '' }: { initialQuery?: string }) {
  const { data } = useAppStore()
  const showToast = useToast()
  const [query, setQuery] = useState(initialQuery)
  const [slideIndex, setSlideIndex] = useState(0)
  const [requestOpen, setRequestOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submissions, setSubmissions] = useState<SubmissionRecord[]>([])
  const [submissionError, setSubmissionError] = useState('')
  const [request, setRequest] = useState({ url: '', eventName: '', groupId: '', note: '' })

  const groups = groupsOf(data)
  const events = eventsOf(data)

  const posters = useMemo(() => posterEventsOf(events), [events])

  // 轮播第一张固定是网站简介，其后依次是热门活动海报
  const slideCount = posters.length + 1

  // 从团体主页返回时，URL 上的搜索词需要同步回搜索框
  useEffect(() => {
    setQuery(initialQuery)
  }, [initialQuery])

  // 投稿记录以服务端为准：本地只保存编号；页面可见时轮询真实任务状态，
  // 不使用前端计时器模拟状态变化。
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const rows = await fetchSavedSubmissions()
        if (!cancelled) {
          setSubmissions(rows)
          setSubmissionError('')
        }
      } catch {
        if (!cancelled) setSubmissionError('暂时无法从服务端读取历史投稿记录。')
      }
    }
    void load()
    if (!loadSavedSubmissionIds().length) {
      return () => { cancelled = true }
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, 10000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  const matchedGroups = useMemo(() => filterGroupsByName(groups, query), [groups, query])

  const activeSlide = Math.min(slideIndex, slideCount - 1)

  const showPrevSlide = () => {
    setSlideIndex((current) => (current - 1 + slideCount) % slideCount)
  }

  const showNextSlide = () => {
    setSlideIndex((current) => (current + 1) % slideCount)
  }

  const openEventRequest = () => {
    const onlyMatch = matchedGroups.length === 1 ? matchedGroups[0] : undefined
    setRequest({
      url: '',
      eventName: '',
      groupId: onlyMatch?.id ?? '',
      note: '',
    })
    setRequestOpen(true)
  }

  const submitRequest = async () => {
    const url = request.url.trim()
    if (!url) {
      showToast('请填写官方活动链接。', 'error')
      return
    }
    setSubmitting(true)
    try {
      const group = groups.find((item) => item.id === request.groupId)
      const result = await submitOfficialEvent({
        url,
        eventName: request.eventName,
        groupName: group?.name,
        note: request.note,
      })
      showToast(result.message, 'success')
      setSubmissions((current) => [
        result,
        ...current.filter((item) => item.submission_id !== result.submission_id),
      ])
      setSubmissionError('')
      setRequestOpen(false)
    } catch (error) {
      const message = error instanceof SubmissionApiError
        ? `${error.message}${error.retryAfter ? `（约 ${error.retryAfter} 秒后可重试）` : ''}`
        : '投稿失败，请稍后重试。'
      showToast(message, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <section className="mb-9" aria-label="首页海报轮播" aria-roledescription="轮播">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="font-serif text-sm italic text-sageDeep">Hot Events</p>
            <h2 className="mt-2 font-serif text-2xl font-semibold tracking-tight text-bark sm:text-3xl">近期热门活动</h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={showPrevSlide}
              aria-label="上一张海报"
              className="grid h-10 w-10 place-items-center rounded-full border border-linen bg-white text-muted shadow-card transition-colors duration-300 hover:bg-linen hover:text-bark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            >
              <span aria-hidden="true">‹</span>
            </button>
            <span className="min-w-14 text-center text-xs font-semibold text-muted" data-testid="slide-counter">
              {activeSlide + 1} / {slideCount}
            </span>
            <button
              type="button"
              onClick={showNextSlide}
              aria-label="下一张海报"
              className="grid h-10 w-10 place-items-center rounded-full border border-linen bg-white text-muted shadow-card transition-colors duration-300 hover:bg-linen hover:text-bark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            >
              <span aria-hidden="true">›</span>
            </button>
          </div>
        </div>

        <div className="overflow-hidden rounded-[2rem] border border-linen shadow-card">
          <div
            className="flex transition-transform duration-500 ease-out"
            style={{ transform: `translateX(-${activeSlide * 100}%)` }}
          >
            {/* 第一张：网站简介海报（沿用原简介的标题与文案） */}
            <div
              className="relative flex min-h-[260px] w-full flex-none flex-col justify-center overflow-hidden bg-hero px-6 py-10 text-left sm:min-h-[320px] sm:px-10"
              data-testid="intro-poster"
            >
              <div className="hero-grid absolute inset-0 opacity-70" aria-hidden="true" />
              <div className="relative max-w-2xl">
                <p className="mb-3 font-serif text-sm italic text-sageDeep">一起喜欢，也一起出发</p>
                <h3 className="text-balance font-serif text-3xl font-semibold leading-tight tracking-[-0.02em] text-bark sm:text-5xl">找到合适的活动，<br className="hidden sm:block" />和同好搭一辆车。</h3>
                <p className="mt-4 max-w-xl text-pretty text-sm leading-7 text-muted sm:text-base">按团体与活动浏览正在招募的周边拼车，选好商品或成员位置后完成模拟支付，拼成后进入专属群聊。</p>
              </div>
            </div>

            {posters.map((event) => {
              const group = groupOf(data, event.groupId)
              const categories = productCategoriesOf(data, event.id)
              return (
                <button
                  key={event.id}
                  type="button"
                  data-testid="poster"
                  data-event-id={event.id}
                  data-group-id={event.groupId}
                  aria-label={`${event.bannerTitle ?? event.name}，所属团体 ${group?.name ?? ''}，官方下单截止 ${formatDateTime(event.orderDeadline)}，进入活动拼车页`}
                  onClick={() => navigate(eventPath(event.groupId, event.id, query))}
                  className="relative flex min-h-[260px] w-full flex-none flex-col justify-end overflow-hidden p-6 text-left sm:min-h-[320px] sm:p-10"
                  style={{ backgroundImage: 'linear-gradient(135deg, #F5EDE2 0%, #E9E0D4 100%)' }}
                >
                  <span className="pointer-events-none absolute -right-16 -top-20 h-64 w-64 rounded-full bg-sage/15" aria-hidden="true" />
                  <span className="pointer-events-none absolute -bottom-24 -left-12 h-56 w-56 rounded-full bg-terracotta/20" aria-hidden="true" />
                  <span className="relative">
                    <span className="inline-flex w-fit items-center gap-2 rounded-full bg-white/70 px-3 py-1 text-[11px] font-semibold text-bark">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: group?.color ?? '#8B9D77' }} aria-hidden="true" />
                      {group?.name ?? '团体'}
                    </span>
                    <span className="mt-4 block text-balance font-serif text-2xl font-semibold leading-tight tracking-tight text-bark sm:text-4xl">
                      {event.bannerTitle ?? event.name}
                    </span>
                    <span className="mt-3 block max-w-2xl text-sm leading-6 text-muted">
                      {event.bannerSubtitle ?? group?.description ?? ''}
                    </span>
                    <span className="mt-5 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="rounded-full bg-white/60 px-2.5 py-1 font-medium text-bark/80">{categories.join(' / ') || '周边'}</span>
                      <span className="rounded-full bg-white/60 px-2.5 py-1 font-medium text-bark/80">{formatDateTime(event.orderDeadline)} 官方下单截止</span>
                      <span className="font-semibold text-sageDeep">进入活动拼车页 →</span>
                    </span>
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button
            type="button"
            onClick={() => setSlideIndex(0)}
            aria-label="切换到第 1 张海报：网站简介"
            aria-current={activeSlide === 0}
            className={cn(
              'h-2.5 rounded-full transition-colors duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/60',
              activeSlide === 0 ? 'w-7 bg-sage' : 'w-2.5 bg-linen hover:bg-sage/40',
            )}
          />
          {posters.map((event, index) => (
            <button
              key={event.id}
              type="button"
              onClick={() => setSlideIndex(index + 1)}
              aria-label={`切换到第 ${index + 2} 张海报：${event.name}`}
              aria-current={activeSlide === index + 1}
              className={cn(
                'h-2.5 rounded-full transition-colors duration-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/60',
                activeSlide === index + 1 ? 'w-7 bg-sage' : 'w-2.5 bg-linen hover:bg-sage/40',
              )}
            />
          ))}
        </div>
      </section>

      <PageHeader
        eyebrow="Artist Groups"
        title="艺人团体目录"
        description={`当前共有 ${groups.length} 个团体、${events.length} 个活动。示例数据仅用于演示，不代表真实活动信息。`}
      />

      <section className="mb-6 rounded-[2rem] border border-linen bg-linen/40 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-2xl">
            <p className="font-serif text-sm italic text-sageDeep">Official Event</p>
            <h3 className="mt-1 font-serif text-lg font-semibold text-bark">没找到想拼的官方活动？</h3>
            <p className="mt-1 text-sm leading-6 text-muted">
              提交官方活动链接后，管理员会在「活动收录管理」中受理并启动官方采集与 AI 解析。
              投稿会保存到服务端，刷新页面后仍可查看处理进度。
            </p>
          </div>
          <Button onClick={openEventRequest}>投稿官方活动链接</Button>
        </div>
      </section>

      {submissions.length > 0 && (
        <Card className="mb-6 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-serif text-base font-semibold text-bark">我的活动投稿</h3>
            <span className="text-xs text-muted">共 {submissions.length} 条 · 状态以服务端为准</span>
          </div>
          <ul className="mt-3 space-y-2">
            {submissions.map((item) => {
              const publishedEvent = item.published_event_id
                ? events.find((event) => event.id === item.published_event_id)
                : undefined
              return (
              <li key={item.submission_id} className="rounded-2xl border border-linen bg-white px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-bold', submissionTone(item.status))}>
                    {submissionStatusLabel(item.status)}
                  </span>
                  <span className="font-mono text-xs text-muted">{item.submission_id}</span>
                  <span className="text-xs text-muted">
                    {item.created_at ? formatDateTime(item.created_at) : '时间未知'}
                  </span>
                </div>
                <p className="mt-1 break-all text-sm font-semibold text-bark">
                  {item.event_name || item.source_url}
                </p>
                <p className="mt-0.5 break-all text-xs text-muted">{item.source_url}</p>
                <p className="mt-0.5 text-[11px] text-muted" data-testid="submission-updated-at">
                  {item.updated_at ? `最近更新：${formatDateTime(item.updated_at)}` : '等待服务端更新'}
                </p>
                {item.status_detail && (
                  <p className="mt-1 text-xs leading-5 text-sageDeep">{item.status_detail}</p>
                )}
                {item.status === 'published' && (
                  <p className="mt-1 text-xs leading-5 text-sageDeep">
                    已发布。
                    {publishedEvent ? (
                      <button
                        type="button"
                        className="ml-1 font-bold underline underline-offset-2"
                        onClick={() => navigate(eventPath(publishedEvent.groupId, publishedEvent.id))}
                      >
                        查看活动 →
                      </button>
                    ) : '可在上方活动目录中查看。'}
                  </p>
                )}
                {item.error && <p className="mt-1 text-xs leading-5 text-danger">失败原因：{item.error}</p>}
                {item.reject_reason && <p className="mt-1 text-xs leading-5 text-muted">拒绝原因：{item.reject_reason}</p>}
              </li>
              )
            })}
          </ul>
        </Card>
      )}

      {submissionError && (
        <p className="mb-6 rounded-2xl border border-warning/20 bg-warningSoft px-4 py-3 text-xs text-warning">{submissionError}</p>
      )}

      <div className="mb-6 max-w-md">
        <label className="block">
          <span className="sr-only">搜索团体名称</span>
          <input
            className={inputClass}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索团体名称，例如 NCT DREAM"
            type="search"
            data-testid="group-search"
          />
        </label>
        <p className="mt-2 text-xs text-muted" data-testid="group-search-summary">
          {query.trim() ? `匹配到 ${matchedGroups.length} 个团体` : `共 ${groups.length} 个团体`}
        </p>
      </div>

      {matchedGroups.length ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {matchedGroups.map((group) => {
            const groupEvents = events.filter((event) => event.groupId === group.id)
            const carpoolCount = data.carpools.filter((carpool) => carpool.groupId === group.id && carpool.status === 'recruiting').length
            return (
              <button
                key={group.id}
                type="button"
                data-testid="group-card"
                data-group-id={group.id}
                onClick={() => navigate(groupPath(group.id, undefined, query))}
                className="group flex flex-col overflow-hidden rounded-[1.75rem] border border-linen bg-paper text-left shadow-card transition-colors duration-300 hover:bg-linen/30 hover:shadow-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              >
                <GroupCover group={group} className="h-32 w-full" />
                <span className="flex flex-1 flex-col p-5">
                  <span className="truncate font-serif text-base font-semibold text-bark transition-colors duration-300 group-hover:text-sageDeep">{group.name}</span>
                  <span className="mt-1.5 text-xs text-muted">
                    {groupEvents.length} 个活动 · {group.memberCount} 位成员
                  </span>
                  <span className="mt-1 text-xs text-muted">{carpoolCount} 辆正在招募</span>
                  <span className="mt-4 text-xs font-semibold text-sageDeep">进入团体主页 →</span>
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <EmptyState
          title="没有找到相关团体"
          description="换一个团名关键词试试，或者清除搜索浏览全部团体目录。"
          action={(
            <div className="flex flex-wrap justify-center gap-2">
              <Button variant="secondary" onClick={() => setQuery('')}>清除搜索</Button>
              <Button onClick={openEventRequest}>申请收录活动</Button>
            </div>
          )}
        />
      )}

      {requestOpen && (
        <div className="fixed inset-0 z-[80] grid place-items-center bg-bark/30 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="event-request-title">
          <Card className="modal-enter w-full max-w-lg p-6 shadow-float">
            <h2 id="event-request-title" className="font-serif text-xl font-semibold text-bark">申请收录活动</h2>
            <p className="mt-2 text-sm leading-6 text-muted">
              提交官方活动链接后由管理员受理，不会立即启动高成本 AI 采集。受理与处理进度可在本页「我的活动投稿」中查看。
            </p>
            <div className="mt-5 space-y-4">
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-bark">
                  官方活动链接 <span className="text-danger">*</span>
                </span>
                <input
                  className={inputClass}
                  value={request.url}
                  onChange={(event) => setRequest((current) => ({ ...current, url: event.target.value }))}
                  placeholder="https://x.com/... 或官方商城活动分类页"
                  inputMode="url"
                  autoComplete="off"
                  maxLength={2000}
                  data-testid="submit-event-url"
                />
                <span className="mt-1 block text-[11px] leading-5 text-muted">
                  仅支持 HTTPS 官方来源（SM/YG/JYP/HYBE/STARSHIP/CUBE/FNC/RBW/KQ/PLAVE 等官方商城、X / Weverse 官方账号等）；不支持的网站会被服务端拒绝。
                </span>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-bark">活动名称（选填）</span>
                <input className={inputClass} value={request.eventName} onChange={(event) => setRequest((current) => ({ ...current, eventName: event.target.value }))} maxLength={60} />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-bark">所属团体（选填）</span>
                <select className={inputClass} value={request.groupId} onChange={(event) => setRequest((current) => ({ ...current, groupId: event.target.value }))}>
                  <option value="">不指定团体</option>
                  {groups.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
                </select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-bark">补充说明（选填）</span>
                <textarea className={`${inputClass} min-h-24 resize-y py-3 leading-6`} value={request.note} onChange={(event) => setRequest((current) => ({ ...current, note: event.target.value }))} maxLength={300} placeholder="可填写活动页面说明、需要补充的商城链接等" />
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setRequestOpen(false)} disabled={submitting}>取消</Button>
              <Button onClick={() => void submitRequest()} disabled={submitting}>
                {submitting ? '提交中…' : '提交申请'}
              </Button>
            </div>
          </Card>
        </div>
      )}
    </>
  )
}
