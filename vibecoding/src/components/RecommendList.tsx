/**
 * 推荐到车卡区（D33 补项二）——只放算价面板，结论先行。
 *
 * 最多 3 张：整单组优先（费用完整同口径按总价排；费用不全标「总价待确认」保留整单组），
 * 不足 3 以部分匹配按可满足件数降序补足。覆盖 0 件的车不出现。
 * 卡面一句人话：「可买 X/Y 件 · 缺 <商品> ×N」。
 */
import { useEffect, useMemo, useState } from 'react'
import { productKeyTail, type CalculatorLine } from '../lib/purchaseCalculator'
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
  selfOpenTotal: number | null
}

export function RecommendList({ eventId, calcLines, selfOpenTotal }: Props) {
  const [cars, setCars] = useState<SimCar[] | null>(null)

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

  const recs: Recommendation[] = useMemo(() => {
    if (!cars) return []
    return cars.map((car) => recommendForCar(car, replayCar(car), req, car.platform === 'YETI' ? 266 : null))
  }, [cars, req])

  // 可满足件数 = req 中能覆盖的件数（部分匹配判定用）
  function coveredQty(r: Recommendation): number {
    if (r.coversAll) return reqTotalQty
    // 缺项覆盖的件数 = 总 - 缺的件数（missing 行各算其缺件数，近似按 missing 计数）
    const missingQty = r.missing.reduce((s, m) => {
      const line = req.find((x) => x.productTail === m.productTail)
      return s + (line?.quantity ?? 0)
    }, 0)
    return reqTotalQty - missingQty
  }

  if (!cars) return null

  const full = recs.filter((r) => r.coversAll)
  const fullPriced = full.filter((r) => r.costComplete && r.knownTotal !== null)
  fullPriced.sort((a, b) => (a.knownTotal ?? 0) - (b.knownTotal ?? 0))
  const fullUnpriced = full.filter((r) => !r.costComplete)

  // 部分匹配：覆盖件数 > 0（0 覆盖过滤掉），按可满足件数降序
  const partial = recs
    .filter((r) => !r.coversAll && coveredQty(r) > 0)
    .sort((a, b) => coveredQty(b) - coveredQty(a))

  // 最多 3：整单组优先
  const picked: Recommendation[] = []
  picked.push(...fullPriced, ...fullUnpriced)
  for (const p of partial) {
    if (picked.length >= 3) break
    picked.push(p)
  }

  return (
    <div className="space-y-2">
      {/* 自开方案（结论先行） */}
      <div className="rounded-xl border border-dim/40 bg-cream p-3">
        <p className="text-xs font-black text-bark">自开方案</p>
        <p className="mt-1 text-sm font-bold text-ink">
          {selfOpenTotal !== null ? `约 ¥${selfOpenTotal}` : '待计算'}
          <span className="ml-2 text-[11px] font-normal text-muted">整单可开 · 独立口径</span>
        </p>
      </div>

      {picked.length === 0 && (
        <p className="rounded-lg bg-cream p-3 text-[11px] text-muted">当前没有车辆能满足这份清单 · 可编辑清单或自开</p>
      )}

      {picked.map((r) => {
        const cq = r.coversAll ? reqTotalQty : coveredQty(r)
        return (
          <div key={r.car.id} className="rounded-xl border border-linen bg-white p-3">
            <p className="text-sm font-bold text-ink">
              {r.car.platform}
              <span className="ml-2 text-sm font-semibold text-sageDeep">
                {r.costComplete && r.knownTotal !== null ? `约 ¥${r.knownTotal}` : '总价待确认'}
              </span>
            </p>
            <p className="mt-0.5 text-[11px] text-muted">
              {r.coversAll ? `可买整单（${cq}/${reqTotalQty} 件）` : `可买 ${cq}/${reqTotalQty} 件`}
              {!r.coversAll && r.missing.length > 0 && ` · 缺 ${r.missing.map((m) => `${m.productTail} ×${req.find((x) => x.productTail === m.productTail)?.quantity ?? ''}`).join('、')}`}
            </p>
            <p className="text-[10px] text-muted">截止 {r.car.deadline.slice(0, 10)}</p>
          </div>
        )
      })}
      <p className="text-[10px] text-muted">最多展示 3 辆 · 0 覆盖车已过滤</p>
    </div>
  )
}
