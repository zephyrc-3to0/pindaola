/**
 * 模拟车辆数据层（D31）。
 *
 * 数据来源：simulated-cars.json（随快照分发，BASE_URL 前缀）。
 * 唯一数据源：events（type: open/close/claim/revoke + ts + productTail/member/qty）。
 * 按车辆 now 字段回放 events 得当前有效认领与可用余位；
 * 推荐、车辆详情、热力图共用同一 replayCar 结果（验收④：推荐卡与详情页余位一致）。
 *
 * 全部金额由平台 group_price 报价计算，不写死；非真实交易，标注「模拟车」。
 */

export interface SimOpenSlot {
  productTail: string
  unitPrice: number | null
  slots: Array<{ member: string; open: number; ownerSelfQty?: number }>
}

export interface SimCarEvent {
  type: 'open' | 'close' | 'claim' | 'revoke'
  ts: string
  productTail?: string
  member?: string
  qty?: number
}

/** 指定车员认领（补项八：逐笔对齐 GPT 配置，riderId 见 seedCarpools.SEED_RIDERS） */
export interface SimRiderClaim {
  productTail: string
  member: string
  qty: number
  riderId: string
}

export interface SimCar {
  id: string
  eventId: string
  platform: string
  /** GPT 数据的拼车标题（如「YETI 楷灿照片套 3＋邀请函 1，四件整接」） */
  title: string
  /** 说明规则全文（含未凑齐处理、定金、截团后流程等） */
  rulesText: string
  ownerClaims: string[]
  openSlots: SimOpenSlot[]
  /** 指定车员逐笔认领（补项八：对齐 GPT 配置），缺省时回退回放认领 */
  riderClaims?: SimRiderClaim[]
  /** 车主售价口径：platform_group = 平台团购价模拟参数；或具体覆盖调价 */
  sellerPrice: string | number
  /** 邮费分摊（模拟参数）或 null（待确认） */
  shippingShare: number | null
  topUpStatus: 'none' | 'unknown'
  deadline: string
  createdAt: string
  acceptingClaims: boolean
  now: string
  events: SimCarEvent[]
}

export interface SimCarsFile {
  generated_for: string
  seed: number
  note: string
  cars: SimCar[]
}

/** 回放后的某 (productTail, member) 格子状态 */
export interface ReplayedCell {
  productTail: string
  member: string
  /** 开放总量（open 事件累计） */
  opened: number
  /** 当前有效认领（claim - revoke，且 ts<=now） */
  claimed: number
  /** 可用余位 = opened - claimed（仍开放时） */
  freeSlots: number
  /** 近 24h 净新增有效认领（claim-revoke，落在 (now-24h, now] 窗口） */
  netClaims24h: number
  /** 最近开放时间（用于冷门判定） */
  lastOpenTs: string | null
  unitPrice: number | null
}

export interface ReplayResult {
  cells: ReplayedCell[]
  /** 整车当前商品款合计（有效认领 × unitPrice），用于满赠判断 */
  goodsTotal: number
}

const DAY_MS = 24 * 60 * 60 * 1000

/** 按 now 回放一辆车，得到所有格子当前状态（openSlots 提供容量底与单价）。 */
export function replayCar(car: SimCar): ReplayResult {
  const now = new Date(car.now).getTime()
  const winStart = now - DAY_MS

  // 索引：key = `${productTail}::${member}`
  const map = new Map<string, ReplayedCell & { lastOpenTs: string | null }>()
  const unitOf = new Map<string, number | null>()
  for (const s of car.openSlots) {
    unitOf.set(s.productTail, s.unitPrice)
    for (const sl of s.slots) {
      map.set(`${s.productTail}::${sl.member}`, {
        productTail: s.productTail,
        member: sl.member,
        opened: 0,
        claimed: 0,
        freeSlots: 0,
        netClaims24h: 0,
        lastOpenTs: null,
        unitPrice: s.unitPrice,
      })
    }
  }

  for (const ev of car.events) {
    const ts = new Date(ev.ts).getTime()
    if (ts > now) continue // 回放时点：晚于 now 的事件不计
    const key = `${ev.productTail ?? ''}::${ev.member ?? ''}`
    let cell = map.get(key)
    if (!cell) {
      cell = { productTail: ev.productTail ?? '', member: ev.member ?? '', opened: 0, claimed: 0, freeSlots: 0, netClaims24h: 0, lastOpenTs: null, unitPrice: unitOf.get(ev.productTail ?? '') ?? null }
      map.set(key, cell)
    }
    const qty = ev.qty ?? 0
    if (ev.type === 'open') {
      cell.opened += qty
      if (!cell.lastOpenTs || ts > new Date(cell.lastOpenTs).getTime()) cell.lastOpenTs = ev.ts
    } else if (ev.type === 'close') {
      cell.opened = Math.max(0, cell.opened - qty)
    } else if (ev.type === 'claim') {
      cell.claimed += qty
      if (ts > winStart && ts <= now) cell.netClaims24h += qty
    } else if (ev.type === 'revoke') {
      cell.claimed = Math.max(0, cell.claimed - qty)
      if (ts > winStart && ts <= now) cell.netClaims24h -= qty
    }
  }

  let goodsTotal = 0
  const cells: ReplayedCell[] = []
  for (const cell of map.values()) {
    cell.freeSlots = Math.max(0, cell.opened - cell.claimed)
    goodsTotal += cell.claimed * (cell.unitPrice ?? 0)
    cells.push(cell)
  }
  return { cells, goodsTotal }
}

/** 冷门判定：连续开放 ≥24h 无有效认领且仍有余位。 */
export function isColdCell(car: SimCar, cell: ReplayedCell): boolean {
  if (cell.freeSlots <= 0) return false
  if (cell.claimed > 0) return false
  if (!cell.lastOpenTs) return false
  const now = new Date(car.now).getTime()
  const age = now - new Date(cell.lastOpenTs).getTime()
  return age >= DAY_MS
}

export interface Recommendation {
  car: SimCar
  replay: ReplayResult
  /** 能否整单覆盖需求 */
  coversAll: boolean
  /** 缺哪些（productTail）；整单覆盖时为空 */
  missing: Array<{ productTail: string; reason: string }>
  /** 已知费用合计（商品款 × 本次需求件数 + 邮费分摊；费用不完整为 null） */
  knownTotal: number | null
  /** 费用是否完整（sellerPrice 明确 + shippingShare 非 null + topUpStatus=none） */
  costComplete: boolean
  /** 加入后是否达平台满赠门槛 */
  giftReachedAfter: boolean
  /** 留意事项 */
  notes: string[]
}

export interface RequirementLine {
  productTail: string
  quantity: number
  member?: string
}

/**
 * 推荐到车：判断某车能否覆盖需求，并算同口径费用。
 * 凑套按成员位；member 缺省视为任意成员位有位即可。
 */
export function recommendForCar(car: SimCar, replay: ReplayResult, req: RequirementLine[], giftThreshold: number | null): Recommendation {
  const notes: string[] = []
  const missing: Recommendation['missing'] = []

  // 补项八修复3：同商品双行（指定成员 + 不限）并存时，余位只消费一次。
  // 先处理带成员的行（占用该成员位），再处理不限行（只用剩余未指定成员的空位）。
  const memberReq = req.filter((r) => r.member)
  const anyMemberReq = req.filter((r) => !r.member)
  // 记录每个 (productTail, member) 已被带成员行消费的余位
  const consumedByMember = new Map<string, number>()
  for (const r of memberReq) {
    const cells = replay.cells.filter((c) => c.productTail === r.productTail && c.member === r.member)
    const free = cells.reduce((s, c) => s + c.freeSlots, 0)
    const used = Math.min(free, r.quantity)
    consumedByMember.set(`${r.productTail}::${r.member}`, (consumedByMember.get(`${r.productTail}::${r.member}`) ?? 0) + used)
    if (free < r.quantity) {
      missing.push({ productTail: r.productTail, reason: `余位不足（${r.member} 位）：需 ${r.quantity}、可用 ${free}` })
    }
  }
  // 不限行：可用 = 该车该商品全部余位 - 已被带成员行消费的余位
  for (const r of anyMemberReq) {
    const allCells = replay.cells.filter((c) => c.productTail === r.productTail)
    const totalFree = allCells.reduce((s, c) => s + c.freeSlots, 0)
    const consumed = allCells.reduce((s, c) => s + (consumedByMember.get(`${c.productTail}::${c.member}`) ?? 0), 0)
    const free = totalFree - consumed
    if (free < r.quantity) {
      missing.push({ productTail: r.productTail, reason: `余位不足：需 ${r.quantity}、可用 ${free}` })
    }
  }
  const coversAll = missing.length === 0

  // 费用完整判定
  const priceKnown = typeof car.sellerPrice === 'number' || car.sellerPrice === 'platform_group'
  const shippingKnown = car.shippingShare !== null
  const topUpKnown = car.topUpStatus === 'none'
  const costComplete = priceKnown && shippingKnown && topUpKnown

  // 本次需求商品款（用 replay 中各格 unitPrice）
  let reqGoods = 0
  for (const r of req) {
    const cell = replay.cells.find((c) => c.productTail === r.productTail && (r.member ? c.member === r.member : true))
    reqGoods += r.quantity * (cell?.unitPrice ?? 0)
  }

  let knownTotal: number | null = null
  if (costComplete) {
    knownTotal = reqGoods + (car.shippingShare ?? 0)
  }

  // 满赠：加入后整车商品款 >= 门槛
  const goodsAfter = replay.goodsTotal + reqGoods
  const giftReachedAfter = giftThreshold !== null && goodsAfter >= giftThreshold

  if (car.deadline < car.now) notes.push('已过截止')
  if (!car.acceptingClaims) notes.push('停止认领')
  if (!coversAll) notes.push(`缺 ${missing.length} 项`)
  if (costComplete && giftReachedAfter) notes.push('加入后达满赠档')
  if (!costComplete) notes.push('总价待确认')

  return { car, replay, coversAll, missing, knownTotal, costComplete, giftReachedAfter, notes }
}
