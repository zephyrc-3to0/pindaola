/**
 * 阶段 4：把后端已发布目录转换为 AppData 的 groups/events/eventProducts。
 *
 * 原则：
 * - 种子目录与本地拼车/订单保留；每次成功拉取后完整替换动态公开目录。
 * - 每个 review_task 对应一个 EventInfo，每个 published_product 对应一个 EventProduct。
 * - 价格字段：EventProduct.price 是车主拼车售价（演示默认按汇率换算），
 *   officialPriceKrw 是官方参考价（严格分离，UI 分开显示）。
 * - 团体只按公开文字证据唯一匹配；无法可靠识别时进入「团体待归类」。
 */
import type { AppData, ArtistGroup, EventInfo, EventProduct } from '../types'
import type { PublicEventDetail, PublicProductSummary } from './publicCatalogApi'
import { PLACEHOLDER_ORDER_DEADLINE } from './catalog'

/** 无法从公开证据唯一识别团体时的保守归类，不代表一个偶像团体。 */
export const UNCLASSIFIED_GROUP_ID = 'g-unclassified'
const LEGACY_AI_REVIEWED_GROUP_ID = 'ai-reviewed'

/** 汇率演示值：15000 KRW ≈ 75 元（车主可自行修改实际拼车价） */
const KRW_TO_CNY_RATE = 200

function normalizeEvidence(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^a-z0-9\uac00-\ud7af]+/g, ' ').trim()
}

/** 只接受唯一团体命中；过短别名和成员名单不参与推断，避免误归类。 */
export function resolvePublishedGroupId(detail: PublicEventDetail, groups: ArtistGroup[]): string {
  const evidence = normalizeEvidence([
    detail.title,
    ...detail.products.flatMap((product) => [product.name ?? '', product.detail_page_url ?? '']),
  ].join(' '))
  const haystack = ` ${evidence} `
  const matches = groups.filter((group) => {
    if (group.id === LEGACY_AI_REVIEWED_GROUP_ID || group.id === UNCLASSIFIED_GROUP_ID) return false
    return [group.name, ...(group.aliases ?? [])].some((value) => {
      const alias = normalizeEvidence(value)
      return alias.length >= 4 && haystack.includes(` ${alias} `)
    })
  })
  return matches.length === 1 ? matches[0].id : UNCLASSIFIED_GROUP_ID
}

export function convertPublishedEventToEventInfo(
  detail: PublicEventDetail,
  groupId = UNCLASSIFIED_GROUP_ID,
): EventInfo {
  return {
    id: detail.event_id,
    groupId,
    name: detail.title,
    // 官方下单截止时间：演示占位值（后端审核尚未回传真实官方截止）。
    // 该值被 catalog.ts 标记为「待确认」，不能用于「采用此时间」或限制发布。
    orderDeadline: PLACEHOLDER_ORDER_DEADLINE,
    productIds: detail.products.map((p) => p.product_key),
    bannerTitle: detail.title,
    bannerSubtitle: '官方审核发布 · 真实采集',
    hot: true,
    members: [], // 使用团体默认成员
    demo: false,
  }
}

/** package_contents 归一化为检索文本：字符串原样返回；数组 [{item,quantity}] 拼成 "item×n" 拼接。 */
function normalizePackageContents(raw: unknown): string | null {
  if (raw == null) return null
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw
      .map((it) => {
        const item = (it as { item?: string; quantity?: number })
        return item.quantity ? `${item.item ?? ''}×${item.quantity}` : (item.item ?? '')
      })
      .filter(Boolean)
      .join(' ')
  }
  return null
}

export function convertPublishedProductToEventProduct(
  eventId: string,
  summary: PublicProductSummary,
): EventProduct {
  const krw = summary.official_price_krw ?? 0
  const cny = Math.round(krw / KRW_TO_CNY_RATE)
  return {
    id: summary.product_key,
    eventId,
    name: summary.name ?? '未命名商品',
    category: summary.category || '官方商品',
    spec: summary.official_product_id ? `官方 #${summary.official_product_id}` : '官方版',
    price: cny,
    members: [], // 使用活动/团体默认阵容
    source: 'ai-reviewed',
    officialPriceKrw: krw,
    officialProductId: summary.official_product_id,
    publishedVersion: summary.version,
    // D30 知识库字段：供前端规则检索品类（不再硬编码品类映射）
    materialSizeSpec: summary.material_size_spec ?? null,
    // package_contents 后端可能是字符串或 [{item,quantity}] 数组，统一归一化为检索文本
    packageContentsText: normalizePackageContents(summary.package_contents),
    shownVariants: summary.shown_variants,
    randomAttribute: summary.random_attribute,
    selectionRule: summary.selection_rule,
  }
}

function applyPublishedCatalog(
  data: AppData,
  eventDetails: PublicEventDetail[],
  replaceAll: boolean,
  removedEventIds: Set<string> = new Set(),
): AppData {
  const replacedEventIds = new Set(removedEventIds)
  if (replaceAll) {
    data.eventProducts.forEach((product) => {
      if (product.source === 'ai-reviewed') replacedEventIds.add(product.eventId)
    })
    data.events.forEach((event) => {
      if (event.groupId === LEGACY_AI_REVIEWED_GROUP_ID) replacedEventIds.add(event.id)
    })
  }
  const incomingEventIds = new Set(eventDetails.map((detail) => detail.event_id))
  let events = data.events.filter((event) => (
    !replacedEventIds.has(event.id) && !incomingEventIds.has(event.id)
  ))
  const eventProducts = data.eventProducts.filter((product) => (
    (!replaceAll || product.source !== 'ai-reviewed')
    && !replacedEventIds.has(product.eventId)
    && !incomingEventIds.has(product.eventId)
  ))
  const matchableGroups = data.groups.filter((group) => (
    group.id !== LEGACY_AI_REVIEWED_GROUP_ID && group.id !== UNCLASSIFIED_GROUP_ID
  ))
  const resolvedGroupByEvent = new Map<string, string>()

  for (const detail of eventDetails) {
    const groupId = resolvePublishedGroupId(detail, matchableGroups)
    resolvedGroupByEvent.set(detail.event_id, groupId)
    events.push(convertPublishedEventToEventInfo(detail, groupId))
    for (const summary of detail.products) {
      const product = convertPublishedProductToEventProduct(detail.event_id, summary)
      const existingIndex = eventProducts.findIndex((item) => item.id === product.id)
      if (existingIndex >= 0) eventProducts[existingIndex] = product
      else eventProducts.push(product)
    }
  }

  // 精确迁移阶段 4 的错误团体 ID；车次状态、库存、订单和群聊均不改写。
  events = events.map((event) => event.groupId === LEGACY_AI_REVIEWED_GROUP_ID
    ? { ...event, groupId: resolvedGroupByEvent.get(event.id) ?? UNCLASSIFIED_GROUP_ID }
    : event)
  const carpools = data.carpools.map((carpool) => {
    if (carpool.groupId !== LEGACY_AI_REVIEWED_GROUP_ID) return carpool
    const event = events.find((item) => item.id === carpool.eventId)
    return { ...carpool, groupId: event?.groupId ?? UNCLASSIFIED_GROUP_ID }
  })
  const groups = data.groups.filter((group) => (
    group.id !== LEGACY_AI_REVIEWED_GROUP_ID && group.id !== UNCLASSIFIED_GROUP_ID
  ))
  if (events.some((event) => event.groupId === UNCLASSIFIED_GROUP_ID)
    || carpools.some((carpool) => carpool.groupId === UNCLASSIFIED_GROUP_ID)) {
    groups.push({
      id: UNCLASSIFIED_GROUP_ID,
      name: '团体待归类',
      shortName: '待归类',
      color: '#64748b',
      description: '公开证据不足以唯一确认偶像团体；不猜测团体，也不自动套用成员阵容。',
      memberCount: 0,
      source: 'published-catalog',
      members: [],
    })
  }

  return { ...data, groups, events, eventProducts, carpools }
}

/** 权威公开列表成功返回后完整同步；空列表会清除已撤销的动态目录。 */
export function mergePublishedCatalog(data: AppData, eventDetails: PublicEventDetail[]): AppData {
  return applyPublishedCatalog(data, eventDetails, true)
}

/** 创建前预检发现目录更新时，只替换当前活动，不影响其他动态活动。 */
export function mergePublishedEvent(data: AppData, detail: PublicEventDetail): AppData {
  return applyPublishedCatalog(data, [detail], false)
}

/** 创建前预检确认 404 时移除当前动态活动，保留其历史拼车与订单。 */
export function removePublishedEvent(data: AppData, eventId: string): AppData {
  return applyPublishedCatalog(data, [], false, new Set([eventId]))
}
