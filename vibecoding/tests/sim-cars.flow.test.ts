/**
 * 模拟车辆回放与推荐单元检查（D31）。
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

console.log('模拟车辆回放与推荐：')

check('车②回放：JENO 29726 claimed=1 且整车=57', (() => {
  const r = replayCar(byId('sim-car-2'))
  const jeno = r.cells.find((c) => c.productTail === '29726' && c.member === 'JENO')
  return jeno?.claimed === 1 && r.goodsTotal === 57
})())

check('车②回放：HAECHAN 29726 free=3', (() => {
  const r = replayCar(byId('sim-car-2'))
  const h = r.cells.find((c) => c.productTail === '29726' && c.member === 'HAECHAN')
  return h?.freeSlots === 3
})())

// 主案例需求
const mainReq = [
  { productTail: '29726', quantity: 3, member: 'HAECHAN' },
  { productTail: '29729', quantity: 1, member: 'HAECHAN' },
]

check('人工车①：HAECHAN 29726 位满 → 不整单覆盖', (() => {
  const car = byId('sim-car-1')
  const rec = recommendForCar(car, replayCar(car), mainReq, 266)
  return !rec.coversAll && rec.missing.some((m) => m.productTail === '29726')
})())

check('人工车②：整单覆盖 + 加入后达满赠 + 费用完整', (() => {
  const car = byId('sim-car-2')
  const rec = recommendForCar(car, replayCar(car), mainReq, 266)
  return rec.coversAll && rec.giftReachedAfter && rec.costComplete
})())

check('人工车③：冷门标记命中 29738', (() => {
  const cell = replayCar(byId('sim-car-3')).cells.find((c) => c.productTail === '29738')
  return !!cell && isColdCell(byId('sim-car-3'), cell)
})())

check('车④：有认领非冷门', (() => {
  const cell = replayCar(byId('sim-car-4')).cells.find((c) => c.productTail === '29747')
  return !!cell && !isColdCell(byId('sim-car-4'), cell)
})())

check('车⑥：随机卡净认领 29727=3', (() => {
  const cell = replayCar(byId('sim-car-6')).cells.find((c) => c.productTail === '29727' && c.member === 'HAECHAN')
  return cell?.netClaims24h === 3
})())

// 补项3：车⑪⑫
check('车⑪ AIKEN：整单覆盖 + 费用完整 + 费用>车②(低价在前)', (() => {
  const car = byId('sim-car-11')
  const rec = recommendForCar(car, replayCar(car), mainReq, null)
  const rec2 = recommendForCar(byId('sim-car-2'), replayCar(byId('sim-car-2')), mainReq, 266)
  return rec.coversAll && rec.costComplete && rec.knownTotal === 307 && (rec2.knownTotal ?? 0) < (rec.knownTotal ?? 0)
})())

check('车⑫ YETI：整单覆盖 + 费用不完整(总价待确认)', (() => {
  const rec = recommendForCar(byId('sim-car-12'), replayCar(byId('sim-car-12')), mainReq, 266)
  return rec.coversAll && !rec.costComplete
})())

// 补项1：清单驱动——PHOTO SET 2个
check('清单驱动：PHOTO SET×2 按 2 件算', (() => {
  const car = byId('sim-car-1') // HAECHAN 29726 open=0，2件也应缺
  const rec = recommendForCar(car, replayCar(car), [{ productTail: '29726', quantity: 2, member: 'HAECHAN' }], 266)
  return !rec.coversAll && rec.missing.some((m) => m.productTail === '29726')
})())

if (failures > 0) {
  console.error(`\n${failures}/${checks} 项检查失败`)
  process.exit(1)
}
console.log(`\n全部通过：${checks}/${checks} 项检查通过`)
