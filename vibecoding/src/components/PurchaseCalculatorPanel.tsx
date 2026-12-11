/**
 * 购买推荐计算器面板（D25）。
 * 输入商品+件数，逐平台输出能否买齐、预计邮费/包裹、满赠状态与差额、结论解释。
 * 确定性计算，无 AI；读平台发布快照（公开接口 platform-offers），逐平台固定 offer_version 并标注。
 */
import { useEffect, useMemo, useState } from 'react'
import { Button, Card } from '../components/UI'
import { fetchPlatformOffers } from '../lib/platformOffersApi'
import type { EventProduct } from '../types'
import { calculateRecommendations, summarizeConclusion, sameProductKey, type CalculatorLine, type PlatformCalculation } from '../lib/purchaseCalculator'
import { parseNaturalLanguage, explainCalculations, type ExperienceRef } from '../lib/nluApi'
import { parseTextFrontend, detectAmbiguity, normalizeMemberName } from '../lib/frontendNluParser'
import { buildTemplateExplain, deriveContextTags, matchExperiments, loadExperienceLibrary, type ExperienceCase } from '../lib/explainBuilder'
import { money, uid } from '../utils'

export function PurchaseCalculatorPanel({ eventId, products, onLinesChange, onCalculationsChange, onFailed }: { eventId: string; products: EventProduct[]; onLinesChange?: (lines: CalculatorLine[]) => void; onCalculationsChange?: (calcs: PlatformCalculation[]) => void; onFailed?: (failed: boolean) => void }) {
  const [platforms, setPlatforms] = useState<Awaited<ReturnType<typeof fetchPlatformOffers>>['platforms']>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 补项十三修复4：按活动草稿自动保存（localStorage）。
  // 挂载时按 eventId 恢复 lines + nlText；lines/nlText 变化时保存。
  const draftKey = `pindaola_calc_draft_${eventId}`
  const [lines, setLines] = useState<CalculatorLine[]>(() => {
    try {
      const raw = localStorage.getItem(`pindaola_calc_draft_${eventId}`)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed.lines) ? parsed.lines : []
    } catch { return [] }
  })
  // 上报清单给父级（驱动模拟车推荐重算）
  useEffect(() => { onLinesChange?.(lines) }, [lines, onLinesChange])
  const [dataSource, setDataSource] = useState<'实时' | '快照' | '不可用'>('不可用')
  // M2 自然语言输入
  const [nlText, setNlText] = useState<string>(() => {
    try {
      const raw = localStorage.getItem(`pindaola_calc_draft_${eventId}`)
      if (!raw) return ''
      const parsed = JSON.parse(raw)
      return typeof parsed.nlText === 'string' ? parsed.nlText : ''
    } catch { return '' }
  })
  const [nlLoading, setNlLoading] = useState(false)
  const [nlNote, setNlNote] = useState('')
  const [nlError, setNlError] = useState('')
  // M2 解释轮：AI 解释区（后端优先，失败回退本地模板；金额恒来自计算器）
  const [nlPreference, setNlPreference] = useState<string | null>(null)
  const [explain, setExplain] = useState<{ text: string; source: 'model' | 'template' } | null>(null)
  const [explainExperiences, setExplainExperiences] = useState<ExperienceRef[]>([])
  const [experienceLibrary, setExperienceLibrary] = useState<ExperienceCase[]>([])

  // 补项十三修复4：lines 或 nlText 变化时保存草稿；eventId 切换时重新挂载（key 由父级控制）
  useEffect(() => {
    try {
      localStorage.setItem(draftKey, JSON.stringify({ lines, nlText }))
    } catch { /* 配额满或隐私模式，静默 */ }
  }, [draftKey, lines, nlText])

  const handleNlParse = async () => {
    if (!nlText.trim()) return
    setNlLoading(true)
    setNlError('')
    setNlNote('')
    // 三级回退：①后端模型通道（实时环境）→ ②前端规则解析（Pages/离线）→ ③手动清单
    try {
      try {
        const result = await parseNaturalLanguage(nlText, eventId)
        // 补项十四修复1：模型返回空 lines 时视为失败（如原文无商品关键词被后端守卫拦下）。
        if (!result.lines || result.lines.length === 0) {
          throw new Error('model returned empty lines')
        }
        // 模型结果同样过歧义别名表（不静默选一）
        const ambiguity = detectAmbiguity(nlText, products)
        // key 归一化：后端 NL 返回裸尾号（如 29741），统一映射为官方目录全键，
        // 使下游报价匹配/名称查找/成员判定自洽；映射不到保留原值兜底。
        const parsedLines: CalculatorLine[] = result.lines.map((l) => {
          const fullKey = products.find((p) => sameProductKey(p.id, l.product_key))?.id ?? l.product_key
          return {
            rowId: uid('row'),
            productId: fullKey,
            quantity: l.quantity,
            member: l.member ?? undefined,
            ...(ambiguity ? { ambiguousCandidates: ambiguity } : {}),
          }
        })
        setLines(parsedLines)
        setNlPreference(result.preference ?? null)
        setNlNote(`${result.note} · 来源：模型解析${result.preference ? ` · 偏好：${result.preference}` : ''}`)
        return
      } catch (backendErr) {
        // ①失败 → ②前端规则解析（Pages 混合内容被拦时仍可用）
        const frontend = parseTextFrontend(nlText, products)
        if (frontend.lines.length > 0) {
          // 补项十：补 rowId（双行独立键），同商品双行不合并
          setLines(frontend.lines.map((l) => ({ rowId: uid('row'), productId: l.productId, quantity: l.quantity, member: l.member })))
          setNlPreference(frontend.preference ?? null)
          setNlNote(`${frontend.note} · 来源：本地规则解析${frontend.preference ? ` · 偏好：${frontend.preference}` : ''}`)
        } else {
          // 失败：清旧清单与旧结果，避免旧数据残留误导
          setLines([])
          setNlError('没识别到商品，请核对或手动添加')
          onFailed?.(true)
        }
      }
    } finally {
      setNlLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    // 路径 C 回退链：实时 platform-offers 成功用实时；失败读快照 platform_offers 段；快照失败面板不可用。
    fetchPlatformOffers(eventId)
      .then((res) => {
        if (!cancelled) {
          setPlatforms(res.platforms)
          setDataSource('实时')
        }
      })
      .catch(() => {
        if (cancelled) return
        // 实时失败，回退到快照
        fetch(`${import.meta.env.BASE_URL}published-snapshot.json`)
          .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`snapshot HTTP ${res.status}`))))
          .then((snapshot) => {
            if (cancelled) return
            const snapshotPlatforms = snapshot?.platform_offers?.platforms ?? []
            setPlatforms(snapshotPlatforms)
            setDataSource(snapshotPlatforms.length > 0 ? '快照' : '不可用')
          })
          .catch((snapshotErr) => {
            if (!cancelled) {
              setError(snapshotErr instanceof Error ? snapshotErr.message : String(snapshotErr))
              setDataSource('不可用')
            }
          })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [eventId])

  // key 归一化匹配：官方目录 p.id 是全键，NL 解析可能返回裸尾号
  const productById = (productId: string) => products.find((p) => sameProductKey(p.id, productId))
  const productNameOf = (productId: string) => productById(productId)?.name ?? productId
  // 问题1：K4 韩币满赠取官方目录 officialPriceKrw
  const krwOf = (productId: string) => productById(productId)?.officialPriceKrw ?? null
  // 问题2：随机判定取官方目录 randomAttribute
  const isRandomProduct = (productId: string) => {
    const attr = productById(productId)?.randomAttribute
    return Boolean(attr && /随机|RANDOM/i.test(attr))
  }

  const calculations = useMemo(
    () => (lines.length > 0 && platforms.length > 0 ? calculateRecommendations(lines, platforms, productNameOf, krwOf, isRandomProduct) : []),
    [lines, platforms],
  )
  // 上报计算器结果给父级（驱动推荐卡「自开金额复用」同口径）
  useEffect(() => { onCalculationsChange?.(calculations) }, [calculations, onCalculationsChange])
  const summary = useMemo(() => (calculations.length > 0 ? summarizeConclusion(calculations) : ''), [calculations])
  const contextTags = useMemo(() => deriveContextTags(calculations), [calculations])

  // 经验库随快照分发（Pages 可用）：面板挂载时加载一次，失败静默为空
  useEffect(() => {
    let cancelled = false
    loadExperienceLibrary()
      .then((lib) => { if (!cancelled) setExperienceLibrary(lib) })
      .catch(() => { if (!cancelled) setExperienceLibrary([]) })
    return () => { cancelled = true }
  }, [])

  // AI 解释区：计算结果变化时重新生成。实时环境优先调后端 explain；
  // 后端不可达（Pages/离线）或调用失败 → 本地模板解释（金额取自计算器字段，恒一致）。
  useEffect(() => {
    if (calculations.length === 0) {
      setExplain(null)
      setExplainExperiences([])
      return
    }
    let cancelled = false
    const fallback = () => {
      if (cancelled) return
      setExplain({ text: buildTemplateExplain(calculations, nlPreference), source: 'template' })
      setExplainExperiences(matchExperiments(experienceLibrary, contextTags))
    }
    explainCalculations({
      calculations: calculations.map((c) => ({
        platformCode: c.platformCode,
        platformName: c.platformName,
        purchasable: c.purchasable,
        goodsTotal: c.goodsTotal,
        shippingEstimate: c.shippingEstimate,
        grandTotal: c.grandTotal,
        gift: c.gift ? { ...c.gift } : null,
        memberStatus: c.memberStatus,
        overLimitProducts: c.overLimitProducts.map((i) => i.name),
      })),
      summary,
      preference: nlPreference,
      tags: contextTags,
    })
      .then((res) => {
        if (cancelled) return
        setExplain({ text: res.explanation, source: res.source })
        // 后端经验库未配置（空）或后端不可达时，回退本地经验库检索
        setExplainExperiences(res.experiences.length > 0 ? res.experiences : matchExperiments(experienceLibrary, contextTags))
      })
      .catch(fallback)
    return () => { cancelled = true }
    // experienceLibrary 就绪后也重刷一次经验引用（后端不可用时用本地库）
  }, [calculations, summary, nlPreference, contextTags, experienceLibrary])

  const addLine = (productId: string) => {
    // 补项十修复2：同商品可加第二行（行 id 为键，不再按 productId 去重）
    setLines([...lines, { rowId: uid('row'), productId, quantity: 1 }])
  }

  return (
    <Card className="mt-6 p-5 sm:p-6">
      <div className="flex items-center justify-between">
        <h2 className="font-serif text-lg font-semibold text-ink">购买推荐计算器</h2>
        <span className="rounded-full bg-cream px-2.5 py-1 text-[11px] text-muted">
          {dataSource === '实时' ? '实时数据' : dataSource === '快照' ? '已发布目录快照 · 四平台 108 条 · 报价快照' : '报价不可用'}
        </span>
      </div>
      <p className="mt-1 text-xs leading-5 text-muted">
        输入商品与件数，逐平台计算能否买齐、预计邮费/包裹、满赠状态与差额。确定性计算，不读车次拼车价，不生成 AI 策略。
      </p>

      {/* M2 自然语言理解层：一句话说需求，AI 解析为可编辑清单，确认后再计算 */}
      <div className="mt-3 rounded-xl border border-linen bg-white p-3">
        <p className="text-xs font-semibold text-ink">用一句话说你的需求：</p>
        <div className="mt-2 flex gap-2">
          <input
            className="h-9 flex-1 rounded-lg border border-linen bg-white px-3 text-sm text-ink outline-none focus:border-sage focus:ring-2 focus:ring-sage/25"
            value={nlText}
            onChange={(e) => setNlText(e.target.value)}
            placeholder="例：我想买 3 套 PHOTO SET 和 1 个邀请函套装，PHOTO 要楷灿的，预算尽量低"
          />
          <Button type="button" size="sm" variant="secondary" onClick={handleNlParse} disabled={nlLoading}>
            {nlLoading ? '解析中…' : '解析购买需求'}
          </Button>
        </div>
        {nlNote && <p className="mt-2 text-[11px] text-muted">{nlNote}</p>}
        {nlError && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <p className="text-[11px] text-red-600">{nlError}</p>
            <button
              type="button"
              className="rounded-full border border-sageDeep bg-sageSoft px-2 py-0.5 text-[10px] font-bold text-sageDeep hover:bg-sage"
              onClick={() => { setNlText('PHOTO SET 3个，INVITATION KIT 1个，PHOTO 要楷灿的'); setNlError('') }}
            >
              载入示例<span className="ml-1 opacity-60">(示例)</span>
            </button>
          </div>
        )}
      </div>

      {loading && <p className="mt-4 text-xs text-muted">正在加载平台报价快照…</p>}
      {error && <p className="mt-4 text-xs text-red-600">平台报价加载失败：{error}</p>}
      {!loading && !error && platforms.length === 0 && (
        <p className="mt-4 text-xs text-muted">该活动暂无已发布的平台报价快照。</p>
      )}

      {products.length > 0 && (
        <div className="mt-4">
          <p className="text-xs font-semibold text-ink">选择商品加入清单：</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {products.map((product) => {
              // 补项十修复2：同商品可重复添加（按钮不禁用，行 id 独立）
              const added = lines.some((line) => sameProductKey(line.productId, product.id))
              return (
                <button
                  key={product.id + '-' + added}
                  type="button"
                  onClick={() => addLine(product.id)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                    added
                      ? 'border-sage bg-sageSoft text-primaryDark'
                      : 'border-linen bg-white text-muted hover:border-sage/40 hover:text-ink'
                  }`}
                >
                  {product.name}
                </button>
              )
            })}
          </div>

          {lines.length > 0 && (
            <>
              <p className="mt-4 text-xs font-semibold text-ink">购买清单：</p>
              <ul className="mt-2 space-y-1.5">
                {lines.map((line) => {
                  const product = products.find((p) => sameProductKey(p.id, line.productId))
                  const candidates = (line as { ambiguousCandidates?: Array<{ productId: string; name: string }> }).ambiguousCandidates
                  return (
                    <li key={line.rowId} className="flex items-center gap-2 text-xs">
                      <div className="flex-1">
                        <span className="text-ink">{product?.name ?? line.productId}</span>
                        {candidates && candidates.length > 1 && (
                          <span className="ml-1 text-[11px] text-amber-700">
                            （歧义，请点选：{candidates.map((c) => c.name).join(' / ')}）
                          </span>
                        )}
                      </div>
                      <input
                        className="h-8 w-20 rounded-lg border border-linen bg-white px-2 text-sm text-ink outline-none focus:border-sage focus:ring-2 focus:ring-sage/25"
                        value={line.member ?? ''}
                        onChange={(e) => {
                          const member = normalizeMemberName(e.target.value.trim())
                          setLines(lines.map((item) => (item.rowId === line.rowId ? { ...item, member: member || undefined } : item)))
                        }}
                        type="text"
                        placeholder="成员(可选)"
                        title="指定成员（可选；随机商品会标待确认）"
                      />
                      <input
                        className="h-8 w-16 rounded-lg border border-linen bg-white px-2 text-sm text-ink outline-none focus:border-sage focus:ring-2 focus:ring-sage/25"
                        value={line.quantity}
                        onChange={(e) => {
                          const qty = Math.max(1, Math.floor(Number(e.target.value) || 1))
                          setLines(lines.map((item) => (item.rowId === line.rowId ? { ...item, quantity: qty } : item)))
                        }}
                        type="number"
                        min="1"
                      />
                      <button
                        type="button"
                        className="text-[11px] text-muted hover:text-red-600"
                        onClick={() => setLines(lines.filter((item) => item.rowId !== line.rowId))}
                      >
                        移除
                      </button>
                    </li>
                  )
                })}
              </ul>

              <div className="mt-4 rounded-xl border border-linen bg-cream p-3">
                <p className="text-xs font-bold text-primaryDark">{summary}</p>
              </div>

              {/* M2 解释区：AI 把计算器结果讲成人话；金额恒来自计算器，模型解释标注来源 */}
              {explain && (
                <div className="mt-3 rounded-xl border border-sage/30 bg-sageSoft p-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-primaryDark">AI 解释</p>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] text-muted">
                      {explain.source === 'model' ? '模型解释' : '模板解释'}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-5 text-ink">{explain.text}</p>
                  {explainExperiences.length > 0 && (
                    <ul className="mt-2 space-y-1.5 border-t border-dashed border-sage/30 pt-2">
                      {explainExperiences.map((exp) => (
                        <li key={exp.id} className="text-[11px] leading-4 text-muted">
                          <span className="font-semibold text-amber-700">
                            {exp.credibility !== '高' ? '有用户经验提到：' : '用户经验参考：'}
                          </span>
                          {exp.condition}→{exp.strategy}
                          {exp.reason ? `（${exp.reason}）` : ''}
                          <span className="ml-1 text-muted/80">来源：{exp.source} · 可信度{exp.credibility}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="mt-4 space-y-3">
                {calculations.map((calc) => (
                  <div key={calc.platformCode} className="rounded-xl border border-linen bg-white p-3">
                    <div className="flex items-center justify-between">
                      <p className="text-sm font-bold text-ink">
                        {calc.platformName} <span className="text-[11px] font-normal text-muted">v{calc.offerVersion}</span>
                      </p>
                      {calc.overLimitProducts.length > 0 ? (
                        <span className="text-[11px] font-semibold text-red-600">超限</span>
                      ) : calc.purchasable ? (
                        <span className="text-[11px] font-semibold text-sageDeep">可买齐</span>
                      ) : (
                        <span className="text-[11px] font-semibold text-red-600">缺报价</span>
                      )}
                    </div>
                    {calc.overLimitProducts.length > 0 && (
                      <p className="mt-1 text-[11px] text-red-600">
                        超限：{calc.overLimitProducts.map((item) => `${item.name} × ${item.quantity}（上限 ${item.limit}）`).join('、')}
                      </p>
                    )}
                    {calc.memberStatus && (
                      <p className="mt-1 text-[11px] text-amber-700">{calc.memberStatus}</p>
                    )}
                    <ul className="mt-2 space-y-1 text-[11px] text-muted">
                      {calc.goodsLines.map((gl) => (
                        <li key={gl.productId} className="flex justify-between">
                          <span>{gl.name} × {gl.quantity}</span>
                          <span>{gl.lineTotal !== null ? money(gl.lineTotal) : '缺报价'}</span>
                        </li>
                      ))}
                      <li className="flex justify-between border-t border-dashed border-linen pt-1">
                        <span>商品款合计</span>
                        <span>{calc.goodsTotal !== null ? money(calc.goodsTotal) : '—'}</span>
                      </li>
                      <li className="flex justify-between">
                        <span>邮费</span>
                        <span>{calc.shippingEstimate !== null ? money(calc.shippingEstimate) : '待确认'}</span>
                      </li>
                      <li className="text-muted">{calc.shippingBasis}</li>
                      {calc.gift.basis === 'pending_review' && (
                        <li className="text-amber-700">满赠待确认（单笔/累计口径未明）</li>
                      )}
                      {calc.gift.basis === 'product_krw_list' && (
                        <li className="flex justify-between">
                          <span>满赠（韩币口径）</span>
                          <span>{calc.gift.copies !== null && calc.gift.copies >= 1 ? `${calc.gift.copies} 份` : '待达'}</span>
                        </li>
                      )}
                      {calc.gift.basis === 'order_rmb_price' && calc.gift.threshold !== null && (
                        <li className="flex justify-between">
                          <span>满赠</span>
                          <span>
                            {calc.gift.reached ? `已达（满 ¥${calc.gift.threshold}）` : `还差 ¥${calc.gift.gap}`}
                          </span>
                        </li>
                      )}
                      <li className="flex justify-between border-t border-dashed border-linen pt-1">
                        <span>预计合计</span>
                        <span className="font-bold text-ink">{calc.grandTotal !== null ? money(calc.grandTotal) : '邮费待确认'}</span>
                      </li>
                    </ul>
                    <p className="mt-1.5 text-[11px] text-muted">{calc.conclusion}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </Card>
  )
}
