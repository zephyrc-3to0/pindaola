/**
 * M2 自然语言理解层前端客户端。
 *
 * 调后端 POST /api/public/nlu/parse（公开解析端点，限流）。
 * 前端不直连模型；模型密钥在后端。
 */
import { apiUrl } from './apiBase'

export interface NluParsedLine {
  product_key: string
  product_name: string
  quantity: number
  member?: string | null
}

export interface NluParseResult {
  lines: NluParsedLine[]
  preference?: string | null
  budget_cap?: number | null
  raw_text: string
  note: string
}

export async function parseNaturalLanguage(text: string, eventId?: string): Promise<NluParseResult> {
  const res = await fetch(apiUrl('/api/public/nlu/parse'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, event_id: eventId ?? null }),
  })
  if (!res.ok) {
    throw new Error(`NLU parse HTTP ${res.status}`)
  }
  return res.json()
}

// ---------------------------------------------------------------------------
// 解释生成（M2 解释轮）：金额永远来自计算器输入，后端校验集合外金额回退模板
// ---------------------------------------------------------------------------
export interface ExplainGiftInput {
  basis?: string | null
  threshold?: number | null
  reached?: boolean | null
  gap?: number | null
  copies?: number | null
}

export interface ExplainCalculationInput {
  platformCode: string
  platformName: string
  purchasable: boolean
  goodsTotal?: number | null
  shippingEstimate?: number | null
  grandTotal?: number | null
  gift?: ExplainGiftInput | null
  memberStatus?: string
  overLimitProducts?: string[]
}

export interface ExperienceRef {
  id: string
  condition: string
  strategy: string
  reason: string
  source: string
  credibility: string
  tone: string
}

export interface NluExplainResult {
  explanation: string
  source: 'model' | 'template'
  fallback_reason?: string | null
  experiences: ExperienceRef[]
}

/** 调后端 POST /api/public/nlu/explain；不可达时抛错，由调用方回退前端模板解释。 */
export async function explainCalculations(payload: {
  calculations: ExplainCalculationInput[]
  summary: string
  preference?: string | null
  tags: string[]
}): Promise<NluExplainResult> {
  const res = await fetch(apiUrl('/api/public/nlu/explain'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!res.ok) {
    throw new Error(`NLU explain HTTP ${res.status}`)
  }
  return res.json()
}
