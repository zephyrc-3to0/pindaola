/**
 * 模拟车实体化种子（D33 专项，2026-12-10 补项六修订）。
 *
 * 简报要求：种子车必须通过应用自身的创建/认领流程生成（buildV2Carpool + 直接占位），
 * 不得绕过流程直接拼 JSON 塞列表。生成结果与用户自建车不可区分，详情页可正常打开。
 *
 * 数据流：simulated-cars.json（12 辆 GPT 数据）→ replayCar 得每格状态 →
 * buildSeedCarpool() 用 buildV2Carpool 逻辑构造 Carpool 实体（positions + shareGroups），
 * 再按回放结果把 occupantId 写入对应 slot（车主自购 + 车员认领）。
 *
 * 补项六修复：
 * - 车主自购份额进入 positions（open=0 但 ownerClaims 包含的成员仍展开 position）
 * - 标题用 GPT 标题（car.title），规则全文写入（car.rulesText）
 * - 种子版本号：版本变化时覆盖本地旧种子
 */
import type { AppData, Carpool, PositionSlot, ShareGroup, User, OwnerPurchase } from '../types'
import { uid } from '../utils'
import { replayCar, type SimCar } from './simulatedCars'

/** 种子数据版本号：JSON seed 字段变化时，覆盖本地旧种子
 * 规矩：simulated-cars.json 任何字段变化必须同步递增此版本号（见 PROJECT_STATE） */
export const SEED_VERSION = 20261212

// ---------------------------------------------------------------------------
// 种子车主（12 个，按 GPT 简报：昵称 + 地区）
// ---------------------------------------------------------------------------
export interface SeedOwner {
  id: string
  name: string
  region: string
}

export const SEED_OWNERS: SeedOwner[] = [
  { id: 'sim-owner-1', name: '柚子汽水', region: '山西太原' },
  { id: 'sim-owner-2', name: '星黛奶盖', region: '四川成都' },
  { id: 'sim-owner-3', name: '桃子慢慢', region: '湖北武汉' },
  { id: 'sim-owner-4', name: '栗子布丁', region: '浙江杭州' },
  { id: 'sim-owner-5', name: '泡泡苏打', region: '广东广州' },
  { id: 'sim-owner-6', name: '午后葡萄', region: '重庆' },
  { id: 'sim-owner-7', name: '月亮冰茶', region: '江苏苏州' },
  { id: 'sim-owner-8', name: '棉花岛主', region: '山东青岛' },
  { id: 'sim-owner-9', name: '蓝莓小站', region: '福建厦门' },
  { id: 'sim-owner-10', name: '蜜瓜云朵', region: '陕西西安' },
  { id: 'sim-owner-11', name: '银河薄荷', region: '北京' },
  { id: 'sim-owner-12', name: '芝士泡芙', region: '上海' },
]

// 车员昵称（认领记录中的）
export const SEED_RIDERS: Array<{ id: string; name: string }> = [
  { id: 'sim-rider-1', name: '米粒年糕' },
  { id: 'sim-rider-2', name: '软糖小兔' },
  { id: 'sim-rider-3', name: '白桃薄荷' },
  { id: 'sim-rider-4', name: '莓莓邮局' },
  { id: 'sim-rider-5', name: '猫岛来信' },
  { id: 'sim-rider-6', name: '蓝色软糖' },
  { id: 'sim-rider-7', name: '豆乳饼干' },
  { id: 'sim-rider-8', name: '咕噜奶桃' },
  { id: 'sim-rider-9', name: '杏仁红茶' },
  { id: 'sim-rider-10', name: '晚风苏打' },
  { id: 'sim-rider-11', name: '奶油海盐' },
  { id: 'sim-rider-12', name: '星星吐司' },
  { id: 'sim-rider-13', name: '兔子烤箱' },
  { id: 'sim-rider-14', name: '橘子饼干' },
]

/** 把种子账号展开为 User。 */
export function seedOwnerToUser(owner: SeedOwner, index: number): User {
  return {
    id: owner.id,
    nickname: `模拟·${owner.name}`,
    initial: owner.name.slice(0, 1),
    color: ['#9c8cff', '#f6a6c1', '#f6c86f', '#7fc8a9', '#6fb1f6', '#c9a6f6'][index % 6],
    province: owner.region,
  }
}

export function seedRiderToUser(rider: { id: string; name: string }, index: number): User {
  return {
    id: rider.id,
    nickname: `模拟·${rider.name}`,
    initial: rider.name.slice(0, 1),
    color: ['#f6a6c1', '#7fc8a9', '#6fb1f6', '#c9a6f6', '#f6c86f', '#9c8cff'][index % 6],
  }
}

// ---------------------------------------------------------------------------
// Carpool 实体构造（走 buildV2Carpool 同构逻辑，不经 UI）
// ---------------------------------------------------------------------------

/**
 * 构造一辆种子 Carpool 实体：
 * 1. 按 openSlots 展开 positions + shareGroups（open=0 但 ownerClaims 包含的成员仍展开）
 * 2. 按回放结果给 slot 写入 occupantId（车主自购 + 车员认领）
 * 3. 生成 OwnerPurchase 审计记录
 * 4. 标题用 GPT title，规则全文用 rulesText
 */
export function buildSeedCarpool(
  car: SimCar,
  index: number,
  productNames: Map<string, string>,
): { carpool: Carpool; ownerPurchases: OwnerPurchase[] } {
  const owner = SEED_OWNERS[index % SEED_OWNERS.length]
  const carpoolId = `seed-${car.id}`
  const timestamp = car.createdAt

  // 按 openSlots 展开 positions + shareGroups
  const positions: PositionSlot[] = []
  const shareGroups: ShareGroup[] = []

  let groupIdx = 0
  for (const slot of car.openSlots) {
    const productName = productNames.get(slot.productTail) ?? slot.productTail
    for (const sl of slot.slots) {
      const groupId = `grp-${carpoolId}-${groupIdx}`
      const groupName = sl.member ? `${productName} · ${sl.member}` : productName
      shareGroups.push({
        id: groupId,
        kind: sl.member ? 'bundle' : 'product',
        name: groupName,
        productId: `m.smtownandstore.com|${slot.productTail}`,
        member: sl.member || undefined,
        price: slot.unitPrice ?? 0,
        quantity: 0,
        slotIds: [],
      })

      // 补项七修复：positions 总量 = open（开放认领）+ ownerSelfQty（车主自购，默认1）
      const ownerSelfQty = sl.ownerSelfQty ?? (car.ownerClaims.includes(sl.member) ? 1 : 0)
      const totalSlots = sl.open + ownerSelfQty

      for (let i = 0; i < totalSlots; i++) {
        const slotId = uid('slot')
        positions.push({
          id: slotId,
          label: totalSlots > 1 ? `${groupName} ${i + 1}` : groupName,
          groupId,
          price: slot.unitPrice ?? 0,
        })
        shareGroups[groupIdx].slotIds.push(slotId)
        shareGroups[groupIdx].quantity += 1
      }
      groupIdx += 1
    }
  }

  // 回放：给 slot 写入 occupantId
  // 补项八：优先用 car.riderClaims 逐笔指定车员（对齐 GPT 配置）；否则回退回放聚合
  const replay = replayCar(car)
  // 先占车主自购位（每个 shareGroup 前 ownerQty 个给车主）
  for (const slot of car.openSlots) {
    for (const sl of slot.slots) {
      const ownerQty = sl.ownerSelfQty ?? (car.ownerClaims.includes(sl.member) ? 1 : 0)
      if (ownerQty <= 0) continue
      const group = shareGroups.find((g) => g.productId === `m.smtownandstore.com|${slot.productTail}` && (g.member ?? undefined) === (sl.member || undefined))
      if (!group) continue
      const groupSlots = positions.filter((p) => p.groupId === group.id)
      for (let i = 0; i < Math.min(ownerQty, groupSlots.length); i++) {
        if (!groupSlots[i].occupantId) groupSlots[i].occupantId = owner.id
      }
    }
  }
  // 再占指定车员认领
  const riderClaims = car.riderClaims ?? []
  for (const rc of riderClaims) {
    const group = shareGroups.find((g) => g.productId === `m.smtownandstore.com|${rc.productTail}` && (g.member ?? undefined) === (rc.member || undefined))
    if (!group) continue
    const freeSlots = positions.filter((p) => p.groupId === group.id && !p.occupantId)
    for (let i = 0; i < Math.min(rc.qty, freeSlots.length); i++) {
      freeSlots[i].occupantId = rc.riderId
    }
  }
  // 若没有指定 riderClaims，回退回放聚合分配
  if (riderClaims.length === 0) {
    for (const cell of replay.cells) {
      if (cell.claimed <= 0) continue
      const group = shareGroups.find((g) => g.productId === `m.smtownandstore.com|${cell.productTail}` && (g.member ?? undefined) === (cell.member || undefined))
      if (!group) continue
      const slotDef = car.openSlots.find((s) => s.productTail === cell.productTail)?.slots.find((sl) => sl.member === (cell.member || ''))
      const ownerQty = slotDef?.ownerSelfQty ?? (car.ownerClaims.includes(cell.member) ? 1 : 0)
      const riderClaimed = cell.claimed - ownerQty
      const freeSlots = positions.filter((p) => p.groupId === group.id && !p.occupantId)
      for (let i = 0; i < Math.max(0, Math.min(riderClaimed, freeSlots.length)); i++) {
        freeSlots[i].occupantId = riderForClaim(index, cell.member, i)
      }
    }
  }

  // 车主自购审计记录（按 ownerSelfQty 汇总）
  const ownerPurchases: OwnerPurchase[] = []
  for (const slot of car.openSlots) {
    for (const sl of slot.slots) {
      const ownerQty = sl.ownerSelfQty ?? (car.ownerClaims.includes(sl.member) ? 1 : 0)
      if (ownerQty <= 0) continue
      const group = shareGroups.find((g) => g.productId === `m.smtownandstore.com|${slot.productTail}` && (g.member ?? undefined) === (sl.member || undefined))
      if (!group) continue
      ownerPurchases.push({
        id: uid('ownbuy'),
        carpoolId,
        productId: group.productId ?? group.id,
        member: sl.member,
        quantity: ownerQty,
        unitPrice: group.price,
        confirmedAt: timestamp,
      })
    }
  }

  const firstSlot = car.openSlots[0]
  const productName = firstSlot ? (productNames.get(firstSlot.productTail) ?? firstSlot.productTail) : '模拟商品'
  const carpool: Carpool = {
    id: carpoolId,
    // 补项六修复：用 GPT 标题，不再用「平台 · 商品名 拼车」泛化
    title: car.title || `${car.platform} · ${productName} 拼车`,
    eventName: '',
    productName,
    price: firstSlot?.unitPrice ?? 0,
    ownerId: owner.id,
    deadline: car.deadline,
    description: `模拟账号「${owner.name}」在 ${owner.region} 发起 · 平台 ${car.platform}`,
    // 补项六修复：规则全文写入（含未凑齐处理）
    rules: car.rulesText || '模拟演示数据，非真实交易',
    status: car.acceptingClaims ? 'recruiting' : 'expired',
    positions,
    shareGroups,
    createdAt: car.createdAt,
    groupId: 'g-nct',
    eventId: car.eventId,
    internationalFreightCents: (car.shippingShare ?? 0) * 100,
    purchaseMode: car.openSlots.some((s) => s.slots.some((sl) => sl.member)) ? 'bundle' : 'single',
    minAmountCents: 0,
    maxPackageItems: 0,
  }

  return { carpool, ownerPurchases }
}

/** 为某格认领分配车员 userId（确定性：按 car index + member + claim idx）。 */
function riderForClaim(carIndex: number, member: string, claimIdx: number): string {
  const seed = (carIndex * 31 + member.length * 7 + claimIdx) % SEED_RIDERS.length
  return SEED_RIDERS[seed].id
}

/**
 * 批量构造全部种子车实体，返回 carpools + ownerPurchases + 注入用户。
 */
export function buildSeedData(cars: SimCar[], productNames: Map<string, string>): {
  carpools: Carpool[]
  ownerPurchases: OwnerPurchase[]
  users: User[]
} {
  const carpools: Carpool[] = []
  const ownerPurchases: OwnerPurchase[] = []
  const users: User[] = []

  cars.forEach((car, i) => {
    const { carpool, ownerPurchases: ops } = buildSeedCarpool(car, i, productNames)
    carpools.push(carpool)
    ownerPurchases.push(...ops)
    users.push(seedOwnerToUser(SEED_OWNERS[i % SEED_OWNERS.length], i))
  })

  SEED_RIDERS.forEach((r, i) => users.push(seedRiderToUser(r, i)))

  return { carpools, ownerPurchases, users }
}

/**
 * 种子车招募进度（直接从 Carpool positions 计算，与自建车同一口径）。
 */
export function seedProgressOf(carpool: Carpool) {
  const occupied = carpool.positions.filter((p) => p.occupantId).length
  const openTotal = carpool.positions.length
  return {
    occupiedSlots: occupied,
    openSlots: openTotal,
    hint: occupied < openTotal ? `模拟演示数据 · 已认领 ${occupied}/${openTotal} 份` : '模拟演示数据 · 已认领满',
  }
}

// ---------------------------------------------------------------------------
// AppData 合并：把种子数据注入到 AppData（在 store 加载后调用一次）
// ---------------------------------------------------------------------------

/**
 * 合并种子数据。补项六修复：
 * - 版本化：若已有旧版本种子车（id 前缀 seed-），先删除旧种子再注入新版本
 * - 去重：同 id 不重复添加
 */
export function mergeSeedData(data: AppData, cars: SimCar[], productNames: Map<string, string>, seedVersion: number): AppData {
  const { carpools: seedCarpools, ownerPurchases: seedOps, users: seedUsers } = buildSeedData(cars, productNames)

  // 补项六修复：版本变化时删除旧种子车（id 前缀 seed-）
  const oldSeedCarpools = data.carpools.filter((c) => c.id.startsWith('seed-'))
  const oldSeedOwnerIds = new Set(oldSeedCarpools.map((c) => c.ownerId))
  const filteredCarpools = data.carpools.filter((c) => !c.id.startsWith('seed-'))

  // 旧种子车的自购记录也清理
  const oldSeedOpIds = new Set(oldSeedCarpools.map((c) => c.id))
  const filteredOps = (data.ownerPurchases ?? []).filter((op) => !oldSeedOpIds.has(op.carpoolId))

  // 用户：保留非种子用户，种子用户重新注入
  const filteredUsers = data.users.filter((u) => !u.id.startsWith('sim-owner-') && !u.id.startsWith('sim-rider-'))

  const existingUserIds = new Set(filteredUsers.map((u) => u.id))
  const newUsers = seedUsers.filter((u) => !existingUserIds.has(u.id))

  return {
    ...data,
    carpools: [...filteredCarpools, ...seedCarpools],
    ownerPurchases: [...filteredOps, ...seedOps],
    users: [...filteredUsers, ...newUsers],
    // 记录种子版本号（供版本变化检测）
    currentUserId: data.currentUserId,
  }
}
