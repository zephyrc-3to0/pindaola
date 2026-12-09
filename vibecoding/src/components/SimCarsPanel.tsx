/**
 * 模拟车辆推荐到车面板（D31）。
 *
 * 加载 simulated-cars.json（BASE_URL 前缀，Pages 可演示）；对当前活动的模拟车
 * 用 replayCar 回放、recommendForCar 判定覆盖与费用。
 * 上车首选 vs 自开方案双卡；无整单可上 → 自开在前。全部标注「模拟车」。
 */
import { useEffect, useMemo, useState } from 'react'
import { Card, cn } from './UI'
import {
  replayCar, recommendForCar, isColdCell,
  type SimCar, type SimCarsFile, type Recommendation,
} from '../lib/simulatedCars'

interface Props {
  eventId: string
  /** 自开方案（现有计算器）的已知费用，用于「自开方案卡」 */
  selfOpenTotal: number | null
}

export function SimCarsPanel({ eventId, selfOpenTotal }: Props) {
  const [cars, setCars] = useState<SimCar[] | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let alive = true
    fetch(`${import.meta.env.BASE_URL}simulated-cars.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: SimCarsFile) => { if (alive) setCars(d.cars.filter((c) => c.eventId === eventId)) })
      .catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [eventId])

  // 主案例需求（验收基准）：PHOTO SET(29726)×3 HAECHAN + INVITATION(29729)×1 HAECHAN
  const req = useMemo(
    () => [
      { productTail: '29726', quantity: 3, member: 'HAECHAN' },
      { productTail: '29729', quantity: 1, member: 'HAECHAN' },
    ],
    [],
  )

  const recs: Recommendation[] = useMemo(() => {
    if (!cars) return []
    // YETI 满赠门槛 266（仅 YETI 车适用）
    return cars.map((car) => recommendForCar(car, replayCar(car), req, car.platform === 'YETI' ? 266 : null))
  }, [cars, req])

  const fullCover = recs.filter((r) => r.coversAll)
  const priced = fullCover.filter((r) => r.costComplete && r.knownTotal !== null)
  priced.sort((a, b) => (a.knownTotal ?? 0) - (b.knownTotal ?? 0))
  const partial = recs.filter((r) => !r.coversAll)

  if (error) return null
  if (cars === null) return null

  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-1 flex items-center gap-2">
        <h2 className="font-serif text-base font-semibold text-bark">可上的模拟车</h2>
        <span className="inline-flex items-center rounded-full border border-sage/25 bg-sageSoft px-2 py-0.5 text-[10px] font-bold text-sageDeep">模拟车</span>
      </div>
      <p className="mb-4 text-[11px] leading-5 text-muted">模拟演示数据：费用按平台团购价口径计算，非真实交易。上车首选 = 能整单覆盖且费用完整、同口径低价在前；自开方案为计算器独立口径。</p>

      <div className="grid gap-3 sm:grid-cols-2">
        {/* 上车首选卡 */}
        <div className={cn('rounded-xl border p-3', priced[0] ? 'border-sage/40 bg-sageSoft/50' : 'border-dim/40 bg-cream')}>
          <p className="text-xs font-black text-bark">上车首选</p>
          {priced[0] ? (
            <>
              <p className="mt-1 text-sm font-bold text-ink">
                {priced[0].car.platform} · {priced[0].car.id}
                <span className="ml-2 text-sm font-semibold text-sageDeep">约 ¥{priced[0].knownTotal}</span>
              </p>
              <p className="mt-1 text-[11px] text-muted">覆盖：主案例整单 ✓</p>
              <p className="text-[11px] text-muted">
                留意：{priced[0].notes.length ? priced[0].notes.join('、') : '截止 ' + priced[0].car.deadline.slice(5, 10)}
              </p>
            </>
          ) : (
            <p className="mt-1 text-[11px] text-muted">无整单可上且费用完整的车</p>
          )}
        </div>

        {/* 自开方案卡 */}
        <div className="rounded-xl border border-dim/40 bg-cream p-3">
          <p className="text-xs font-black text-bark">自开方案（计算器口径）</p>
          <p className="mt-1 text-sm font-bold text-ink">
            自开一整单
            <span className="ml-2 text-sm font-semibold text-ink">
              {selfOpenTotal !== null ? `约 ¥${selfOpenTotal}` : '待计算器计算'}
            </span>
          </p>
          <p className="mt-1 text-[11px] text-muted">覆盖：主案例整单 ✓（独立回归值，不与模拟车混排）</p>
          <p className="text-[11px] text-muted">留意：满赠按平台门槛、无余位竞争</p>
        </div>
      </div>

      {/* 费用不完整的整单可上车 */}
      {fullCover.filter((r) => !r.costComplete).length > 0 && (
        <div className="mt-3 rounded-lg border border-warning/25 bg-warningSoft px-3 py-2 text-[11px] text-bark">
          可上车 · 总价待确认：
          {fullCover.filter((r) => !r.costComplete).map((r) => `${r.car.platform} ${r.car.id}`).join('、')}
        </div>
      )}

      {/* 部分匹配区 */}
      {partial.length > 0 && (
        <div className="mt-3">
          <p className="text-[11px] font-bold text-muted">部分匹配（缺项写明）：</p>
          <ul className="mt-1 space-y-1">
            {partial.map((r) => (
              <li key={r.car.id} className="text-[11px] text-muted">
                <span className="font-semibold text-ink">{r.car.platform} {r.car.id}</span>
                {' '}缺项：{r.missing.map((m) => `${m.productTail}(${m.reason})`).join('、')}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* 车辆余位一览（与回放共用，详情同源） */}
      <div className="mt-4">
        <p className="text-[11px] font-bold text-muted">车辆余位（事件回放）：</p>
        <div className="mt-1 max-h-32 space-y-1 overflow-auto">
          {recs.map((r) => {
            const cold = r.replay.cells.filter((c) => isColdCell(r.car, c))
            return (
              <div key={r.car.id} className="rounded-lg bg-cream px-2 py-1.5 text-[11px]">
                <span className="font-semibold text-ink">{r.car.platform} {r.car.id}</span>
                {cold.length > 0 && <span className="ml-1 rounded bg-warningSoft px-1 text-[10px] font-bold text-warning">冷门</span>}
                <span className="ml-2 text-muted">
                  余位：{r.replay.cells.filter((c) => c.freeSlots > 0).map((c) => `${c.productTail}(${c.member})×${c.freeSlots}`).join('，') || '已满/无开放'}
                </span>
              </div>
            )
          })}
        </div>
      </div>
    </Card>
  )
}
