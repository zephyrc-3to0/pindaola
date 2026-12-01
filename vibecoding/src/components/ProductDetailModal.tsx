/**
 * 阶段 4：商品详情弹窗（两个标签：商品信息 / 官方详情图）。
 *
 * 数据来源：已发布版本（publicCatalogApi），不展示未审核 AI 草稿。
 */
import { useEffect, useState } from 'react'
import { Button, Card, cn } from '../components/UI'
import type { EventProduct } from '../types'
import { publicCatalogApi, publicImageUrl, type PublicProductDetail } from '../lib/publicCatalogApi'

interface Props {
  product: EventProduct
  onClose: () => void
}

type Tab = 'info' | 'images'

export function ProductDetailModal({ product, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('info')
  const [detail, setDetail] = useState<PublicProductDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [zoomSrc, setZoomSrc] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const d = await publicCatalogApi.getProduct(product.eventId, product.id)
        if (!cancelled) {
          setDetail(d)
          setError(null)
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '加载失败')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [product.eventId, product.id])

  // 图片数量：从 detail 或默认 2 张（实际应从 API 返回）
  const imageCount = 2 // TODO: 后端应返回 image_count

  return (
    <div
      className="fixed inset-0 z-[80] grid place-items-center bg-ink/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-4xl overflow-auto rounded-card border border-linen bg-paper p-4 shadow-float sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl font-semibold tracking-tight text-bark">{product.name}</h2>
            <p className="mt-1 text-sm text-muted">{product.spec} · {product.category}</p>
          </div>
          <Button size="sm" variant="ghost" onClick={onClose}>关闭</Button>
        </div>

        {/* 标签切换 */}
        <div className="mb-4 flex gap-2 border-b border-linen">
          <button
            onClick={() => setTab('info')}
            className={cn(
              'min-h-10 border-b-2 px-4 text-sm font-semibold transition-colors duration-300',
              tab === 'info' ? 'border-sageDeep text-sageDeep' : 'border-transparent text-muted hover:text-bark',
            )}
          >
            商品信息
          </button>
          <button
            onClick={() => setTab('images')}
            className={cn(
              'min-h-10 border-b-2 px-4 text-sm font-semibold transition-colors duration-300',
              tab === 'images' ? 'border-sageDeep text-sageDeep' : 'border-transparent text-muted hover:text-bark',
            )}
          >
            官方详情图
          </button>
        </div>

        {loading && <p className="py-8 text-center text-sm text-muted">加载中…</p>}
        {error && <p className="py-8 text-center text-sm text-danger">加载失败：{error}</p>}

        {/* 商品信息标签 */}
        {!loading && !error && tab === 'info' && detail && (
          <div className="space-y-4">
            <Card className="p-4">
              <h3 className="font-serif text-sm font-semibold text-bark">官方信息</h3>
              <dl className="mt-3 space-y-2 text-sm">
                <div className="flex justify-between">
                  <dt className="text-muted">官方商品名称</dt>
                  <dd className="font-semibold text-ink">{detail.name || '—'}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">官方韩元参考价</dt>
                  <dd className="font-semibold text-ink">
                    {detail.official_price_krw ? `${detail.official_price_krw.toLocaleString()} KRW` : '—'}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">车主拼车售价</dt>
                  <dd className="font-semibold text-barkDark">¥{product.price}（车主自定）</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">官方展示款式</dt>
                  <dd className="text-ink">{detail.shown_variants || '未核实'}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">随机属性</dt>
                  <dd className="text-ink">{detail.random_attribute || '未核实'}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">选择规则</dt>
                  <dd className="text-ink">{detail.selection_rule || '未核实'}</dd>
                </div>
                <div className="flex justify-between">
                  <dt className="text-muted">材质/尺寸/规格</dt>
                  <dd className="text-ink">{detail.material_size_spec || '未核实'}</dd>
                </div>
              </dl>
            </Card>

            {detail.package_contents && detail.package_contents.length > 0 && (
              <Card className="p-4">
                <h3 className="font-serif text-sm font-semibold text-bark">套装组成</h3>
                <ul className="mt-3 space-y-1.5 text-sm">
                  {detail.package_contents.map((item, i) => (
                    <li key={i} className="flex justify-between">
                      <span className="text-muted">{item.item}</span>
                      <span className="font-semibold text-ink">× {item.quantity}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {detail.unknown_fields.length > 0 && (
              <Card className="border-warning/25 bg-warningSoft p-4">
                <p className="text-xs font-semibold text-warning">
                  以下信息尚未核实：{detail.unknown_fields.join('、')}
                </p>
              </Card>
            )}

            <div className="text-xs text-muted">
              <p>发布版本：v{detail.version} · 审核人：{detail.reviewed_by || '—'}</p>
              <p className="mt-1">模型：{detail.ai_model || '—'} · Prompt：{detail.ai_prompt_version || '—'}</p>
            </div>
          </div>
        )}

        {/* 官方详情图标签 */}
        {!loading && !error && tab === 'images' && (
          <div className="space-y-3">
            <p className="text-xs text-muted">来源：{product.eventId} · 官方商品 #{product.officialProductId}</p>
            <div className="space-y-3">
              {Array.from({ length: imageCount }, (_, i) => i + 1).map((idx) => {
                const src = publicImageUrl(product.eventId, product.id, idx)
                return (
                  <figure key={idx} className="rounded-2xl border border-linen p-2">
                    <button onClick={() => setZoomSrc(src)} className="block w-full">
                      <img src={src} alt={`官方详情图 ${idx}`} className="w-full rounded-lg" loading="lazy" />
                    </button>
                    <figcaption className="mt-1 text-center text-[11px] text-muted">图片 #{idx}</figcaption>
                  </figure>
                )
              })}
            </div>
          </div>
        )}

        {/* 放大层 */}
        {zoomSrc && (
          <div
            className="fixed inset-0 z-[90] grid place-items-center bg-ink/80 p-4 backdrop-blur-sm"
            onClick={() => setZoomSrc(null)}
          >
            <div className="max-h-full w-full max-w-3xl overflow-auto rounded-card border border-linen bg-paper p-3 shadow-float">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-semibold text-bark">官方详情图</span>
                <Button size="sm" variant="ghost" onClick={() => setZoomSrc(null)}>关闭</Button>
              </div>
              <img src={zoomSrc} alt="官方详情图" className="w-full" />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
