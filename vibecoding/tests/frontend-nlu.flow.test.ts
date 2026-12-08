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

/** 构造官方目录商品（id 用全键，尾号取 | 后段）；仅填充解析用到的字段，其余占位。 */
function product(tail: string, name: string): EventProduct {
  return { id: `m.smtownandstore.com|${tail}`, name } as EventProduct
}

const PRODUCTS = [
  product('29726', 'PHOTO SET'),
  product('29729', 'INVITATION KIT'),
  product('29740', 'GOOD LUCK DOLL'),
  product('29741', '40CM DOLL'),
  product('29746', '10CM DOLL'),
  product('29747', 'CAKE DOLL'),
]

console.log('\n前端规则解析 · 品类词展开')
{
  const r = parseTextFrontend('我想买楷灿的所有毛绒制品', PRODUCTS)
  check('「所有毛绒制品」展开 4 行', r.lines.length === 4)
  const tails = r.lines.map((l) => l.productId.split('|')[1]).sort()
  check('尾号为 29740/41/46/47', tails.join(',') === '29740,29741,29746,29747')
  check('每行绑定楷灿', r.lines.every((l) => l.member === 'HAECHAN' || l.member === '楷灿'))
  check('每件数量 1', r.lines.every((l) => l.quantity === 1))
}

console.log('\n前端规则解析 · 无「所有」按歧义候选')
{
  const r = parseTextFrontend('我想买毛绒制品', PRODUCTS)
  check('1 行歧义候选', r.lines.length === 1)
  check('候选 4 个', (r.lines[0].ambiguousCandidates?.length ?? 0) === 4)
}

console.log('\n前端规则解析 · 主案例回归')
{
  const r = parseTextFrontend('3 套 PHOTO SET 和 1 个邀请函套装', PRODUCTS)
  const photo = r.lines.find((l) => l.productId.endsWith('29726'))
  const inv = r.lines.find((l) => l.productId.endsWith('29729'))
  check('PHOTO SET ×3', photo?.quantity === 3)
  check('INVITATION KIT ×1', inv?.quantity === 1)
  const cand = detectAmbiguity('我想买玩偶', PRODUCTS)
  check('「玩偶」歧义 4 候选', cand?.length === 4)
  check('「40CM 娃娃」精确前缀非歧义', detectAmbiguity('我想买 40CM 娃娃', PRODUCTS) === null)
}

if (failures > 0) {
  console.error(`\n失败：${failures}/${checks} 项检查未通过`)
  process.exit(1)
}
console.log(`\n全部通过：${checks}/${checks} 项检查通过`)
