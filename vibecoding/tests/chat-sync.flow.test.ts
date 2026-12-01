import { createInitialData } from '../src/data'
import { canAccessChat, unreadCountOf } from '../src/lib/chat'
import { ownerNoticesOf, postOwnerNotice } from '../src/lib/chatOps'
import {
  buildV2Carpool,
  cancelCarpoolOp,
  confirmOrderOp,
  confirmRuleChangeOp,
  markOrderedOp,
  proposeRuleChangeOp,
  reserveSlotsOp,
  type NewCarpoolInput,
} from '../src/lib/shareOps'
import { cutCarpoolOp, failCarpoolOp } from '../src/lib/recruitOps'
import {
  disputeDomesticFeeOp,
  payDomesticFeeOp,
  payFreightOp,
  registerDomesticFeesOp,
} from '../src/lib/feeOps'
import {
  confirmArrivalCheckOp,
  saveDomesticShipmentOp,
  submitOrderAddressOp,
  updateInternationalShipmentOp,
} from '../src/lib/logisticsOps'
import { completeOwnerFulfillmentOp, completeRiderOrderOp } from '../src/lib/reputationOps'
import { publishOrderProofOp, resolveExceptionOp } from '../src/lib/v2Ops'
import type { AppData, Carpool } from '../src/types'

let checks = 0
let failures = 0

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

const OWNER = 'u-owner'
const RIDER = 'u-rider'
const RIDER_B = 'u-third'
const OUTSIDER = 'u-fourth'

function draft(options: { quantity?: number; minAmount?: number; maxPackageItems?: number } = {}): NewCarpoolInput {
  return {
    title: '群聊同步验收车',
    groupId: 'g-nct',
    eventId: 'evt-dreamscape',
    description: '用于验收重要拼车节点自动同步到群聊的测试车次。',
    rules: '付款、信息收集和邮寄进度由车主在群聊统一同步。',
    purchaseMode: 'single',
    openItems: [{
      productId: 'p-ds-agency-a',
      quantity: options.quantity ?? 1,
      price: 32,
      name: '同步测试小卡',
      spec: 'MARK 版',
      category: '小卡',
    }],
    guarantees: { fullSetOrdered: false, memberDesign: false },
    fallbackRule: '未凑齐时结束招募并按实际模拟付款生成退款。',
    deadline: '2026-12-17T20:00',
    internationalFreight: 20,
    minAmount: options.minAmount ?? 1,
    maxPackageItems: options.maxPackageItems ?? 1,
    ownerHeld: [],
  }
}

function withCarpool(input = draft()): { data: AppData; carpool: Carpool } {
  const base = createInitialData()
  const built = buildV2Carpool(OWNER, input, '群聊同步测试活动')
  return {
    data: {
      ...base,
      carpools: [built.carpool, ...base.carpools],
      ownerPurchases: [...built.ownerPurchases, ...(base.ownerPurchases ?? [])],
    },
    carpool: built.carpool,
  }
}

function notices(data: AppData, carpoolId: string) {
  return ownerNoticesOf(data.chats.find((chat) => chat.carpoolId === carpoolId))
}

function hasNotice(data: AppData, carpoolId: string, text: string) {
  return notices(data, carpoolId).some((message) => message.content.includes(text))
}

function chatOf(data: AppData, carpoolId: string) {
  return data.chats.find((chat) => chat.carpoolId === carpoolId)
}

function payFirstSlot(data: AppData, carpool: Carpool, userId = RIDER) {
  const reserved = reserveSlotsOp(data, userId, carpool.id, [carpool.positions[0].id])
  if (!reserved.ok || !reserved.data) throw new Error(`预留失败：${reserved.message}`)
  const paid = confirmOrderOp(reserved.next, userId, carpool.id, reserved.data.reservationId)
  if (!paid.ok) throw new Error(`支付失败：${paid.message}`)
  return { reserved, paid }
}

section('1. 公告助手与首笔商品款')
{
  const { data, carpool } = withCarpool()
  const withoutAudience = postOwnerNotice(data, carpool.id, '不应创建群聊')
  check('无车员时不会为了公告强制建群', !chatOf(withoutAudience, carpool.id))
  check('无车员时保持原 AppData 引用', withoutAudience === data)

  const reserved = reserveSlotsOp(data, RIDER, carpool.id, [carpool.positions[0].id])
  const failed = confirmOrderOp(reserved.next, RIDER, carpool.id, reserved.data!.reservationId, { simulateFailure: true })
  check('模拟支付失败不会建群', !chatOf(failed.next, carpool.id))
  check('模拟支付失败不会生成收款公告', notices(failed.next, carpool.id).length === 0)

  const { paid } = payFirstSlot(data, carpool)
  const chat = chatOf(paid.next, carpool.id)!
  const synced = notices(paid.next, carpool.id)
  check('首位车员付款成功后自动建群', Boolean(chat))
  check('商品款支付生成车主公告', synced.some((message) => message.content.includes('【收到商品款】')))
  check('自动截团生成进程公告', synced.some((message) => message.content.includes('【拼车截团】') && message.content.includes('自动')))
  check('商品款公告排在截团公告之前', chat.messages.findIndex((message) => message.content.includes('【收到商品款】')) < chat.messages.findIndex((message) => message.content.includes('【拼车截团】')))
  check('所有自动公告都以车主身份发出', synced.every((message) => message.userId === OWNER))
  check('所有自动公告都带 notice 标记', synced.every((message) => message.notice === true && !message.system))
  check('公告不包含支付流水 ID', !synced.some((message) => message.content.includes('pay-') || message.content.includes('order-')))

  const repeated = confirmOrderOp(paid.next, RIDER, carpool.id, reserved.data!.reservationId)
  check('同一笔订单不能重复确认', !repeated.ok)
  check('重复确认不会重复生成公告', notices(repeated.next, carpool.id).length === synced.length)

  const withRead = { ...chat, reads: { [RIDER]: '2000-01-01T00:00:00.000Z' } }
  check('车员未读数自然包含车主自动公告', (unreadCountOf(withRead, RIDER) ?? 0) >= synced.length)
  check('车主可以访问群聊', canAccessChat(paid.next, chat, OWNER))
  check('本车车员可以访问群聊', canAccessChat(paid.next, chat, RIDER))
  check('非成员不能访问群聊', !canAccessChat(paid.next, chat, OUTSIDER))
  check('旧普通消息不会被识别为自动公告', ownerNoticesOf({ ...chat, messages: [{ id: 'legacy', userId: OWNER, content: '旧消息', sentAt: '2026-01-01T00:00:00.000Z' }] }).length === 0)
}

section('2. 后续车员与手动截团')
{
  const { data, carpool } = withCarpool(draft({ quantity: 2, minAmount: 30, maxPackageItems: 20 }))
  const first = payFirstSlot(data, carpool)
  const secondReserved = reserveSlotsOp(first.paid.next, RIDER_B, carpool.id, [carpool.positions[1].id])
  const second = confirmOrderOp(secondReserved.next, RIDER_B, carpool.id, secondReserved.data!.reservationId)
  check('第二位车员付款成功', second.ok)
  check('后续车员复用同一个群聊', second.next.chats.filter((chat) => chat.carpoolId === carpool.id).length === 1)
  check('两笔商品款各生成一条公告', notices(second.next, carpool.id).filter((message) => message.content.includes('【收到商品款】')).length === 2)

  const cut = cutCarpoolOp(second.next, OWNER, carpool.id)
  check('满足最低金额后车主可以手动截团', cut.ok)
  check('手动截团同步到群聊', notices(cut.next, carpool.id).some((message) => message.content.includes('【拼车截团】') && message.content.includes('手动')))

  const historical = withCarpool(draft({ quantity: 2, minAmount: 30, maxPackageItems: 20 }))
  const historicalData: AppData = {
    ...historical.data,
    carpools: historical.data.carpools.map((item) => item.id === historical.carpool.id
      ? {
          ...item,
          positions: item.positions.map((slot, index) => index === 0 ? { ...slot, occupantId: RIDER } : slot),
        }
      : item),
  }
  const historicalReserved = reserveSlotsOp(historicalData, RIDER_B, historical.carpool.id, [historical.carpool.positions[1].id])
  const historicalPaid = confirmOrderOp(historicalReserved.next, RIDER_B, historical.carpool.id, historicalReserved.data!.reservationId)
  check('有历史成员但缺群聊的车次仍可正常付款', historicalPaid.ok)
  check('成功付款会补建缺失的历史群聊并追加收款公告', Boolean(chatOf(historicalPaid.next, historical.carpool.id)) && hasNotice(historicalPaid.next, historical.carpool.id, '【收到商品款】'))
}

section('3. 收款、凭证、信息收集与物流完整链路')
{
  const { data, carpool } = withCarpool()
  let current = payFirstSlot(data, carpool).paid.next
  let previous = notices(current, carpool.id).length

  const freight = payFreightOp(current, RIDER, carpool.id)
  check('国际运费支付成功', freight.ok)
  current = freight.next
  check('国际运费收款同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【收到国际运费】'))
  previous += 1

  const ordered = markOrderedOp(current, OWNER, carpool.id)
  check('车主可以标记已下单', ordered.ok)
  current = ordered.next
  check('官方下单节点同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【已下单】'))
  previous += 1

  const proof = publishOrderProofOp(current, OWNER, carpool.id, {
    watermarkedImages: [{ id: 'proof-image-1', storageKey: 'proof-storage-1', fileName: 'proof-1.png', width: 1200, height: 800, size: 12345, type: 'image/png' }],
    customText: '',
    watermarkConfig: { opacity: 0.25, fontSize: 34, angle: -25 },
  })
  check('下单凭证发布成功', proof.ok)
  current = proof.next
  check('凭证发布同步到群聊并指向详情页', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'前往拼车详情'))
  previous += 1

  const replacement = publishOrderProofOp(current, OWNER, carpool.id, {
    watermarkedImages: [{ id: 'proof-image-2', storageKey: 'proof-storage-2', fileName: 'proof-2.png', width: 1200, height: 800, size: 12346, type: 'image/png' }],
    customText: '仅用于本车订单核对',
    watermarkConfig: { opacity: 0.3, fontSize: 36, angle: -25 },
  })
  check('替换凭证发布成功', replacement.ok)
  current = replacement.next
  check('替换版凭证单独同步', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'替换版'))
  previous += 1

  const customs = updateInternationalShipmentOp(current, OWNER, carpool.id, {
    carrier: '测试国际物流',
    trackingNumber: 'INTL-2026-001',
    trackingUrl: '',
    status: 'domestic_transit',
    note: '清关完成',
  })
  check('国际物流更新并开启地址收集', customs.ok && customs.next.carpools.find((item) => item.id === carpool.id)?.addressCollection?.enabled === true)
  current = customs.next
  const customsNotices = notices(current, carpool.id)
  check('物流状态和地址收集分别生成公告', customsNotices.length === previous + 2 && customsNotices.some((message) => message.content.includes('【国际物流】')) && customsNotices.some((message) => message.content.includes('【信息收集】')))
  check('地址公告明确禁止在群里发送隐私信息', customsNotices.some((message) => message.content.includes('请勿在群内发送姓名、电话或详细地址')))
  previous += 2

  const sameStatus = updateInternationalShipmentOp(current, OWNER, carpool.id, {
    carrier: '测试国际物流',
    trackingNumber: 'INTL-2026-001',
    trackingUrl: '',
    status: 'domestic_transit',
    note: '只更新备注',
  })
  current = sameStatus.next
  check('同一国际物流状态只改备注不会刷公告', notices(current, carpool.id).length === previous)

  const addressInput = {
    label: '本次填写',
    receiverName: '测试收件人',
    phone: '13812345678',
    province: '广东省',
    city: '深圳市',
    district: '南山区',
    detail: '测试路 88 号 6 楼',
    saveToBook: false,
  }
  const address = submitOrderAddressOp(current, RIDER, carpool.id, addressInput)
  check('车员地址提交成功', address.ok)
  current = address.next
  check('首次提交地址同步人数进度', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'1/1'))
  previous += 1
  const chatTextAfterAddress = chatOf(current, carpool.id)!.messages.map((message) => message.content).join('\n')
  check('群公告不包含收件人姓名', !chatTextAfterAddress.includes(addressInput.receiverName))
  check('群公告不包含手机号', !chatTextAfterAddress.includes(addressInput.phone))
  check('群公告不包含详细地址', !chatTextAfterAddress.includes(addressInput.detail))

  const addressEdit = submitOrderAddressOp(current, RIDER, carpool.id, { ...addressInput, detail: '测试路 99 号' })
  current = addressEdit.next
  check('修改已提交地址不会重复刷群公告', notices(current, carpool.id).length === previous)

  const received = updateInternationalShipmentOp(current, OWNER, carpool.id, {
    carrier: '测试国际物流',
    trackingNumber: 'INTL-2026-001',
    trackingUrl: '',
    status: 'received',
    note: '车主签收',
  })
  current = received.next
  check('车主签收国际包裹同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'车主已签收'))
  previous += 1

  const arrival = confirmArrivalCheckOp(current, OWNER, carpool.id)
  check('到货检查成功', arrival.ok)
  current = arrival.next
  check('到货检查同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【到货检查】'))
  previous += 1

  const domesticFee = registerDomesticFeesOp(current, OWNER, carpool.id, RIDER, { packingFee: 3, shippingFee: 8 })
  check('国内费用登记成功', domesticFee.ok)
  current = domesticFee.next
  check('国内费用登记同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【国内费用】'))
  previous += 1

  const secretDispute = '请联系手机号 13987654321 核对私密说明'
  const disputed = disputeDomesticFeeOp(current, RIDER, carpool.id, secretDispute)
  check('车员可以发起费用异议', disputed.ok)
  current = disputed.next
  check('费用异议状态同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【费用异议】'))
  check('群公告不会公开异议详情和手机号', !chatOf(current, carpool.id)!.messages.some((message) => message.content.includes(secretDispute) || message.content.includes('13987654321')))
  previous += 1

  const resolved = resolveExceptionOp(current, OWNER, disputed.data!.id)
  check('车主可以处理费用异议', resolved.ok)
  current = resolved.next
  check('费用异议处理结果同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【费用异议已处理】'))
  previous += 1

  const domesticPaid = payDomesticFeeOp(current, RIDER, carpool.id)
  check('国内费用支付成功', domesticPaid.ok)
  current = domesticPaid.next
  check('国内费用收款同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【收到国内费用】'))
  previous += 1

  const shipped = saveDomesticShipmentOp(current, OWNER, carpool.id, RIDER, {
    carrier: '测试快递',
    trackingNumber: 'PRIVATE-DOMESTIC-001',
    shippedAt: '2026-11-23T12:00:00.000Z',
    note: '已发货',
  })
  check('国内发货保存成功', shipped.ok)
  current = shipped.next
  check('国内发货状态同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【国内发货】'))
  check('群公告不公开车员国内快递单号', !chatOf(current, carpool.id)!.messages.some((message) => message.content.includes('PRIVATE-DOMESTIC-001')))
  previous += 1

  const signed = saveDomesticShipmentOp(current, OWNER, carpool.id, RIDER, {
    carrier: '测试快递',
    trackingNumber: 'PRIVATE-DOMESTIC-001',
    shippedAt: '2026-11-23T12:00:00.000Z',
    note: '本人签收',
    status: 'received',
  })
  check('国内包裹可以标记签收', signed.ok)
  current = signed.next
  check('国内签收同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【国内物流】'))
  previous += 1

  const repeatedReceipt = saveDomesticShipmentOp(current, OWNER, carpool.id, RIDER, {
    carrier: '测试快递',
    trackingNumber: 'PRIVATE-DOMESTIC-001',
    shippedAt: '2026-11-23T12:00:00.000Z',
    note: '只更新签收备注',
    status: 'received',
  })
  current = repeatedReceipt.next
  check('重复保存已签收状态不会刷公告', notices(current, carpool.id).length === previous)

  const riderComplete = completeRiderOrderOp(current, RIDER, carpool.id, '2026-11-23T13:00:00.000Z')
  check('车员确认收货成功', riderComplete.ok)
  current = riderComplete.next
  check('车员确认收货同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【确认收货】'))
  previous += 1

  const ownerComplete = completeOwnerFulfillmentOp(current, OWNER, carpool.id, '2026-11-23T14:00:00.000Z')
  check('车主确认整车履约成功', ownerComplete.ok)
  current = ownerComplete.next
  check('整车履约完成同步到群聊', notices(current, carpool.id).length === previous + 1 && hasNotice(current, carpool.id,'【整车履约完成】'))
  check('完整链路所有自动公告始终以车主身份发出', notices(current, carpool.id).every((message) => message.userId === OWNER && message.notice === true))
}

section('4. 流团、直接结束与规则变更')
{
  const manualDraft = draft({ quantity: 2, minAmount: 30, maxPackageItems: 20 })

  const failing = withCarpool(manualDraft)
  const paid = payFirstSlot(failing.data, failing.carpool).paid
  const failed = failCarpoolOp(paid.next, OWNER, failing.carpool.id, '官方安排变化')
  check('流团操作成功', failed.ok)
  check('流团与模拟退款同步到群聊', notices(failed.next, failing.carpool.id).some((message) => message.content.includes('【拼车流团】') && message.content.includes('模拟退款')))

  const cancelling = withCarpool(manualDraft)
  const occupied = payFirstSlot(cancelling.data, cancelling.carpool).paid
  const cancelled = cancelCarpoolOp(occupied.next, OWNER, cancelling.carpool.id, '活动取消')
  check('车主可以直接结束仍在招募的拼车', cancelled.ok)
  check('直接结束原因同步到群聊', notices(cancelled.next, cancelling.carpool.id).some((message) => message.content.includes('【拼车结束】') && message.content.includes('活动取消')))

  const changing = withCarpool(manualDraft)
  const joined = payFirstSlot(changing.data, changing.carpool).paid.next
  const source = joined.carpools.find((item) => item.id === changing.carpool.id)!
  const changeDraft = {
    rules: '更新后的测试规则，须由所有受影响车员确认后生效。',
    fallbackRule: source.fallbackRule ?? '',
    guarantees: source.guarantees!,
    feeRules: source.feeRules!,
  }
  const proposed = proposeRuleChangeOp(joined, OWNER, changing.carpool.id, changeDraft)
  check('影响已有订单的规则变更可以发起', proposed.ok)
  check('待确认规则变更同步到群聊', notices(proposed.next, changing.carpool.id).some((message) => message.content.includes('【规则变更】')))
  const rejected = confirmRuleChangeOp(proposed.next, RIDER, changing.carpool.id, false)
  check('车员驳回后变更不生效', !rejected.ok && rejected.next.carpools.find((item) => item.id === changing.carpool.id)?.pendingRuleChange?.status === 'rejected')
  check('规则变更未通过同步到群聊', notices(rejected.next, changing.carpool.id).some((message) => message.content.includes('【规则变更未通过】')))

  const reproposed = proposeRuleChangeOp(rejected.next, OWNER, changing.carpool.id, changeDraft)
  const approved = confirmRuleChangeOp(reproposed.next, RIDER, changing.carpool.id, true)
  check('全部受影响车员确认后规则生效', approved.ok && !approved.next.carpools.find((item) => item.id === changing.carpool.id)?.pendingRuleChange)
  check('规则生效结果同步到群聊', notices(approved.next, changing.carpool.id).some((message) => message.content.includes('【规则变更已生效】')))
  check('规则流程自动公告均由车主发出', notices(approved.next, changing.carpool.id).every((message) => message.userId === OWNER))
}

console.log(`\n群聊自动同步验收完成：${checks - failures}/${checks} 项通过。`)
if (failures > 0) process.exit(1)
