/**
 * V2.0 团体 / 活动 / 活动商品目录的派生查询。
 */
import type { AppData, ArtistGroup, EventInfo, EventProduct, GroupMember } from '../types'

/**
 * 已知可信的下单截止来源占位值（演示期间后端审核尚未回传真实官方截止）。
 * 与 {@link convertPublishedEventToEventInfo} 写入的占位值一致：
 * 这个时间不能用于「采用此时间」按钮，也不能用于限制车主发布。
 */
export const PLACEHOLDER_ORDER_DEADLINE = '2026-12-31T23:59:59+08:00'

/** 活动 orderDeadline 是否为「待确认」的演示占位值（无真实来源）。 */
export function isPlaceholderOrderDeadline(deadline: string | null | undefined): boolean {
  if (!deadline) return true
  try {
    const normalized = new Date(deadline).toISOString()
    return normalized === new Date(PLACEHOLDER_ORDER_DEADLINE).toISOString()
  } catch {
    return true
  }
}

/**
 * 招募时间的可采用参考值（真实来源）。
 * 2026-12-07 收尾：不再用「官方截止 − MIN_RESERVE_HOURS」自动扣出平台最晚截团；
 * 只要活动 orderDeadline 是占位值或缺失，就没有可采用参考，返回空串。
 */
export function latestCutDeadline(event: EventInfo | undefined) {
  if (!event?.orderDeadline) return ''
  if (isPlaceholderOrderDeadline(event.orderDeadline)) return ''
  const deadline = new Date(event.orderDeadline).getTime()
  if (Number.isNaN(deadline)) return ''
  return event.orderDeadline
}

/** 招募时间的参考说明：有真实来源时返回来源文案，否则返回「暂无截止来源」。 */
export function deadlineSourceText(event: EventInfo | undefined): string {
  if (!event?.orderDeadline) return '暂无截止来源'
  if (isPlaceholderOrderDeadline(event.orderDeadline)) return '暂无截止来源（官方与平台下单截止待后端审核回传）'
  return '官方活动下单截止'
}

/** 招募截止是否被真实下单截止限制（占位值不参与限制发布）。 */
export function exceedsLatestCutDeadline(data: AppData, eventId: string | undefined, deadline: string) {
  const latest = latestCutDeadline(eventOf(data, eventId))
  if (!latest || !deadline) return false
  return new Date(deadline).getTime() > new Date(latest).getTime()
}

/**
 * 凑套资格门控：只有购买规则已明确为「随机」的商品才允许展开凑套。
 *
 * 后端语义（pindao_parser/prompt.py 与 review_schemas.py）：
 * - random_attribute 是高风险字段，只有人工审核确认后才会作为已发布目录传出；
 * - 文案为「页面明确标注的随机属性」（如 随机/RANDOM/랜덤），无则 null；
 * - 但同一条字段也可能出现「非随机 / 指定 / 固定 / 确定」这类否定文案，
 *   此时必须明确排除，不能因为包含「随机」二字就误判为随机款。
 */
const RANDOM_NEGATION = /非随机|不是随机|不随机|非随机发货|非随机派送|指定|可指定|可选款式|可挑款|挑选|固定|确定|确定性랜덤|랜덤아님|지정/

export function randomBundleEligible(product: EventProduct | undefined): boolean {
  if (!product || product.source !== 'ai-reviewed') return false
  const raw = product.randomAttribute?.trim() ?? ''
  if (!raw) return false
  // 先排除否定文案：「非随机 / 指定 / 固定 / 确定」等即使含有「随机」二字也不是随机款
  if (RANDOM_NEGATION.test(raw)) return false
  return /随机|RANDOM|랜덤/i.test(raw)
}

/**
 * 随机属性已确认（randomAttribute 命中「随机 / RANDOM / 랜덤」且未否定），
 * 但套组构成（packageContents）待核实 —— 属于 RANDOM A 场景。
 *
 * 此时凑套入口应显示「待核实」并禁用，车员按件认领。
 */
export function randomBundlePending(product: EventProduct | undefined): boolean {
  if (!product || product.source !== 'ai-reviewed') return false
  const raw = product.randomAttribute?.trim() ?? ''
  if (!raw) return false
  if (RANDOM_NEGATION.test(raw)) return false
  if (!/随机|RANDOM|랜덤/i.test(raw)) return false
  // 有已核实的 packageContents 说明套组构成已核实，可以凑套，不算 pending
  if (product.packageContents && product.packageContents.length > 0) return false
  return true
}

/**
 * 套组构成是否已核实（packageContents 非空且有至少一条成员/款式记录）。
 * 缺成员池或整套定义时不应允许凑套。
 */
export function packageContentsVerified(product: EventProduct | undefined): boolean {
  if (!product) return false
  const contents = product.packageContents
  if (!Array.isArray(contents) || contents.length === 0) return false
  return contents.some((item) => item && typeof item.item === 'string' && item.item.trim().length > 0)
}

/**
 * 凑套开启门控（统一口径）：
 * 1. 主商品 randomAttribute 已核实为「随机」（非 pending_review、非否定词）；
 * 2. 整套定义已核实（packageContents 非空且有成员/款式列表）。
 *
 * 页面开关、buildInput 发布、草稿恢复三处共用同一判断；任一条件缺失时禁用凑套。
 * 与 randomBundlePending 的关系：bundleEligible = randomBundleEligible && packageContentsVerified。
 */
export function bundleEligible(product: EventProduct | undefined): boolean {
  return randomBundleEligible(product) && packageContentsVerified(product)
}

/**
 * 指定款判断：random_attribute 明确为「指定 / 固定 / 可挑款」等否定词时，
 * 车员能选一个成员款、买一件；不提供凑套配置。
 */
export function randomAttributeIsSpecified(product: EventProduct | undefined): boolean {
  if (!product || product.source !== 'ai-reviewed') return false
  const raw = product.randomAttribute?.trim() ?? ''
  if (!raw) return false
  return RANDOM_NEGATION.test(raw)
}

/**
 * 动态认领时该商品应展示的成员款式列表（openProducts[].members 的唯一权威来源）。
 *
 * 规则（按用户口径）：
 * - 明确随机发货的商品（randomBundleEligible=true）一律返回空数组 ——
 *   即使 shownVariants 里有「概念卡＋自拍卡」这类单件构成，也不能当成可选成员款式，
 *   车员按件认领、A ver. 只显示为商品版本，无成员单选按钮。
 *   （RANDOM A：随机已确认但 packageContents 待核实；正向凑套：随机已确认且 packageContents 已核实，
 *     两者都不走向态成员单选，凑套由 bundleOpenItems 的 slot 承载。）
 * - 指定款（randomAttributeIsSpecified=true）才允许车员单选一个已核实成员款；
 *   返回 verifiedMembersOf（商品已核实名单 / shownVariants）。
 * - randomAttribute 为空或未命中随机文案时，按指定款逻辑返回 verifiedMembersOf
 *   （WELCOME 实验：指定款按件购买 + 单选成员款）。
 *
 * 与 verifiedMembersOf 的区别：verifiedMembersOf 用于凑套成员池阵容回退；
 * 本函数用于开放商品动态认领的成员单选列表，必须按随机/指定语义过滤。
 */
export function claimableMembersOf(data: AppData, product: EventProduct | undefined): string[] {
  if (!product) return []
  // 明确随机发货：无论 packageContents 是否已核实，都不提供动态成员单选
  if (randomBundleEligible(product)) return []
  return verifiedMembersOf(data, product.id)
}

/**
 * WELCOME 实验（按件购买 + 指定款成员选择）是否生效。
 *
 * 命中条件（本地实验开关，不写入后端审核数据）：
 * - 活动 ID / 活动名 / 主商品名 任一命中 WELCOME|DREAMERS 关键词；
 * - 主商品为 ai-reviewed（已审核发布）；
 * - 主商品 randomAttribute 未确认随机（已明确随机的保留凑套逻辑）。
 * 其他活动保持现有行为。
 */
const WELCOME_EVENT_PATTERN = /WELCOME|DREAMERS/i

export function isWelcomeExperimentEvent(event: EventInfo | undefined, product: EventProduct | undefined): boolean {
  if (!event || !product) return false
  if (product.source !== 'ai-reviewed') return false
  const haystack = `${event.id} ${event.name} ${product.name}`
  if (!WELCOME_EVENT_PATTERN.test(haystack)) return false
  // 已明确随机的主商品保留凑套逻辑，不进入指定款按件购买实验
  if (randomBundleEligible(product)) return false
  return true
}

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
  // 注意：仅「非随机/指定」文案不在这里拦（那是指定款，车员能选成员）；
  // 只有确认随机（randomBundleEligible=true）才不能使用指定成员名单。
  if (randomBundleEligible(product)) return []
  const verified = verifiedMembersOf(data, productId)
  if (verified.length) return verified
  const event = eventOf(data, eventId)
  if (event?.members?.length) return event.members
  return memberNamesOf(data, event?.groupId)
}

/** 成员名单来源说明（用于在表单里告诉用户名单从哪里来） */
export function lineupSourceOf(data: AppData, eventId?: string, productId?: string): LineupSource {
  const product = productOf(data, productId)
  if (randomBundleEligible(product)) return 'none'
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
