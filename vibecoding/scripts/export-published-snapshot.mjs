/**
 * 路径 C：导出已发布目录 + 平台报价快照到 public/published-snapshot.json。
 *
 * 用途：GitHub Pages 演示站（https）受混合内容拦截无法直接调 http 后端，
 * 把后端已发布只读发布物导出为同源 JSON 随 Pages 部署。
 *
 * 行为：
 * - 拉取 GET /api/public/events（活动清单）→ 逐活动 getEvent（商品明细）；
 * - 拉取 WELCOME 活动 platform-offers（四平台报价快照）；
 * - 幂等覆盖写入 public/published-snapshot.json；
 * - 任一拉取失败 → 非零退出且不覆盖旧快照（保留可用旧版）。
 *
 * 用法：node scripts/export-published-snapshot.mjs [baseUrl]
 *   baseUrl 默认 http://47.110.75.208:8000
 */
import { writeFile, rename, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const vibecodingRoot = join(__dirname, '..')
const publicDir = join(vibecodingRoot, 'public')
const outPath = join(publicDir, 'published-snapshot.json')
const tmpPath = join(publicDir, 'published-snapshot.json.tmp')

const baseUrl = process.argv[2] ?? 'http://47.110.75.208:8000'
const welcomeEventId = 'rt_8f1f1510e99b45058c27'

async function fetchJson(path) {
  const res = await fetch(`${baseUrl}${path}`)
  if (!res.ok) {
    throw new Error(`GET ${path} -> HTTP ${res.status}`)
  }
  return res.json()
}

async function main() {
  console.info(`[export-snapshot] baseUrl=${baseUrl}`)

  // 1. 活动清单
  const { events } = await fetchJson('/api/public/events')
  if (!Array.isArray(events) || events.length === 0) {
    throw new Error('活动清单为空，拒绝导出')
  }
  console.info(`[export-snapshot] 活动数=${events.length}`)

  // 2. 逐活动商品明细
  const eventDetails = await Promise.all(
    events.map((e) => fetchJson(`/api/public/events/${encodeURIComponent(e.event_id)}`)),
  )

  // 3. WELCOME 平台报价快照
  const platformOffers = await fetchJson(
    `/api/public/events/${encodeURIComponent(welcomeEventId)}/platform-offers`,
  )

  const snapshot = {
    exported_at: new Date().toISOString(),
    events: eventDetails.map((detail) => ({
      event_id: detail.event_id,
      title: detail.title,
      published_version: detail.published_version,
      published_at: detail.published_at,
      product_count: detail.products.length,
      products: detail.products,
    })),
    platform_offers: {
      event_id: welcomeEventId,
      exported_at: new Date().toISOString(),
      platforms: platformOffers.platforms,
    },
  }

  await mkdir(publicDir, { recursive: true })
  await writeFile(tmpPath, JSON.stringify(snapshot, null, 2), 'utf8')
  await rename(tmpPath, outPath)

  console.info(`[export-snapshot] 写入 ${outPath}`)
  console.info(`[export-snapshot] 活动=${snapshot.events.map((e) => `${e.title}(${e.product_count}件)`).join(', ')}`)
  console.info(`[export-snapshot] 平台报价=${snapshot.platform_offers.platforms.map((p) => `${p.platform_code} v${p.offer_version}(${p.products.length}条)`).join(', ')}`)
}

main().catch((err) => {
  console.error('[export-snapshot] 失败，不覆盖旧快照：', err.message)
  process.exit(1)
})
