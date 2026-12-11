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
import { useEffect, useMemo, useRef, useState } from 'react'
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
    if (!calcLines || calcLines.length === 0) return MAIN_REQ
    return calcLines.map((l) => ({ productTail: productKeyTail(l.productId), quantity: l.quantity, member: l.member }))
  }, [calcLines])
  const reqTotalQty = req.reduce((s, r) => s + r.quantity, 0)
  const isSample = !calcLines || calcLines.length === 0

  // 商品尾号→名称
  const nameOf = (tail: string) => products.find((p) => productKeyTail(p.id) === tail)?.name ?? tail

  const recs: Recommendation[] = useMemo(() => {
    if (!cars) return []
    return cars.map((car) => recommendForCar(car, replayCar(car), req, car.platform === 'YETI' ? 266 : null))
  }, [cars, req])

  function coveredQty(r: Recommendation): number {
    if (r.coversAll) return reqTotalQty
    // 补项九修复3：双行余位只消费一次（与 recommendForCar 同口径）。
    // 先算带成员行可买量并记录消费，再算不限行只算剩余空位。
    let covered = 0
    const consumed = new Map<string, number>()
    for (const line of req.filter((l) => l.member)) {
      const cells = r.replay.cells.filter((c) => c.productTail === line.productTail && c.member === line.member)
      const free = cells.reduce((s, c) => s + c.freeSlots, 0)
      const used = Math.min(free, line.quantity)
      covered += used
      consumed.set(`${line.productTail}::${line.member}`, (consumed.get(`${line.productTail}::${line.member}`) ?? 0) + used)
    }
    for (const line of req.filter((l) => !l.member)) {
      const allCells = r.replay.cells.filter((c) => c.productTail === line.productTail)
      const totalFree = allCells.reduce((s, c) => s + c.freeSlots, 0)
      const consumedAmt = allCells.reduce((s, c) => s + (consumed.get(`${c.productTail}::${c.member}`) ?? 0), 0)
      covered += Math.min(totalFree - consumedAmt, line.quantity)
    }
    return covered
  }

  // 自开金额复用计算器同口径：取可计算平台中预计合计最低者（与 PurchaseCalculatorPanel 同口径）
  const selfOpenTotal = useMemo(() => {
    if (isSample) return null // 示例清单不预载价格
    if (!calculations || calculations.length === 0) return null
    const comparable = calculations.filter((c) => c.purchasable && c.grandTotal !== null)
    if (comparable.length === 0) return null
    return Math.min(...comparable.map((c) => c.grandTotal ?? Infinity))
  }, [calculations, isSample])

  // 补项九修复4：自动分级高亮派生——从当前有效推荐直接派生，不用 effect 同步两份状态。
  // 失败/无推荐时派生为空集（高亮自然全清）。
  const pickedIdsKey = useMemo(() => {
    if (failed || cars === null) return ''
    const fullN = recs.filter((r) => r.coversAll)
    const pricedN = fullN.filter((r) => r.costComplete && r.knownTotal !== null).sort((a, b) => (a.knownTotal ?? 0) - (b.knownTotal ?? 0))
    const unpricedN = fullN.filter((r) => !r.costComplete)
    const pickedN: Recommendation[] = []
    pickedN.push(...pricedN, ...unpricedN)
    for (const r of recs) {
      if (pickedN.length >= 3) break
      if (!r.coversAll && coveredQty(r) > 0) pickedN.push(r)
    }
    return pickedN.map((r) => `seed-${r.car.id}`).join(',')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recs, failed])
  useEffect(() => {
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

  const full = recs.filter((r) => r.coversAll)
  const fullPriced = full.filter((r) => r.costComplete && r.knownTotal !== null)
  fullPriced.sort((a, b) => (a.knownTotal ?? 0) - (b.knownTotal ?? 0))
  const fullUnpriced = full.filter((r) => !r.costComplete)

  const partial = recs
    .filter((r) => !r.coversAll && coveredQty(r) > 0)
    .sort((a, b) => coveredQty(b) - coveredQty(a))

  const picked: Recommendation[] = []
  picked.push(...fullPriced, ...fullUnpriced)
  for (const p of partial) {
    if (picked.length >= 3) break
    picked.push(p)
  }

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
        // 补项九修复5：缺项文案直写「缺 N 件」，成员缺项写对成员名（不重复）
        const missingText = !r.coversAll && r.missing.length > 0
          ? r.missing.map((m) => {
              const line = req.find((x) => x.productTail === m.productTail)
              // 从 reason 解析缺口件数（需 X、可用 Y）
              const needMatch = m.reason.match(/需\s*(\d+)/)
              const availMatch = m.reason.match(/可用\s*(\d+)/)
              const need = needMatch ? parseInt(needMatch[1], 10) : (line?.quantity ?? 0)
              const avail = availMatch ? parseInt(availMatch[1], 10) : 0
              const gap = Math.max(0, need - avail)
              const memberLabel = line?.member ? ` · ${memberCn(line.member)}` : ''
              return `缺 ${nameOf(m.productTail)}${memberLabel} ${gap} 件`
            }).join('、')
          : ''
        // 补项七修复：分级高亮——首选最深、第二中、第三最浅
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
              {!r.coversAll && missingText && ` · ${missingText}`}
            </p>
            <p className="text-[10px] text-muted">截止 {r.car.deadline.slice(0, 10)}</p>
          </div>
        )
      })}
      {picked.length > 0 && <p className="text-[10px] text-muted">最多展示 3 辆 · 0 覆盖车已过滤</p>}
    </div>
  )
}
