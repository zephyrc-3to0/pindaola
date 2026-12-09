/**
 * 模拟车辆热力图区块（D31 提交二）。
 *
 * 按 商品×成员 格子聚合近 24h 净新增有效认领量（events 回放，撤销计回）；
 * 并列余位（freeSlots）；未开放/开放无认领格子视觉区分；冷门标记=连续开放≥24h 无有效认领且仍有余位。
 * 观察时点固定为各车 now 字段（可复查）。标注「模拟演示数据」。
 * 与推荐面板共用 replayCar 结果（验收④同源）。
 */
import { useEffect, useMemo, useState } from 'react'
import { Card } from './UI'
import { productKeyTail } from '../lib/purchaseCalculator'
import type { EventProduct } from '../types'
import { replayCar, isColdCell, type SimCar, type SimCarsFile } from '../lib/simulatedCars'

interface Props {
  eventId: string
  products?: EventProduct[]
}

// 成员英文→中文名
const MEMBER_CN: Record<string, string> = {
  RENJUN: '仁俊', JENO: '诺诺', HAECHAN: '楷灿', JAEMIN: '渽民',
  JISUNG: '志晟', MARK: '马克', NINGNING: '宁宁', KARINA: '柳智敏',
}

interface CellAgg {
  productTail: string
  member: string
  netClaims24h: number
  freeSlots: number
  cold: boolean
  opened: boolean
}

export function SimHeatmapPanel({ eventId, products }: Props) {
  const [cars, setCars] = useState<SimCar[] | null>(null)

  useEffect(() => {
    let alive = true
    fetch(`${import.meta.env.BASE_URL}simulated-cars.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: SimCarsFile) => { if (alive) setCars(d.cars.filter((c) => c.eventId === eventId)) })
      .catch(() => { if (alive) setCars([]) })
    return () => { alive = false }
  }, [eventId])

  // 聚合所有车的格子：同一 (productTail, member) 跨车求和净认领、取最小余位
  const cells = useMemo<CellAgg[]>(() => {
    if (!cars) return []
    const agg = new Map<string, CellAgg>()
    for (const car of cars) {
      const r = replayCar(car)
      for (const c of r.cells) {
        const key = `${c.productTail}::${c.member}`
        const prev = agg.get(key)
        const cold = isColdCell(car, c)
        if (prev) {
          prev.netClaims24h += c.netClaims24h
          prev.freeSlots = Math.max(prev.freeSlots, c.freeSlots)
          prev.cold = prev.cold || cold
        } else {
          agg.set(key, {
            productTail: c.productTail,
            member: c.member,
            netClaims24h: c.netClaims24h,
            freeSlots: c.freeSlots,
            cold,
            opened: c.opened > 0,
          })
        }
      }
    }
    return [...agg.values()].sort((a, b) => b.netClaims24h - a.netClaims24h)
  }, [cars])

  if (cars === null) return null

  // 热度色阶：净认领越多越深
  function heatColor(net: number): string {
    if (net <= 0) return 'bg-cream text-muted'
    if (net === 1) return 'bg-sageSoft/60 text-sageDeep'
    if (net === 2) return 'bg-sageSoft text-sageDeep'
    if (net <= 4) return 'bg-sage/60 text-white'
    return 'bg-sageDeep text-white'
  }

  const distinctTails = [...new Set(cells.map((c) => c.productTail))]

  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="font-serif text-base font-semibold text-bark">认领热力图</h2>
        <span className="inline-flex items-center rounded-full border border-sage/25 bg-sageSoft px-2 py-0.5 text-[10px] font-bold text-sageDeep">模拟演示数据</span>
        <details className="relative">
          <summary className="cursor-pointer text-[11px] text-muted">ⓘ</summary>
          <p className="absolute left-0 top-4 z-10 w-56 rounded-lg border border-linen bg-white p-2 text-[10px] leading-4 text-muted shadow">按商品×成员格子展示近 24h 净新增有效认领（撤销计回）；并列余位；冷门=连续开放≥24h 无有效认领且仍有余位。观察时点固定为数据内 now 字段。</p>
        </details>
      </div>

      <div className="overflow-auto">
        <table className="w-full border-collapse text-[11px]">
          <thead>
            <tr>
              <th className="p-1 text-left font-bold text-muted">商品</th>
              <th className="p-1 text-left font-bold text-muted">成员</th>
              <th className="p-1 text-center font-bold text-muted">近24h净认领</th>
              <th className="p-1 text-center font-bold text-muted">余位</th>
              <th className="p-1 text-center font-bold text-muted">状态</th>
            </tr>
          </thead>
          <tbody>
            {cells.map((c) => (
              <tr key={`${c.productTail}::${c.member}`} className="border-t border-dim/20">
                <td className="p-1 font-semibold text-ink">{products?.find((p) => productKeyTail(p.id) === c.productTail)?.name ?? c.productTail}</td>
                <td className="p-1 text-muted">{MEMBER_CN[c.member] ?? c.member}</td>
                <td className="p-1 text-center">
                  <span className={`inline-block min-w-7 rounded px-1.5 py-0.5 font-bold ${heatColor(c.netClaims24h)}`}>
                    {c.netClaims24h}
                  </span>
                </td>
                <td className="p-1 text-center text-ink">{c.opened ? c.freeSlots : '—'}</td>
                <td className="p-1 text-center">
                  {!c.opened ? <span className="text-[10px] text-muted">未开放</span>
                    : c.cold ? <span className="rounded bg-warningSoft px-1 text-[10px] font-bold text-warning">冷门</span>
                    : c.freeSlots > 0 ? <span className="text-[10px] text-muted">开放有位</span>
                    : <span className="text-[10px] text-muted">已满</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {cells.length === 0 && <p className="py-4 text-center text-[11px] text-muted">暂无模拟车数据</p>}
      </div>
      <p className="mt-2 text-[10px] text-muted">{distinctTails.length} 个商品 · {cells.length} 个格子</p>
    </Card>
  )
}
