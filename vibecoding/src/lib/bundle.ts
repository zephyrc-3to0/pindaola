/**
 * V2.1 凑套（整套购买）编排：套次 × 成员。
 *
 * 一辆车可以凑多套，每套包含若干成员位置；
 * 位置按「套次 × 成员」生成，车员认领后能明确知道自己是第几套的哪个成员。
 *
 * 这里的函数都是纯函数，发布表单与单元测试共用同一套规则。
 */
import type { PurchaseMode } from '../types'

/** 单辆车允许的套数范围 */
export const BUNDLE_SETS_RANGE = { min: 1, max: 10 } as const

/** 一个凑套位置：某商品、某个成员、第几套 */
export interface BundlePosition {
  productId: string
  member: string
  /** 套次（0 起） */
  setIndex: number
}

/** 某个商品的凑套方案 */
export interface BundlePlan {
  productId: string
  /** 是否开放这个商品的凑套 */
  opened: boolean
  /** 套数 */
  sets: number
  /** 成员 → 参与的套次（0 起，升序） */
  lineup: Record<string, number[]>
}

/** 位置的唯一键：商品 + 成员 + 套次 */
export function bundlePositionKey(productId: string, member: string, setIndex: number) {
  return `${productId}::${member}::${setIndex}`
}

/** 位置的展示名称；有套次时带上「第 N 套」 */
export function positionLabel(spec: string, member: string, setIndex?: number) {
  const base = `${spec} ${member}`.trim()
  if (typeof setIndex !== 'number') return base
  return `${base} 第${setIndex + 1}套`
}

/**
 * 默认方案：未开放；打开后全部成员都参与全部套次。
 */
export function defaultBundlePlan(productId: string, members: string[], sets = 1, opened = false): BundlePlan {
  const setCount = Math.max(BUNDLE_SETS_RANGE.min, Math.min(BUNDLE_SETS_RANGE.max, Math.floor(sets) || 1))
  const lineup: Record<string, number[]> = {}
  members.forEach((member) => {
    lineup[member] = Array.from({ length: setCount }, (_, index) => index)
  })
  return { productId, opened, sets: setCount, lineup }
}

/**
 * 调整套数：新增的套次沿用第一套的阵容，缩减套次时同步裁剪。
 */
export function resizeBundlePlan(plan: BundlePlan, sets: number): BundlePlan {
  const setCount = Math.max(BUNDLE_SETS_RANGE.min, Math.min(BUNDLE_SETS_RANGE.max, Math.floor(sets) || 1))
  if (setCount === plan.sets) return plan
  const lineup: Record<string, number[]> = {}
  Object.entries(plan.lineup).forEach(([member, indexes]) => {
    const kept = indexes.filter((index) => index < setCount)
    // 增加套次时，第一套里有的成员自动加入新增的套次
    if (setCount > plan.sets && kept.includes(0)) {
      for (let index = plan.sets; index < setCount; index += 1) kept.push(index)
    }
    lineup[member] = kept.sort((a, b) => a - b)
  })
  return { ...plan, sets: setCount, lineup }
}

/** 打开 / 关闭某个商品的凑套 */
export function toggleBundleOpened(plan: BundlePlan, opened: boolean): BundlePlan {
  return { ...plan, opened }
}

/** 切换某个成员是否参与某一套 */
export function toggleBundleMember(plan: BundlePlan, member: string, setIndex: number, included: boolean): BundlePlan {
  const current = plan.lineup[member] ?? []
  const next = included
    ? [...new Set([...current, setIndex])].sort((a, b) => a - b)
    : current.filter((index) => index !== setIndex)
  return { ...plan, lineup: { ...plan.lineup, [member]: next } }
}

/** 方案生成的全部位置 */
export function bundlePositionsOf(plan: BundlePlan): BundlePosition[] {
  const positions: BundlePosition[] = []
  Object.entries(plan.lineup).forEach(([member, indexes]) => {
    indexes.forEach((setIndex) => positions.push({ productId: plan.productId, member, setIndex }))
  })
  return positions.sort((a, b) => a.setIndex - b.setIndex || a.member.localeCompare(b.member))
}

/** 方案中某一套的成员 */
export function membersOfSet(plan: BundlePlan, setIndex: number): string[] {
  return Object.entries(plan.lineup)
    .filter(([, indexes]) => indexes.includes(setIndex))
    .map(([member]) => member)
    .sort((a, b) => a.localeCompare(b))
}

/** 方案的总位置数 */
export function bundlePositionCount(plan: BundlePlan): number {
  return Object.values(plan.lineup).reduce((sum, indexes) => sum + indexes.length, 0)
}

/** 草稿中的凑套位置；兼容旧草稿用 quantity 表示连续多套。 */
export interface BundleDraftPosition {
  member?: string
  quantity: number
  setIndex?: number
}

/**
 * 从草稿位置还原凑套方案。
 *
 * 新草稿每条记录对应一个「套次 × 成员」位置；旧草稿没有 setIndex，
 * quantity 则按从第一套开始的连续位置解释。未保存的成员保持未选中，
 * 避免还原部分阵容时意外重新勾选全团。
 */
export function restoreBundlePlan(
  productId: string,
  members: string[],
  items: BundleDraftPosition[],
): BundlePlan | undefined {
  const saved = items.filter((item): item is BundleDraftPosition & { member: string } => (
    Boolean(item.member) && members.includes(item.member ?? '')
  ))
  if (!saved.length) return undefined

  const requestedSets = saved.reduce((maximum, item) => {
    const start = Math.max(0, Math.floor(item.setIndex ?? 0))
    const quantity = Math.max(1, Math.floor(item.quantity) || 1)
    return Math.max(maximum, start + quantity)
  }, 1)
  const sets = Math.min(BUNDLE_SETS_RANGE.max, requestedSets)
  const lineup: Record<string, number[]> = Object.fromEntries(members.map((member) => [member, []]))

  saved.forEach((item) => {
    const start = Math.max(0, Math.floor(item.setIndex ?? 0))
    const quantity = Math.max(1, Math.floor(item.quantity) || 1)
    const indexes = lineup[item.member] ?? []
    for (let offset = 0; offset < quantity; offset += 1) {
      const setIndex = start + offset
      if (setIndex < sets && !indexes.includes(setIndex)) indexes.push(setIndex)
    }
    lineup[item.member] = indexes.sort((a, b) => a - b)
  })

  return { productId, opened: true, sets, lineup }
}

/** 是否为凑套模式 */
export function isBundleMode(mode: PurchaseMode) {
  return mode === 'bundle'
}
