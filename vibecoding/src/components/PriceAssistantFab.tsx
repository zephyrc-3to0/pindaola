/**
 * 活动工具悬浮球（D33 最终版）。
 *
 * 右下角唯一悬浮球「活动工具」→ 原地展开两项菜单：算价与找车 / 查看认领热度。
 * 选中后菜单收起，同一侧边面板展示对应工具，一次一个。
 * 面板打开时广场清晰可见（无压暗遮罩）、车卡可点。
 * 草稿/清单/结果按活动 localStorage 恢复；热力图只展示当前活动数据、标「模拟数据」。
 */
import { useEffect, useState } from 'react'
import { PurchaseCalculatorPanel } from './PurchaseCalculatorPanel'
import { SimHeatmapPanel } from './SimHeatmapPanel'
import { RecommendList } from './RecommendList'
import type { EventProduct } from '../types'
import { type CalculatorLine, type PlatformCalculation } from '../lib/purchaseCalculator'

type Tool = 'calc' | 'heat'

interface Props {
  eventId: string
  products: EventProduct[]
  onLinesChange?: (lines: CalculatorLine[]) => void
  calcLines: CalculatorLine[]
  /** 计算器逐平台结果（驱动推荐卡「自开金额复用」） */
  onCalculationsChange?: (calcs: PlatformCalculation[]) => void
  /** 解析失败态 */
  failed?: boolean
  /** 当前高亮的车卡 id 集合（多车分级） */
  highlightedCarIds?: Set<string>
  /** 切换某辆车的高亮 */
  onToggleHighlight?: (carId: string) => void
  /** 推荐结果变化时自动分级高亮 */
  onAutoHighlight?: (carIds: string[]) => void
  /** 定位到主区车卡（carId） */
  onLocate?: (carId: string) => void
}

export function PriceAssistantFab({ eventId, products, onLinesChange, calcLines, onCalculationsChange, failed = false, highlightedCarIds = new Set(), onToggleHighlight, onAutoHighlight, onLocate }: Props) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [tool, setTool] = useState<Tool | null>(null)

  // 计算器逐平台结果（推荐卡「自开金额复用」同口径）
  const [calculations, setCalculations] = useState<PlatformCalculation[]>([])
  // 补项七：解析失败态
  const [calcFailed, setCalcFailed] = useState(false)

  const handleCalculationsChange = (calcs: PlatformCalculation[]) => {
    setCalculations(calcs)
    onCalculationsChange?.(calcs)
  }

  // 补项七：解析失败态——lines 有数据时自动清除失败
  useEffect(() => {
    if (calcLines.length > 0) setCalcFailed(false)
  }, [calcLines])

  // 按活动记忆上次打开的工具（收起重开恢复）
  useEffect(() => {
    const saved = localStorage.getItem(`pindaola_tool_${eventId}`)
    if (saved === 'calc' || saved === 'heat') { setTool(saved); setMenuOpen(false) }
  }, [eventId])
  useEffect(() => {
    if (tool) localStorage.setItem(`pindaola_tool_${eventId}`, tool)
  }, [tool, eventId])

  const openTool = (t: Tool) => { setTool(t); setMenuOpen(false) }
  const close = () => { setTool(null); setMenuOpen(false) }

  return (
    <>
      {/* 面板打开时不压暗遮罩：广场车卡可点 */}
      {/* 悬浮球 / 菜单 */}
      {tool === null && (
        <div className="fixed bottom-6 right-6 z-40 flex flex-col items-end gap-2">
          {menuOpen && (
            <div className="flex flex-col gap-2">
              <button
                onClick={() => openTool('calc')}
                className="rounded-full border border-linen bg-white px-4 py-2 text-xs font-bold text-bark shadow transition hover:bg-linen"
              >
                算价与找车
              </button>
              <button
                onClick={() => openTool('heat')}
                className="rounded-full border border-linen bg-white px-4 py-2 text-xs font-bold text-bark shadow transition hover:bg-linen"
              >
                查看认领热度
              </button>
            </div>
          )}
          <button
            onClick={() => setMenuOpen((v) => !v)}
            className="flex items-center gap-1.5 rounded-full bg-bark px-4 py-3 text-xs font-bold text-cream shadow-lg transition hover:bg-bark/90"
          >
            {menuOpen ? '收起 ✕' : '活动工具'}
          </button>
        </div>
      )}

      {/* 侧边面板：一次一个工具 */}
      {tool !== null && (
        <aside className="fixed right-0 top-0 z-50 flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-linen bg-cream shadow-xl">
          <div className="sticky top-0 flex items-center justify-between border-b border-linen bg-cream px-4 py-3">
            <h2 className="font-serif text-base font-semibold text-bark">
              {tool === 'calc' ? '算价与找车' : '认领热度'}
            </h2>
            <button onClick={close} className="rounded-lg p-1.5 text-muted hover:bg-linen" aria-label="收起">
              <span aria-hidden="true">✕</span>
            </button>
          </div>
          {/* 工具切换 */}
          <div className="flex gap-2 border-b border-linen px-4 py-2">
            <button
              onClick={() => setTool('calc')}
              className={`rounded-full px-3 py-1 text-[11px] font-bold transition ${tool === 'calc' ? 'bg-bark text-cream' : 'bg-linen text-muted'}`}
            >
              算价与找车
            </button>
            <button
              onClick={() => setTool('heat')}
              className={`rounded-full px-3 py-1 text-[11px] font-bold transition ${tool === 'heat' ? 'bg-bark text-cream' : 'bg-linen text-muted'}`}
            >
              认领热度
            </button>
          </div>
          <div className="space-y-4 p-4">
            {tool === 'calc' && (
              <>
                <RecommendList eventId={eventId} calcLines={calcLines} products={products} onLocate={onLocate} calculations={calculations} failed={failed || calcFailed} highlightedCarIds={highlightedCarIds} onToggleHighlight={onToggleHighlight} onAutoHighlight={onAutoHighlight} />
                <details className="rounded-lg border border-linen bg-white">
                  <summary className="cursor-pointer px-3 py-2 text-[11px] font-bold text-muted">需求输入与清单核对</summary>
                  <div className="space-y-4 p-3">
                    <p className="text-[11px] text-muted">输入需求（如「PHOTO SET 3个，INVITATION 1个」）或手动添加商品；草稿按活动自动保存。</p>
                    <PurchaseCalculatorPanel key={eventId} eventId={eventId} products={products} onLinesChange={onLinesChange} onCalculationsChange={handleCalculationsChange} onFailed={setCalcFailed} />
                  </div>
                </details>
              </>
            )}
            {tool === 'heat' && <SimHeatmapPanel eventId={eventId} products={products} />}
          </div>
        </aside>
      )}
    </>
  )
}
