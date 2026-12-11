/**
 * M2 自然语言理解层 · 前端规则解析器（Pages 环境回退通道）。
 *
 * 三级回退：①后端模型通道（实时环境）→ ②前端规则解析（Pages/离线）→ ③手动清单。
 * 别名按「官方商品尾号」（official_product_id 末段，如 29737）映射到前端 EventProduct.id。
 * 词典覆盖 WELCOME 28 件全量的常用中文名与官方英文名。
 */
import type { EventProduct } from '../types'
import { MEMBER_CN } from './memberNames'

export interface FrontendParsedLine {
  productId: string
  quantity: number
  member?: string
  /** 歧义候选（若该别名对应多个官方商品） */
  ambiguousCandidates?: Array<{ productId: string; name: string }>
}

export interface FrontendParseResult {
  lines: FrontendParsedLine[]
  preference?: string | null
  budgetCap?: number | null
  parseSource: 'rule'
  note: string
}

const CN_NUM: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
}

const MEMBERS = ['RENJUN', '仁俊', 'JENO', '诺诺', '帝努', 'HAECHAN', '楷灿', 'JAEMIN', '渽民',
  'CHENLE', '辰乐', 'JISUNG', '志晟', 'MARK', '李马克', 'DOYOUNG', '道英', 'JAEHYUN', '在玹',
  'YUTA', '悠太', 'TAEIL', '泰一', 'JOHNNY', '徐英浩', 'WINWIN', '思成']

const PREFERENCE_KEYWORDS: Record<string, string[]> = {
  最低价: ['预算低', '便宜', '最省', '少花钱', '尽量低', '预算尽量低', '划算'],
  凑满赠: ['满赠', '拿到满赠', '满赠卡', '赠品', '拿赠品'],
  买齐优先: ['买齐', '凑齐', '都要', '全部都'],
}

/** 中文别名 → 官方商品尾号（与真实目录 official_product_id 一致）。 */
const ALIAS_TO_TAIL: Record<string, string> = {
  '明信片': '29725', 'POSTCARD': '29725', 'POSTCARD SET': '29725', 'HOLOGRAM': '29725',
  '照片套装': '29726', '照片': '29726', 'PHOTO SET': '29726', 'PHOTO': '29726',
  '随机卡A': '29727', '随机卡 A': '29727', '随机卡a': '29727', 'RANDOM A': '29727', 'RANDOM TRADING CARD A': '29727',
  '随机卡B': '29728', '随机卡 B': '29728', '随机卡b': '29728', 'RANDOM B': '29728', 'RANDOM TRADING CARD B': '29728',
  '邀请函套装': '29729', '邀请函': '29729', 'INVITATION KIT': '29729', 'INVITATION': '29729',
  '手机壳': '29730', 'PHONE CASE': '29730',
  '磁吸': '29731', 'GRIPTOK': '29731', 'MAGNETIC': '29731',
  '化妆包': '29732', 'POUCH': '29732',
  '羽绒服': '29733', 'PUFFER': '29733', '外套': '29733',
  '卫衣': '29734', 'HOODIE': '29734', 'ZIP-UP': '29734',
  '长袖': '29735', 'LONG SLEEVE': '29735',
  '帽子': '29736', 'BALL CAP': '29736', 'CAP': '29736',
  '包': '29737', '袋子': '29737', 'BAG': '29737',
  '小卡册': '29738', '卡册': '29738', 'POCKET': '29738', 'POCKET BAG': '29738', 'PHOTOBOOK': '29738',
  '立体贴纸': '29739', 'STICKER': '29739', '3D STICKER': '29739',
  '好运玩偶': '29740', 'GOOD LUCK DOLL': '29740',
  '40CM玩偶': '29741', '40CM DOLL': '29741', '40厘米玩偶': '29741', '40cm玩偶': '29741',
  '40CM娃娃': '29741', '40cm娃娃': '29741', '40厘米娃娃': '29741',
  '40CM 娃娃': '29741', '40cm 娃娃': '29741', '40厘米 娃娃': '29741',
  '玩偶帽': '29742', 'DOLL HAT': '29742',
  '揭面人偶': '29743', 'PEEK-UP FIGURE': '29743', 'FIGURE': '29743',
  '压力球': '29744', 'STRESS BALL': '29744', '球': '29744',
  '手套': '29745', 'GLOVES': '29745', 'GLOVES SET': '29745',
  '10CM玩偶': '29746', '10CM DOLL': '29746',
  '蛋糕玩偶': '29747', '蛋糕娃娃': '29747', '蛋糕娃': '29747', 'CAKE DOLL': '29747',
  '随机徽章': '29748', 'RANDOM DOLL BADGE': '29748',
  '随机 tin 盒钥匙扣': '29749', 'RANDOM TIN': '29749',
  'MALANG钥匙扣': '29750', 'MALANG KEYRING': '29750',
  '随机迷你钥匙扣': '29751', 'RANDOM MINI': '29751',
  '随机种子钥匙扣': '29752', 'RANDOM SEED': '29752',
}

function toInt(token: string): number | null {
  const t = token.trim()
  if (/^\d+$/.test(t)) return parseInt(t, 10)
  if (t in CN_NUM) return CN_NUM[t]
  const m1 = t.match(/^十([一二两三四五六七八九])?$/)
  if (m1) return 10 + (m1[1] ? CN_NUM[m1[1]] : 0)
  const m2 = t.match(/^([一二两三四五六七八九])十$/)
  if (m2) return CN_NUM[m2[1]] * 10
  return null
}

/** 歧义别名 → 候选尾号列表（不得静默选一，需用户点选确认）。 */
const AMBIGUOUS_ALIASES: Record<string, string[]> = {
  '帽子': ['29736', '29742'],  // BALL CAP / DOLL HAT
  '玩偶': ['29740', '29741', '29746', '29747'],  // GOOD LUCK / 40CM / 10CM / CAKE
  '娃娃': ['29740', '29741', '29746', '29747'],
}

/** 「展开该品类全部」触发词。 */
const EXPAND_ALL_RE = /所有|全部|全套/

/**
 * D30 通用属性检索：品类词不再硬编码映射到固定尾号，
 * 而是对商品详情多字段（名称/材质规格/构成/随机属性/展示款式）做关键词检索，
 * 命中集合即品类成员。品类开放（毛绒、小卡、随机、钥匙扣、服饰……），靠数据推理。
 */
/** 检索词 → 用于匹配的关键词集合（从商品详情多字段检索，非硬编码尾号）。 */
const CATEGORY_KEYWORDS: Record<string, string[]> = {
  '毛绒制品': ['玩偶', 'DOLL', '毛绒', '娃'],
  '毛绒': ['玩偶', 'DOLL', '毛绒', '娃'],
  '有小卡': ['小卡', 'Photo Card', '照片卡', '明信片', '镭射卡'],
  '小卡': ['小卡', 'Photo Card', '照片卡'],
}

/** 商品详情多字段拼成检索文本。 */
function productSearchText(p: EventProduct): string {
  const parts = [
    p.name ?? '',
    (p as { materialSizeSpec?: string | null }).materialSizeSpec ?? '',
    (p as { packageContentsText?: string | null }).packageContentsText ?? '',
    (p as { randomAttribute?: string | null }).randomAttribute ?? '',
    (p as { shownVariants?: string | string[] | null }).shownVariants?.toString() ?? '',
  ]
  return parts.join(' ').toLowerCase()
}

/** 用品类词关键词集合在 products 多字段检索，返回命中的商品。 */
function searchCategoryMembers(term: string, products: EventProduct[]): EventProduct[] {
  const keywords = CATEGORY_KEYWORDS[term] ?? [term]
  return products.filter((p) => {
    const text = productSearchText(p)
    return keywords.some((kw) => text.includes(kw.toLowerCase()))
  })
}

/** 从商品 id（product_key，形如 m.smtownandstore.com|29737）取尾号。 */
function tailOf(productId: string): string {
  const parts = productId.split('|')
  return parts[parts.length - 1] ?? productId
}

/**
 * 对外工具：检测 text 是否含歧义别名（帽子/玩偶/娃娃），返回候选列表。
 * 用于后端模型结果进面板时同样过歧义表（模型通道不静默选一）。
 * 若 text 含精确前缀（40CM/10CM/蛋糕/好运/娃帽），视为明确非歧义，返回 null。
 */
export function detectAmbiguity(
  text: string,
  products: EventProduct[],
): Array<{ productId: string; name: string }> | null {
  const lower = text.toLowerCase()
  // 精确前缀命中 → 非歧义
  if (/40CM|40cm|10CM|10cm|蛋糕|好运|娃帽/.test(text)) {
    return null
  }
  for (const alias of Object.keys(AMBIGUOUS_ALIASES)) {
    if (lower.includes(alias.toLowerCase())) {
      const tails = AMBIGUOUS_ALIASES[alias]
      const candidates: Array<{ productId: string; name: string }> = []
      for (const tail of tails) {
        const prod = products.find((p) => tailOf(p.id) === tail)
        if (prod) candidates.push({ productId: prod.id, name: prod.name })
      }
      return candidates.length > 1 ? candidates : null
    }
  }
  return null
}

/** 在文本中找所有命中的别名，返回 [{tail, aliasLen}]。 */
function detectAllProducts(text: string): Array<{ tail: string; aliasLen: number }> {
  const found: Array<{ tail: string; aliasLen: number }> = []
  const lower = text.toLowerCase()
  for (const [alias, tail] of Object.entries(ALIAS_TO_TAIL)) {
    if (lower.includes(alias.toLowerCase())) {
      found.push({ tail, aliasLen: alias.length })
    }
  }
  // 按别名长度降序，避免短别名（如「包」）抢长别名（如「小卡册」）
  found.sort((a, b) => b.aliasLen - a.aliasLen)
  return found
}

function detectQuantity(chunk: string): number {
  // 「商品×3 / 蛋糕娃×2」格式：乘号紧跟数字（D33 补项八）
  const xm = chunk.match(/[xX×＊*]\s*(\d+)/)
  if (xm) {
    const q = parseInt(xm[1], 10)
    if (q) return q
  }
  const m = chunk.match(/(\d+|[一二两三四五六七八九十]+)\s*(件|张|套|个|本|盒|顶|册|包)/)
  if (m) {
    const q = toInt(m[1])
    if (q) return q
  }
  return 1
}

// 补项十二：判断 chunk 是否含「明确数量词」（区别于默认 1）。
// 用于识别「PHOTO 要楷灿的」这类偏好短语——无明确数量、只表达成员偏好，
// 应绑定到同 productId 的已有行，不新增独立行。
function hasExplicitQuantity(chunk: string): boolean {
  return /[xX×＊*]\s*\d+/.test(chunk)
    || /(\d+|[一二两三四五六七八九十]+)\s*(件|张|套|个|本|盒|顶|册|包)/.test(chunk)
}

// 补项十二：偏好短语特征词（不含数量，只表达成员/款式偏好）
const PREFERENCE_PHRASE_RE = /要|请|希望|偏好|给|来|最好|尽量|优先/

// 中文/别名 → 英文代码反向映射（补项七：成员名归一，一处做全链路）
// 导出供手动成员输入框同样归一（D33 补项八：手填「楷灿」也要归一成 HAECHAN）
export const CN_TO_EN: Record<string, string> = Object.fromEntries(
  Object.entries(MEMBER_CN).flatMap(([en, cn]) => [[cn, en], [en, en]])
)
// 额外别名
CN_TO_EN['诺诺'] = 'JENO'
CN_TO_EN['李马克'] = 'MARK'

/** 把中文成员名/别名归一成英文代码；未知输入原样返回（供手动输入框复用）。 */
export function normalizeMemberName(raw: string): string {
  const t = (raw ?? '').trim()
  if (!t) return ''
  return CN_TO_EN[t] ?? t
}

function detectMember(text: string): string | undefined {
  for (const m of MEMBERS) if (text.includes(m)) {
    // 归一到英文代码（如「楷灿」→「HAECHAN」）
    return CN_TO_EN[m] ?? m
  }
  return undefined
}

function detectPreference(text: string): string | undefined {
  for (const [pref, keywords] of Object.entries(PREFERENCE_KEYWORDS)) {
    for (const kw of keywords) if (text.includes(kw)) return pref
  }
  return undefined
}

function detectBudget(text: string): number | undefined {
  const m = text.match(/预算[^\d]*(\d+)/)
  return m ? parseFloat(m[1]) : undefined
}

/** 按文本出现顺序找出所有成员（归一为英文代码），去重。 */
function membersInTextOrdered(text: string): string[] {
  const hits: Array<{ idx: number; en: string }> = []
  for (const m of MEMBERS) {
    const idx = text.indexOf(m)
    if (idx >= 0) {
      const en = CN_TO_EN[m] ?? m
      if (!hits.some((h) => h.en === en)) hits.push({ idx, en })
    }
  }
  hits.sort((a, b) => a.idx - b.idx)
  return hits.map((h) => h.en)
}

/** 文本中最早出现的商品别名位置与尾号。 */
function firstProductAlias(text: string): { idx: number; tail: string } | null {
  const lower = text.toLowerCase()
  let best: { idx: number; tail: string } | null = null
  for (const [alias, tail] of Object.entries(ALIAS_TO_TAIL)) {
    const idx = lower.indexOf(alias.toLowerCase())
    if (idx >= 0 && (!best || idx < best.idx)) best = { idx, tail }
  }
  return best
}

/**
 * D33 补项八：多成员枚举展开。
 * 「A，B和C的<product>」/「A、B和C<product>」→ 每个成员一行 ×1（共享同一商品）。
 * 仅当商品别名之前的前缀里能数出 ≥2 个成员时才触发，否则返回 null 走常规分句。
 */
function detectEnumerationLines(
  text: string,
  tailToId: Map<string, string>,
): FrontendParsedLine[] | null {
  const anchor = firstProductAlias(text)
  if (!anchor) return null
  const prefix = text.slice(0, anchor.idx)
  const mems = membersInTextOrdered(prefix)
  if (mems.length < 2) return null
  const productId = tailToId.get(anchor.tail)
  if (!productId) return null
  return mems.map((member) => ({ productId, quantity: 1, member }))
}

/** 前端规则解析主入口。products 为已发布目录商品列表。 */
export function parseTextFrontend(text: string, products: EventProduct[]): FrontendParseResult {
  // 建 tail → productId 映射
  const tailToId = new Map<string, string>()
  for (const p of products) {
    tailToId.set(tailOf(p.id), p.id)
  }

  const lines: FrontendParsedLine[] = []
  // 补项十一：成员按「chunk 局部」绑定，不再做全局兜底。
  // 「楷灿 PHOTO×1 + PHOTO×1」→ 第一行楷灿、第二行任意（不限行）。
  // 「PHOTO 要楷灿的」这类偏好短语不带商品时不会被绑定。
  // 「PHOTO SET 3个，PHOTO 要楷灿的」第一行任意、第三行楷灿（用户指定）。
  // 单 chunk 单商品简单句「我要楷灿的 PHOTO SET」依然走 detectMember(chunk) 命中楷灿。
  const preference = detectPreference(text)
  const budgetCap = detectBudget(text)

  // D33 补项八：多成员枚举（「A，B和C的<product>」）优先展开为多行，
  // 否则按「、/和」分句会把成员枚举打散成 0 行。
  const enumLines = detectEnumerationLines(text, tailToId)
  if (enumLines) {
    lines.push(...enumLines)
    const note = lines.length > 0
      ? '本地规则解析（Pages 环境），结果可编辑，确认后再计算'
      : '未识别到商品，请改用手动清单或换一种说法'
    return { lines, preference, budgetCap, parseSource: 'rule', note }
  }

  // 补项十一：按 chunk 局部成员检测。「楷灿 PHOTO×1 + PHOTO×1」→ 第一行楷灿、第二行任意。
  const memberOfChunk = (chunk: string): string | undefined => {
    const local = detectMember(chunk)
    if (local) return local
    // 该 chunk 前紧邻的「成员 + 商品」短语（如「楷灿 PHOTO SET×1」拆 chunk 后 PHOTO 单独成段时兜底）
    return undefined
  }

  // 按「和/与/、」分句，逐句找商品与数量；「+」用于「商品×3 + 商品×1」并列多商品
  const chunks = text.split(/[和与、,，;；+＋]/)
  for (const chunk of chunks) {
    // 先检测精确限定别名（如「40CM 娃娃」「蛋糕娃娃」），含明确前缀则跳过歧义
    const preciseFound = detectAllProducts(chunk)
    const preciseTail = preciseFound.length > 0 ? preciseFound[0].tail : null
    const preciseProductId = preciseTail ? tailToId.get(preciseTail) : null
    // 含精确前缀（40CM/10CM/蛋糕/好运）时直接用精确别名，跳过歧义
    const hasPrecisePrefix = /40CM|40cm|10CM|10cm|蛋糕|好运/.test(chunk)
    if (preciseProductId && hasPrecisePrefix) {
      const qty = detectQuantity(chunk)
      // 补项十一：不再按 productId 合并，每行独立 push（成员局部优先，兜底全局）
      const member = memberOfChunk(chunk)
      lines.push({ productId: preciseProductId, quantity: qty, member })
      continue
    }

    // 品类词通用属性检索（D30）：命中品类词时用关键词在商品详情多字段检索，不再硬编码尾号
    const lowerChunk = chunk.toLowerCase()
    let categoryTerm: string | null = null
    for (const term of Object.keys(CATEGORY_KEYWORDS)) {
      if (lowerChunk.includes(term.toLowerCase())) {
        categoryTerm = term
        break
      }
    }
    if (categoryTerm) {
      const categoryMembers = searchCategoryMembers(categoryTerm, products)
      if (categoryMembers.length > 0) {
        if (EXPAND_ALL_RE.test(chunk)) {
          // 展开命中品类全部：补项十一，不再合并同 productId，每行独立
          const member = memberOfChunk(chunk)
          for (const prod of categoryMembers) {
            lines.push({ productId: prod.id, quantity: 1, member })
          }
          continue
        }
        // 无「所有」时按歧义候选处理（多命中）
        const candidates = categoryMembers.map((prod) => ({ productId: prod.id, name: prod.name }))
        const member = memberOfChunk(chunk)
        lines.push({
          productId: candidates[0].productId,
          quantity: detectQuantity(chunk),
          member,
          ambiguousCandidates: candidates,
        })
        continue
      }
    }

    // 再检测歧义别名（如「帽子」→ BALL CAP/DOLL HAT 候选）
    let ambiguityKey: string | null = null
    for (const alias of Object.keys(AMBIGUOUS_ALIASES)) {
      if (lowerChunk.includes(alias.toLowerCase())) {
        ambiguityKey = alias
        break
      }
    }
    if (ambiguityKey) {
      const candidateTails = AMBIGUOUS_ALIASES[ambiguityKey]
      const candidates = candidateTails
        .map((tail) => {
          const pid = tailToId.get(tail)
          if (!pid) return null
          const prod = products.find((p) => p.id === pid)
          return { productId: pid, name: prod?.name ?? pid }
        })
        .filter((c): c is { productId: string; name: string } => c !== null)
      if (candidates.length > 0) {
        const qty = detectQuantity(chunk)
        // 歧义行：productId 暂取第一个，但 ambiguousCandidates 列出全部候选供用户点选
        const member = memberOfChunk(chunk)
        lines.push({
          productId: candidates[0].productId,
          quantity: qty,
          member,
          ambiguousCandidates: candidates,
        })
        continue
      }
    }
    const found = detectAllProducts(chunk)
    if (found.length === 0) continue
    const tail = found[0].tail
    const productId = tailToId.get(tail)
    if (!productId) continue
    // 补项十二：偏好短语（「PHOTO 要楷灿的」）→ 绑定到同 productId 已有行的成员，不新增独立行。
    // 判定条件：chunk 命中商品 + chunk 内有成员 + 无明确数量 + 含偏好特征词。
    const chunkMember = memberOfChunk(chunk)
    if (chunkMember && !hasExplicitQuantity(chunk) && PREFERENCE_PHRASE_RE.test(chunk)) {
      const existing = lines.find((l) => l.productId === productId)
      if (existing && !existing.member) {
        existing.member = chunkMember
      }
      continue
    }
    const qty = detectQuantity(chunk)
    // 补项十一：不再按 productId 合并（「楷灿 PHOTO×1 + PHOTO×1」保留两行）
    lines.push({ productId, quantity: qty, member: chunkMember })
  }

  const note = lines.length > 0
    ? '本地规则解析（Pages 环境），结果可编辑，确认后再计算'
    : '未识别到商品，请改用手动清单或换一种说法'
  return { lines, preference, budgetCap, parseSource: 'rule', note }
}
