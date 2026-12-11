/**
 * 模拟车辆回放与推荐单元检查（D31，2026-12-10 GPT 数据修订）。
 * 运行：npm run test:sim
 */
import { replayCar, recommendForCar, isColdCell, type SimCar } from '../src/lib/simulatedCars'

// esbuild bundle 时以 JSON 文本内联，避免 node fs 依赖
import carsJson from '../public/simulated-cars.json'

const cars = (carsJson as { cars: SimCar[] }).cars

let failures = 0
let checks = 0

function check(label: string, condition: boolean) {
  checks += 1
  if (condition) console.log(`  ✓ ${label}`)
  else { failures += 1; console.error(`  ✗ ${label}`) }
}

function byId(id: string): SimCar {
  const c = cars.find((x) => x.id === id)
  if (!c) { failures += 1; console.error(`  ✗ car ${id} 存在`) }
  return c as SimCar
}

console.log('模拟车辆回放与推荐（GPT 12 车数据）：')

// 主案例需求
const mainReq = [
  { productTail: '29726', quantity: 3, member: 'HAECHAN' },
  { productTail: '29729', quantity: 1, member: 'HAECHAN' },
]

check('车①：HAECHAN 29726 位满（车主自购占位）', (() => {
  const r = replayCar(byId('sim-car-1'))
  const h = r.cells.find((c) => c.productTail === '29726' && c.member === 'HAECHAN')
  return h?.claimed === 1 && h?.freeSlots === 0
})())

check('车①：志晟 29726 free=1（车员认领 1）', (() => {
  const r = replayCar(byId('sim-car-1'))
  const j = r.cells.find((c) => c.productTail === '29726' && c.member === 'JISUNG')
  return j?.freeSlots === 1
})())

check('车②：JENO 29726 claimed=1（车主自购）且整车=57', (() => {
  const r = replayCar(byId('sim-car-2'))
  const jeno = r.cells.find((c) => c.productTail === '29726' && c.member === 'JENO')
  return jeno?.claimed === 1 && r.goodsTotal === 57
})())

check('车②：HAECHAN 29726 free=3', (() => {
  const r = replayCar(byId('sim-car-2'))
  const h = r.cells.find((c) => c.productTail === '29726' && c.member === 'HAECHAN')
  return h?.freeSlots === 3
})())

check('人工车①：HAECHAN 29726 位满 → 不整单覆盖', (() => {
  const car = byId('sim-car-1')
  const rec = recommendForCar(car, replayCar(car), mainReq, 266)
  return !rec.coversAll && rec.missing.some((m) => m.productTail === '29726')
})())

check('人工车②：整单覆盖 + 加入后达满赠 + 费用完整（¥301）', (() => {
  const car = byId('sim-car-2')
  const rec = recommendForCar(car, replayCar(car), mainReq, 266)
  return rec.coversAll && rec.giftReachedAfter && rec.costComplete && rec.knownTotal === 301
})())

check('车③：冷门标记命中 29738（开放 30h 无认领）', (() => {
  const cell = replayCar(byId('sim-car-3')).cells.find((c) => c.productTail === '29738')
  return !!cell && isColdCell(byId('sim-car-3'), cell)
})())

check('车④：有认领非冷门（CAKE DOLL 楷灿已认领）', (() => {
  const cell = replayCar(byId('sim-car-4')).cells.find((c) => c.productTail === '29747' && c.member === 'HAECHAN')
  return !!cell && !isColdCell(byId('sim-car-4'), cell)
})())

check('车⑤：随机卡 29727 认领=7（车主自购2+车员5）', (() => {
  const cell = replayCar(byId('sim-car-5')).cells.find((c) => c.productTail === '29727' && c.member === 'RANDOM')
  return cell?.claimed === 7
})())

check('车⑪ AIKEN：整单覆盖 + 费用完整 + ¥307（PHOTO ¥56×3 + INVITATION ¥95 + 邮费 ¥44）', (() => {
  const car = byId('sim-car-11')
  const rec = recommendForCar(car, replayCar(car), mainReq, null)
  return rec.coversAll && rec.costComplete && rec.knownTotal === 307
})())

check('车⑫ YETI：整单覆盖 + 费用不完整（邮费待确认）', (() => {
  const rec = recommendForCar(byId('sim-car-12'), replayCar(byId('sim-car-12')), mainReq, 266)
  return rec.coversAll && !rec.costComplete
})())

check('车⑪ vs 车②：低价在前（301 < 307）', (() => {
  const rec2 = recommendForCar(byId('sim-car-2'), replayCar(byId('sim-car-2')), mainReq, 266)
  const rec11 = recommendForCar(byId('sim-car-11'), replayCar(byId('sim-car-11')), mainReq, null)
  return (rec2.knownTotal ?? 0) < (rec11.knownTotal ?? 0)
})())

// 补项1：清单驱动——PHOTO SET 2个
check('清单驱动：PHOTO SET×2 按 2 件算', (() => {
  const car = byId('sim-car-1') // HAECHAN 29726 free=0，2件也应缺
  const rec = recommendForCar(car, replayCar(car), [{ productTail: '29726', quantity: 2, member: 'HAECHAN' }], 266)
  return !rec.coversAll && rec.missing.some((m) => m.productTail === '29726')
})())

if (failures > 0) {
  console.error(`\n${failures}/${checks} 项检查失败`)
  process.exit(1)
}
console.log(`\n全部通过：${checks}/${checks} 项检查通过`)
