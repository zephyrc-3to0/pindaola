/**
 * 韩娱团体库扩充 + 凑套（套次 × 成员）发车流程的定向回归。
 * 覆盖：团体成员名单完整性、成员名单读取优先级、两套凑套发车、车主自留、
 * 车员确认页与订单详情的套次保留，以及部分成员商品只显示该商品的成员选项。
 * 运行：npm run test:bundle
 */
import { createElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { createInitialData, normalizeData, STORAGE_KEY } from '../src/data'
import { ToastProvider } from '../src/components/Toast'
import { AppStoreProvider } from '../src/store'
import { ConfirmPage } from '../src/pages/ConfirmPage'
import { DetailPage } from '../src/pages/DetailPage'
import { ParticipationPage } from '../src/pages/ParticipationPage'
import {
  eventsOf,
  filterGroupsByName,
  groupOf,
  lineupForProduct,
  lineupSourceOf,
  memberNamesOf,
  productsOf,
} from '../src/lib/catalog'
import {
  bundlePositionsOf,
  defaultBundlePlan,
  resizeBundlePlan,
  restoreBundlePlan,
  toggleBundleMember,
} from '../src/lib/bundle'
import { buildV2Carpool, purchaseSharesOp, type NewCarpoolInput } from '../src/lib/shareOps'
import { ownerSelfPurchaseOp } from '../src/lib/recruitOps'
import type { AppData, Carpool } from '../src/types'

let failures = 0
let checks = 0

function check(label: string, condition: boolean, detail = '') {
  checks += 1
  if (condition) console.log(`  ✓ ${label}`)
  else {
    failures += 1
    console.log(`  ✗ ${label}${detail ? ` → ${detail}` : ''}`)
  }
}

function section(title: string) {
  console.log(`\n${title}`)
}

const localStore: Record<string, string> = {}
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => localStore[key] ?? null,
    setItem: (key: string, value: string) => { localStore[key] = value },
    removeItem: (key: string) => { delete localStore[key] },
  },
  configurable: true,
})

let currentHash = '#/'
Object.defineProperty(globalThis, 'window', {
  value: {
    get location() {
      return { hash: currentHash, pathname: '/', search: '' }
    },
    set location(value: { hash: string; pathname?: string; search?: string }) {
      currentHash = value.hash
    },
  },
  configurable: true,
})

function renderPage(data: AppData, element: ReactNode, currentUserId = 'u-rider') {
  localStore[STORAGE_KEY] = JSON.stringify({ ...data, currentUserId })
  return plain(renderToString(createElement(
    ToastProvider,
    null,
    createElement(AppStoreProvider, null, element),
  )))
}

/** 去掉 React 服务端渲染在相邻文本节点之间插入的注释，便于按整段文案断言 */
function plain(html: string) {
  return html.replace(/<!-- -->/g, '')
}

const data = createInitialData()
const groups = data.groups
const events = data.events

/** 需求里点名的首批新增团体与成员名单 */
const expectedNewGroups: Record<string, string[]> = {
  'g-txt': ['SOOBIN', 'YEONJUN', 'BEOMGYU', 'TAEHYUN', 'HUENINGKAI'],
  'g-aespa': ['KARINA', 'WINTER', 'GISELLE', 'NINGNING'],
  'g-ive': ['YUJIN', 'GAEUL', 'REI', 'WONYOUNG', 'LIZ', 'LEESEO'],
  'g-lsf': ['SAKURA', 'KIM CHAEWON', 'HUH YUNJIN', 'KAZUHA', 'HONG EUNCHAE'],
  'g-illit': ['YUNAH', 'MINJU', 'MOKA', 'WONHEE', 'IROHA'],
}

/** 按「套次 × 成员」生成开放位置 */
function bundleInput(params: {
  groupId: string
  eventId: string
  productId: string
  members: string[]
  sets: number
  price?: number
  ownerClaims?: Array<{ member: string; setIndex: number }>
}): NewCarpoolInput {
  const openItems = []
  for (let setIndex = 0; setIndex < params.sets; setIndex += 1) {
    for (const member of params.members) {
      openItems.push({
        productId: params.productId,
        member,
        setIndex,
        quantity: 1,
        price: params.price ?? 68,
        name: '成员立牌',
        spec: '官方版',
        category: '立牌',
      })
    }
  }
  return {
    title: '两套凑套测试',
    groupId: params.groupId,
    eventId: params.eventId,
    description: '演示用凑套车次，按套次与成员开放位置。',
    rules: '每个位置对应 1 件商品，认领后不可更换。',
    purchaseMode: 'bundle',
    openItems,
    guarantees: { fullSetOrdered: true, memberDesign: true },
    fallbackRule: '未凑齐时车主会补齐缺失的成员位，仍按整套下单。',
    deadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 16),
    internationalFreight: 120,
    minAmount: 0,
    maxPackageItems: 0,
    ownerHeld: (params.ownerClaims ?? []).map((claim) => ({
      productId: params.productId,
      member: claim.member,
      setIndex: claim.setIndex,
      quantity: 1,
    })),
  }
}

function withCarpool(base: AppData, input: NewCarpoolInput): { data: AppData; carpool: Carpool } {
  const { carpool, ownerPurchases } = buildV2Carpool('u-owner', input, '测试活动')
  return {
    data: {
      ...base,
      carpools: [carpool, ...base.carpools],
      ownerPurchases: [...ownerPurchases, ...(base.ownerPurchases ?? [])],
    },
    carpool,
  }
}

section('团体库：成员名单、别名与官方来源')
{
  check('团体库扩充到 9 个团体', groups.length === 9, String(groups.length))

  const memberIdOwner = new Map<string, string>()
  let duplicate = ''
  let countMismatch = ''
  let missingSource = ''
  let missingAliases = ''
  groups.forEach((group) => {
    if (group.members.length !== group.memberCount) countMismatch = group.id
    if (!group.source) missingSource = group.id
    if (!group.aliases?.length) missingAliases = group.id
    group.members.forEach((member) => {
      if (memberIdOwner.has(member.id)) duplicate = member.id
      memberIdOwner.set(member.id, group.id)
      if (!member.name) duplicate = `${group.id}:empty`
    })
  })
  check('成员 ID 全局唯一', duplicate === '', duplicate)
  check('memberCount 与成员名单一致', countMismatch === '', countMismatch)
  check('每个团体都记录官方资料来源', missingSource === '', missingSource)
  check('每个团体都有常用搜索别名', missingAliases === '', missingAliases)

  Object.entries(expectedNewGroups).forEach(([groupId, members]) => {
    const group = groupOf(data, groupId)
    const actual = group?.members.map((member) => member.name) ?? []
    check(`${group?.name ?? groupId} 成员名单与需求一致`, actual.join('|') === members.join('|'), actual.join('|'))
  })

  check('NCT DREAM 成员名单已删除 MARK', memberNamesOf(data, 'g-nct').join('|') === 'RENJUN|JENO|HAECHAN|JAEMIN|CHENLE|JISUNG')
  check('TWICE 官方艺名使用 CHAEYOUNG', memberNamesOf(data, 'g-twice').includes('CHAEYOUNG'))
  check('TWICE 不再保留错误拼写 CHAEYON', !memberNamesOf(data, 'g-twice').includes('CHAEYON'))

  check('按官方团名搜索命中', filterGroupsByName(groups, 'TOMORROW X TOGETHER').map((g) => g.id).join() === 'g-txt')
  check('按别名 TXT 搜索命中', filterGroupsByName(groups, 'TXT').map((g) => g.id).join() === 'g-txt')
  check('按别名 아이브 搜索命中', filterGroupsByName(groups, '아이브').map((g) => g.id).join() === 'g-ive')
  check('按别名 LE SSERAFIM 搜索命中', filterGroupsByName(groups, 'LE SSERAFIM').map((g) => g.id).join() === 'g-lsf')
  check('按别名 illit 搜索命中', filterGroupsByName(groups, 'illit').map((g) => g.id).join() === 'g-illit')
  check('按 aespa 搜索命中', filterGroupsByName(groups, 'aespa').map((g) => g.id).join() === 'g-aespa')
  check('清空搜索恢复全部团体', filterGroupsByName(groups, '').length === groups.length)
}

section('活动与商品：每个新增团体都有标注为「演示」的活动')
{
  const orphanEvent = events.find((event) => !groupOf(data, event.groupId))
  check('所有活动都能找到所属团体', !orphanEvent, orphanEvent?.id)

  Object.keys(expectedNewGroups).forEach((groupId) => {
    const groupEvents = eventsOf(data, groupId)
    const demoEvents = groupEvents.filter((event) => event.demo)
    check(`${groupOf(data, groupId)?.name} 至少有一个演示活动`, demoEvents.length >= 1, String(groupEvents.length))
    const bundleable = demoEvents.some((event) => productsOf(data, event.id).some((product) => product.members.length > 0))
    check(`${groupOf(data, groupId)?.name} 的演示活动包含可用于凑套的商品`, bundleable)
  })

  const orphanProduct = data.eventProducts.find((product) => !events.some((event) => event.id === product.eventId))
  check('所有商品都能找到所属活动', !orphanProduct, orphanProduct?.id)
}

section('成员名单读取：商品指定阵容 → 活动指定阵容 → 团体官方名单')
{
  // 全团商品（没有单独指定阵容）使用团体名单
  const albumProduct = data.eventProducts.find((product) => product.id === 'p-ive-album')!
  const iveRoster = memberNamesOf(data, 'g-ive')
  check('全团商品读取团体官方名单', lineupForProduct(data, albumProduct.eventId, albumProduct.id).join('|') === iveRoster.join('|'))
  check('全团商品的名单来源是团体', lineupSourceOf(data, albumProduct.eventId, albumProduct.id) === 'group')

  // 商品指定阵容优先
  const posterProduct = data.eventProducts.find((product) => product.id === 'p-ive-poster')!
  check('商品指定阵容优先于团体名单', lineupSourceOf(data, posterProduct.eventId, posterProduct.id) === 'product')
  check('商品指定阵容内容正确', lineupForProduct(data, posterProduct.eventId, posterProduct.id).join('|') === iveRoster.join('|'))

  // 活动指定阵容在商品未指定时优先于团体名单
  const eventLineupData: AppData = {
    ...data,
    events: data.events.map((event) => (
      event.id === 'evt-ive-concert' ? { ...event, members: ['YUJIN', 'REI'] } : event
    )),
  }
  check('活动指定阵容优先于团体名单', lineupSourceOf(eventLineupData, 'evt-ive-concert', albumProduct.id) === 'event')
  check('活动指定阵容内容正确', lineupForProduct(eventLineupData, 'evt-ive-concert', albumProduct.id).join('|') === 'YUJIN|REI')

  // 仅覆盖部分成员的商品只显示该商品的成员选项
  const partialProduct = data.eventProducts.find((product) => product.id === 'p-ive-subunit-card')!
  const partial = lineupForProduct(data, partialProduct.eventId, partialProduct.id)
  check('部分成员商品只返回该商品的成员', partial.join('|') === 'YUJIN|REI|WONYOUNG', partial.join('|'))
  check('部分成员商品少于团体人数', partial.length < iveRoster.length)

  // 成员不会串团：商品阵容里的成员不能属于别的团体
  const ownerOfMember = new Map<string, string>()
  groups.forEach((group) => group.members.forEach((member) => ownerOfMember.set(member.name, group.id)))
  let crossed = ''
  data.eventProducts.forEach((product) => {
    const event = events.find((item) => item.id === product.eventId)
    product.members.forEach((member) => {
      const owner = ownerOfMember.get(member)
      if (owner && event && owner !== event.groupId) crossed = `${event.groupId} 的商品包含 ${owner} 的成员 ${member}`
    })
  })
  check('成员名单不会串团', crossed === '', crossed)

  // 每个有活动的团体，凑套入口都能读到本团成员
  let empty = ''
  groups.forEach((group) => {
    eventsOf(data, group.id).forEach((event) => {
      productsOf(data, event.id).forEach((product) => {
        if (!lineupForProduct(data, event.id, product.id).length) empty = `${group.id}/${event.id}/${product.id}`
      })
    })
  })
  check('所有团体的活动商品都有可用成员名单', empty === '', empty)
}

section('凑套方案：套数与每套成员')
{
  const plan = defaultBundlePlan('p-txt-poster', ['SOOBIN', 'YEONJUN'], 1, true)
  check('默认方案按成员展开一套', bundlePositionsOf(plan).length === 2)
  const twoSets = resizeBundlePlan(plan, 2)
  check('调整套数后位置翻倍', bundlePositionsOf(twoSets).length === 4)
  const partial = toggleBundleMember(twoSets, 'YEONJUN', 1, false)
  check('可以按套次剔除成员', bundlePositionsOf(partial).length === 3)
  check('剔除只影响指定套次', (partial.lineup.SOOBIN ?? []).join('|') === '0|1')

  const restored = restoreBundlePlan('p-txt-poster', ['SOOBIN', 'YEONJUN'], [
    { member: 'SOOBIN', setIndex: 0, quantity: 1 },
    { member: 'SOOBIN', setIndex: 1, quantity: 1 },
  ])!
  check('草稿还原会聚合同一成员的多套位置', restored.sets === 2 && restored.lineup.SOOBIN.join('|') === '0|1')
  check('草稿还原不会重新勾选未保存成员', restored.lineup.YEONJUN.length === 0)
  const legacyRestored = restoreBundlePlan('p-txt-poster', ['SOOBIN'], [
    { member: 'SOOBIN', quantity: 2 },
  ])!
  check('旧草稿 quantity 可还原为连续套次', legacyRestored.lineup.SOOBIN.join('|') === '0|1')
}

section('实测一：TXT 两套凑套')
{
  const members = memberNamesOf(data, 'g-txt')
  const input = bundleInput({
    groupId: 'g-txt',
    eventId: 'evt-txt-hub',
    productId: 'p-txt-poster',
    members,
    sets: 2,
    ownerClaims: [{ member: 'SOOBIN', setIndex: 0 }, { member: 'SOOBIN', setIndex: 1 }],
  })
  const { data: next, carpool } = withCarpool(data, input)

  check('TXT 两套共 10 个位置', carpool.positions.length === 10, String(carpool.positions.length))
  check('位置按成员聚合为 5 个分组', (carpool.shareGroups ?? []).length === 5, String(carpool.shareGroups?.length))
  check('每个成员分组有 2 份', (carpool.shareGroups ?? []).every((group) => group.quantity === 2))
  check('车次记录套数', carpool.bundleSets === 2, String(carpool.bundleSets))
  check('位置名称带套次', carpool.positions.every((slot) => /第[12]套/.test(slot.label)), carpool.positions[0]?.label)
  check('位置记录套次编号', carpool.positions.every((slot) => slot.setIndex === 0 || slot.setIndex === 1))

  const txtMembers = new Set(members)
  check('位置里只有本团成员', carpool.positions.every((slot) => txtMembers.has((carpool.shareGroups ?? []).find((g) => g.id === slot.groupId)?.member ?? '')))
  check('不会混入其他团体成员', carpool.positions.every((slot) => !slot.label.includes('KARINA') && !slot.label.includes('YUJIN')))

  const ownerSlots = carpool.positions.filter((slot) => slot.occupantId === 'u-owner')
  check('车主自留 2 个位置', ownerSlots.length === 2, String(ownerSlots.length))
  check('车主自留位置正确（第1套 SOOBIN）', ownerSlots.some((slot) => slot.label.includes('SOOBIN') && slot.setIndex === 0))
  check('车主自留位置正确（第2套 SOOBIN）', ownerSlots.some((slot) => slot.label.includes('SOOBIN') && slot.setIndex === 1))
  const ownerPurchase = (next.ownerPurchases ?? []).find((item) => item.carpoolId === carpool.id)
  check('车主自购记录保留套次', (ownerPurchase?.setIndexes ?? []).join('|') === '0|1', (ownerPurchase?.setIndexes ?? []).join('|'))
  check('车主自购记录数量正确', ownerPurchase?.quantity === 2, String(ownerPurchase?.quantity))
}

section('实测二：IVE 两套凑套')
{
  const members = memberNamesOf(data, 'g-ive')
  const input = bundleInput({
    groupId: 'g-ive',
    eventId: 'evt-ive-concert',
    productId: 'p-ive-poster',
    members,
    sets: 2,
    ownerClaims: [{ member: 'LIZ', setIndex: 1 }],
  })
  const { data: next, carpool } = withCarpool(data, input)

  check('IVE 两套共 12 个位置', carpool.positions.length === 12, String(carpool.positions.length))
  check('IVE 位置只含本团六位成员', new Set(carpool.positions.map((slot) => (carpool.shareGroups ?? []).find((g) => g.id === slot.groupId)?.member)).size === 6)
  check('IVE 车次记录套数', carpool.bundleSets === 2)
  const ownerSlots = carpool.positions.filter((slot) => slot.occupantId === 'u-owner')
  check('IVE 车主自留第 2 套 LIZ', ownerSlots.length === 1 && ownerSlots[0].setIndex === 1 && ownerSlots[0].label.includes('LIZ'))

  // 发布后，车主可在详情页对剩余产品补充自购，并保留具体套次
  const ownerDetailHtml = renderPage(next, createElement(DetailPage, { carpoolId: carpool.id }), 'u-owner')
  check('车主详情页提供发布后补充自购入口', ownerDetailHtml.includes('发布后补充自购'))
  const yujinGroup = (carpool.shareGroups ?? []).find((group) => group.member === 'YUJIN')!
  const supplemented = ownerSelfPurchaseOp(next, 'u-owner', carpool.id, { groupId: yujinGroup.id, quantity: 2 })
  check('车主发布后可补充自购剩余产品', supplemented.ok, supplemented.message)
  const supplementedCarpool = supplemented.next.carpools.find((item) => item.id === carpool.id)!
  const supplementedYujin = supplementedCarpool.positions.filter((slot) => slot.groupId === yujinGroup.id && slot.occupantId === 'u-owner')
  check('补充自购直接占用两套 YUJIN 剩余位置', supplementedYujin.length === 2)
  const supplementedRecord = (supplemented.next.ownerPurchases ?? []).find((item) => item.carpoolId === carpool.id && item.member === 'YUJIN')
  check('补充自购记录保留第 1、2 套', (supplementedRecord?.setIndexes ?? []).join('|') === '0|1')
  check('补充自购不产生模拟付款', !(supplemented.next.payments ?? []).some((payment) => payment.carpoolId === carpool.id && payment.userId === 'u-owner'))

  // 车员认领第 2 套的 YUJIN
  const target = carpool.positions.find((slot) => slot.label.includes('YUJIN') && slot.setIndex === 1)!
  const paid = purchaseSharesOp(next, 'u-rider', carpool.id, [target.id])
  check('车员可以认领第 2 套的位置', paid.ok, paid.message)
  const order = paid.data
  const detail = order?.itemSnapshot?.positions?.[0]
  check('订单快照保留套次', detail?.setIndex === 1, String(detail?.setIndex))
  check('订单快照保留成员', detail?.member === 'YUJIN', String(detail?.member))
  check('订单位置名称带套次', (order?.itemSnapshot?.slotLabels ?? []).some((label) => label.includes('第2套') && label.includes('YUJIN')))

  // 车员确认页与订单详情都能看到套次
  const confirmHtml = renderPage(paid.next, createElement(ConfirmPage, { carpoolId: carpool.id, slotIds: [target.id] }), 'u-rider')
  check('车员确认页显示第 2 套', confirmHtml.includes('第 2 套'), confirmHtml.includes('第 2 套') ? '' : '未找到')
  check('车员确认页显示成员', confirmHtml.includes('YUJIN'))

  const participationHtml = renderPage(paid.next, createElement(ParticipationPage, { carpoolId: carpool.id }), 'u-rider')
  check('订单详情显示第 2 套', participationHtml.includes('第 2 套'), participationHtml.includes('第 2 套') ? '' : '未找到')
  check('订单详情显示成员', participationHtml.includes('YUJIN'))
}

section('部分成员商品：只开放该商品的成员选项')
{
  const product = data.eventProducts.find((item) => item.id === 'p-ive-subunit-card')!
  const members = lineupForProduct(data, product.eventId, product.id)
  const input = bundleInput({
    groupId: 'g-ive',
    eventId: product.eventId,
    productId: product.id,
    members,
    sets: 1,
  })
  const { carpool } = withCarpool(data, input)
  const labels = carpool.positions.map((slot) => slot.label)
  check('只生成该商品的 3 个位置', carpool.positions.length === 3, String(carpool.positions.length))
  check('位置只含被选中的三位成员', labels.every((label) => label.includes('YUJIN') || label.includes('REI') || label.includes('WONYOUNG')))
  check('不会生成其他成员的位置', !labels.some((label) => label.includes('GAEUL') || label.includes('LIZ')))
}

section('存量迁移：补入新增目录且不改写业务记录')
{
  const stored: AppData = {
    ...data,
    version: 7,
    groups: data.groups.slice(0, 4).map((group) => (
      group.id === 'g-nct'
        ? { ...group, cover: 'custom-cover', members: [{ id: 'nct-mark', name: 'MARK' }, ...group.members], memberCount: 7 }
        : group
    )),
    events: data.events.slice(0, 5).map((event) => (
      event.id === 'evt-dreamscape' ? { ...event, name: '存量活动名称' } : event
    )),
    eventProducts: data.eventProducts.slice(0, 11).map((product) => (
      product.id === 'p-ds-agency-a' ? { ...product, price: 66, members: ['MARK', ...product.members] } : product
    )),
  }
  const migrated = normalizeData(stored)
  check('四团存量数据迁移后补齐九团', migrated.groups.length === 9, String(migrated.groups.length))
  check('迁移补入新增演示活动', migrated.events.some((event) => event.id === 'evt-txt-hub'))
  check('迁移补入新增演示商品', migrated.eventProducts.some((product) => product.id === 'p-ive-subunit-card'))
  check('已存在活动记录保持原值', migrated.events.find((event) => event.id === 'evt-dreamscape')?.name === '存量活动名称')
  check('已存在商品记录保持原值', migrated.eventProducts.find((product) => product.id === 'p-ds-agency-a')?.price === 66)
  check('已收录团体成员会升级到当前名单', !memberNamesOf(migrated, 'g-nct').includes('MARK'))
  check('已收录商品阵容会删除 MARK', !migrated.eventProducts.find((product) => product.id === 'p-ds-agency-a')?.members.includes('MARK'))
  check('团体自定义封面保持原值', groupOf(migrated, 'g-nct')?.cover === 'custom-cover')
  check('历史订单数量保持不变', migrated.orders.length === stored.orders.length)
  check('历史车次数量保持不变', migrated.carpools.length === stored.carpools.length)
}

section('历史数据：已发布拼车与历史订单的位置记录保持原样')
{
  const legacy = data.carpools.find((carpool) => carpool.id === 'car-v2-bundle')!
  check('历史凑套车次仍有 7 个成员位置', legacy.positions.length === 7, String(legacy.positions.length))
  check('历史位置名称保持原样', legacy.positions[0]?.label === 'A 版 MARK', legacy.positions[0]?.label)
  check('历史位置没有套次编号', legacy.positions.every((slot) => slot.setIndex === undefined))
  const legacyOrder = data.orders.find((order) => order.carpoolId === 'car-v2-freight')!
  check('历史订单位置名称保持原样', legacyOrder.itemSnapshot?.slotLabels?.join('|') === 'B 版 MARK', legacyOrder.itemSnapshot?.slotLabels?.join('|'))
  check('历史订单快照没有套次明细', !legacyOrder.itemSnapshot?.positions?.length)
}

if (failures > 0) {
  console.error(`\n失败：${failures}/${checks} 项检查未通过`)
  process.exit(1)
}

console.log(`\n全部通过：${checks}/${checks} 项定向检查通过`)
