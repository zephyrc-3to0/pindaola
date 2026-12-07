/**
 * V2.0 团体 / 活动 / 活动商品目录的派生查询。
 */
import type { AppData, ArtistGroup, EventInfo, EventProduct, GroupMember } from '../types'
import { MIN_RESERVE_HOURS } from '../config'

export function groupsOf(data: AppData): ArtistGroup[] {
  return Array.isArray(data.groups) ? data.groups : []
}

export function eventsOf(data: AppData, groupId?: string): EventInfo[] {
  const events = Array.isArray(data.events) ? data.events : []
  return groupId ? events.filter((event) => event.groupId === groupId) : events
}

export function eventOf(data: AppData, eventId?: string): EventInfo | undefined {
  if (!eventId) return undefined
  return eventsOf(data).find((event) => event.id === eventId)
}

export function groupOf(data: AppData, groupId?: string): ArtistGroup | undefined {
  if (!groupId) return undefined
  return groupsOf(data).find((group) => group.id === groupId)
}

export function productsOf(data: AppData, eventId?: string): EventProduct[] {
  const products = Array.isArray(data.eventProducts) ? data.eventProducts : []
  if (!eventId) return products
  return products.filter((product) => product.eventId === eventId)
}

export function productOf(data: AppData, productId?: string): EventProduct | undefined {
  if (!productId) return undefined
  return productsOf(data).find((product) => product.id === productId)
}

/** 活动的商品类别列表（用于筛选） */
export function productCategoriesOf(data: AppData, eventId?: string) {
  return [...new Set(productsOf(data, eventId).map((product) => product.category))].sort()
}

/** 商品在某个成员位置的单价 */
export function memberPriceOf(product: EventProduct | undefined, member?: string) {
  if (!product) return 0
  if (!member) return product.price
  return product.memberPrices?.[member] ?? product.price
}

/**
 * 最晚允许截团时间 = 官方下单截止时间 − 最低采购预留时间。
 */
export function latestCutDeadline(event: EventInfo | undefined) {
  if (!event?.orderDeadline) return ''
  const deadline = new Date(event.orderDeadline).getTime()
  if (Number.isNaN(deadline)) return ''
  return new Date(deadline - MIN_RESERVE_HOURS * 3600 * 1000).toISOString()
}

/**
 * 凑套资格门控：只有购买规则已明确为「随机」的商品才允许展开凑套配置。
 * 已归一化的随机文案（RANDOM/랜덤/随机）都算作随机；赠品随机等与主商品
 * 购买单位无关的描述不算随机款主商品，不能因此提供凑套。
 */
export function randomBundleEligible(product: EventProduct | undefined): boolean {
  if (!product || product.source !== 'ai-reviewed') return false
  const raw = product.randomAttribute?.trim() ?? ''
  if (!raw) return false
  return /随机|RANDOM|랜덤/i.test(raw)
}

/** 车主设置的截团时间是否超过平台最晚允许时间 */
export function exceedsLatestCutDeadline(data: AppData, eventId: string | undefined, deadline: string) {
  const latest = latestCutDeadline(eventOf(data, eventId))
  if (!latest || !deadline) return false
  return new Date(deadline).getTime() > new Date(latest).getTime()
}

/** 热度排序用：活动下的拼车数量 */
export function eventHeatOf(data: AppData, eventId: string) {
  return data.carpools.filter((carpool) => carpool.eventId === eventId).length
}

/**
 * 首页轮播海报用的活动列表：热门活动优先，其余按原有顺序补齐。
 */
export function posterEventsOf(events: EventInfo[], limit = 5): EventInfo[] {
  const hot = events.filter((event) => event.hot)
  const rest = events.filter((event) => !event.hot)
  return [...hot, ...rest].slice(0, limit)
}

/**
 * 团名搜索：就地筛选团体卡片。
 * 空关键词返回全部团体；匹配官方团名、常用别名与简称，
 * 不匹配活动名或商品名，避免搜团体时命中噪声。
 */
export function filterGroupsByName(groups: ArtistGroup[], query: string): ArtistGroup[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return groups
  return groups.filter((group) => {
    const haystack = [group.name, group.shortName, ...(group.aliases ?? [])].join(' ').toLowerCase()
    return haystack.includes(normalized)
  })
}

// ---------------------------------------------------------------------------
// 成员名单（凑套位置来源）
// ---------------------------------------------------------------------------

/** 团体官方成员名单 */
export function membersOf(data: AppData, groupId?: string): GroupMember[] {
  if (!groupId) return []
  return groupOf(data, groupId)?.members ?? []
}

/** 团体成员艺名列表 */
export function memberNamesOf(data: AppData, groupId?: string): string[] {
  return membersOf(data, groupId).map((member) => member.name)
}

/** 活动指定的阵容（缺省表示活动未单独指定） */
export function eventLineupOf(data: AppData, eventId?: string): string[] {
  if (!eventId) return []
  const event = eventOf(data, eventId)
  return event?.members?.length ? event.members : []
}

/** 成员名单的来源 */
export type LineupSource = 'product' | 'event' | 'group' | 'none'

/**
 * 已核实的商品成员名单（展示用）。
 * 只读商品自身 members 或已发布款式 shown_variants；活动 / 团体名单
 * 不能冒充商品已核实成员，因此不参与这里的回退。
 */
export function verifiedMembersOf(data: AppData, productId?: string): string[] {
  const product = productOf(data, productId)
  if (product?.members?.length) return product.members
  if (product?.source === 'ai-reviewed' && product.shownVariants != null) {
    // shownVariants 运行时可能是字符串或字符串数组（后端 validator 自动包装）
    const raw = product.shownVariants
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (!trimmed) return []
      return trimmed
        .split(/[\/、,，]/)
        .map((value) => value.trim())
        .filter((value) => value.length > 0)
    }
    if (Array.isArray(raw)) {
      // 只处理其中的字符串项
      return raw
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter((v) => v.length > 0)
    }
    // null/undefined/其他类型安全处理
  }
  return []
}

/**
 * 商品可指定的款式（可选成员 / 已核实款式原文）。
 * 用于按件商品的行内选购与凑套成员位置配置；展示独立于拼车模式与随机状态。
 */
export function selectableVariantsOf(data: AppData, productId?: string): string[] {
  return verifiedMembersOf(data, productId)
}

/**
 * 商品可用的凑套成员名单。
 * 优先级：商品已核实名单（members / shown_variants）→ 活动指定阵容 → 所属团体官方名单。
 * 明确标注随机发货的商品不能因为团体有成员名单就变成指定成员凑套，返回空数组。
 */
export function lineupForProduct(data: AppData, eventId?: string, productId?: string): string[] {
  const product = productOf(data, productId)
  // 明确标注随机属性的官方商品不能因为团体有成员名单就变成指定成员凑套。
  if (product?.source === 'ai-reviewed' && product.randomAttribute?.trim()) return []
  const verified = verifiedMembersOf(data, productId)
  if (verified.length) return verified
  const event = eventOf(data, eventId)
  if (event?.members?.length) return event.members
  return memberNamesOf(data, event?.groupId)
}

/** 成员名单来源说明（用于在表单里告诉用户名单从哪里来） */
export function lineupSourceOf(data: AppData, eventId?: string, productId?: string): LineupSource {
  const product = productOf(data, productId)
  if (product?.source === 'ai-reviewed' && product.randomAttribute?.trim()) return 'none'
  if (verifiedMembersOf(data, productId).length) return 'product'
  const event = eventOf(data, eventId)
  if (event?.members?.length) return 'event'
  if (memberNamesOf(data, event?.groupId).length) return 'group'
  return 'none'
}

/** 成员名单来源的中文说明 */
export const lineupSourceText: Record<LineupSource, string> = {
  product: '商品指定阵容',
  event: '活动指定阵容',
  group: '团体官方名单',
  none: '暂无可用名单',
}
