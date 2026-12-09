/**
 * M2 前端规则解析器（Pages 回退通道）测试：品类词展开 + 主案例回归。
 * 运行：npm run test:all
 */
import { parseTextFrontend, detectAmbiguity } from '../src/lib/frontendNluParser'
import type { EventProduct } from '../src/types'

let failures = 0
let checks = 0

function check(label: string, condition: boolean) {
  checks += 1
  if (condition) console.log(`  ✓ ${label}`)
  else {
    failures += 1
    console.log(`  ✗ ${label}`)
  }
}

/** 构造官方目录商品（id 用全键）；可填 D30 详情字段供品类检索。 */
function product(tail: string, name: string, extra: Partial<EventProduct> = {}): EventProduct {
  return { id: `m.smtownandstore.com|${tail}`, name, ...extra } as EventProduct
}

const PRODUCTS = [
  product('29726', 'PHOTO SET', { packageContentsText: '照片卡1张' }),
  product('29729', 'INVITATION KIT'),
  product('29740', 'GOOD LUCK DOLL', { materialSizeSpec: '涤纶玩偶挂件' }),
  product('29741', '40CM DOLL', { materialSizeSpec: '涤纶玩偶' }),
  product('29742', 'DOLL HAT', { materialSizeSpec: '娃帽' }),
  product('29746', '10CM DOLL', { materialSizeSpec: '涤纶玩偶' }),
  product('29747', 'CAKE DOLL', { materialSizeSpec: '毛绒玩偶' }),
  product('29748', 'RANDOM DOLL BADGE', { materialSizeSpec: '毛绒徽章', randomAttribute: '随机徽章' }),
]

console.log('\n前端规则解析 · 品类词通用属性检索（D30）')
{
  // 「毛绒制品」按 DOLL/玩偶/毛绒/娃 关键词在多字段检索：6 件毛绒（DOLL×5 + DOLL BADGE）
  const r = parseTextFrontend('我想买楷灿的所有毛绒制品', PRODUCTS)
  check('「所有毛绒制品」展开命中品类全部', r.lines.length >= 6)
  const tails = r.lines.map((l) => l.productId.split('|')[1]).sort()
  check('命中含 40CM/10CM/CAKE/GOOD LUCK 等毛绒', tails.includes('29741') && tails.includes('29747'))
  check('每行绑定楷灿', r.lines.every((l) => l.member === 'HAECHAN' || l.member === '楷灿'))
  check('每件数量 1', r.lines.every((l) => l.quantity === 1))
}

console.log('\n前端规则解析 · 有小卡品类检索')
{
  const r = parseTextFrontend('我想买所有有小卡的商品', PRODUCTS)
  check('「所有有小卡」命中 PHOTO SET（构成含照片卡）', r.lines.some((l) => l.productId.endsWith('29726')))
}

console.log('\n前端规则解析 · 无「所有」按歧义候选')
{
  const r = parseTextFrontend('我想买毛绒制品', PRODUCTS)
  check('1 行歧义候选', r.lines.length === 1)
  check('候选多个', (r.lines[0].ambiguousCandidates?.length ?? 0) > 1)
}

console.log('\n前端规则解析 · 主案例回归')
{
  const r = parseTextFrontend('3 套 PHOTO SET 和 1 个邀请函套装', PRODUCTS)
  const photo = r.lines.find((l) => l.productId.endsWith('29726'))
  const inv = r.lines.find((l) => l.productId.endsWith('29729'))
  check('PHOTO SET ×3', photo?.quantity === 3)
  check('INVITATION KIT ×1', inv?.quantity === 1)
  const cand = detectAmbiguity('我想买玩偶', PRODUCTS)
  check('「玩偶」歧义候选', (cand?.length ?? 0) >= 4)
  check('「40CM 娃娃」精确前缀非歧义', detectAmbiguity('我想买 40CM 娃娃', PRODUCTS) === null)

  // 补项4验收句：英文 INVITATION 单独命中
  const r2 = parseTextFrontend('PHOTO SET 3个，INVITATION 1个', PRODUCTS)
  const p2 = r2.lines.find((l) => l.productId.endsWith('29726'))
  const i2 = r2.lines.find((l) => l.productId.endsWith('29729'))
  check('验收句 PHOTO SET ×3', p2?.quantity === 3)
  check('验收句 INVITATION ×1（英文单独别名命中）', i2?.quantity === 1 && r2.lines.length === 2)
}

if (failures > 0) {
  console.error(`\n失败：${failures}/${checks} 项检查未通过`)
  process.exit(1)
}
console.log(`\n全部通过：${checks}/${checks} 项检查通过`)
