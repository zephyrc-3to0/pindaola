import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Card, EmptyState, PageHeader, cn } from '../components/UI'
import { GroupCover } from '../components/GroupCover'
import { useAppStore } from '../store'
import { eventPath, formatDateTime, navigate, squarePath } from '../utils'
import { eventsOf, groupOf, membersOf, productCategoriesOf } from '../lib/catalog'

/**
 * 团体主页。
 * 展示团名、封面与该团体的活动列表；从首页海报进入时会定位并高亮对应活动卡片。
 * 页面提供「返回拼车广场」入口，返回时保留来源页面的团名搜索词。
 */
export function GroupPage({
  groupId,
  focusEventId,
  backQuery = '',
}: {
  groupId: string
  focusEventId?: string
  backQuery?: string
}) {
  const { data } = useAppStore()
  const group = groupOf(data, groupId)
  const groupEvents = useMemo(() => eventsOf(data, groupId), [data, groupId])
  const members = useMemo(() => membersOf(data, groupId), [data, groupId])
  const [focusId, setFocusId] = useState(focusEventId ?? '')
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({})

  // 定位到指定活动：等页面首帧渲染完再滚动，避免被路由的「回到顶部」覆盖
  useEffect(() => {
    setFocusId(focusEventId ?? '')
    if (!focusEventId) return
    const timer = setTimeout(() => {
      const node = cardRefs.current[focusEventId]
      if (node && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
    }, 0)
    return () => clearTimeout(timer)
  }, [focusEventId])

  if (!group) {
    return (
      <EmptyState
        title="没有找到这个团体"
        description="团体可能已被移除，返回拼车广场重新选择其他团体。"
        action={<Button onClick={() => navigate(squarePath(backQuery))}>返回拼车广场</Button>}
      />
    )
  }

  const carpoolCount = data.carpools.filter((carpool) => carpool.groupId === group.id && carpool.status === 'recruiting').length

  return (
    <>
      <button
        className="mb-5 inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-muted transition hover:bg-white hover:text-ink focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60"
        onClick={() => navigate(squarePath(backQuery))}
      >
        <span aria-hidden="true">←</span> 返回拼车广场
      </button>

      <Card className="mb-8 overflow-hidden">
        <GroupCover group={group} className="h-40 w-full sm:h-56" />
        <div className="flex flex-col gap-5 p-5 sm:flex-row sm:items-end sm:justify-between sm:p-7">
          <div className="max-w-2xl">
            <h1 className="text-balance font-serif text-3xl font-semibold tracking-tight text-bark sm:text-4xl">{group.name}</h1>
            <p className="mt-3 text-sm leading-7 text-muted">{group.description}</p>
          </div>
          <div className="flex flex-none items-center gap-6">
            <div className="text-center">
              <p className="text-2xl font-semibold text-bark">{groupEvents.length}</p>
              <p className="mt-0.5 text-[11px] text-muted">个活动</p>
            </div>
            <div className="text-center">
              <p className="text-2xl font-semibold text-bark">{group.memberCount}</p>
              <p className="mt-0.5 text-[11px] text-muted">位成员</p>
            </div>
            <div className="text-center">
              <p className="text-2xl font-semibold text-bark">{carpoolCount}</p>
              <p className="mt-0.5 text-[11px] text-muted">辆招募中</p>
            </div>
          </div>
        </div>
      </Card>

      <PageHeader
        eyebrow="Events"
        title={`${group.name} 的活动`}
        description="点击活动进入该活动的拼车页，查看正在招募的拼车并参与。"
      />

      <section className="mb-9" aria-label={`${group.name} 的成员`}>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="font-serif text-sm italic text-sageDeep">Members</p>
            <h2 className="mt-2 text-2xl font-bold tracking-tight text-ink">团体成员</h2>
          </div>
          <p className="text-xs text-muted">共 {members.length} 位成员 · 凑套时按此名单开放成员位置</p>
        </div>
        {members.length ? (
          <>
            <div className="flex flex-wrap gap-2">
              {members.map((member) => (
                <span
                  key={member.id}
                  data-testid="group-member"
                  data-member-id={member.id}
                  className="rounded-full border border-sage/30 bg-white px-3 py-1.5 text-xs font-bold text-sageDeep shadow-sm"
                >
                  {member.name}
                </span>
              ))}
            </div>
            {group.source && (
              <p className="mt-3 text-[11px] leading-5 text-muted">官方资料来源：{group.source}</p>
            )}
          </>
        ) : (
          <p className="rounded-xl border border-dashed border-linen px-4 py-6 text-center text-xs text-muted">该团体还没有录入成员名单。</p>
        )}
      </section>

      {groupEvents.length ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {groupEvents.map((event) => {
            const focused = focusId === event.id
            const categories = productCategoriesOf(data, event.id)
            const eventCarpools = data.carpools.filter((carpool) => carpool.eventId === event.id)
            return (
              <div
                key={event.id}
                ref={(node) => { cardRefs.current[event.id] = node }}
                data-testid="group-event"
                data-event-id={event.id}
                data-focused={focused ? 'true' : 'false'}
                className={cn('rounded-card transition', focused && 'ring-2 ring-primary ring-offset-2 ring-offset-canvas')}
              >
                <Card className={cn('h-full p-5 transition sm:p-6', focused && 'border-sage/40 bg-sageSoft/50')}>
                  <button
                    type="button"
                    onClick={() => navigate(eventPath(group.id, event.id, backQuery))}
                    className="flex h-full w-full flex-col text-left focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60"
                  >
                    <span className="flex flex-wrap items-center gap-2">
                      {event.hot && (
                        <span className="rounded-full bg-bark px-2.5 py-1 text-[11px] font-bold text-cream">热门</span>
                      )}
                      {event.demo && (
                        <span className="rounded-full border border-warning/25 bg-warningSoft px-2.5 py-1 text-[11px] font-bold text-warning">演示</span>
                      )}
                      <span className="rounded-full bg-cream px-2.5 py-1 text-[11px] font-semibold text-muted">
                        {categories.join(' / ') || '周边'}
                      </span>
                    </span>
                    <span className="mt-3 block text-lg font-bold leading-7 tracking-tight text-ink">{event.name}</span>
                    <span className="mt-1.5 block text-xs leading-5 text-muted">{event.bannerSubtitle ?? ''}</span>
                    <span className="mt-auto flex flex-wrap items-center gap-2 pt-4 text-[11px] text-muted">
                      <span className="rounded-lg bg-cream px-2 py-1 font-semibold">{formatDateTime(event.orderDeadline)} 官方下单截止</span>
                      <span>{eventCarpools.length} 辆拼车</span>
                      <span className="font-bold text-primary">进入拼车 →</span>
                    </span>
                  </button>
                </Card>
              </div>
            )
          })}
        </div>
      ) : (
        <EmptyState
          title="该团体暂时没有活动"
          description="可以返回拼车广场看看其他团体的活动。"
          action={<Button onClick={() => navigate(squarePath(backQuery))}>返回拼车广场</Button>}
        />
      )}
    </>
  )
}
