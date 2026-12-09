/**
 * 主区「正在招募的车」车卡列表（D33 补项二）。
 *
 * 首屏纯车卡：每行一张可浏览车卡（平台/截止/招募状态/已认领构成/余位/冷门）。
 * 整单首选行加描边 +「推荐」标（原位高亮，保留排序筛选）；无整单匹配清除高亮。
 * 推荐卡（≤3、0 覆盖过滤）移入算价面板，主区不展示逐车匹配长列表。
 */
import { useEffect, useMemo, useState } from 'react'
import { Card, cn } from './UI'
import { productKeyTail, type CalculatorLine } from '../lib/purchaseCalculator'
import {
  replayCar, recommendForCar, isColdCell,
  type SimCar, type SimCarsFile, type Recommendation, type RequirementLine,
} from '../lib/simulatedCars'

interface Props {
  eventId: string
  /** 计算器当前购买清单（空=示例） */
  calcLines: CalculatorLine[]
}

const MAIN_REQ: RequirementLine[] = [
  { productTail: '29726', quantity: 3, member: 'HAECHAN' },
  { productTail: '29729', quantity: 1, member: 'HAECHAN' },
]

export function SimCarsPanel({ eventId, calcLines }: Props) {
  const [cars, setCars] = useState<SimCar[] | null>(null)
  const [error, setError] = useState(false)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    fetch(`${import.meta.env.BASE_URL}simulated-cars.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: SimCarsFile) => { if (alive) setCars(d.cars.filter((c) => c.eventId === eventId)) })
      .catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [eventId])

  const req: RequirementLine[] = useMemo(() => {
    if (!calcLines || calcLines.length === 0) return MAIN_REQ
    return calcLines.map((l) => ({
      productTail: productKeyTail(l.productId),
      quantity: l.quantity,
      member: l.member,
    }))
  }, [calcLines])

  const recs: Recommendation[] = useMemo(() => {
    if (!cars) return []
    return cars.map((car) => recommendForCar(car, replayCar(car), req, car.platform === 'YETI' ? 266 : null))
  }, [cars, req])

  // 整单首选（费用完整同口径低价在前）→ 原位高亮
  const priced = recs.filter((r) => r.coversAll && r.costComplete && r.knownTotal !== null)
  priced.sort((a, b) => (a.knownTotal ?? 0) - (b.knownTotal ?? 0))
  const highlightId = priced[0]?.car.id ?? null

  if (error) return null
  if (cars === null) return null

  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="font-serif text-base font-semibold text-bark">正在招募的车</h2>
        <span className="inline-flex items-center rounded-full border border-sage/25 bg-sageSoft px-2 py-0.5 text-[10px] font-bold text-sageDeep">模拟车</span>
      </div>
      <p className="mb-3 text-[11px] text-muted">模拟演示数据 · 非真实交易</p>

      <div className="space-y-2">
        {recs.map((r) => {
          const car = r.car
          const cold = r.replay.cells.filter((c) => isColdCell(car, c))
          const claimed = r.replay.cells.filter((c) => c.claimed > 0)
          const openFree = r.replay.cells.filter((c) => c.freeSlots > 0)
          const isHi = highlightId === car.id
          const isOpen = expandedId === car.id
          return (
            <div
              key={car.id}
              id={`sim-car-${car.id}`}
              className={cn(
                'rounded-xl border p-3 transition',
                isHi ? 'border-sage bg-sageSoft/50 shadow-sm' : 'border-linen bg-cream',
              )}
            >
              <button
                className="flex w-full items-center justify-between text-left"
                onClick={() => setExpandedId(isOpen ? null : car.id)}
              >
                <span className="flex items-center gap-2">
                  <span className="text-sm font-bold text-ink">{car.platform}</span>
                  {isHi && <span className="rounded-full bg-sageDeep px-2 py-0.5 text-[10px] font-bold text-white">推荐</span>}
                  <span className="text-[11px] text-muted">{car.acceptingClaims ? '接受认领中' : '停止认领'}</span>
                  {cold.length > 0 && <span className="rounded bg-warningSoft px-1 text-[10px] font-bold text-warning">冷门</span>}
                </span>
                <span className="text-[11px] text-muted">{isOpen ? '收起 ▲' : '展开 ▼'}</span>
              </button>
              <p className="mt-1 text-[11px] text-muted">
                截止 {car.deadline.slice(0, 10)} · 余位 {openFree.length ? openFree.map((c) => `${c.member}×${c.freeSlots}`).join('，') : '已满'}
              </p>
              {isOpen && (
                <div className="mt-2 border-t border-linen/60 pt-2 text-[11px] text-muted">
                  <p>已认领构成：{claimed.length ? claimed.map((c) => `${c.productTail}(${c.member})×${c.claimed}`).join('，') : '无'}</p>
                  <p>当前整车商品款：¥{r.replay.goodsTotal}{car.platform === 'YETI' ? '（YETI 满赠 266）' : ''}</p>
                  {r.costComplete && <p>本次需求费用：¥{r.knownTotal}</p>}
                  {r.giftReachedAfter && <p className="text-sageDeep">加入后达满赠档</p>}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </Card>
  )
}
