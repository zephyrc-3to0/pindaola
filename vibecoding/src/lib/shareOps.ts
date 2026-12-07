/**
 * V1.3-A 商品与份额管理的纯状态迁移函数。
 *
 * 与 logisticsOps / reputationOps 保持一致：不依赖 React，可以直接单元测试。
 * 所有操作都返回新的 AppData，由 store 负责持久化。
 */
import type {
  AppData,
  Carpool,
  Chat,
  PaymentRecord,
  FeeRules,
  Notification,
  Order,
  OwnerPurchase,
  PendingRuleChange,
  PositionSlot,
  PurchaseGuarantees,
  PurchaseMode,
  ShareGroup,
  SlotReservation,
} from '../types'
import {
  RESERVATION_TTL,
  buildFeeSnapshot,
  buildItemSnapshot,
  buildRulesSnapshot,
  isReservationAlive,
  riderIdsOf,
} from './share'
import { cutCarpoolOp, ensureParticipation, recruitmentStateOf, validOccupancyOf } from './recruitOps'
import { ensureChat, postOwnerNotice } from './chatOps'
import { positionLabel } from './bundle'
import { formatCents } from './money'
import { uid } from '../utils'

export interface OpResult<T = undefined> {
  ok: boolean
  message: string
  next: AppData
  data?: T
}

const fail = <T,>(message: string, data: AppData): OpResult<T> => ({ ok: false, message, next: data })
const done = <T,>(message: string, data: AppData, payload?: T): OpResult<T> => ({ ok: true, message, next: data, data: payload })

const now = () => new Date().toISOString()

// ---------------------------------------------------------------------------
// 车次构建
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// V2.0 车次构建（来自活动商品目录）
// ---------------------------------------------------------------------------

export interface OpenItemInput {
  /** 活动商品 ID */
  productId: string
  /** 成员位置（整套凑套） */
  member?: string
  /** 开放份数 */
  quantity: number
  /** 单价（元） */
  price: number
  /** 商品名称 */
  name: string
  /** 规格 */
  spec: string
  /** 商品类别 */
  category: string
  /** 动态公开目录的稳定引用；种子和历史车次可缺省 */
  officialProductId?: string | null
  officialPriceKrw?: number | null
  publishedVersion?: number
  /**
   * 凑套：该位置属于第几套（0 起）。
   * 缺省表示不区分套次（历史车次的用法：一个成员开放多份）。
   */
  setIndex?: number
}

/**
 * 动态开放商品定义（2026-12-07 收尾：替代固定 slot 模式）。
 *
 * 发布时不再为每个开放商品预生成 slot；改为把开放商品的元数据
 * （productId、车员价、限购规则、可选手动款式）写入 carpool.openProducts，
 * 车员上车时通过 dynamicClaimOp 按余量与 per_order 限购动态生成 slot。
 */
export interface OpenProductDef {
  /** 活动商品 ID */
  productId: string
  /** 商品名称（用于落库展示） */
  name: string
  /** 规格 */
  spec: string
  /** 类别 */
  category: string
  /** 车员价（元） */
  riderPrice: number
  /** 车主拼车售价（兜底目录价） */
  catalogPrice?: number
  /** 该商品可选手动款式（已核实成员名单）；空数组表示按件购买，不选成员 */
  members: string[]
  /** 每单限购（仅 per_order 作用域生效）；null/undefined 表示无每单上限 */
  perOrderLimit: number | null
  /** 每包限购（仅展示，不硬拦截） */
  perParcelLimit: number | null
  /** 限购作用域：per_order / per_parcel / pending_review / null */
  limitScope: string | null
}

export interface NewCarpoolInput {
  /** 从草稿发布时用于在成功发布后移除源草稿，不进入车次模型 */
  sourceDraftId?: string
  title: string
  groupId: string
  eventId: string
  description: string
  rules: string
  purchaseMode: PurchaseMode
  /**
   * 需要在发布时预生成 slot 的开放位置（仅凑套位置 + 车主自购占位）。
   * 2026-12-07 收尾：开放商品不再展开为固定 slot，车主勾选开放本身占 0 件；
   * 只有凑套位置（bundleOpenItems）与车主自购需要预生成 slot。
   */
  openItems: OpenItemInput[]
  /** 动态开放商品列表（不再预生成 slot，车员认领时按需创建） */
  openProducts?: OpenProductDef[]
  guarantees: PurchaseGuarantees
  fallbackRule: string
  /** 招募截止时间 */
  deadline: string
  /** 车主确认的招募截止采用来源（采用参考时间 / 车主手填）；未确认时为空 */
  deadlineSource?: string
  /** 整车国际运费总额（元） */
  internationalFreight: number
  /** 普通拼邮：最低成团金额（元） */
  minAmount: number
  /** 普通拼邮：整车国际包裹最大商品件数 */
  maxPackageItems: number
  /** 车主优先自购 */
  ownerHeld: Array<{ productId: string; member?: string; quantity: number; setIndex?: number }>
  /**
   * M1.3 平台报价组合键：`${eventId}::${platform_code}`。
   * 仅在车主选择了某个平台报价快照时携带，旧流程与无报价活动缺失时为 undefined。
   */
  platformEventId?: string
  /**
   * M1.3 报价快照引用：offer_version、published_at、商品车员价清单、限购规则。
   * 随车次一并落库，后续详情页按快照展示平台报价与限购约束，不受后端后续改价影响。
   */
  quoteVersionSnapshot?: QuoteVersionSnapshot
  /**
   * 车主确认的拼车说明与规则（单一可编辑输入）。
   * 旧车仍读 carpool.rules / fallbackRule，不强制迁移。
   */
  ownerNotesRules?: string
  /** 车主填写的邮费收取方式（自由文本；旧枚举值按原文恢复） */
  shippingChargeText?: string
  /** 车主填写的特典归属（自由文本） */
  giftAttributionText?: string
  /** 车主确认的正式国际运费采用来源；未采用估算时为空 */
  freightSource?: string
}

/** M1.3 平台报价快照（发布时一次性写入） */
export interface QuoteVersionSnapshot {
  platformCode: string
  platformName: string
  offerVersion: number
  publishedAt: string | null
  /** 车主填写的邮费收取方式（自由文本） */
  shippingChargeText?: string
  /** 车主填写的特典归属（自由文本） */
  giftAttributionText?: string
  shipping: {
    baseAmount: number | null
    perUnit: number | null
    unit: string | null
  } | null
  giftRule: {
    thresholdAmount: number | null
    thresholdCurrency: string | null
    basis: string | null
    itemDescription: string | null
    perOrderLimit: number | null
    stackable: boolean | null
  } | null
  ruleStatus: string
  items: Array<{
    productKey: string
    platformProductName: string | null
    /** 车主设定的车员价（元）；group_price 缺失时为 null */
    riderPrice: number | null
    priceUnit: string | null
    perOrderLimit: number | null
    perParcelLimit: number | null
    limitScope: string | null
  }>
}

/**
 * 根据活动商品目录构建 V2.0 车次。
 * - 整套凑套：每个「商品 × 成员位置」是一个开放分组；带 setIndex 的位置按「套次 × 成员」展开
 * - 普通拼邮（动态开放）：开放商品不再预生成 slot；openProducts 只存元数据，
 *   车员上车时通过 dynamicClaimOp 按余量与 per_order 限购动态创建 slot
 */
export function buildV2Carpool(
  ownerId: string,
  input: NewCarpoolInput,
  eventName: string,
): { carpool: Carpool; ownerPurchases: OwnerPurchase[] } {
  const carpoolId = uid('car')
  const timestamp = now()
  const positions: PositionSlot[] = []
  const shareGroups: ShareGroup[] = []
  const bundle = input.purchaseMode === 'bundle'
  const groupIndexByKey = new Map<string, number>()

  // 仅预生成：凑套位置（bundleOpenItems 经 openItems 传入）。
  // 动态开放商品（openProducts）不在这里展开 slot——车员认领时才按需创建。
  input.openItems.forEach((item) => {
    // 同一个「商品 × 成员」的多套位置合并到同一个分组，详情页按成员成组展示。
    const groupKey = bundle || item.member ? `${item.productId}::${item.member ?? ''}` : item.productId
    let groupIndex = groupIndexByKey.get(groupKey)
    if (groupIndex === undefined) {
      groupIndex = shareGroups.length
      groupIndexByKey.set(groupKey, groupIndex)
      shareGroups.push({
        id: `grp-${carpoolId}-${groupIndex}`,
        kind: bundle ? 'bundle' : 'product',
        name: bundle || item.member ? `${item.spec} ${item.member ?? ''}`.trim() : item.name,
        version: item.spec,
        productId: item.productId,
        officialProductId: item.officialProductId,
        officialPriceKrw: item.officialPriceKrw,
        publishedVersion: item.publishedVersion,
        member: item.member,
        price: item.price,
        quantity: 0,
        slotIds: [],
      })
    }
    const group = shareGroups[groupIndex]
    const hasSet = bundle && typeof item.setIndex === 'number'
    const copies = hasSet ? 1 : Math.max(1, item.quantity)
    for (let index = 0; index < copies; index += 1) {
      const slotId = uid('slot')
      const memberSuffix = item.member ? ` ${item.member}` : ''
      const label = hasSet
        ? positionLabel(item.spec, item.member ?? '', item.setIndex)
        : bundle
          ? (copies > 1 ? `${item.spec} ${item.member} ${index + 1}` : `${item.spec} ${item.member}`)
          : (copies > 1 ? `${item.spec}${memberSuffix} ${index + 1}` : `${item.spec}${memberSuffix}`)
      positions.push({
        id: slotId,
        label,
        groupId: group.id,
        price: item.price,
        setIndex: hasSet ? item.setIndex : undefined,
      })
      group.slotIds.push(slotId)
      group.quantity += 1
    }
  })

  const bundleSets = bundle
    ? positions.reduce((max, slot) => Math.max(max, (slot.setIndex ?? -1) + 1), 0)
    : 0

  // 动态开放商品为每种商品创建一个「虚拟分组」（初始 quantity=0，slotIds=[]），
  // 车员认领时按余量动态添加 slot 到这个分组；车主自购时也复用同一分组。
  const openProducts = input.openProducts ?? []
  for (const def of openProducts) {
    const groupKey = def.members.length > 0
      ? `${def.productId}::__dynamic__` // 有成员款式的商品：动态成组按成员区分
      : def.productId
    const existing = groupIndexByKey.get(groupKey)
    if (existing !== undefined) continue
    const index = shareGroups.length
    groupIndexByKey.set(groupKey, index)
    shareGroups.push({
      id: `grp-${carpoolId}-${index}`,
      kind: 'product',
      name: def.name,
      version: def.spec,
      productId: def.productId,
      member: def.members.length > 0 ? undefined : undefined,
      price: def.riderPrice,
      quantity: 0,
      slotIds: [],
    })
  }

  const basePrice = input.openItems[0]?.price
    ?? openProducts[0]?.riderPrice
    ?? 0
  const productNames = [
    ...input.openItems.map((item) => item.name),
    ...openProducts.map((item) => item.name),
  ]
  // 整车包裹上限（maxPackageItems）口径：
  // - 纯凑套车（只有 bundleOpenItems，没有 openProducts）：保持 0；
  // - 混合车（bundleOpenItems + openProducts 并存）或普通拼邮车（只有 openProducts / 历史 openItems）：
  //   尊重车主输入的 maxPackageItems，dynamicClaimOp 与 reserveSlotsOp 统一按整车件数校验。
  const effectiveMaxPackageItems = bundle && openProducts.length === 0
    ? 0
    : Math.max(1, input.maxPackageItems)
  const carpool: Carpool = {
    id: carpoolId,
    title: input.title,
    eventName,
    productName: productNames.filter((value, index, list) => list.indexOf(value) === index).join(' / ') || '拼车商品',
    price: basePrice,
    ownerId,
    deadline: input.deadline,
    description: input.description,
    rules: input.rules,
    status: 'recruiting',
    positions,
    createdAt: timestamp,
    groupId: input.groupId,
    eventId: input.eventId,
    orderDeadline: '',
    internationalFreightCents: Math.round(input.internationalFreight * 100),
    minAmountCents: bundle ? 0 : Math.round(input.minAmount * 100),
    maxPackageItems: effectiveMaxPackageItems,
    freightSource: input.freightSource,
    shippingChargeText: input.shippingChargeText,
    giftAttributionText: input.giftAttributionText,
    purchaseMode: input.purchaseMode,
    shareGroups,
    bundleSets: bundleSets || undefined,
    guarantees: input.guarantees,
    feeRules: { unitPrice: basePrice, serviceFee: 0, shippingFee: 0 },
    rulesVersion: 1,
    fallbackRule: input.fallbackRule,
    requiresDomesticFee: true,
    platformEventId: input.platformEventId,
    quoteVersionSnapshot: input.quoteVersionSnapshot,
    deadlineSource: input.deadlineSource,
    openProducts: openProducts.length ? openProducts : undefined,
  }

  // 车主优先自购：确认后直接占位，不产生任何模拟付款。
  // 动态开放商品（无预生成 slot）：按 ownerHeld 数量动态创建 slot 并立即占位。
  const ownerPurchases: OwnerPurchase[] = []
  const heldGroups = new Map<string, { productId: string; member?: string; price: number; setIndexes: number[]; quantity: number }>()

  // 先把动态开放商品的车主自购落位（无预生成 slot 的情况）
  const dynamicProductIds = new Set(openProducts.map((def) => def.productId))

  input.ownerHeld.forEach((held) => {
    const count = Math.max(0, held.quantity)
    if (!count) return

    // 凑套 / 已预生成 slot 的商品：从 positions 里取空 slot
    if (dynamicProductIds.has(held.productId) === false || typeof held.setIndex === 'number') {
      const candidates = positions.filter((slot) => {
        if (slot.occupantId) return false
        const group = shareGroups.find((item) => item.id === slot.groupId)
        if (!group || group.productId !== held.productId) return false
        if ((group.member ?? undefined) !== (held.member ?? undefined)) return false
        if (typeof held.setIndex === 'number' && slot.setIndex !== held.setIndex) return false
        return true
      })
      const taken = candidates.slice(0, count)
      if (!taken.length) return
      taken.forEach((slot) => { slot.occupantId = ownerId })
      const group = shareGroups.find((item) => item.id === taken[0].groupId)!
      const key = `${held.productId}::${held.member ?? ''}`
      const existing = heldGroups.get(key)
      const setIndexes = taken.map((slot) => slot.setIndex).filter((value): value is number => typeof value === 'number')
      if (existing) {
        existing.quantity += taken.length
        existing.setIndexes = [...existing.setIndexes, ...setIndexes]
      } else {
        heldGroups.set(key, {
          productId: held.productId,
          member: held.member,
          price: group.price,
          setIndexes,
          quantity: taken.length,
        })
      }
      return
    }

    // 动态开放商品：按 ownerHeld 数量创建 slot 并立即占位
    const def = openProducts.find((item) => item.productId === held.productId)
    if (!def) return
    const member = held.member
    // 同一个「商品 × 成员」复用同一个分组
    const groupKey = `${held.productId}::${member ?? ''}`
    let groupIndex = groupIndexByKey.get(groupKey)
    if (groupIndex === undefined) {
      groupIndex = shareGroups.length
      groupIndexByKey.set(groupKey, groupIndex)
      shareGroups.push({
        id: `grp-${carpoolId}-${groupIndex}`,
        kind: 'product',
        name: member ? `${def.spec} ${member}`.trim() : def.name,
        version: def.spec,
        productId: held.productId,
        member,
        price: def.riderPrice,
        quantity: 0,
        slotIds: [],
      })
    }
    const group = shareGroups[groupIndex]
    for (let i = 0; i < count; i += 1) {
      const slotId = uid('slot')
      const memberSuffix = member ? ` ${member}` : ''
      positions.push({
        id: slotId,
        label: `${def.spec}${memberSuffix}`,
        groupId: group.id,
        price: def.riderPrice,
        occupantId: ownerId,
      })
      group.slotIds.push(slotId)
      group.quantity += 1
    }
    const key = groupKey
    const existing = heldGroups.get(key)
    if (existing) {
      existing.quantity += count
    } else {
      heldGroups.set(key, {
        productId: held.productId,
        member,
        price: def.riderPrice,
        setIndexes: [],
        quantity: count,
      })
    }
  })

  heldGroups.forEach((held) => {
    ownerPurchases.push({
      id: uid('ownbuy'),
      carpoolId,
      productId: held.productId,
      member: held.member,
      quantity: held.quantity,
      unitPrice: held.price,
      confirmedAt: timestamp,
      setIndexes: held.setIndexes.length ? held.setIndexes : undefined,
    })
  })

  return { carpool, ownerPurchases }
}

// ---------------------------------------------------------------------------
// 库存预留
// ---------------------------------------------------------------------------

/** 清理已经过期的预留，释放库存 */
export function purgeExpiredReservations(data: AppData, at = Date.now()): AppData {
  let changed = false
  const carpools = data.carpools.map((carpool) => {
    let carpoolChanged = false
    const positions = carpool.positions.map((slot) => {
      if (slot.reservation && !isReservationAlive(slot, at)) {
        carpoolChanged = true
        const { reservation: _reservation, ...rest } = slot
        return rest
      }
      return slot
    })
    if (!carpoolChanged) return carpool
    changed = true
    return { ...carpool, positions }
  })
  return changed ? { ...data, carpools } : data
}

export interface ReservationInfo {
  reservationId: string
  slotIds: string[]
  expiresAt: string
}

/**
 * 付款前原子预留库存：
 * - 目标份额必须存在、未被占用、且没有他人有效预留
 * - 同一用户不能重复预留同一份份额
 * - 预留到期后由 purgeExpiredReservations 自动释放
 */
export function reserveSlotsOp(
  data: AppData,
  userId: string,
  carpoolId: string,
  slotIds: string[],
): OpResult<ReservationInfo> {
  const cleaned = purgeExpiredReservations(data)
  const carpool = cleaned.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', cleaned)
  if (carpool.status !== 'recruiting') {
    return fail('这辆拼车已经停止接受新的占位。', cleaned)
  }
  if (carpool.ownerId === userId) {
    return fail('车主自购不经过模拟付款，请使用车主自购操作。', cleaned)
  }
  if (!slotIds.length) return fail('请至少选择一个份额。', cleaned)
  if (new Set(slotIds).size !== slotIds.length) return fail('选择的份额有重复，请重新选择。', cleaned)

  const slots = slotIds.map((slotId) => carpool.positions.find((slot) => slot.id === slotId))
  if (slots.some((slot) => !slot)) return fail('所选份额不存在，请返回详情页重新选择。', cleaned)

  const occupied = slots.find((slot) => slot!.occupantId)
  if (occupied) return fail(`「${occupied!.label}」已经被占用，请重新选择。`, cleaned)

  const existingReservations = slots.map((slot) => slot!.reservation).filter(Boolean) as SlotReservation[]
  if (existingReservations.length === slots.length) {
    const first = existingReservations[0]
    const sameExisting = existingReservations.every((reservation) => (
      reservation.id === first.id
      && reservation.userId === userId
      && new Date(reservation.expiresAt).getTime() > Date.now()
    ))
    if (sameExisting) {
      return done('这些份额已经为你预留，请继续完成模拟支付。', cleaned, {
        reservationId: first.id,
        slotIds,
        expiresAt: first.expiresAt,
      })
    }
  }
  if (existingReservations.some((reservation) => reservation.userId === userId)) {
    return fail('你选择的部分份额已经在另一笔预留中，请先完成或释放原预留。', cleaned)
  }

  const blocked = slots.find((slot) => slot!.reservation && slot!.reservation.userId !== userId)
  if (blocked) return fail(`「${blocked!.label}」正在被其他车员预留，请稍后再试或选择其他份额。`, cleaned)

  // 整车件数上限（统一按 maxPackageItems 校验，不再只限于 single 模式）：
  // 混合车（bundle + openProducts 并存）也受整车件数约束；纯凑套车（maxPackageItems=0）不受限。
  if ((carpool.maxPackageItems ?? 0) > 0) {
    const activeReservations = carpool.positions.filter((slot) => (
      !slot.occupantId && slot.reservation && isReservationAlive(slot)
    )).length
    const occupiedCount = validOccupancyOf(cleaned, carpoolId).totalSlots
    const remaining = Math.max(0, (carpool.maxPackageItems ?? 0) - occupiedCount - activeReservations)
    if (slotIds.length > remaining) {
      return fail(`整车包裹只剩 ${remaining} 件容量，请减少本次购买数量。`, cleaned)
    }
  }

  const createdAt = new Date()
  const expiresAt = new Date(createdAt.getTime() + RESERVATION_TTL).toISOString()
  const reservationId = uid('res')
  const reservation: SlotReservation = { id: reservationId, userId, createdAt: createdAt.toISOString(), expiresAt }

  const next: AppData = {
    ...cleaned,
    carpools: cleaned.carpools.map((item) => (item.id !== carpoolId ? item : {
      ...item,
      positions: item.positions.map((slot) => (slotIds.includes(slot.id) ? { ...slot, reservation } : slot)),
    })),
  }
  return done('份额已为你预留，请在有效期内完成模拟支付。', next, { reservationId, slotIds, expiresAt })
}

/** 主动释放预留（取消支付、超时或退出时） */
export function releaseReservationOp(
  data: AppData,
  userId: string,
  carpoolId: string,
  reservationId: string,
): OpResult {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  const next: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (item.id !== carpoolId ? item : {
      ...item,
      positions: item.positions.map((slot) => (
        slot.reservation && slot.reservation.id === reservationId && slot.reservation.userId === userId
          ? { ...slot, reservation: undefined }
          : slot
      )),
    })),
  }
  return done('预留已释放，份额重新开放。', next)
}

// ---------------------------------------------------------------------------
// 正式占位与下单
// ---------------------------------------------------------------------------

/** 保证群聊存在：首位车员成功占位后自动创建，后续车员自动加入同一个群聊 */
export function ensureChatOp(data: AppData, carpoolId: string): { data: AppData; chat: Chat; created: boolean } {
  return ensureChat(data, carpoolId)
}

export interface ConfirmOrderOptions {
  /** 模拟支付是否失败（演示用） */
  simulateFailure?: boolean
  /** 模拟预留已超时（演示用） */
  simulateTimeout?: boolean
}

/**
 * 模拟支付成功后正式占位：
 * - 校验预留仍然有效且份额未被抢占
 * - 生成带商品 / 费用 / 规则快照的订单
 * - 首位车员占位成功时自动创建群聊
 */
export function confirmOrderOp(
  data: AppData,
  userId: string,
  carpoolId: string,
  reservationId: string,
  options: ConfirmOrderOptions = {},
): OpResult<Order> {
  const cleaned = options.simulateTimeout ? purgeExpiredReservations(data) : data
  const carpool = cleaned.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', cleaned)
  if (carpool.status !== 'recruiting') {
    return fail('这辆拼车已经停止招募，预留不能继续付款。', releaseReservationOp(cleaned, userId, carpoolId, reservationId).next)
  }
  if (carpool.ownerId === userId) {
    return fail('车主自购不产生模拟付款，请使用车主自购操作。', releaseReservationOp(cleaned, userId, carpoolId, reservationId).next)
  }

  const reservedSlots = carpool.positions.filter((slot) => slot.reservation?.id === reservationId)
  if (!reservedSlots.length) {
    return fail('预留已失效，份额已释放，请重新选择。', cleaned)
  }
  if (reservedSlots.some((slot) => slot.reservation?.userId !== userId)) {
    return fail('这笔预留不属于当前账号，无法完成付款。', cleaned)
  }
  if (options.simulateTimeout) {
    // 演示用：模拟预留到期，释放份额
    return fail('预留已超时，份额已被释放，请重新选择。', releaseReservationOp(cleaned, userId, carpoolId, reservationId).next)
  }
  if (reservedSlots.some((slot) => slot.occupantId)) {
    return fail('所选份额已被占用，请重新选择。', cleaned)
  }
  if (reservedSlots.some((slot) => !isReservationAlive(slot))) {
    return fail('预留已超时，份额已被释放，请重新选择。', cleaned)
  }
  if (options.simulateFailure) {
    return fail('模拟支付失败，预留已释放，请重新选择份额。', releaseReservationOp(cleaned, userId, carpoolId, reservationId).next)
  }

  const slotIds = reservedSlots.map((slot) => slot.id)
  // 整车件数上限（统一按 maxPackageItems 校验，不再只限于 single 模式）：
  // 混合车（bundle + openProducts 并存）也受整车件数约束；纯凑套车（maxPackageItems=0）不受限。
  if ((carpool.maxPackageItems ?? 0) > 0) {
    const occupiedCount = validOccupancyOf(cleaned, carpoolId).totalSlots
    if (occupiedCount + reservedSlots.length > (carpool.maxPackageItems ?? 0)) {
      return fail('整车包裹容量已满，预留已释放。', releaseReservationOp(cleaned, userId, carpoolId, reservationId).next)
    }
  }

  // per_order_limit 按商品级累计校验（限购按商品，不按成员/个人）：
  // 同商品已占位（车主自购 + 车员已付款）+ 本次预留份数，不能超过快照中该商品的 per_order_limit。
  const limitError = validatePerOrderLimit(carpool, reservedSlots)
  if (limitError) {
    return fail(limitError, releaseReservationOp(cleaned, userId, carpoolId, reservationId).next)
  }

  const orderId = uid('order')
  const timestamp = now()
  const feeSnapshot = buildFeeSnapshot(carpool, slotIds)
  // 车主为自己购买的份额不计入车员人数，也不产生车员信誉奖励
  const ownerHeld = carpool.ownerId === userId
  const order: Order = {
    id: orderId,
    carpoolId,
    userId,
    slotIds,
    amount: feeSnapshot.total,
    paidAt: timestamp,
    itemSnapshot: buildItemSnapshot(carpool, slotIds),
    feeSnapshot,
    rulesSnapshot: buildRulesSnapshot(carpool, timestamp),
    ownerHeld,
  }

  const withOrder: AppData = {
    ...cleaned,
    carpools: cleaned.carpools.map((item) => (item.id !== carpoolId ? item : {
      ...item,
      positions: item.positions.map((slot) => (slotIds.includes(slot.id)
        ? { ...slot, occupantId: userId, orderId, reservation: undefined }
        : slot)),
    })),
    orders: [order, ...cleaned.orders],
  }

  // 每次成功占位都确保群聊存在：首位车员会创建，后续车员复用；同时修复有历史成员但缺群聊的存量数据
  const withChat = ensureChatOp(withOrder, carpoolId).data

  // 建立参与关系（同一用户同一车次只建立一份）
  const withParticipation = ensureParticipation(withChat, carpoolId, userId).data

  // 记录商品款模拟支付
  const payment: PaymentRecord = {
    id: uid('pay'),
    carpoolId,
    userId,
    kind: 'goods',
    amountCents: Math.round(feeSnapshot.total * 100),
    status: 'paid',
    refId: orderId,
    createdAt: timestamp,
  }
  const withPayment: AppData = {
    ...withParticipation,
    payments: [...(withParticipation.payments ?? []), payment],
  }
  const rider = cleaned.users.find((user) => user.id === userId)
  const itemLabel = order.itemSnapshot
    ? `${order.itemSnapshot.name} × ${order.itemSnapshot.quantity}`
    : `${slotIds.length} 份商品`
  const withGoodsNotice = postOwnerNotice(
    withPayment,
    carpoolId,
    `【收到商品款】${rider?.nickname ?? '一位车员'} 已支付商品款 ${formatCents(payment.amountCents)}，认领 ${itemLabel}。`,
    timestamp,
  )

  // 达到成团条件时自动截团（凑套全部占满 / 拼邮金额与件数同时达标）
  const state = recruitmentStateOf(withGoodsNotice, carpoolId)
  // 先同步本次收款，再同步截团，群聊时间线与实际业务顺序一致
  const finalData = state.autoCut
    ? cutCarpoolOp(withGoodsNotice, carpool.ownerId, carpoolId, true).next
    : withGoodsNotice

  const message = state.autoCut
    ? '模拟支付成功，份额已经锁定。本车已自动截团。'
    : '模拟支付成功，份额已经锁定。'
  return done(message, finalData, order)
}

/**
 * ConfirmPage 的一次性「预留 → 模拟付款」事务。
 * 付款阶段直接读取本次 reserveSlotsOp 返回的 next，避免 React 状态尚未刷新时
 * confirmOrderOp 读到预留前的旧数据。
 */
export function purchaseSharesOp(
  data: AppData,
  userId: string,
  carpoolId: string,
  slotIds: string[],
  options: ConfirmOrderOptions = {},
): OpResult<Order> {
  const reserved = reserveSlotsOp(data, userId, carpoolId, slotIds)
  if (!reserved.ok || !reserved.data) {
    return fail(reserved.message, reserved.next)
  }
  return confirmOrderOp(reserved.next, userId, carpoolId, reserved.data.reservationId, options)
}

// ---------------------------------------------------------------------------
// 采购状态机（V2.0：截团由 src/lib/recruitOps.ts 负责）
// ---------------------------------------------------------------------------

/** 已截团 → 采购履约中：车主确认已经完成实际采购 */
export function markOrderedOp(data: AppData, ownerId: string, carpoolId: string): OpResult {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  if (carpool.ownerId !== ownerId) return fail('只有车主可以标记已下单。', data)
  if (carpool.status !== 'cut') {
    return fail('请先截团，再标记已下单。', data)
  }
  const next: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (item.id === carpoolId ? { ...item, status: 'purchasing' as const } : item)),
  }
  const timestamp = now()
  return done(
    '已确认下单，车次进入采购履约阶段。',
    postOwnerNotice(
      next,
      carpoolId,
      `【已下单】「${carpool.title}」已完成官方下单，进入采购履约阶段。商品到货后我会在这里同步验货与发货进度。`,
      timestamp,
    ),
  )
}

/** 结束拼车：保留订单与群聊历史（V2.0 统一记为已流团，由 recruitOps 负责生成退款） */
export function cancelCarpoolOp(data: AppData, ownerId: string, carpoolId: string, reason = ''): OpResult {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  if (carpool.ownerId !== ownerId) return fail('只有车主可以取消拼车。', data)
  if (carpool.status !== 'recruiting') return fail('这辆拼车已经结束招募。', data)
  const timestamp = now()
  const riders = riderIdsOf(carpool)
  const notifications: Notification[] = riders.map((riderId) => ({
    id: uid('noti'),
    userId: riderId,
    type: 'slot_takeover',
    title: '拼车已结束',
    content: `车主结束了「${carpool.title}」的招募${reason ? `：${reason}` : '，你可以在群聊中查看历史消息，也可以在「我的信誉」中提交投诉。'}`,
    carpoolId,
    createdAt: timestamp,
    read: false,
  }))
  const next: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (item.id === carpoolId ? { ...item, status: 'failed' as const, cancelledAt: timestamp } : item)),
    notifications: [...notifications, ...data.notifications],
  }
  return done(
    '拼车已结束，订单与群聊记录保留。',
    postOwnerNotice(
      next,
      carpoolId,
      `【拼车结束】「${carpool.title}」已由车主结束招募${reason.trim() ? `，原因：${reason.trim()}` : ''}。订单与群聊历史将继续保留。`,
      timestamp,
    ),
  )
}

// ---------------------------------------------------------------------------
// 规则变更（影响已有订单权益时需受影响车员确认）
// ---------------------------------------------------------------------------

export interface RuleChangeDraft {
  rules: string
  fallbackRule: string
  guarantees: PurchaseGuarantees
  feeRules: FeeRules
}

function makeNotification(
  userId: string,
  type: Notification['type'],
  title: string,
  content: string,
  carpoolId: string,
  createdAt: string,
): Notification {
  return { id: uid('noti'), userId, type, title, content, carpoolId, createdAt, read: false }
}

/** 受影响车员：已经付款且不是车主自留订单的成员 */
export function affectedRiderIds(data: AppData, carpoolId: string): string[] {
  const ids = new Set<string>()
  data.orders
    .filter((order) => order.carpoolId === carpoolId && !order.ownerHeld)
    .forEach((order) => ids.add(order.userId))
  return [...ids]
}

/**
 * 车主修改规则：
 * - 没有已有订单时立即生效
 * - 已有订单时生成待确认变更，需要全部受影响车员确认后才会生效
 */
export function proposeRuleChangeOp(
  data: AppData,
  ownerId: string,
  carpoolId: string,
  draft: RuleChangeDraft,
): OpResult<PendingRuleChange> {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  if (carpool.ownerId !== ownerId) return fail('只有车主可以修改拼车规则。', data)
  if (carpool.status === 'completed' || carpool.status === 'failed') return fail('已结束的拼车不能修改规则。', data)

  const affected = affectedRiderIds(data, carpoolId)
  const timestamp = now()

  if (!affected.length) {
    const next = applyRuleChange(data, carpoolId, {
      id: uid('rulechange'),
      createdAt: timestamp,
      draft,
      requiredUserIds: [],
      confirmedUserIds: [],
      status: 'applied',
    })
    return done('规则已更新。', next, {
      id: uid('rulechange'),
      createdAt: timestamp,
      draft,
      requiredUserIds: [],
      confirmedUserIds: [],
      status: 'applied',
    })
  }

  const change: PendingRuleChange = {
    id: uid('rulechange'),
    createdAt: timestamp,
    draft,
    requiredUserIds: affected,
    confirmedUserIds: [],
    status: 'pending',
  }
  const next: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (item.id === carpoolId ? { ...item, pendingRuleChange: change } : item)),
    notifications: [
      ...affected.map((riderId) => makeNotification(
        riderId,
        'rule_change',
        '拼车规则有待确认的变更',
        `车主修改了「${carpool.title}」的规则，需要你确认后才会生效。请到车次详情中确认或驳回。`,
        carpoolId,
        timestamp,
      )),
      ...data.notifications,
    ],
  }
  return done(
    `规则变更已提交，需要 ${affected.length} 位车员确认后生效。`,
    postOwnerNotice(
      next,
      carpoolId,
      `【规则变更】「${carpool.title}」的规则已更新，需要 ${affected.length} 位车员确认后才会生效；已确认订单的商品与价格不会改变。`,
      timestamp,
    ),
    change,
  )
}

/** 应用规则变更：已确认订单的商品与价格快照保持不变，仅更新规则条款 */
export function applyRuleChange(data: AppData, carpoolId: string, change: PendingRuleChange): AppData {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return data
  const nextVersion = (carpool.rulesVersion ?? 1) + 1
  return {
    ...data,
    carpools: data.carpools.map((item) => (item.id !== carpoolId ? item : {
      ...item,
      rules: change.draft.rules,
      fallbackRule: change.draft.fallbackRule,
      guarantees: change.draft.guarantees,
      feeRules: change.draft.feeRules,
      rulesVersion: nextVersion,
      pendingRuleChange: undefined,
    })),
    // 商品与价格快照永不覆盖，只有规则条款随确认结果更新
    orders: data.orders.map((order) => {
      if (order.carpoolId !== carpoolId || !order.rulesSnapshot) return order
      return {
        ...order,
        rulesSnapshot: {
          ...order.rulesSnapshot,
          rulesVersion: nextVersion,
          rules: change.draft.rules,
          fallbackRule: change.draft.fallbackRule,
          guarantees: change.draft.guarantees,
          consentApprovedAt: change.createdAt,
        },
      }
    }),
  }
}

/**
 * 车员确认（或驳回）待生效的规则变更：
 * - 全部受影响车员确认后自动生效
 * - 任一车员驳回则整条变更作废
 */
export function confirmRuleChangeOp(
  data: AppData,
  userId: string,
  carpoolId: string,
  approve: boolean,
): OpResult {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  const change = carpool.pendingRuleChange
  if (!change || change.status !== 'pending') return fail('当前没有待确认的规则变更。', data)
  if (!change.requiredUserIds.includes(userId)) return fail('这条规则变更不需要你确认。', data)
  if (change.confirmedUserIds.includes(userId)) return fail('你已经确认过这条规则变更了。', data)

  const timestamp = now()
  if (!approve) {
    const next: AppData = {
      ...data,
      carpools: data.carpools.map((item) => (item.id === carpoolId
        ? { ...item, pendingRuleChange: { ...change, status: 'rejected' as const, confirmedUserIds: [...change.confirmedUserIds, userId] } }
        : item)),
      notifications: [
        makeNotification(
          carpool.ownerId,
          'rule_change',
          '车员驳回了规则变更',
          `${userId === carpool.ownerId ? '车员' : '有车员'}驳回了「${carpool.title}」的规则变更，本次修改不会生效。`,
          carpoolId,
          timestamp,
        ),
        ...data.notifications,
      ],
    }
    const rider = data.users.find((user) => user.id === userId)
    return fail(
      '你已驳回本次规则变更，车主需要重新发起。',
      postOwnerNotice(
        next,
        carpoolId,
        `【规则变更未通过】${rider?.nickname ?? '一位车员'} 未确认本次规则变更，修改不会生效，后续安排仍按原规则执行。`,
        timestamp,
      ),
    )
  }

  const confirmedUserIds = [...change.confirmedUserIds, userId]
  const allConfirmed = change.requiredUserIds.every((id) => confirmedUserIds.includes(id))
  const updated: PendingRuleChange = { ...change, confirmedUserIds, status: allConfirmed ? 'applied' : 'pending' }

  const withStatus: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (item.id === carpoolId ? { ...item, pendingRuleChange: updated } : item)),
  }
  if (!allConfirmed) {
    return done('已确认你的部分，等待其他车员确认后生效。', withStatus)
  }
  const next = applyRuleChange(withStatus, carpoolId, updated)
  return done(
    '所有受影响车员已确认，规则变更已生效。',
    postOwnerNotice(
      next,
      carpoolId,
      `【规则变更已生效】「${carpool.title}」的新规则已经全部受影响车员确认并生效（规则版本 ${(carpool.rulesVersion ?? 1) + 1}），已确认订单的商品与价格保持不变。`,
      timestamp,
    ),
  )
}

// ---------------------------------------------------------------------------
// 校验辅助
// ---------------------------------------------------------------------------

/** 校验一组份额是否可以占位 */
export function validateSelection(carpool: Carpool | undefined, slotIds: string[], userId: string) {
  if (!carpool) return { ok: false, message: '没有找到这辆拼车。' }
  if (!slotIds.length) return { ok: false, message: '请至少选择一个份额。' }
  if (carpool.ownerId === userId) return { ok: false, message: '车主不能加入自己发起的拼车。' }
  if (carpool.status !== 'recruiting') {
    return { ok: false, message: '这辆拼车已经停止接受新的占位。' }
  }
  const slots = slotIds.map((slotId) => carpool.positions.find((slot) => slot.id === slotId))
  if (slots.some((slot) => !slot)) return { ok: false, message: '所选份额不存在，请返回详情页重新选择。' }
  if (slots.some((slot) => slot!.occupantId)) return { ok: false, message: '所选份额已经被占用，请重新选择。' }
  if (slots.some((slot) => slot!.reservation && slot!.reservation.userId !== userId)) {
    return { ok: false, message: '所选份额正在被其他车员预留，请稍后再试。' }
  }
  return { ok: true, message: '' }
}

/**
 * per_order_limit 按商品级累计校验。
 *
 * 限购按商品（不是按成员、不是按个人）：
 * - 同商品已占位件数 = carpool.positions 中该商品分组下所有 occupantId 非空的份额（含车主自购）；
 * - 本次预留件数 = reservedSlots 中该商品分组下的份额数；
 * - 两者之和 > quoteVersionSnapshot 中该商品的 per_order_limit 时拦截。
 *
 * 仅当快照带有效数字上限且 limitScope === 'per_order' 时启用；
 * 旧车 / 无快照 / per_parcel / pending_review / null 都不硬拦截，只展示。
 *
 * 返回错误消息字符串；通过时返回空串。
 */
function validatePerOrderLimit(
  carpool: Carpool,
  reservedSlots: PositionSlot[],
): string {
  const snapshot = carpool.quoteVersionSnapshot
  if (!snapshot || !Array.isArray(snapshot.items) || snapshot.items.length === 0) return ''

  // 构建 productId → per_order_limit（仅 per_order 作用域）
  const limitByProduct = new Map<string, number>()
  for (const item of snapshot.items) {
    if (item.perOrderLimit === null || item.perOrderLimit === undefined || item.perOrderLimit <= 0) continue
    if (item.limitScope !== 'per_order') continue
    limitByProduct.set(item.productKey, Math.floor(item.perOrderLimit))
  }
  if (limitByProduct.size === 0) return ''

  const groups = carpool.shareGroups ?? []
  const productIdOfSlot = (slot: PositionSlot): string | null => {
    const group = groups.find((g) => g.slotIds.includes(slot.id))
    return group?.productId ?? null
  }

  // 本次预留按商品累计
  const reservedByProduct = new Map<string, number>()
  for (const slot of reservedSlots) {
    const productId = productIdOfSlot(slot)
    if (!productId || !limitByProduct.has(productId)) continue
    reservedByProduct.set(productId, (reservedByProduct.get(productId) ?? 0) + 1)
  }
  if (reservedByProduct.size === 0) return ''

  // 同商品已占位件数（含车主自购 + 已付款车员）
  const occupiedByProduct = new Map<string, number>()
  for (const slot of carpool.positions) {
    if (!slot.occupantId) continue
    const productId = productIdOfSlot(slot)
    if (!productId || !limitByProduct.has(productId)) continue
    occupiedByProduct.set(productId, (occupiedByProduct.get(productId) ?? 0) + 1)
  }

  for (const [productId, reservedCount] of reservedByProduct) {
    const limit = limitByProduct.get(productId)!
    const occupied = occupiedByProduct.get(productId) ?? 0
    if (occupied + reservedCount > limit) {
      // 找到商品名用于错误提示
      const group = groups.find((g) => g.productId === productId)
      const productName = group?.name ?? productId
      return `「${productName}」每单限 ${limit} 件（含车主自购与车员实际占位的同商品件数累计），当前已占 ${occupied} 件，本次再占 ${reservedCount} 件会超过上限，请减少数量或选择其他商品。`
    }
  }
  return ''
}

// ---------------------------------------------------------------------------
// 动态认领（2026-12-07 收尾）
// ---------------------------------------------------------------------------

/**
 * 车员动态认领输入：选商品 + 成员款式（可选） + 数量。
 *
 * 与旧「勾选预生成 slot」模式不同：开放商品在发布时不预生成 slot，
 * 车员认领时才按余量（整车 maxPackageItems − 已占用）和 per_order 限购动态创建 slot，
 * 然后走原有 reserveSlotsOp → confirmOrderOp 完成预留 + 模拟付款。
 */
export interface DynamicClaimInput {
  productId: string
  /** 成员款式（已核实成员名单中的一个）；不选成员时为 undefined */
  member?: string
  /** 认领数量（件） */
  quantity: number
}

/**
 * 动态认领：在一次状态迁移内完成「余量校验 → per_order 校验 → 创建 slot → 预留 → 模拟付款」。
 *
 * 1. 余量 = maxPackageItems − validOccupancyOf.totalSlots；
 * 2. per_order_limit 仅当 limitScope === 'per_order' 时硬拦截，per_parcel / pending_review / null / 空 不硬拦截；
 * 3. 创建 quantity 个 slot（按「商品 × 成员」成组），然后立即写入本次预留；
 * 4. 调用 confirmOrderOp 完成正式占位与订单。
 */
export function dynamicClaimOp(
  data: AppData,
  userId: string,
  carpoolId: string,
  input: DynamicClaimInput,
  options: ConfirmOrderOptions = {},
): OpResult<Order> {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  if (carpool.status !== 'recruiting') return fail('这辆拼车已经停止接受新的占位。', data)
  if (carpool.ownerId === userId) {
    return fail('车主自购不经过模拟付款，请使用车主自购操作。', data)
  }

  const quantity = Math.max(1, Math.floor(input.quantity))
  if (!Number.isInteger(quantity) || quantity <= 0) {
    return fail('认领数量必须是大于 0 的整数。', data)
  }

  // 校验商品是否在开放列表中
  const openProducts = carpool.openProducts ?? []
  const def = openProducts.find((item) => item.productId === input.productId)
  if (!def) {
    return fail('该商品不在本车的开放列表中。', data)
  }
  // 成员款式校验
  if (def.members.length > 0) {
    if (!input.member) return fail('该商品需要选择一个成员款式。', data)
    if (!def.members.includes(input.member)) {
      return fail(`成员款式「${input.member}」不在该商品的已核实名单中。`, data)
    }
  }

  // 1. 整车件数上限校验（统一按 maxPackageItems 计算）
  // 整车件数 = 已占份额（含车主自购）+ 有效预留 + 本次认领。
  // 普通拼邮（single）与混合车（bundle + openProducts 并存）都走该校验；
  // 纯凑套车（maxPackageItems=0）不受此限，仍由 reserveSlotsOp 走 bundle 完整套次逻辑。
  const occupancy = validOccupancyOf(data, carpoolId)
  const capacity = carpool.maxPackageItems ?? 0
  if (capacity > 0) {
    const activeReservations = carpool.positions.filter((slot) => (
      !slot.occupantId && slot.reservation && isReservationAlive(slot)
    )).length
    const remaining = Math.max(0, capacity - occupancy.totalSlots - activeReservations)
    if (quantity > remaining) {
      return fail(`整车包裹只剩 ${remaining} 件容量，请减少本次购买数量。`, data)
    }
  }

  // 2. per_order_limit 硬拦截（仅 per_order 作用域）
  // per_parcel / pending_review / null / 空 都不硬拦截
  const effectiveLimit = (() => {
    if (def.perOrderLimit === null || def.perOrderLimit === undefined || def.perOrderLimit <= 0) return null
    if (def.limitScope !== 'per_order') return null // 非 per_order 作用域不硬拦截
    return Math.floor(def.perOrderLimit)
  })()
  if (effectiveLimit !== null) {
    // 同商品已占位件数（含车主自购 + 已付款车员）
    const occupiedByProduct = carpool.positions.filter((slot) => {
      if (!slot.occupantId) return false
      const group = (carpool.shareGroups ?? []).find((g) => g.slotIds.includes(slot.id))
      return group?.productId === input.productId
    }).length
    if (occupiedByProduct + quantity > effectiveLimit) {
      return fail(
        `「${def.name}」每单限 ${effectiveLimit} 件（含车主自购与车员实际占位的同商品件数累计），当前已占 ${occupiedByProduct} 件，本次再占 ${quantity} 件会超过上限，请减少数量或选择其他商品。`,
        data,
      )
    }
  }

  // 3. 动态创建 slot（按「商品 × 成员」成组）
  const groupKey = `${input.productId}::${input.member ?? ''}`
  const groups = [...(carpool.shareGroups ?? [])]
  let group = groups.find((g) => (
    g.productId === input.productId && (g.member ?? undefined) === (input.member ?? undefined)
  ))
  if (!group) {
    const newId = `grp-${carpool.id}-${groups.length}`
    group = {
      id: newId,
      kind: 'product',
      name: input.member ? `${def.spec} ${input.member}`.trim() : def.name,
      version: def.spec,
      productId: input.productId,
      member: input.member,
      price: def.riderPrice,
      quantity: 0,
      slotIds: [],
    }
    groups.push(group)
  }

  const newSlotIds: string[] = []
  const newPositions: PositionSlot[] = []
  for (let i = 0; i < quantity; i += 1) {
    const slotId = uid('slot')
    newSlotIds.push(slotId)
    newPositions.push({
      id: slotId,
      label: input.member ? `${def.spec} ${input.member}`.trim() : def.spec,
      groupId: group.id,
      price: def.riderPrice,
    })
    group.slotIds.push(slotId)
    group.quantity += 1
  }

  const withSlots: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (item.id !== carpoolId ? item : {
      ...item,
      positions: [...item.positions, ...newPositions],
      shareGroups: groups,
    })),
  }

  // 4. 预留 + 模拟付款（复用原事务）
  const reserved = reserveSlotsOp(withSlots, userId, carpoolId, newSlotIds)
  if (!reserved.ok || !reserved.data) {
    // 预留失败：回滚动态创建的 slot（保留状态一致性）
    const rolledBack: AppData = {
      ...data,
      carpools: data.carpools.map((item) => (item.id !== carpoolId ? item : {
        ...item,
        positions: item.positions,
        shareGroups: (item.shareGroups ?? []).map((g) => (
          g.id === group!.id
            ? { ...g, slotIds: g.slotIds.filter((id) => !newSlotIds.includes(id)), quantity: Math.max(0, g.quantity - newSlotIds.length) }
            : g
        )),
      })),
    }
    return fail(reserved.message, rolledBack)
  }
  return confirmOrderOp(reserved.next, userId, carpoolId, reserved.data.reservationId, options)
}
