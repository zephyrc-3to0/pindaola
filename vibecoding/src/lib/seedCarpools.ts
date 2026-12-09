/**
 * 模拟车实体化种子转换（D33 专项）。
 *
 * 把 simulated-cars.json 12 辆模拟车转换为广场车实体（Carpool，与用户自建车同结构），
 * 与自建车同列、同筛选排序、同车卡组件渲染。车主取模拟账号（12 个，昵称+地区），
 * 车员认领由事件流回放生成认领记录（positions.occupantId）。
 * 事件流（simulated-cars.json）仍供推荐/热力图读取。
 *
 * 进度口径：positions = 全部开放位置（按回放 freeSlots 余量展开），
 * recruitmentStateOf(data, carpool.id) 因 seed 车不在 data.carpools 中而查不到，
 * 故车卡渲染改用 seedProgressOf 读取回放结果（已占 / 开放总量）。
 */
import type { Carpool, PositionSlot, CarpoolStatus, User } from '../types'
import { replayCar, type SimCar } from './simulatedCars'

// 12 个模拟车主账号（昵称+地区，标注模拟账号）
export interface SeedOwner {
  id: string
  name: string
  region: string
}

export const SEED_OWNERS: SeedOwner[] = [
  { id: 'sim-owner-1', name: '星黛露', region: '上海' },
  { id: 'sim-owner-2', name: '云深', region: '北京' },
  { id: 'sim-owner-3', name: '草莓牛奶', region: '广州' },
  { id: 'sim-owner-4', name: '小鹿', region: '成都' },
  { id: 'sim-owner-5', name: '夜航', region: '杭州' },
  { id: 'sim-owner-6', name: '蜜桃', region: '南京' },
  { id: 'sim-owner-7', name: '海边', region: '深圳' },
  { id: 'sim-owner-8', name: '小太阳', region: '武汉' },
  { id: 'sim-owner-9', name: '梧桐', region: '西安' },
  { id: 'sim-owner-10', name: '晚风', region: '重庆' },
  { id: 'sim-owner-11', name: '橘子海', region: '厦门' },
  { id: 'sim-owner-12', name: '银河', region: '长沙' },
]

/** 把种子车主展开为 User（供 EventSquarePage 注入 data.users，使车卡能渲染车主昵称/地区）。 */
export function seedOwnerToUser(owner: SeedOwner, index: number): User {
  return {
    id: owner.id,
    nickname: `模拟·${owner.name}`,
    initial: owner.name.slice(0, 1),
    color: ['#9c8cff', '#f6a6c1', '#f6c86f', '#7fc8a9', '#6fb1f6', '#c9a6f6'][index % 6],
    province: owner.region,
  }
}

export interface SimOpenSlot {
  productTail: string
  unitPrice: number | null
  slots: Array<{ member: string; open: number }>
}

interface SimCarLike {
  id: string
  eventId: string
  platform: string
  ownerClaims: string[]
  openSlots: SimOpenSlot[]
  deadline: string
  createdAt: string
  acceptingClaims: boolean
}

/** 种子车：实体本身的开放位置（与用户自建车同构，供车卡渲染「招募进度」）。 */
function buildPositions(car: SimCarLike, productNames: Map<string, string>): PositionSlot[] {
  const positions: PositionSlot[] = []
  for (const s of car.openSlots) {
    const name = productNames.get(s.productTail) ?? s.productTail
    for (const sl of s.slots) {
      // open = 该成员格开放总量（事件流回放后余量更精细，但实体化展示总量即可）
      for (let i = 0; i < sl.open; i++) {
        positions.push({
          id: `seed-pos-${car.id}-${s.productTail}-${sl.member}-${i}`,
          label: `${name} · ${sl.member}`,
          price: s.unitPrice ?? 0,
        })
      }
    }
  }
  return positions
}

/** 把一辆模拟车转 Carpool 实体。productNames: 尾号→商品名映射。 */
export function simCarToCarpool(car: SimCarLike, index: number, productNames: Map<string, string>): Carpool {
  const owner = SEED_OWNERS[index % SEED_OWNERS.length]
  const status: CarpoolStatus = car.acceptingClaims ? 'recruiting' : 'expired'
  const firstSlot = car.openSlots[0]
  const productName = firstSlot ? (productNames.get(firstSlot.productTail) ?? firstSlot.productTail) : '模拟商品'
  return {
    id: `seed-${car.id}`,
    title: `${car.platform} · ${productName} 拼车`,
    eventName: '',
    productName,
    price: firstSlot?.unitPrice ?? 0,
    ownerId: owner.id,
    deadline: car.deadline,
    description: `模拟账号「${owner.name}」在 ${owner.region} 发起 · 平台 ${car.platform}`,
    rules: '模拟演示数据，非真实交易',
    status,
    positions: buildPositions(car, productNames),
    createdAt: car.createdAt,
    groupId: '',
    eventId: car.eventId,
  }
}

/** 批量转换全部模拟车为 Carpool 实体列表。 */
export function buildSeedCarpools(cars: SimCarLike[], productNames: Map<string, string>): Carpool[] {
  return cars.map((car, i) => simCarToCarpool(car, i, productNames))
}

/**
 * 种子车招募进度：事件流回放得开放总量与当前有效认领。
 * seed 车不在 data.carpools 中，recruitmentStateOf 查不到，故用此派生替代。
 */
export function seedProgressOf(car: SimCar) {
  const replay = replayCar(car)
  const occupied = replay.cells.reduce((s, c) => s + c.claimed, 0)
  const openTotal = replay.cells.reduce((s, c) => s + c.opened, 0)
  const hint = car.acceptingClaims
    ? `模拟演示数据 · 已认领 ${occupied}/${openTotal} 份`
    : '模拟演示数据 · 已停止认领'
  return { occupiedSlots: occupied, openSlots: openTotal, hint }
}
