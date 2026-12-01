/**
 * 遗留测试车次清理的迁移验收测试。
 * 运行：npm run test:retired
 *
 * 覆盖 V2.2「淘汰不合规则测试车次」的全部迁移行为：
 * - 存量数据中的旧测试车次及其关联记录被清理；
 * - 信誉档案按保留事件重新计算；
 * - 用户自行创建的旧结构车次不会被误删；
 * - 旧测试车次的凭证图片键可被精确定位，便于清理 IndexedDB。
 */
import {
  createInitialData,
  normalizeData,
  retiredTestProofStorageKeys,
  DATA_VERSION,
} from '../src/data'
import { scoreFromEvents } from '../src/lib/reputation'
import type { AppData, Carpool } from '../src/types'

let failures = 0
let checks = 0

function check(label: string, condition: boolean) {
  checks += 1
  if (condition) {
    console.log(`  ✓ ${label}`)
  } else {
    failures += 1
    console.log(`  ✗ ${label}`)
  }
}

function section(title: string) {
  console.log(`\n${title}`)
}

const RETIRED_IDS = ['car-plush', 'car-badge']

/** 构造一个包含两个旧测试车次及其关联数据的存量数据集 */
function storedDataWithRetiredCarpools(): Partial<AppData> {
  const base = createInitialData()
  const retiredCarpool: Carpool = {
    id: 'car-plush',
    title: '角色玩偶挂件一起带回家',
    eventName: 'NCT DREAM 角色周边系列',
    productName: '成员角色玩偶挂件',
    price: 89,
    ownerId: 'u-fourth',
    deadline: '2026-11-26T21:00',
    description: '存量数据里的旧测试车次。',
    rules: '存量数据里的旧测试车次规则。',
    status: 'cut',
    groupId: 'g-nct',
    eventId: 'evt-dreamscape',
    positions: [
      { id: 'pl-mark', label: 'MARK', occupantId: 'u-rider', orderId: 'retired-order-1' },
      { id: 'pl-renjun', label: 'RENJUN', occupantId: 'u-owner', orderId: 'retired-order-2' },
    ],
    createdAt: '2026-11-01T08:30:00.000Z',
  }
  const retiredCompleted: Carpool = {
    ...retiredCarpool,
    id: 'car-badge',
    title: '巡演纪念徽章拆车',
    productName: '成员徽章',
    price: 45,
    ownerId: 'u-rider',
    status: 'completed',
    fulfilledAt: '2026-11-05T09:00:00.000Z',
    positions: [
      { id: 'bg-mark', label: 'MARK', occupantId: 'u-third', orderId: 'retired-order-3' },
      { id: 'bg-jisung', label: 'JISUNG', occupantId: 'u-fourth', orderId: 'retired-order-4' },
    ],
  }
  return {
    version: DATA_VERSION,
    users: base.users,
    currentUserId: 'u-owner',
    carpools: [...base.carpools, retiredCarpool, retiredCompleted],
    orders: [
      ...base.orders,
      { id: 'retired-order-1', carpoolId: 'car-plush', userId: 'u-rider', slotIds: ['pl-mark'], amount: 89, paidAt: '2026-11-03T09:00:00.000Z' },
      { id: 'retired-order-3', carpoolId: 'car-badge', userId: 'u-third', slotIds: ['bg-mark'], amount: 45, paidAt: '2026-10-10T10:30:00.000Z' },
    ],
    chats: [
      ...base.chats,
      { id: 'chat-car-plush', carpoolId: 'car-plush', name: '旧测试群', announcement: '', messages: [], createdAt: '2026-11-16T13:00:00.000Z' },
    ],
    orderAddresses: [
      ...base.orderAddresses,
      { id: 'retired-addr-1', carpoolId: 'car-plush', userId: 'u-rider', status: 'submitted' as const, label: '', receiverName: '', phone: '', province: '', city: '', district: '', detail: '', urgeCount: 0 },
    ],
    internationalShipments: [
      ...base.internationalShipments,
      { id: 'retired-intl-1', carpoolId: 'car-plush', carrier: 'DHL', trackingNumber: 'JD0001', trackingUrl: '', status: 'in_transit' as const, note: '', updatedAt: '2026-11-18T02:30:00.000Z', timeline: [] },
    ],
    domesticShipments: [
      ...base.domesticShipments,
      { id: 'retired-dom-1', carpoolId: 'car-plush', userId: 'u-rider', carrier: '中通', trackingNumber: 'ZT0001', shippedAt: '', note: '', status: 'shipped' as const, updatedAt: '2026-11-18T06:20:00.000Z' },
    ],
    notifications: [
      ...base.notifications,
      { id: 'retired-noti-1', userId: 'u-rider', type: 'domestic_shipped' as const, title: '旧通知', content: '旧测试车次的通知。', carpoolId: 'car-plush', createdAt: '2026-11-18T06:21:00.000Z', read: false },
    ],
    reputationEvents: [
      ...base.reputationEvents,
      { id: 'retired-event-1', userId: 'u-rider', carId: 'car-plush', eventType: 'owner_delay' as const, scoreChange: -10, reason: '旧测试事件。', createdAt: '2026-11-10T09:00:00.000Z', status: 'active' as const },
      { id: 'retired-event-2', userId: 'u-third', carId: 'car-badge', eventType: 'rider_quit' as const, scoreChange: -5, reason: '旧测试事件。', createdAt: '2026-11-11T09:00:00.000Z', status: 'active' as const },
    ],
    complaints: [
      ...base.complaints,
      { id: 'retired-complaint-1', reporterId: 'u-owner', targetUserId: 'u-rider', carId: 'car-plush', category: 'owner_delay' as const, description: '旧测试投诉。', status: 'pending' as const, createdAt: '2026-11-12T09:00:00.000Z' },
    ],
    appeals: [
      ...base.appeals,
      { id: 'retired-appeal-1', reputationEventId: 'retired-event-1', userId: 'u-rider', reason: '旧测试申诉。', status: 'pending' as const, createdAt: '2026-11-13T09:00:00.000Z' },
    ],
    adminLogs: [
      ...base.adminLogs,
      { id: 'retired-log-1', adminId: 'u-owner', action: 'confirm', targetType: 'complaint' as const, targetId: 'retired-complaint-1', detail: '旧测试日志。', createdAt: '2026-11-14T09:00:00.000Z' },
    ],
    ownerPurchases: [
      ...base.ownerPurchases,
      { id: 'retired-ownbuy-1', carpoolId: 'car-plush', productId: 'p-ds-agency-b', member: 'MARK', quantity: 1, unitPrice: 89, confirmedAt: '2026-11-03T09:00:00.000Z' },
    ],
    payments: [
      ...base.payments,
      { id: 'retired-pay-1', carpoolId: 'car-plush', userId: 'u-rider', kind: 'goods' as const, amountCents: 8900, status: 'paid' as const, refId: 'retired-order-1', createdAt: '2026-11-03T09:00:00.000Z' },
    ],
    freightBills: [
      ...base.freightBills,
      { id: 'retired-freight-1', carpoolId: 'car-plush', userId: 'u-rider', units: 1, amountCents: 5000, ownsRemainder: false, status: 'pending' as const, createdAt: '2026-11-16T13:00:00.000Z' },
    ],
    domesticFeeBills: [
      ...base.domesticFeeBills,
      { id: 'retired-dfee-1', carpoolId: 'car-plush', userId: 'u-rider', packingFeeCents: 500, shippingFeeCents: 800, totalCents: 1300, status: 'pending' as const, createdAt: '2026-11-18T05:50:00.000Z' },
    ],
    participations: [
      ...base.participations,
      { id: 'retired-part-1', carpoolId: 'car-plush', userId: 'u-rider', createdAt: '2026-11-03T09:00:00.000Z' },
    ],
    purchaseVouchers: [
      ...base.purchaseVouchers,
      {
        id: 'retired-voucher-1',
        carpoolId: 'car-plush',
        ownerId: 'u-fourth',
        title: '下单凭证',
        note: '旧测试凭证。',
        status: 'published' as const,
        createdAt: '2026-11-16T13:00:00.000Z',
        publishedAt: '2026-11-16T13:30:00.000Z',
        watermarkedImages: [{
          id: 'retired-image-1',
          storageKey: 'order-proof/car-plush/batch/1',
          fileName: '拼到啦-car-plush-凭证-1.png',
          width: 1440,
          height: 2560,
          size: 320000,
          type: 'image/png' as const,
        }],
      },
      {
        id: 'kept-voucher-1',
        carpoolId: 'car-v2-logistics',
        ownerId: 'u-fourth',
        title: '下单凭证',
        note: '现行车次的凭证。',
        status: 'published' as const,
        createdAt: '2026-11-16T13:00:00.000Z',
        publishedAt: '2026-11-16T13:30:00.000Z',
        watermarkedImages: [{
          id: 'kept-image-1',
          storageKey: 'order-proof/car-v2-logistics/batch/1',
          fileName: '拼到啦-car-v2-logistics-凭证-1.png',
          width: 1440,
          height: 2560,
          size: 320000,
          type: 'image/png' as const,
        }],
      },
    ],
    exceptions: [
      ...base.exceptions,
      { id: 'retired-exc-1', carpoolId: 'car-plush', userId: 'u-rider', type: 'logistics' as const, title: '旧测试异常', detail: '旧测试异常详情。', status: 'open' as const, createdAt: '2026-11-15T09:00:00.000Z' },
    ],
  }
}

section('1. 现役种子中不再包含旧测试车次')
{
  const base = createInitialData()
  check('种子中不存在 car-plush', !base.carpools.some((carpool) => carpool.id === 'car-plush'))
  check('种子中不存在 car-badge', !base.carpools.some((carpool) => carpool.id === 'car-badge'))
  check('种子车次数量保持 7 辆', base.carpools.length === 7)
  check('种子订单数量保持 11 笔', base.orders.length === 11)
  check('种子中不再引用旧测试车次', !JSON.stringify(base).includes('car-plush') && !JSON.stringify(base).includes('car-badge'))
}

section('2. 存量数据中的旧测试车次被清理')
{
  const migrated = normalizeData(storedDataWithRetiredCarpools())
  check('旧测试车次已从车次列表移除', !migrated.carpools.some((carpool) => RETIRED_IDS.includes(carpool.id)))
  check('其余车次全部保留', migrated.carpools.length === 7)
  check('关联订单被清理', !migrated.orders.some((order) => RETIRED_IDS.includes(order.carpoolId)))
  check('其他订单保留', migrated.orders.length === 11)
  check('关联群聊被清理', !migrated.chats.some((chat) => RETIRED_IDS.includes(chat.carpoolId)))
  check('关联地址记录被清理', !migrated.orderAddresses.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联国际物流被清理', !migrated.internationalShipments.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联国内物流被清理', !migrated.domesticShipments.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联通知被清理', !migrated.notifications.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联信誉事件被清理', !migrated.reputationEvents.some((event) => RETIRED_IDS.includes(event.carId)))
  check('关联投诉被清理', !migrated.complaints.some((item) => RETIRED_IDS.includes(item.carId)))
  check('关联申诉被清理', !migrated.appeals.some((item) => item.id === 'retired-appeal-1'))
  check('关联管理员日志被清理', !migrated.adminLogs.some((log) => log.id === 'retired-log-1'))
  check('关联车主自购被清理', !migrated.ownerPurchases.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联模拟支付被清理', !migrated.payments.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联国际运费账单被清理', !migrated.freightBills.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联国内费用账单被清理', !migrated.domesticFeeBills.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联参与关系被清理', !migrated.participations.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('关联采购凭证被清理', !migrated.purchaseVouchers.some((item) => RETIRED_IDS.includes(item.carpoolId)))
  check('现行车次的凭证被保留', migrated.purchaseVouchers.some((item) => item.id === 'kept-voucher-1'))
  check('关联异常记录被清理', !migrated.exceptions.some((item) => RETIRED_IDS.includes(item.carpoolId)))
}

section('3. 信誉档案按保留事件重新计算')
{
  const migrated = normalizeData(storedDataWithRetiredCarpools())
  check('清理后仍保留其他信誉事件', migrated.reputationEvents.length > 0)
  check('信誉档案与保留事件一致', migrated.reputations.every((profile) => (
    profile.score === scoreFromEvents(migrated.reputationEvents, profile.userId)
  )))
  check('旧测试扣分不再计入', scoreFromEvents(migrated.reputationEvents, 'u-rider') === scoreFromEvents(createInitialData().reputationEvents, 'u-rider'))
  check('旧测试扣分不再计入（另一位用户）', scoreFromEvents(migrated.reputationEvents, 'u-third') === scoreFromEvents(createInitialData().reputationEvents, 'u-third'))
}

section('4. 用户自行创建的旧结构车次不会被误删')
{
  const base = createInitialData()
  const userLegacyCarpool: Carpool = {
    id: 'car-user-legacy',
    title: '用户自己创建的旧车次',
    eventName: 'NCT DREAM 角色周边系列',
    productName: '成员角色玩偶挂件',
    price: 89,
    ownerId: 'u-fourth',
    deadline: '2026-11-26T21:00',
    description: '用户自己创建的旧结构车次。',
    rules: '用户自己创建的旧结构车次规则。',
    status: 'recruiting',
    groupId: 'g-nct',
    eventId: 'evt-dreamscape',
    // 旧结构：没有 purchaseMode / shareGroups
    positions: [
      { id: 'ul-mark', label: 'MARK' },
      { id: 'ul-renjun', label: 'RENJUN', occupantId: 'u-rider' },
    ],
    createdAt: '2026-11-01T08:30:00.000Z',
  }
  const stored = storedDataWithRetiredCarpools()
  const migrated = normalizeData({
    ...stored,
    carpools: [...(stored.carpools ?? []), userLegacyCarpool],
    orders: [
      ...(stored.orders ?? []),
      { id: 'user-legacy-order-1', carpoolId: 'car-user-legacy', userId: 'u-rider', slotIds: ['ul-renjun'], amount: 89, paidAt: '2026-11-03T09:00:00.000Z' },
    ],
  })
  check('用户自建的旧车次仍然保留', migrated.carpools.some((carpool) => carpool.id === 'car-user-legacy'))
  check('用户自建旧车次的订单仍然保留', migrated.orders.some((order) => order.id === 'user-legacy-order-1'))
  check('用户自建旧车次仍按 legacy 平铺结构兼容', !migrated.carpools.find((carpool) => carpool.id === 'car-user-legacy')?.shareGroups)
  check('用户自建旧车次补齐了份额单价', migrated.carpools.find((carpool) => carpool.id === 'car-user-legacy')?.positions.every((slot) => typeof slot.price === 'number') === true)
  check('用户自建旧车次补齐了订单快照', Boolean(migrated.orders.find((order) => order.id === 'user-legacy-order-1')?.itemSnapshot))
  check('数据版本升级到当前版本', migrated.version === DATA_VERSION)
  check('非旧测试车次的记录数量不受影响', migrated.payments.length === base.payments.length)
}

section('5. 旧测试车次的凭证图片键可精确定位')
{
  const stored = storedDataWithRetiredCarpools()
  const keys = retiredTestProofStorageKeys(stored)
  check('只返回旧测试车次的图片键', keys.length === 1 && keys[0] === 'order-proof/car-plush/batch/1')
  check('不包含现行车次的图片键', !keys.some((key) => key.includes('car-v2-logistics')))
  check('没有凭证时返回空数组', retiredTestProofStorageKeys({}).length === 0)
}

console.log(`\n${failures === 0 ? '全部通过' : '存在失败'}：${checks - failures}/${checks} 项检查通过`)
if (failures > 0) process.exit(1)
