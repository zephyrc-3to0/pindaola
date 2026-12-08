/**
 * AI 解释区·本地回退（M2 解释轮）。
 *
 * 定位：Pages 环境（后端不可达）或后端调用失败时，用与后端同口径的模板解释兜底。
 * 规则：
 * - 金额永远来自 PlatformCalculation 字段，模板拼装恒一致，不依赖网络；
 * - 情境标签由当前清单/计算结果派生（平台选择/满赠/随机/限购），用于经验库检索；
 * - 经验案例从 public/experience-library.json 加载（随快照分发），缺失返回空，不编造。
 */
import type { PlatformCalculation } from './purchaseCalculator'
import type { ExperienceRef } from './nluApi'

/** 经验案例条目（与后端 data/experience_library.json 同结构） */
export interface ExperienceCase {
  id: string
  tags: string[]
  condition: string
  strategy: string
  reason: string
  source: string
  credibility: '高' | '中' | '低' | string
}

/** 情境标签集合 */
export type ExplainTag = '平台选择' | '满赠' | '随机' | '限购'

/** 派生当前情境标签：平台比较、满赠状态、随机成员、超限 */
export function deriveContextTags(calcs: PlatformCalculation[]): ExplainTag[] {
  const tags = new Set<ExplainTag>()
  const comparable = calcs.filter((c) => c.purchasable && c.grandTotal !== null)
  if (comparable.length >= 2) tags.add('平台选择')
  if (calcs.some((c) => c.gift?.basis === 'order_rmb_price' || c.gift?.basis === 'product_krw_list')) {
    tags.add('满赠')
  }
  if (calcs.some((c) => /随机/.test(c.memberStatus))) tags.add('随机')
  if (calcs.some((c) => c.overLimitProducts.length > 0)) tags.add('限购')
  return [...tags]
}

/**
 * 本地模板解释（与后端 _template_explain 同口径）。
 * 金额全部取自 calc 字段，禁止手编数字；不写「最优/保证」。
 */
export function buildTemplateExplain(calcs: PlatformCalculation[], preference?: string | null): string {
  const comparable = calcs.filter((c) => c.purchasable && c.grandTotal !== null)
  if (comparable.length === 0) {
    return '各平台暂无可完整计算的方案（缺报价或邮费待确认），先看逐平台明细，邮费口径待确认后再比。'
  }

  const lowest = comparable.reduce((min, c) => (c.grandTotal! < min.grandTotal! ? c : min))
  const others = comparable.filter((c) => c.platformCode !== lowest.platformCode)
  const parts: string[] = []

  parts.push(
    `可计算方案里，${lowest.platformName} 预计更低：商品款 ¥${lowest.goodsTotal} + 邮费 ¥${lowest.shippingEstimate}，合计 ¥${lowest.grandTotal}。`,
  )
  if (others.length > 0) {
    const otherTexts = others.map((o) => {
      const gap = (o.grandTotal ?? 0) - (lowest.grandTotal ?? 0)
      return `${o.platformName} ¥${o.grandTotal}（高 ¥${gap}）`
    })
    parts.push(`其余可计算平台：${otherTexts.join('；')}。`)
  }

  const giftNotes: string[] = []
  for (const c of [lowest, ...others]) {
    const g = c.gift
    if (!g || !g.basis) continue
    if (g.basis === 'order_rmb_price') {
      if (g.reached) {
        giftNotes.push(`${c.platformName} 商品款 ¥${c.goodsTotal} 已达满赠档（满 ¥${g.threshold}）`)
      } else if (g.reached === false && g.gap !== null) {
        giftNotes.push(`${c.platformName} 距满赠还差 ¥${g.gap}（满 ¥${g.threshold}）`)
      }
    } else if (g.basis === 'product_krw_list') {
      if (g.copies !== null && g.copies >= 1) {
        giftNotes.push(`${c.platformName} 韩币口径满赠 ${g.copies} 份`)
      } else {
        giftNotes.push(`${c.platformName} 韩币口径满赠待达`)
      }
    } else if (g.basis === 'pending_review') {
      giftNotes.push(`${c.platformName} 满赠口径待确认`)
    }
  }
  if (giftNotes.length > 0) parts.push(`满赠：${giftNotes.slice(0, 3).join('；')}。`)

  const pending: string[] = []
  for (const c of calcs) {
    if (c.purchasable && c.grandTotal === null) pending.push(`${c.platformName} 邮费待确认，先按商品款参考`)
    if (c.memberStatus) pending.push(`${c.platformName}：${c.memberStatus}`)
    if (c.overLimitProducts.length > 0) {
      pending.push(`${c.platformName} 有商品超限：${c.overLimitProducts.map((i) => i.name).join('、')}`)
    }
  }
  if (pending.length > 0) parts.push(`待确认：${pending.slice(0, 3).join('；')}。`)

  if (preference === '凑满赠') parts.push('你在意满赠，注意上面各平台满赠档位再下单。')
  else if (preference === '最低价') parts.push('你选的是预算优先，参考上面的差额即可，满赠品按各平台口径算。')

  return parts.join('')
}

/** 从经验库按标签检索至多 limit 条；无命中返回空数组（不编造）。 */
export function matchExperiments(library: ExperienceCase[], tags: string[], limit = 2): ExperienceRef[] {
  if (library.length === 0 || tags.length === 0) return []
  const tagged = new Set(tags)
  const scored: Array<{ overlap: number; item: ExperienceCase }> = []
  for (const item of library) {
    const overlap = (item.tags ?? []).filter((t) => tagged.has(t)).length
    if (overlap > 0) scored.push({ overlap, item })
  }
  scored.sort((a, b) => b.overlap - a.overlap)
  return scored.slice(0, limit).map(({ item }) => ({
    id: item.id,
    condition: item.condition,
    strategy: item.strategy,
    reason: item.reason,
    source: item.source,
    credibility: item.credibility,
    tone: item.credibility === '高' ? '可参考' : '参考',
  }))
}

/** 前端加载经验库（public/experience-library.json）；失败返回空数组。 */
export async function loadExperienceLibrary(): Promise<ExperienceCase[]> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}experience-library.json`)
    if (!res.ok) return []
    const data = await res.json()
    return Array.isArray(data) ? (data as ExperienceCase[]) : []
  } catch {
    return []
  }
}
