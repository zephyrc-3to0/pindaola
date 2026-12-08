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
