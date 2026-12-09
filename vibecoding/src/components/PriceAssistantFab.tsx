/**
 * 悬浮算价助手抽屉（D33）。
 *
 * 右下角悬浮球「算价与找车」→ 可收起宽抽屉（右滑，广场仍可操作）。
 * 面板内容：复用 PurchaseCalculatorPanel（需求输入/清单核对/结论/四平台对比）。
 * 草稿/清单按活动 localStorage 保存；收起重开恢复。
 */
import { useEffect, useState } from 'react'
import { PurchaseCalculatorPanel } from './PurchaseCalculatorPanel'
import type { EventProduct } from '../types'
import type { CalculatorLine } from '../lib/purchaseCalculator'

interface Props {
  eventId: string
  products: EventProduct[]
  onLinesChange?: (lines: CalculatorLine[]) => void
}

export function PriceAssistantFab({ eventId, products, onLinesChange }: Props) {
  const [open, setOpen] = useState(false)

  // 按活动记忆是否展开（收起重开恢复）
  useEffect(() => {
    const saved = localStorage.getItem(`pindaola_assistant_open_${eventId}`)
    if (saved === '1') setOpen(true)
  }, [eventId])
  useEffect(() => {
    localStorage.setItem(`pindaola_assistant_open_${eventId}`, open ? '1' : '0')
  }, [open, eventId])

  return (
    <>
      {/* 悬浮球 */}
      {!open && (
        <button
          onClick={() => setOpen(true)}
          className="fixed bottom-20 right-4 z-40 flex items-center gap-1.5 rounded-full bg-bark px-4 py-3 text-xs font-bold text-cream shadow-lg transition hover:bg-bark/90 sm:bottom-6 sm:right-6"
        >
          算价与找车
        </button>
      )}

      {/* 抽屉遮罩（点击关闭） */}
      {open && (
        <div className="fixed inset-0 z-40 bg-bark/20" onClick={() => setOpen(false)} aria-hidden="true" />
      )}

      {/* 抽屉 */}
      <aside
        className={`fixed right-0 top-0 z-50 flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-linen bg-cream transition-transform duration-300 ${open ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="sticky top-0 flex items-center justify-between border-b border-linen bg-cream px-4 py-3">
          <h2 className="font-serif text-base font-semibold text-bark">算价与找车</h2>
          <button onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-muted hover:bg-linen" aria-label="收起">
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        <div className="space-y-5 p-4">
          <p className="text-[11px] leading-5 text-muted">在下方输入需求（如「PHOTO SET 3个，INVITATION 1个」）或手动添加商品；清单核对后给出上车/自开结论。草稿按活动自动保存。</p>
          <PurchaseCalculatorPanel eventId={eventId} products={products} onLinesChange={onLinesChange} />
        </div>
      </aside>
    </>
  )
}
