/**
 * 拼到啦 V1.3 下单凭证状态、权限与多图替换流程测试。
 * Canvas 像素绘制由 TypeScript 构建与信息架构静态断言覆盖；本文件验证纯业务状态迁移。
 */
import { createInitialData } from '../src/data'
import {
  ORDER_PROOF_MAX_FILE_BYTES,
  buildOrderProofWatermarkLines,
  limitCustomWatermarkText,
  orderProofDownloadName,
  validateOrderProofFile,
} from '../src/lib/orderProof'
import {
  canViewPublishedOrderProof,
  latestPublishedOrderProof,
  publishOrderProofOp,
} from '../src/lib/v2Ops'
import type { OrderProofImage } from '../src/types'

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

function proofImage(sequence: number): OrderProofImage {
  return {
    id: `proof-image-${sequence}`,
    storageKey: `order-proof/car-v2-logistics/batch/${sequence}`,
    fileName: orderProofDownloadName('car-v2-logistics', sequence),
    width: 1440,
    height: 2560,
    size: 320_000 + sequence,
    type: 'image/png',
  }
}

const config = { opacity: 0.25, fontSize: 34, angle: -25 }

section('1. 默认与自定义水印文本')
{
  const lines = buildOrderProofWatermarkLines('薄荷糖', 'car-v2-logistics', '仅供本次拼车使用\n禁止转载')
  check('默认第一行使用真实车主昵称', lines[0] === '薄荷糖')
  check('默认第二行固定为拼到啦', lines[1] === '拼到啦')
  check('默认第三行使用真实拼车编号', lines[2] === 'car-v2-logistics')
  check('默认三行保持独立结构', lines.slice(0, 3).join('\n') === '薄荷糖\n拼到啦\ncar-v2-logistics')
  check('自定义内容只追加在默认三行下方', lines.slice(3).join('\n') === '仅供本次拼车使用\n禁止转载')

  const limited = limitCustomWatermarkText(`123456789012345678901234567890超出\n第二行\n第三行\n第四行`)
  const limitedLines = limited.split('\n')
  check('受控输入最多保留三行', limitedLines.length === 3)
  check('受控输入每行最多三十字符', Array.from(limitedLines[0]).length === 30)
  check('受控输入保留合法换行', limitedLines[1] === '第二行' && limitedLines[2] === '第三行')
  check('下载文件名包含品牌、车次与序号', orderProofDownloadName('car-v2-logistics', 2) === '拼到啦-car-v2-logistics-凭证-2.png')

  let invalidFormatRejected = false
  let oversizedRejected = false
  try {
    validateOrderProofFile({ name: 'order.gif', type: 'image/gif', size: 1024 } as File)
  } catch {
    invalidFormatRejected = true
  }
  try {
    validateOrderProofFile({ name: 'order.png', type: 'image/png', size: ORDER_PROOF_MAX_FILE_BYTES + 1 } as File)
  } catch {
    oversizedRejected = true
  }
  check('非 JPG、JPEG、PNG、WebP 格式会被拒绝', invalidFormatRejected)
  check('超过 10 MB 的图片会被拒绝', oversizedRejected)
}

section('2. 发布权限与多图持久化元数据')
{
  const base = createInitialData()
  const images = [proofImage(1), proofImage(2)]
  const riderAttempt = publishOrderProofOp(base, 'u-rider', 'car-v2-logistics', {
    watermarkedImages: images,
    customText: '',
    watermarkConfig: config,
  })
  check('车员不能发布凭证', !riderAttempt.ok)
  check('车员失败操作不修改数据', riderAttempt.next === base)

  const published = publishOrderProofOp(base, 'u-fourth', 'car-v2-logistics', {
    watermarkedImages: images,
    customText: '仅供本次拼车使用',
    watermarkConfig: config,
  })
  check('车主可以发布凭证', published.ok)
  check('发布状态为 published', published.data?.status === 'published')
  check('多张水印图作为同一份凭证保存', published.data?.watermarkedImages?.length === 2)
  check('只保存水印图引用而不保存原图', !published.data?.imageDataUrl && published.data?.watermarkedImages?.every((item) => item.storageKey.length > 0) === true)
  check('发布记录车主与发布时间', published.data?.ownerId === 'u-fourth' && Boolean(published.data?.publishedAt))
  check('水印配置被完整保存', published.data?.watermarkConfig?.opacity === 0.25 && published.data?.watermarkConfig?.angle === -25)
  check('截团车发布后进入采购履约阶段', published.next.carpools.find((item) => item.id === 'car-v2-logistics')?.status === 'purchasing')
  check('最新公开凭证可以读取', latestPublishedOrderProof(published.next, 'car-v2-logistics')?.id === published.data?.id)
  check('车主具有查看权限', canViewPublishedOrderProof(published.next, 'u-fourth', 'car-v2-logistics'))
  check('本车车员具有查看权限', canViewPublishedOrderProof(published.next, 'u-rider', 'car-v2-logistics'))
  check('非本车成员没有查看权限', !canViewPublishedOrderProof(published.next, 'not-a-member', 'car-v2-logistics'))
}

section('3. 原子替换与失败保护')
{
  const base = createInitialData()
  const first = publishOrderProofOp(base, 'u-fourth', 'car-v2-logistics', {
    watermarkedImages: [proofImage(1)],
    customText: '第一版',
    watermarkConfig: config,
  })
  const firstProof = latestPublishedOrderProof(first.next, 'car-v2-logistics')!
  const replacementImage = { ...proofImage(2), storageKey: 'order-proof/car-v2-logistics/replacement/1' }
  const replacement = publishOrderProofOp(first.next, 'u-fourth', 'car-v2-logistics', {
    watermarkedImages: [replacementImage],
    customText: '第二版',
    watermarkConfig: { ...config, opacity: 0.35, fontSize: 40 },
  })
  const replacedProof = latestPublishedOrderProof(replacement.next, 'car-v2-logistics')!

  check('替换发布成功', replacement.ok)
  check('替换沿用同一业务凭证 ID', replacedProof.id === firstProof.id)
  check('替换后只保留一个 published 版本', replacement.next.purchaseVouchers.filter((item) => item.carpoolId === 'car-v2-logistics' && item.status === 'published').length === 1)
  check('替换结果使用新版图片', replacedProof.watermarkedImages?.[0].storageKey === replacementImage.storageKey)
  check('替换结果使用新版自定义文本与参数', replacedProof.customText === '第二版' && replacedProof.watermarkConfig?.fontSize === 40)
  check('替换前数据对象仍保持旧版本', latestPublishedOrderProof(first.next, 'car-v2-logistics')?.customText === '第一版')

  const invalidText = publishOrderProofOp(first.next, 'u-fourth', 'car-v2-logistics', {
    watermarkedImages: [replacementImage],
    customText: '一\n二\n三\n四',
    watermarkConfig: config,
  })
  check('超过三行的自定义水印被状态层拒绝', !invalidText.ok)
  check('失败发布保留旧凭证', latestPublishedOrderProof(invalidText.next, 'car-v2-logistics')?.customText === '第一版')

  const invalidOpacity = publishOrderProofOp(first.next, 'u-fourth', 'car-v2-logistics', {
    watermarkedImages: [replacementImage],
    customText: '',
    watermarkConfig: { ...config, opacity: 0.9 },
  })
  check('非法透明度被状态层拒绝', !invalidOpacity.ok)

  const noImages = publishOrderProofOp(first.next, 'u-fourth', 'car-v2-logistics', {
    watermarkedImages: [],
    customText: '',
    watermarkConfig: config,
  })
  check('没有成功生成图片时不能发布', !noImages.ok)
}

section('4. 生命周期与历史兼容')
{
  const base = createInitialData()
  const recruiting = publishOrderProofOp(base, 'u-owner', 'car-dreamscape', {
    watermarkedImages: [proofImage(1)],
    customText: '',
    watermarkConfig: config,
  })
  check('招募中车次不能提前发布凭证', !recruiting.ok)

  const withLegacy = {
    ...base,
    purchaseVouchers: [{
      id: 'legacy-voucher',
      carpoolId: 'car-v2-logistics',
      title: '历史文字凭证',
      note: '仅车主可见',
      status: 'confirmed' as const,
      createdAt: '2026-11-01T00:00:00.000Z',
    }],
  }
  check('历史 confirmed 记录不会被当作公开凭证', !latestPublishedOrderProof(withLegacy, 'car-v2-logistics'))
  const published = publishOrderProofOp(withLegacy, 'u-fourth', 'car-v2-logistics', {
    watermarkedImages: [proofImage(1)],
    customText: '',
    watermarkConfig: config,
  })
  check('发布新凭证不删除历史记录', published.next.purchaseVouchers.some((item) => item.id === 'legacy-voucher'))
}

console.log(`\n${failures === 0 ? '全部通过' : '存在失败'}：${checks - failures}/${checks} 项检查通过`)
if (failures > 0) process.exit(1)
