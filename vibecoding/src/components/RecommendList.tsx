/**
 * 推荐到车卡区（D33 补项三）——只放算价面板，结论先行。
 *
 * 最多 3 张：整单组优先（费用完整同口径按总价排；费用不全标「总价待确认」保留整单组），
 * 不足 3 以部分匹配按可满足件数降序补足。覆盖 0 件的车不出现。
 * 卡面人话：「可买 X/Y 件 · 缺 <商品名> · <成员中文> ×N」（禁尾号）。
 * 自开金额按当前清单算（复用计算器同口径：取可计算平台最低预计合计）；
 * 推荐卡「定位到这辆车」滚动到主区种子车卡（锚点 seed-{carId}）。
 * 即时显示：cars 尚未加载时不阻塞，cars 为空时给空态；cars 加载完成后立即显示。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { productKeyTail, type CalculatorLine, type PlatformCalculation } from '../lib/purchaseCalculator'
import type { EventProduct } from '../types'
import { memberCn } from '../lib/memberNames'
import {
  replayCar, recommendForCar,
  type SimCar, type SimCarsFile, type Recommendation, type RequirementLine,
} from '../lib/simulatedCars'

const MAIN_REQ: RequirementLine[] = [
  { productTail: '29726', quantity: 3, member: 'HAECHAN' },
  { productTail: '29729', quantity: 1, member: 'HAECHAN' },
]

interface Props {
  eventId: string
  calcLines: CalculatorLine[]
  products: EventProduct[]
  /** 计算器逐平台结果（自开金额同口径复用） */
  calculations?: PlatformCalculation[]
  /** 解析失败态：true 时不显示示例/旧推荐，只显示核对入口 */
  failed?: boolean
  /** 当前高亮的车卡 id 集合（多车分级） */
  highlightedCarIds?: Set<string>
  /** 切换某辆车的高亮 */
  onToggleHighlight?: (carId: string) => void
  /** 推荐结果变化时回调（自动分级高亮 ≤3 车） */
  onAutoHighlight?: (carIds: string[]) => void
  /** 主区车卡滚动定位回调（传入原始 carId） */
  onLocate?: (carId: string) => void
}

export function RecommendList({ eventId, calcLines, products, calculations = [], failed = false, highlightedCarIds = new Set(), onToggleHighlight, onAutoHighlight, onLocate }: Props) {
  const [cars, setCars] = useState<SimCar[] | null>(null)
  const lastAutoRef = useRef<string>('')

  useEffect(() => {
    let alive = true
    fetch(`${import.meta.env.BASE_URL}simulated-cars.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: SimCarsFile) => { if (alive) setCars(d.cars.filter((c) => c.eventId === eventId)) })
      .catch(() => { if (alive) setCars([]) })
    return () => { alive = false }
  }, [eventId])

  const req: RequirementLine[] = useMemo(() => {
    // 补项十三修复5：失败态（模型与规则均未识别）不回退示例三卡——req 为空、picked 自然空、高亮全清。
    if (failed) return []
    if (!calcLines || calcLines.length === 0) return MAIN_REQ
    return calcLines.map((l) => ({ productTail: productKeyTail(l.productId), quantity: l.quantity, member: l.member }))
  }, [calcLines, failed])
  const reqTotalQty = req.reduce((s, r) => s + r.quantity, 0)
  const isSample = !failed && (!calcLines || calcLines.length === 0)

  // 商品尾号→名称
  const nameOf = (tail: string) => products.find((p) => productKeyTail(p.id) === tail)?.name ?? tail

  const recs: Recommendation[] = useMemo(() => {
    if (!cars) return []
    return cars.map((car) => recommendForCar(car, replayCar(car), req, car.platform === 'YETI' ? 266 : null))
  }, [cars, req])

  function coveredQty(r: Recommendation): number {
    if (r.coversAll) return reqTotalQty
    // 补项十三修复3：三行余位池真扣减——全行单一池游标。
    // 顺序：先指定成员行逐行扣、再按行序扣任意行。任意行之间共享同一池余量。
    arbitraryConsumed.clear()
    const rows = rowPoolConsume(r)
    return rows.reduce((s, x) => s + x.bought, 0)
  }

  /**
   * 补项十三修复3：全行单一池游标扣减。
   * 池余量按 productTail 维度累计 free（不限行可以吃任意成员 free）。
   * 逐行顺序扣减：指定成员行先扣（占用具体成员 free），任意行按行序扣（吃剩余 free）。
   * 「楷灿×3 + 任意×3 + 任意×1」在 3 free 车上：楷灿行先吃、任意×3 吃剩、任意×1 池已空=0。
   */
  function rowPoolConsume(r: Recommendation): { productTail: string; member?: string; bought: number; gap: number }[] {
    // 每个 productTail 的「总 free」与「成员 free 已占用 map」
    const tailTotalFree = new Map<string, number>()
    const memberConsumed = new Map<string, number>() // key: `${tail}::${member}`
    for (const cell of r.replay.cells) {
      tailTotalFree.set(cell.productTail, (tailTotalFree.get(cell.productTail) ?? 0) + cell.freeSlots)
    }
    const rows: { productTail: string; member?: string; bought: number; gap: number }[] = []
    // 指定成员行：占具体成员 free，记录到 memberConsumed；同时减少 tailTotalFree 的「可用余量」
    for (const line of req.filter((l) => l.member)) {
      const cells = r.replay.cells.filter((c) => c.productTail === line.productTail && c.member === line.member)
      const free = cells.reduce((s, c) => s + c.freeSlots, 0)
      const used = Math.min(free, line.quantity)
      memberConsumed.set(`${line.productTail}::${line.member}`, (memberConsumed.get(`${line.productTail}::${line.member}`) ?? 0) + used)
      rows.push({ productTail: line.productTail, member: line.member, bought: used, gap: line.quantity - used })
    }
    // 任意行：按行序扣「该 productTail 总 free - 该 productTail 下所有成员已消耗」的余量
    for (const line of req.filter((l) => !l.member)) {
      const totalFree = tailTotalFree.get(line.productTail) ?? 0
      const memberUsed = r.replay.cells
        .filter((c) => c.productTail === line.productTail)
        .reduce((s, c) => s + (memberConsumed.get(`${c.productTail}::${c.member}`) ?? 0), 0)
      // 任意行之间也共享池：任意行上一行消耗的量也计入
      const arbitraryUsed = arbitraryConsumed.get(line.productTail) ?? 0
      const remain = Math.max(0, totalFree - memberUsed - arbitraryUsed)
      const used = Math.min(remain, line.quantity)
      arbitraryConsumed.set(line.productTail, arbitraryUsed + used)
      rows.push({ productTail: line.productTail, member: undefined, bought: used, gap: line.quantity - used })
    }
    return rows
  }
  // 任意行共享池（每次 perRowBreakdown / coveredQty 调用独立）
  const arbitraryConsumed = new Map<string, number>()

  /**
   * 补项十修复3：推荐卡按行写来源——哪行买到几件、哪行缺几件。
   * 复用 rowPoolConsume 口径，保证卡片文案与 coveredQty 数值一致。
   */
  function perRowBreakdown(r: Recommendation): { productTail: string; member?: string; bought: number; gap: number }[] {
    // 重置任意行共享池，避免多次调用累计
    arbitraryConsumed.clear()
    return rowPoolConsume(r)
  }

  // 自开金额复用计算器同口径：取可计算平台中预计合计最低者（与 PurchaseCalculatorPanel 同口径）
  const selfOpenTotal = useMemo(() => {
    if (isSample) return null // 示例清单不预载价格
    if (!calculations || calculations.length === 0) return null
    const comparable = calculations.filter((c) => c.purchasable && c.grandTotal !== null)
    if (comparable.length === 0) return null
    return Math.min(...comparable.map((c) => c.grandTotal ?? Infinity))
  }, [calculations, isSample])

  // 补项十修复1：面板最终展示列表（过滤零覆盖→排序→截取≤3）单一来源。
  // 高亮从这份列表直接派生——推荐卡与高亮同一份列表，首帧即生效，等级=顺序。
  const picked: Recommendation[] = useMemo(() => {
    if (failed || cars === null) return []
    const fullN = recs.filter((r) => r.coversAll)
    const pricedN = fullN.filter((r) => r.costComplete && r.knownTotal !== null).sort((a, b) => (a.knownTotal ?? 0) - (b.knownTotal ?? 0))
    const unpricedN = fullN.filter((r) => !r.costComplete)
    const partialN = recs.filter((r) => !r.coversAll && coveredQty(r) > 0).sort((a, b) => coveredQty(b) - coveredQty(a))
    const out: Recommendation[] = []
    out.push(...pricedN, ...unpricedN)
    for (const p of partialN) {
      if (out.length >= 3) break
      out.push(p)
    }
    return out.slice(0, 3)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recs, failed])

  // 高亮从 picked 直接派生（useLayoutEffect 保证首帧同步，不依赖手动触发）
  const pickedIdsKey = picked.map((r) => `seed-${r.car.id}`).join(',')
  useLayoutEffect(() => {
    if (pickedIdsKey === lastAutoRef.current) return
    lastAutoRef.current = pickedIdsKey
    onAutoHighlight?.(pickedIdsKey ? pickedIdsKey.split(',') : [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedIdsKey])

  // cars 加载中（null）：不阻塞，给轻提示；cars 已加载但为空：给空态
  if (cars === null) {
    return <p className="rounded-lg bg-cream p-3 text-[11px] text-muted">正在读取车辆数据…</p>
  }

  // 待确认态：清单有成员未定 → 提示可选任意成员位（不阻塞推荐）
  const hasPending = req.some((r) => !r.member)

  // picked 已在上方 useMemo 派生（单一来源），此处直接复用

  // 补项七修复：解析失败态——不显示示例/旧推荐，只显示核对入口
  if (failed) {
    return (
      <div className="space-y-2">
        <h3 className="text-sm font-black text-bark">结论</h3>
        <p className="rounded-lg bg-cream p-3 text-[11px] text-muted">
          上次解析未识别到商品，请核对输入或手动添加清单
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-black text-bark">结论</h3>
        {isSample && <span className="rounded-full bg-cream px-2 py-0.5 text-[10px] font-bold text-muted">示例清单</span>}
      </div>

      {/* 自开方案（金额复用计算器同口径：取可计算平台最低预计合计） */}
      <div className="rounded-xl border border-dim/40 bg-cream p-3">
        <p className="text-xs font-black text-bark">自开方案</p>
        <p className="mt-1 text-sm font-bold text-ink">
          {selfOpenTotal !== null ? `约 ¥${selfOpenTotal}` : '待计算器计算'}
          <span className="ml-2 text-[11px] font-normal text-muted">整单可开 · 不与车混排</span>
        </p>
      </div>

      {picked.length === 0 && !isSample && (
        <p className="rounded-lg bg-cream p-3 text-[11px] text-muted">当前没有车辆能满足这份清单 · 可编辑清单或自开</p>
      )}

      {hasPending && (
        <p className="rounded-lg bg-cream p-2 text-[10px] text-muted">部分成员未定，按任意成员位匹配；可在清单中指定成员</p>
      )}

      {picked.map((r, idx) => {
        const cq = r.coversAll ? reqTotalQty : coveredQty(r)
        // 补项十修复3/4：按行写来源 + 缺项直写「缺 N 件」、成员名正确（不重复）
        const rows = perRowBreakdown(r)
        const rowText = rows.map((row) => {
          const memberLabel = row.member ? `·${memberCn(row.member)}` : '·任意'
          const nameLabel = nameOf(row.productTail)
          if (row.gap === 0) return `${nameLabel}${memberLabel} 买${row.bought}件`
          return `${nameLabel}${memberLabel} 买${row.bought}件 缺${row.gap}件`
        }).join(' / ')
        // 分级高亮——首选最深、第二中、第三最浅
        const isHighlighted = highlightedCarIds.has(`seed-${r.car.id}`)
        const highlightClass = isHighlighted
          ? idx === 0
            ? 'rounded-xl border-2 border-sageDeep bg-white p-3 shadow-md'
            : idx === 1
              ? 'rounded-xl border-2 border-sage/60 bg-white p-3 shadow-sm'
              : 'rounded-xl border border-sage/30 bg-white p-3'
          : 'rounded-xl border border-linen bg-white p-3'
        const badgeClass = idx === 0 ? 'bg-sageDeep text-white' : idx === 1 ? 'bg-sage/60 text-white' : 'bg-sage/30 text-bark'
        return (
          <div key={r.car.id} className={highlightClass}>
            <div className="flex items-center justify-between">
              <p className="text-sm font-bold text-ink">
                {isHighlighted && <span className={`mr-1.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold ${badgeClass}`}>推荐</span>}
                {r.car.platform}
                <span className="ml-2 text-sm font-semibold text-sageDeep">
                  {r.costComplete && r.knownTotal !== null ? `约 ¥${r.knownTotal}` : '总价待确认'}
                </span>
              </p>
              {onLocate && (
                <button
                  onClick={() => {
                    onLocate(r.car.id)
                    onToggleHighlight?.(r.car.id)
                  }}
                  className={`text-[10px] font-bold underline ${isHighlighted ? 'text-sageDeep' : 'text-sage'}`}
                >
                  {isHighlighted ? '取消定位' : '定位到这辆车'}
                </button>
              )}
            </div>
            <p className="mt-0.5 text-[11px] text-muted">
              {r.coversAll ? `可买整单（${cq}/${reqTotalQty} 件）` : `可买 ${cq}/${reqTotalQty} 件`}
            </p>
            {!r.coversAll && rows.some((row) => row.gap > 0) && (
              <p className="text-[11px] text-muted">{rowText}</p>
            )}
            <p className="text-[10px] text-muted">截止 {r.car.deadline.slice(0, 10)}</p>
          </div>
        )
      })}
      {picked.length > 0 && <p className="text-[10px] text-muted">最多展示 3 辆 · 0 覆盖车已过滤</p>}
    </div>
  )
}
