/**
 * 阶段 4.1：真实审核发布目录到车员占位的完整业务验收。
 * 运行：npm run test:published
 *
 * 样本固定自本地公开 API 的 PHOTO SET v6；测试本身不依赖后端持续运行。
 */
import { createInitialData, normalizeData } from '../src/data'
import { eventOf, lineupForProduct, lineupSourceOf, isWelcomeExperimentEvent, randomBundleEligible, randomBundlePending, bundleEligible, packageContentsVerified, claimableMembersOf, verifiedMembersOf } from '../src/lib/catalog'
import { payFreightOp } from '../src/lib/feeOps'
import {
  mergePublishedCatalog,
  mergePublishedEvent,
  removePublishedEvent,
  UNCLASSIFIED_GROUP_ID,
} from '../src/lib/publishedCatalog'
import type { PublicEventDetail } from '../src/lib/publicCatalogApi'
import { cutCarpoolOp } from '../src/lib/recruitOps'
import { riderIdsOf } from '../src/lib/share'
import {
  buildV2Carpool,
  markOrderedOp,
  purchaseSharesOp,
  type NewCarpoolInput,
} from '../src/lib/shareOps'
import type { AppData } from '../src/types'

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

function section(title: string) {
  console.log(`\n${title}`)
}

const OWNER = 'u-owner'
const RIDER = 'u-rider'
const EVENT_ID = 'rt_6f5e06e2595646b896bd'
const PRODUCT_KEY = 'm.smtownandstore.com|29726'

const PHOTO_SET_V6: PublicEventDetail = {
  event_id: EVENT_ID,
  title: '阶段3验收 PHOTO SET',
  published_version: 6,
  published_at: '2026-11-27T18:50:44.458633+08:00',
  products: [{
    product_key: PRODUCT_KEY,
    official_product_id: '29726',
    name: '[DREAM AFTER DREAM] [WELCOME, DREAMERS] PHOTO SET',
    official_price_krw: 15000,
    category: '官方商品',
    version: 6,
    detail_page_url: 'https://m.smtownandstore.com/product/nct-dream-dream-after-dream-pop-up-welcome-dreamers-pre-order-photo-se/29726/category/3150/display/1/',
    shown_variants: 'RENJUN / JENO / HAECHAN / JAEMIN / CHENLE / JISUNG',
    random_attribute: null,
    selection_rule: '증정품은 랜덤으로 증정되며, 중복 증정될 수 있습니다.',
  }],
}

function withPublishedPhotoSet(): AppData {
  return mergePublishedCatalog(createInitialData(), [PHOTO_SET_V6])
}

section('1. 团体归属、发布引用与数据边界')
{
  const seed = createInitialData()
  const data = withPublishedPhotoSet()
  const event = data.events.find((item) => item.id === EVENT_ID)
  const product = data.eventProducts.find((item) => item.id === PRODUCT_KEY)

  check('PHOTO SET 通过官方来源 URL 唯一归属 NCT DREAM', event?.groupId === 'g-nct')
  check('不再使用 ai-reviewed 作为实际偶像团体', !data.groups.some((group) => group.id === 'ai-reviewed') && event?.groupId !== 'ai-reviewed')
  check('官方参考价独立保存为 15000 KRW', product?.officialPriceKrw === 15000)
  check('目录演示车主价与官方参考价分离', product?.price === 75 && product.officialPriceKrw !== product.price)
  check('官方商品 ID 与发布版本形成稳定引用', product?.officialProductId === '29726' && product.publishedVersion === 6)
  check('赠品随机规则不会误判主商品为随机款', lineupForProduct(data, EVENT_ID, PRODUCT_KEY).length === 6)
  check('原有种子活动、商品、拼车与订单全部保留', seed.events.every((item) => data.events.some((current) => current.id === item.id))
    && seed.eventProducts.every((item) => data.eventProducts.some((current) => current.id === item.id))
    && seed.carpools.every((item) => data.carpools.some((current) => current.id === item.id))
    && seed.orders.every((item) => data.orders.some((current) => current.id === item.id)))

  const unknown: PublicEventDetail = {
    ...PHOTO_SET_V6,
    event_id: 'rt-unknown-group',
    title: 'UNKNOWN PHOTO SET',
    products: [{ ...PHOTO_SET_V6.products[0], product_key: 'example.com|unknown', name: 'PHOTO SET', detail_page_url: 'https://example.com/product/unknown' }],
  }
  const unknownData = mergePublishedCatalog(createInitialData(), [unknown])
  check('无法可靠识别时进入团体待归类', unknownData.events.find((item) => item.id === unknown.event_id)?.groupId === UNCLASSIFIED_GROUP_ID)
  check('待归类不是偶像团体且没有成员阵容', unknownData.groups.find((group) => group.id === UNCLASSIFIED_GROUP_ID)?.members.length === 0)
  check('待归类商品只读取已核实款式，不回退团体/活动名单', lineupForProduct(unknownData, unknown.event_id, 'example.com|unknown').join('|') === 'RENJUN|JENO|HAECHAN|JAEMIN|CHENLE|JISUNG'
    && lineupSourceOf(unknownData, unknown.event_id, 'example.com|unknown') === 'product')

  const randomDetail: PublicEventDetail = {
    ...PHOTO_SET_V6,
    products: [{ ...PHOTO_SET_V6.products[0], random_attribute: '6 款中随机 1 款' }],
  }
  const randomData = mergePublishedCatalog(createInitialData(), [randomDetail])
  check('明确随机的主商品不回退团体阵容做指定成员凑套', lineupForProduct(randomData, EVENT_ID, PRODUCT_KEY).length === 0
    && lineupSourceOf(randomData, EVENT_ID, PRODUCT_KEY) === 'none')

  const legacyEvent = data.events.find((item) => item.id === EVENT_ID)!
  const legacyCarpool = { ...seed.carpools[0], id: 'car-legacy-ai-reviewed', eventId: EVENT_ID, groupId: 'ai-reviewed' }
  const legacy: AppData = {
    ...data,
    groups: [...data.groups, { id: 'ai-reviewed', name: 'AI 审核发布', shortName: 'AI', color: '#000000', description: '', memberCount: 0, members: [] }],
    events: data.events.map((item) => item.id === EVENT_ID ? { ...legacyEvent, groupId: 'ai-reviewed' } : item),
    carpools: [legacyCarpool, ...data.carpools],
  }
  const migrated = mergePublishedCatalog(legacy, [PHOTO_SET_V6])
  check('旧错误团体 ID 被精确迁移，历史车次保留', migrated.carpools.find((item) => item.id === legacyCarpool.id)?.groupId === 'g-nct'
    && !migrated.groups.some((group) => group.id === 'ai-reviewed'))
}

section('2. PHOTO SET：创建拼车 → 车员占位 → 自动建群 → 后续订单流程')
let completed: AppData
let carpoolId = ''
let orderId = ''
let chatId = ''
{
  const catalog = withPublishedPhotoSet()
  const product = catalog.eventProducts.find((item) => item.id === PRODUCT_KEY)!
  const event = catalog.events.find((item) => item.id === EVENT_ID)!
  const draft: NewCarpoolInput = {
    title: '阶段4.1 PHOTO SET 验收车',
    groupId: 'g-nct',
    eventId: EVENT_ID,
    description: '使用正式审核发布的 PHOTO SET 验证完整拼车业务流程。',
    rules: '车员选择开放份额并完成本地模拟付款；订单保存商品、费用与规则快照。',
    purchaseMode: 'single',
    openItems: [{
      productId: PRODUCT_KEY,
      quantity: 2,
      price: 80,
      name: product.name,
      spec: product.spec,
      category: product.category,
      officialProductId: product.officialProductId,
      officialPriceKrw: product.officialPriceKrw,
      publishedVersion: product.publishedVersion,
    }],
    guarantees: { fullSetOrdered: false, memberDesign: false },
    fallbackRule: '未达到最低成团金额时不截团；达到后由车主手动截团。',
    deadline: '2026-12-20T20:00',
    internationalFreight: 20,
    minAmount: 80,
    maxPackageItems: 2,
    ownerHeld: [],
  }
  const built = buildV2Carpool(OWNER, draft, event.name)
  built.carpool.orderDeadline = event.orderDeadline
  carpoolId = built.carpool.id
  const created: AppData = {
    ...catalog,
    carpools: [built.carpool, ...catalog.carpools],
    ownerPurchases: [...built.ownerPurchases, ...catalog.ownerPurchases],
  }

  check('成功创建两个开放位置的普通拼邮车', built.carpool.status === 'recruiting' && built.carpool.positions.length === 2)
  check('车主实际售价 80 元独立写入车次与份额', built.carpool.price === 80 && built.carpool.shareGroups?.[0].price === 80)
  check('创建快照保留官方 ID、KRW 参考价和 v6', built.carpool.shareGroups?.[0].officialProductId === '29726'
    && built.carpool.shareGroups[0].officialPriceKrw === 15000 && built.carpool.shareGroups[0].publishedVersion === 6)

  const purchased = purchaseSharesOp(created, RIDER, carpoolId, [built.carpool.positions[0].id])
  check('车员预留并模拟付款后成功占位', purchased.ok
    && purchased.next.carpools.find((item) => item.id === carpoolId)?.positions[0].occupantId === RIDER)
  const chat = purchased.next.chats.find((item) => item.carpoolId === carpoolId)
  chatId = chat?.id ?? ''
  check('首位车员占位后自动建群且只有一个群', Boolean(chat) && purchased.next.chats.filter((item) => item.carpoolId === carpoolId).length === 1)
  check('车主与车员形成有效参与关系', riderIdsOf(purchased.next.carpools.find((item) => item.id === carpoolId)).includes(RIDER)
    && purchased.next.participations.some((item) => item.carpoolId === carpoolId && item.userId === RIDER))
  check('商品款进入既有群消息时间线', Boolean(chat?.messages.some((message) => message.notice && message.content.includes('【收到商品款】'))))

  const order = purchased.next.orders.find((item) => item.carpoolId === carpoolId && item.userId === RIDER)
  orderId = order?.id ?? ''
  check('订单商品快照保留 v6 / 15000 KRW / 车主价 80 元', order?.itemSnapshot?.productId === PRODUCT_KEY
    && order.itemSnapshot.officialProductId === '29726' && order.itemSnapshot.publishedVersion === 6
    && order.itemSnapshot.officialPriceKrw === 15000 && order.itemSnapshot.unitPrice === 80)
  check('订单费用与规则快照完整', order?.feeSnapshot?.goodsTotal === 80 && order.feeSnapshot.total === 80
    && order.rulesSnapshot?.rulesVersion === 1 && order.rulesSnapshot.rules === draft.rules)
  check('商品款模拟支付按 80 元记录为 8000 分', purchased.next.payments.some((payment) => payment.carpoolId === carpoolId
    && payment.kind === 'goods' && payment.amountCents === 8000 && payment.status === 'paid'))

  const cut = cutCarpoolOp(purchased.next, OWNER, carpoolId)
  check('达到最低金额后车主可继续执行手动截团', cut.ok && cut.next.carpools.find((item) => item.id === carpoolId)?.status === 'cut')
  const freight = payFreightOp(cut.next, RIDER, carpoolId)
  check('车员可继续支付截团生成的国际运费账单', freight.ok
    && freight.next.freightBills.find((bill) => bill.carpoolId === carpoolId && bill.userId === RIDER)?.status === 'paid')
  const ordered = markOrderedOp(freight.next, OWNER, carpoolId)
  check('车主可继续确认官方下单进入采购履约', ordered.ok && ordered.next.carpools.find((item) => item.id === carpoolId)?.status === 'purchasing')
  const completedChat = ordered.next.chats.find((item) => item.id === chatId)
  check('截团、运费和下单节点都同步到同一群聊', ['【拼车截团】', '【收到国际运费】', '【已下单】']
    .every((text) => completedChat?.messages.some((message) => message.notice && message.content.includes(text))))
  completed = ordered.next
}

section('3. JSON 刷新恢复、换版与撤销发布不覆盖历史')
{
  const reloaded = normalizeData(JSON.parse(JSON.stringify(completed)) as AppData)
  const reloadedOrder = reloaded.orders.find((item) => item.id === orderId)
  check('JSON 往返后拼车、占位和采购状态不丢失', reloaded.carpools.find((item) => item.id === carpoolId)?.status === 'purchasing'
    && reloaded.carpools.find((item) => item.id === carpoolId)?.positions.some((slot) => slot.occupantId === RIDER) === true)
  check('刷新恢复后订单快照保持不变', reloadedOrder?.itemSnapshot?.publishedVersion === 6
    && reloadedOrder.itemSnapshot.officialPriceKrw === 15000 && reloadedOrder.itemSnapshot.unitPrice === 80)
  check('刷新恢复后群聊及流程公告不丢失', reloaded.chats.find((item) => item.id === chatId)?.messages.some((message) => message.content.includes('【已下单】')) === true)

  const v7: PublicEventDetail = {
    ...PHOTO_SET_V6,
    published_version: 7,
    products: [{ ...PHOTO_SET_V6.products[0], official_price_krw: 18000, version: 7 }],
  }
  const updated = mergePublishedEvent(reloaded, v7)
  check('目录换版只更新当前公开商品', updated.eventProducts.find((item) => item.id === PRODUCT_KEY)?.publishedVersion === 7
    && updated.eventProducts.find((item) => item.id === PRODUCT_KEY)?.officialPriceKrw === 18000)
  check('目录换版不覆盖车次创建快照和历史订单快照', updated.carpools.find((item) => item.id === carpoolId)?.shareGroups?.[0].publishedVersion === 6
    && updated.orders.find((item) => item.id === orderId)?.itemSnapshot?.publishedVersion === 6
    && updated.orders.find((item) => item.id === orderId)?.itemSnapshot?.unitPrice === 80)

  const removed = removePublishedEvent(updated, EVENT_ID)
  check('创建预检确认撤销后移除活动及公开商品', !removed.events.some((item) => item.id === EVENT_ID)
    && !removed.eventProducts.some((item) => item.eventId === EVENT_ID))
  check('撤销发布保留历史拼车、订单、群聊和支付', removed.carpools.some((item) => item.id === carpoolId)
    && removed.orders.some((item) => item.id === orderId) && removed.chats.some((item) => item.id === chatId)
    && removed.payments.some((item) => item.carpoolId === carpoolId))

  const authoritativeEmpty = mergePublishedCatalog(reloaded, [])
  check('公开列表空结果同样清除已撤销动态活动', !authoritativeEmpty.events.some((item) => item.id === EVENT_ID)
    && !authoritativeEmpty.eventProducts.some((item) => item.eventId === EVENT_ID))
  check('空列表同步不影响已有业务与原有种子目录', authoritativeEmpty.orders.some((item) => item.id === orderId)
    && createInitialData().events.every((item) => authoritativeEmpty.events.some((current) => current.id === item.id)))
}

console.log(`\n验收记录 ID：carpool=${carpoolId} order=${orderId} chat=${chatId}`)

// --- M1.3 白屏修复回归：verifiedMembersOf 类型安全 ---
{
  // 直接构造最小 AppData，用 eventProducts（productOf 内部从 eventProducts 派生）
  const base = createInitialData()
  const pid = base.eventProducts[0].id
  const mk = (sv: unknown) => {
    const d = structuredClone(base) as AppData
    const p = d.eventProducts[0]
    p.source = 'ai-reviewed'
    p.members = []  // 清空种子成员，确保走到 shownVariants 逻辑
    p.shownVariants = sv as never
    return d
  }
  check('verifiedMembersOf: 字符串正常拆分', verifiedMembersOf(mk('RENJUN / JENO / HAECHAN'), pid).length === 3)
  check('verifiedMembersOf: 字符串数组正常处理', verifiedMembersOf(mk(['A', 'B', 'C']), pid).length === 3)
  check('verifiedMembersOf: null 安全返回空', verifiedMembersOf(mk(null), pid).length === 0)
  check('verifiedMembersOf: 数字安全返回空', verifiedMembersOf(mk(123), pid).length === 0)
  check('verifiedMembersOf: 空字符串安全返回空', verifiedMembersOf(mk(''), pid).length === 0)
  // members 优先于 shownVariants
  const d2 = structuredClone(base) as AppData
  d2.eventProducts[0].source = 'ai-reviewed'
  d2.eventProducts[0].members = ['MEMBER_A']
  d2.eventProducts[0].shownVariants = ['FROM_VARIANTS'] as never
  check('verifiedMembersOf: members 优先于 shownVariants', verifiedMembersOf(d2, pid)[0] === 'MEMBER_A')
}

// --- M1.5 第二轮：凑套资格门控 randomBundleEligible ---
{
  const base = createInitialData()
  const pid = base.eventProducts[0].id
  const mk = (ra: unknown) => {
    const d = structuredClone(base) as AppData
    const p = d.eventProducts[0]
    p.source = 'ai-reviewed'
    p.randomAttribute = ra as never
    return d
  }
  check('randomBundleEligible: 明确「随机」才允许凑套', randomBundleEligible(mk('6 款中随机 1 款').eventProducts[0]) === true)
  check('randomBundleEligible: RANDOM/랜덤 归一化也允许', randomBundleEligible(mk('RANDOM').eventProducts[0]) === true && randomBundleEligible(mk('랜덤').eventProducts[0]) === true)
  check('randomBundleEligible: 空值/非随机文案不允许', randomBundleEligible(mk(null).eventProducts[0]) === false
    && randomBundleEligible(mk('').eventProducts[0]) === false
    && randomBundleEligible(mk('指定成员可挑款').eventProducts[0]) === false)
  // 否定词误判回归：「非随机 / 指定 / 固定 / 确定」即使包含「随机」二字也不能凑套
  check('randomBundleEligible: 排除「非随机/指定/固定/确定」否定文案', randomBundleEligible(mk('非随机发货，可选成员').eventProducts[0]) === false
    && randomBundleEligible(mk('非随机').eventProducts[0]) === false
    && randomBundleEligible(mk('指定成员款').eventProducts[0]) === false
    && randomBundleEligible(mk('固定款式').eventProducts[0]) === false
    && randomBundleEligible(mk('确定款').eventProducts[0]) === false)
  // 种子商品非 ai-reviewed 时同样不允许
  check('randomBundleEligible: 非 ai-reviewed 商品不允许凑套', randomBundleEligible(base.eventProducts[0]) === false)
}

// --- RANDOM A 待核实：随机属性命中但套组构成 packageContents 待核实 ---
{
  const base = createInitialData()
  const mk = (ra: unknown, packageContents: unknown) => {
    const d = structuredClone(base) as AppData
    const p = d.eventProducts[0]
    p.source = 'ai-reviewed'
    p.randomAttribute = ra as never
    p.packageContents = packageContents as never
    return d
  }
  // RANDOM A：randomAttribute=「随机」但 packageContents 为空 → 凑套入口禁用、按件认领
  check('randomBundlePending: RANDOM A（随机属性 + 空 packageContents）判定为待核实', randomBundlePending(mk('6 款中随机 1 款', null).eventProducts[0]) === true
    && randomBundlePending(mk('RANDOM A', []).eventProducts[0]) === true)
  // 已核实套组构成时不算待核实
  check('randomBundlePending: 有 packageContents 时不算待核实', randomBundlePending(mk('6 款中随机 1 款', [{ item: '小卡', quantity: 1 }]).eventProducts[0]) === false)
  // 非随机文案不算待核实
  check('randomBundlePending: 指定/否定文案不算待核实', randomBundlePending(mk('指定成员可挑款', null).eventProducts[0]) === false
    && randomBundlePending(mk(null, null).eventProducts[0]) === false)
  // 非 ai-reviewed 不算待核实
  check('randomBundlePending: 非 ai-reviewed 商品不算待核实', randomBundlePending(base.eventProducts[0]) === false)
}

// --- WELCOME 实验门控：isWelcomeExperimentEvent ---
{
  const welcomeData = withPublishedPhotoSet()
  const welcomeEvent = eventOf(welcomeData, EVENT_ID)
  const welcomeProduct = welcomeData.eventProducts.find((item) => item.id === PRODUCT_KEY)!
  check('WELCOME 实验：WELCOME 活动 + ai-reviewed 非随机主商品命中', isWelcomeExperimentEvent(welcomeEvent, welcomeProduct) === true)
  // 其他活动的主商品名不含 WELCOME/DREAMERS，门控不命中
  const otherEvent = eventOf(welcomeData, 'evt-dreamscape')
  const otherProduct = welcomeData.eventProducts.find((item) => item.eventId === 'evt-dreamscape')
  check('WELCOME 实验：其他活动的主商品不命中', isWelcomeExperimentEvent(otherEvent, otherProduct) === false)
  check('WELCOME 实验：活动缺失时不命中', isWelcomeExperimentEvent(undefined, welcomeProduct) === false)
  // 明确随机的主商品不进入实验（保留凑套入口）
  const randomDetail: PublicEventDetail = {
    ...PHOTO_SET_V6,
    products: [{ ...PHOTO_SET_V6.products[0], random_attribute: '6 款中随机 1 款' }],
  }
  const randomData = mergePublishedCatalog(createInitialData(), [randomDetail])
  check('WELCOME 实验：明确随机主商品不命中（保留凑套逻辑）', isWelcomeExperimentEvent(eventOf(randomData, EVENT_ID), randomData.eventProducts.find((item) => item.id === PRODUCT_KEY)) === false)
  // 非 ai-reviewed 商品不命中
  check('WELCOME 实验：非 ai-reviewed 商品不命中', isWelcomeExperimentEvent(welcomeEvent, createInitialData().eventProducts[0]) === false)
}

// --- bundleEligible 统一门控：randomConfirmed && packageContentsVerified ---
{
  const base = createInitialData()
  const mk = (ra: unknown, pc: unknown) => {
    const d = structuredClone(base) as AppData
    const p = d.eventProducts[0]
    p.source = 'ai-reviewed'
    p.randomAttribute = ra as never
    p.packageContents = pc as never
    return d
  }

  // RANDOM A 样本：randomAttribute=「6 款中随机 1 款」但 packageContents 为空
  // → 即使有「概念卡＋自拍卡」的单件构成，仍然只允许按件认领，无成员单选
  const randomA = mk('6 款中随机 1 款', null).eventProducts[0]
  check('bundleEligible: RANDOM A（随机属性 + 空 packageContents）→ 不允许凑套', bundleEligible(randomA) === false)
  check('bundleEligible: RANDOM A 仍判为待核实', randomBundlePending(randomA) === true)
  check('bundleEligible: RANDOM A 的 randomConfirmed 为 true（但 packageContents 缺失）', randomBundleEligible(randomA) === true)
  check('bundleEligible: RANDOM A 的 packageContentsVerified 为 false', packageContentsVerified(randomA) === false)

  // RANDOM A 变体：packageContents 为空数组
  const randomA2 = mk('RANDOM A', []).eventProducts[0]
  check('bundleEligible: RANDOM A（空数组 packageContents）→ 不允许凑套', bundleEligible(randomA2) === false)

  // 正向凑套样本：randomAttribute=「6 款中随机 1 款」 + packageContents 含 6 个成员卡
  const positive = mk('6 款中随机 1 款', [
    { item: '成员卡 1', quantity: 1 },
    { item: '成员卡 2', quantity: 1 },
    { item: '成员卡 3', quantity: 1 },
    { item: '成员卡 4', quantity: 1 },
    { item: '成员卡 5', quantity: 1 },
    { item: '成员卡 6', quantity: 1 },
  ]).eventProducts[0]
  check('bundleEligible: 正向样本（随机属性 + 完整 packageContents）→ 允许凑套', bundleEligible(positive) === true)
  check('bundleEligible: 正向样本的 packageContentsVerified 为 true', packageContentsVerified(positive) === true)
  check('bundleEligible: 正向样本不算待核实', randomBundlePending(positive) === false)

  // 否定词样本：randomAttribute=「指定成员可挑款」 + packageContents 非空
  // → 不允许凑套（randomConfirmed=false）
  const specified = mk('指定成员可挑款', [{ item: '成员卡 1', quantity: 1 }]).eventProducts[0]
  check('bundleEligible: 指定款（否定词）→ 不允许凑套', bundleEligible(specified) === false)

  // 空 randomAttribute + packageContents 非空
  // → 不允许凑套（randomConfirmed=false）
  const emptyRa = mk(null, [{ item: '成员卡 1', quantity: 1 }]).eventProducts[0]
  check('bundleEligible: 空 randomAttribute → 不允许凑套', bundleEligible(emptyRa) === false)

  // 非 ai-reviewed 商品
  check('bundleEligible: 非 ai-reviewed 商品不允许凑套', bundleEligible(base.eventProducts[0]) === false)
}

// --- claimableMembersOf：动态认领成员单选列表的统一口径 ---
// 验证 RANDOM A 样本即使有「概念卡＋自拍卡」shownVariants 也无成员单选；
// 指定款 / 空 randomAttribute 才返回已核实款式。
{
  const base = createInitialData()
  // 构造带 shownVariants 的 ai-reviewed 商品（模拟「概念卡＋自拍卡」单件构成）
  const mkClaim = (ra: unknown, variants: unknown) => {
    const d = structuredClone(base) as AppData
    const p = d.eventProducts[0]
    p.source = 'ai-reviewed'
    p.randomAttribute = ra as never
    p.shownVariants = variants as never
    p.members = [] // 商品自身成员名单为空，完全靠 shownVariants
    return { data: d, product: p }
  }

  // RANDOM A：随机属性 + shownVariants=['概念卡','自拍卡'] + packageContents 空
  // → 动态认领无成员单选（返回空数组），A ver. 只显示为商品版本
  const a = mkClaim('6 款中随机 1 款', ['概念卡', '自拍卡'])
  check('claimableMembersOf: RANDOM A（随机 + shownVariants 单件构成）→ 无成员单选', claimableMembersOf(a.data, a.product).length === 0)
  check('claimableMembersOf: RANDOM A 的 verifiedMembersOf 仍返回 shownVariants（凑套阵容不受影响）', verifiedMembersOf(a.data, a.product.id).length === 2)

  // 正向凑套样本：随机属性 + packageContents 已核实
  // → 同样无动态成员单选（凑套由 bundleOpenItems slot 承载）
  const pos = mkClaim('6 款中随机 1 款', ['概念卡', '自拍卡'])
  pos.product.packageContents = [{ item: '成员卡 1', quantity: 1 }] as never
  check('claimableMembersOf: 正向凑套样本（随机已核实）→ 仍无动态成员单选', claimableMembersOf(pos.data, pos.product).length === 0)

  // 指定款：randomAttribute=「指定成员可挑款」+ shownVariants=['MARK','JENO']
  // → 动态认领可单选成员款
  const spec = mkClaim('指定成员可挑款', ['MARK', 'JENO'])
  check('claimableMembersOf: 指定款（否定词）→ 返回 shownVariants 供单选', claimableMembersOf(spec.data, spec.product).length === 2)
  check('claimableMembersOf: 指定款列表含 MARK', claimableMembersOf(spec.data, spec.product).includes('MARK'))

  // 空 randomAttribute + shownVariants（WELCOME 实验指定款按件）
  // → 返回 shownVariants 供单选
  const empty = mkClaim(null, ['自拍卡'])
  check('claimableMembersOf: 空 randomAttribute → 返回 shownVariants 供单选', claimableMembersOf(empty.data, empty.product).length === 1)
}

// --- M2 解释轮：本地模板解释 + 经验库标签检索（Pages 回退口径） ---
{
  const { buildTemplateExplain, deriveContextTags, matchExperiments } = await import('../src/lib/explainBuilder')
  const { calculateRecommendations } = await import('../src/lib/purchaseCalculator')

  // 主案例报价（与线上快照一致口径）：PHOTO×3 + INVITATION×1
  const calcs = calculateRecommendations(
    [
      { rowId: 'test-r1', productId: '29726', quantity: 3 },
      { rowId: 'test-r2', productId: '29729', quantity: 1 },
    ],
    [
      {
        platform_code: 'YETI', platform_name: 'YETI', offer_version: 3,
        shipping: { base_amount: 26, per_unit: 3, unit: 'per_order' } as never,
        gift_rule: { basis: 'order_rmb_price', threshold_amount: 250 } as never,
        products: [
          { product_key: '29726', group_price: { amount: 57 }, per_order_limit: null, per_parcel_limit: null, limit_scope: null } as never,
          { product_key: '29729', group_price: { amount: 95 }, per_order_limit: null, per_parcel_limit: null, limit_scope: null } as never,
        ],
      } as never,
      {
        platform_code: 'AIKEN', platform_name: '艾肯', offer_version: 2,
        shipping: { base_amount: 44, per_unit: 0, unit: 'per_order' } as never,
        gift_rule: { basis: 'order_rmb_price', threshold_amount: 360 } as never,
        products: [
          { product_key: '29726', group_price: { amount: 56 }, per_order_limit: null, per_parcel_limit: null, limit_scope: null } as never,
          { product_key: '29729', group_price: { amount: 95 }, per_order_limit: null, per_parcel_limit: null, limit_scope: null } as never,
        ],
      } as never,
    ],
    (pid) => (pid === '29726' ? 'PHOTO SET' : 'INVITATION KIT'),
  )

  const explainText = buildTemplateExplain(calcs, null)
  check('模板解释含 YETI 合计 ¥301', explainText.includes('YETI') && explainText.includes('¥301'))
  check('模板解释含艾肯 ¥307', explainText.includes('¥307'))
  check('模板解释含满赠差 ¥97', explainText.includes('¥97'))
  check('模板解释无「最优/保证」表述', !/最优|保证/.test(explainText))

  const tags = deriveContextTags(calcs)
  check('主案例情境标签含平台选择与满赠', tags.includes('平台选择') && tags.includes('满赠'))

  const library = [
    { id: 'C01', tags: ['满赠', '平台选择'], condition: '商品款卡在满赠门槛附近', strategy: '优先凑到达档平台', reason: '满赠品价值通常高于补差', source: '经验库素材 C01', credibility: '中' },
    { id: 'C02', tags: ['随机', '凑套'], condition: '买随机卡想凑成套', strategy: '同平台同版本凑套', reason: '跨平台随机池独立', source: '经验库素材 C02', credibility: '高' },
  ]
  check('满赠情境命中 C01', matchExperiments(library, ['满赠'])[0]?.id === 'C01')
  check('随机情境命中 C02 且不串满赠', matchExperiments(library, ['随机'])[0]?.id === 'C02')
  check('低可信案例返回参考语气', matchExperiments(library, ['满赠'])[0]?.tone === '参考')
  check('无相关标签返回空（不编造）', matchExperiments(library, ['限购']).length === 0)
}

console.log(`\n${checks - failures}/${checks} 项通过`)
if (failures) process.exit(1)
