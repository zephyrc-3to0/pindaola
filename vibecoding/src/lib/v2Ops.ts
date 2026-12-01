/**
 * V2.0 其他状态迁移：采购凭证、异常处理、拼车草稿、活动收录申请。
 */
import type {
  AppData,
  CarpoolDraft,
  EventSubmission,
  ExceptionRecord,
  OrderProofImage,
  OrderProofWatermarkConfig,
  PurchaseVoucher,
} from '../types'
import { VOUCHER_IMAGE_MAX_BYTES, VOUCHER_IMAGES_TOTAL_MAX_CHARS } from './imageUpload'
import { ORDER_PROOF_ANGLE, OrderProofError, validateCustomWatermarkText } from './orderProof'
import { postOwnerNotice } from './chatOps'
import { uid } from '../utils'

export interface OpResult<T = undefined> {
  ok: boolean
  message: string
  next: AppData
  data?: T
}

const fail = <T,>(message: string, data: AppData): OpResult<T> => ({ ok: false, message, next: data })
const done = <T,>(message: string, data: AppData, payload?: T): OpResult<T> => ({ ok: true, message, next: data, data: payload })

const now = () => new Date().toISOString()

// ---------------------------------------------------------------------------
// 采购凭证
// ---------------------------------------------------------------------------

/** 车主上传官方下单凭证并记录采购状态 */
export function uploadVoucherOp(
  data: AppData,
  ownerId: string,
  carpoolId: string,
  input: { title: string; note: string; imageDataUrl?: string; imageName?: string },
): OpResult<PurchaseVoucher> {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  if (carpool.ownerId !== ownerId) return fail('只有车主可以上传采购凭证。', data)
  if (carpool.status !== 'cut' && carpool.status !== 'purchasing') {
    return fail('截团后才能上传官方下单凭证。', data)
  }
  const title = input.title.trim()
  if (!title) return fail('请填写凭证名称。', data)
  if (input.imageDataUrl) {
    if (!input.imageDataUrl.startsWith('data:image/')) return fail('凭证附件必须是图片。', data)
    if (input.imageDataUrl.length > VOUCHER_IMAGE_MAX_BYTES) {
      return fail('凭证图片过大，请重新选择并压缩。', data)
    }
    const existingImageChars = (data.purchaseVouchers ?? []).reduce(
      (sum, item) => sum + (item.imageDataUrl?.length ?? 0),
      0,
    )
    if (existingImageChars + input.imageDataUrl.length > VOUCHER_IMAGES_TOTAL_MAX_CHARS) {
      return fail('本地凭证图片空间已满。请改用纯文字凭证，或选择体积更小的图片。', data)
    }
  }

  const voucher: PurchaseVoucher = {
    id: uid('voucher'),
    carpoolId,
    title,
    note: input.note.trim(),
    status: 'submitted',
    createdAt: now(),
    // 图片可选；纯文字凭证的历史记录保持兼容
    imageDataUrl: input.imageDataUrl,
    imageName: input.imageName,
  }
  const next: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (
      item.id === carpoolId && item.status === 'cut' ? { ...item, status: 'purchasing' as const } : item
    )),
    purchaseVouchers: [voucher, ...(data.purchaseVouchers ?? [])],
  }
  return done(
    carpool.status === 'cut'
      ? '采购凭证已上传，车次进入采购履约阶段。'
      : '采购凭证已上传。',
    next,
    voucher,
  )
}

/** 确认采购凭证（车主本人操作） */
export function confirmVoucherOp(data: AppData, ownerId: string, voucherId: string): OpResult {
  const voucher = (data.purchaseVouchers ?? []).find((item) => item.id === voucherId)
  if (!voucher) return fail('没有找到这条采购凭证。', data)
  const carpool = data.carpools.find((item) => item.id === voucher.carpoolId)
  if (!carpool || carpool.ownerId !== ownerId) return fail('只有车主可以确认采购凭证。', data)
  const next: AppData = {
    ...data,
    purchaseVouchers: (data.purchaseVouchers ?? []).map((item) => (
      item.id === voucherId ? { ...item, status: 'confirmed' as const } : item
    )),
  }
  return done('采购凭证已确认。', next)
}

export interface PublishOrderProofInput {
  watermarkedImages: OrderProofImage[]
  customText: string
  watermarkConfig: OrderProofWatermarkConfig
}

/** 当前车次唯一公开凭证；替换采用一次状态更新，旧版在此之前始终保持可见。 */
export function publishOrderProofOp(
  data: AppData,
  ownerId: string,
  carpoolId: string,
  input: PublishOrderProofInput,
): OpResult<PurchaseVoucher> {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  if (carpool.ownerId !== ownerId) return fail('只有本车车主可以发布或替换下单凭证。', data)
  if (!['cut', 'purchasing', 'completed'].includes(carpool.status)) {
    return fail('截团后才能发布下单凭证。', data)
  }
  if (!input.watermarkedImages.length) return fail('请至少上传并生成一张水印凭证。', data)

  const imageIds = new Set<string>()
  const storageKeys = new Set<string>()
  for (const image of input.watermarkedImages) {
    if (!image.id || !image.storageKey || !image.fileName) return fail('凭证图片信息不完整，请重新生成。', data)
    if (imageIds.has(image.id) || storageKeys.has(image.storageKey)) return fail('凭证图片信息重复，请重新生成。', data)
    if (image.type !== 'image/png' || image.width <= 0 || image.height <= 0 || image.size <= 0) {
      return fail('凭证图片格式或尺寸无效，请重新生成。', data)
    }
    imageIds.add(image.id)
    storageKeys.add(image.storageKey)
  }

  let customText: string
  try {
    customText = validateCustomWatermarkText(input.customText)
  } catch (error) {
    return fail(error instanceof OrderProofError ? error.message : '自定义水印内容无效。', data)
  }
  const { opacity, fontSize, angle } = input.watermarkConfig
  if (!Number.isFinite(opacity) || opacity < 0.1 || opacity > 0.6) return fail('水印透明度参数无效。', data)
  if (!Number.isFinite(fontSize) || fontSize < 18 || fontSize > 64) return fail('水印字号参数无效。', data)
  if (angle !== ORDER_PROOF_ANGLE) return fail('水印角度必须保持为 -25°。', data)

  const timestamp = now()
  const existing = latestPublishedOrderProof(data, carpoolId)
  const proof: PurchaseVoucher = {
    id: existing?.id ?? uid('proof'),
    carpoolId,
    ownerId,
    title: '下单凭证',
    note: `共 ${input.watermarkedImages.length} 张水印订单截图`,
    status: 'published',
    createdAt: existing?.createdAt ?? timestamp,
    publishedAt: timestamp,
    customText,
    watermarkConfig: { opacity, fontSize, angle },
    watermarkedImages: input.watermarkedImages.map((image) => ({ ...image })),
  }
  const next: AppData = {
    ...data,
    carpools: data.carpools.map((item) => (
      item.id === carpoolId && item.status === 'cut' ? { ...item, status: 'purchasing' as const } : item
    )),
    purchaseVouchers: [
      proof,
      ...(data.purchaseVouchers ?? []).filter((item) => item.id !== existing?.id),
    ],
  }
  return done(
    existing ? '下单凭证已替换并发布。' : '下单凭证已发布。',
    postOwnerNotice(
      next,
      carpoolId,
      `【下单凭证】已发布${existing ? '替换版' : ''}下单凭证，共 ${input.watermarkedImages.length} 张带水印的订单截图，可前往拼车详情查看。`,
      timestamp,
    ),
    proof,
  )
}

/** 只返回已明确发布的最新版本；V2.0 的 submitted / confirmed 历史记录不会公开。 */
export function latestPublishedOrderProof(data: AppData, carpoolId: string) {
  return (data.purchaseVouchers ?? [])
    .filter((item) => item.carpoolId === carpoolId && item.status === 'published' && item.watermarkedImages?.length)
    .sort((a, b) => (b.publishedAt ?? b.createdAt).localeCompare(a.publishedAt ?? a.createdAt))[0]
}

/**
 * 本地演示环境的查看权限判定。真实服务端仍需在下载接口重复执行同等鉴权；
 * 当前实现不会为非成员读取 IndexedDB 中的图片 Blob。
 */
export function canViewPublishedOrderProof(data: AppData, userId: string, carpoolId: string) {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return false
  if (carpool.ownerId === userId) return true
  return carpool.positions.some((slot) => slot.occupantId === userId)
    || (data.participations ?? []).some((item) => item.carpoolId === carpoolId && item.userId === userId)
    || data.orders.some((order) => order.carpoolId === carpoolId && order.userId === userId)
}

// ---------------------------------------------------------------------------
// 异常处理
// ---------------------------------------------------------------------------

/** 发起异常记录（费用异议、物流异常等） */
export function raiseExceptionOp(
  data: AppData,
  userId: string,
  carpoolId: string,
  input: { type: ExceptionRecord['type']; title: string; detail: string },
): OpResult<ExceptionRecord> {
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  if (!carpool) return fail('没有找到这辆拼车。', data)
  const canAccess = carpool.ownerId === userId || carpool.positions.some((slot) => slot.occupantId === userId)
  if (!canAccess) return fail('只有本车车主或已参与车员可以提交异常。', data)
  const title = input.title.trim()
  const detail = input.detail.trim()
  if (!title) return fail('请填写异常标题。', data)
  if (detail.length < 5) return fail('请至少用 5 个字说明具体情况。', data)

  const record: ExceptionRecord = {
    id: uid('exc'),
    carpoolId,
    userId,
    type: input.type,
    title,
    detail,
    status: 'open',
    createdAt: now(),
  }
  const next: AppData = {
    ...data,
    exceptions: [record, ...(data.exceptions ?? [])],
  }
  return done('异常已提交，等待车主处理。', next, record)
}

/** 车主处理异常 */
export function resolveExceptionOp(data: AppData, ownerId: string, exceptionId: string): OpResult {
  const record = (data.exceptions ?? []).find((item) => item.id === exceptionId)
  if (!record) return fail('没有找到这条异常记录。', data)
  const carpool = data.carpools.find((item) => item.id === record.carpoolId)
  if (!carpool || carpool.ownerId !== ownerId) return fail('只有车主可以处理该异常。', data)
  if (record.status === 'resolved') return fail('这条异常已经处理过了。', data)
  const timestamp = now()
  const next: AppData = {
    ...data,
    exceptions: (data.exceptions ?? []).map((item) => (
      item.id === exceptionId ? { ...item, status: 'resolved' as const, resolvedAt: timestamp } : item
    )),
    // 费用异议处理完成后恢复为待支付；车主可保留原账单，或在支付前重新登记金额。
    domesticFeeBills: record.type === 'fee'
      ? (data.domesticFeeBills ?? []).map((bill) => (
        bill.carpoolId === record.carpoolId && bill.userId === record.userId && bill.status === 'disputed'
          ? { ...bill, status: 'pending' as const }
          : bill
      ))
      : (data.domesticFeeBills ?? []),
  }
  const notice = record.type === 'fee'
    ? `【费用异议已处理】${data.users.find((user) => user.id === record.userId)?.nickname ?? '该车员'} 的国内费用异议已处理完毕，账单恢复为待支付，可重新核对后支付。`
    : `【异常已处理】${record.title} 已处理完毕。`
  return done(
    '异常已处理。',
    postOwnerNotice(next, record.carpoolId, notice, timestamp),
  )
}

// ---------------------------------------------------------------------------
// 草稿
// ---------------------------------------------------------------------------

/** 保存拼车草稿（草稿统一在车主管理中查看） */
export function saveDraftOp(
  data: AppData,
  ownerId: string,
  draft: Omit<CarpoolDraft, 'id' | 'ownerId' | 'savedAt'> & { id?: string },
): OpResult<CarpoolDraft> {
  const existing = draft.id ? (data.drafts ?? []).find((item) => item.id === draft.id) : undefined
  if (existing && existing.ownerId !== ownerId) return fail('只能修改自己的草稿。', data)
  const record: CarpoolDraft = {
    id: existing?.id ?? uid('draft'),
    ownerId,
    groupId: draft.groupId,
    eventId: draft.eventId,
    title: draft.title,
    savedAt: now(),
    data: draft.data,
  }
  const next: AppData = {
    ...data,
    drafts: [record, ...(data.drafts ?? []).filter((item) => item.id !== record.id)],
  }
  return done('草稿已保存，可在车主管理中继续编辑。', next, record)
}

/** 删除草稿 */
export function deleteDraftOp(data: AppData, ownerId: string, draftId: string): OpResult {
  const draft = (data.drafts ?? []).find((item) => item.id === draftId)
  if (!draft) return fail('没有找到这份草稿。', data)
  if (draft.ownerId !== ownerId) return fail('只能删除自己的草稿。', data)
  const next: AppData = {
    ...data,
    drafts: (data.drafts ?? []).filter((item) => item.id !== draftId),
  }
  return done('草稿已删除。', next)
}

// ---------------------------------------------------------------------------
// 活动收录申请
// ---------------------------------------------------------------------------

/** 活动未收录时，用户提交收录申请；审核通过后由用户手动发布草稿 */
export function submitEventRequestOp(
  data: AppData,
  userId: string,
  input: { groupId: string; eventName: string; orderDeadline: string; note: string },
): OpResult<EventSubmission> {
  const eventName = input.eventName.trim()
  if (!(data.groups ?? []).some((group) => group.id === input.groupId)) return fail('请选择有效的所属团体。', data)
  if (!eventName) return fail('请填写活动名称。', data)
  if (!input.orderDeadline) return fail('请填写官方下单截止时间。', data)
  const duplicated = (data.eventSubmissions ?? []).some(
    (item) => item.userId === userId && item.eventName === eventName && item.status === 'pending',
  )
  if (duplicated) return fail('你已经提交过该活动的收录申请，正在等待审核。', data)

  const record: EventSubmission = {
    id: uid('evreq'),
    userId,
    groupId: input.groupId,
    eventName,
    orderDeadline: input.orderDeadline,
    note: input.note.trim(),
    status: 'pending',
    createdAt: now(),
  }
  const next: AppData = {
    ...data,
    eventSubmissions: [record, ...(data.eventSubmissions ?? [])],
  }
  return done('活动收录申请已提交。', next, record)
}
