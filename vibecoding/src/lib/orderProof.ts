import type { OrderProofWatermarkConfig } from '../types'

export const ORDER_PROOF_MAX_FILE_BYTES = 10 * 1024 * 1024
export const ORDER_PROOF_ACCEPT = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp'
export const ORDER_PROOF_ANGLE = -25
export const ORDER_PROOF_DEFAULT_CONFIG: OrderProofWatermarkConfig = {
  opacity: 0.25,
  fontSize: 34,
  angle: ORDER_PROOF_ANGLE,
}
export const ORDER_PROOF_CUSTOM_MAX_LINES = 3
export const ORDER_PROOF_CUSTOM_MAX_CHARS_PER_LINE = 30

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])
const ALLOWED_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp'])

export class OrderProofError extends Error {}

export interface DecodedProofImage {
  source: CanvasImageSource
  width: number
  height: number
  dispose: () => void
}

export interface RenderedOrderProof {
  blob: Blob
  width: number
  height: number
}

/** 严格限制下单截图格式与单张体积；不读取或识别截图内容。 */
export function validateOrderProofFile(file: File) {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  const normalizedType = file.type.toLowerCase()
  const validType = ALLOWED_IMAGE_TYPES.has(normalizedType)
  const validExtension = ALLOWED_IMAGE_EXTENSIONS.has(extension)
  if ((normalizedType && !validType) || (!normalizedType && !validExtension)) {
    throw new OrderProofError('仅支持 JPG、JPEG、PNG 或 WebP 图片。')
  }
  if (file.size <= 0) throw new OrderProofError('图片文件为空，请重新选择。')
  if (file.size > ORDER_PROOF_MAX_FILE_BYTES) {
    throw new OrderProofError('单张图片不能超过 10 MB，请压缩后再上传。')
  }
}

/** 受控输入使用：保留换行，同时将内容限制为最多 3 行、每行最多 30 个字符。 */
export function limitCustomWatermarkText(value: string) {
  return value
    .replace(/\r/g, '')
    .split('\n')
    .slice(0, ORDER_PROOF_CUSTOM_MAX_LINES)
    .map((line) => Array.from(line).slice(0, ORDER_PROOF_CUSTOM_MAX_CHARS_PER_LINE).join(''))
    .join('\n')
}

/** 状态层使用：不能只依赖输入框限制，发布时再次校验。 */
export function validateCustomWatermarkText(value: string) {
  const normalized = value.replace(/\r/g, '')
  const lines = normalized.split('\n')
  if (lines.length > ORDER_PROOF_CUSTOM_MAX_LINES) {
    throw new OrderProofError(`自定义水印最多 ${ORDER_PROOF_CUSTOM_MAX_LINES} 行。`)
  }
  if (lines.some((line) => Array.from(line).length > ORDER_PROOF_CUSTOM_MAX_CHARS_PER_LINE)) {
    throw new OrderProofError(`自定义水印每行最多 ${ORDER_PROOF_CUSTOM_MAX_CHARS_PER_LINE} 个字符。`)
  }
  return normalized
}

/** 固定三行不可覆盖；自定义文本只能逐行追加在其下方。 */
export function buildOrderProofWatermarkLines(ownerNickname: string, carpoolId: string, customText: string) {
  const lines = [ownerNickname, '拼到啦', carpoolId]
  if (customText !== '') lines.push(...customText.replace(/\r/g, '').split('\n'))
  return lines
}

/** 使用浏览器原生解码，现代浏览器会按图片 EXIF 方向输出正确朝向。 */
export async function decodeOrderProofImage(file: File): Promise<DecodedProofImage> {
  validateOrderProofFile(file)

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file)
      if (!bitmap.width || !bitmap.height) {
        bitmap.close()
        throw new OrderProofError('图片尺寸无效，请换一张图片。')
      }
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => bitmap.close(),
      }
    } catch (error) {
      if (error instanceof OrderProofError) throw error
      // 部分旧浏览器不支持 WebP 的 createImageBitmap，继续使用 HTMLImageElement 回退。
    }
  }

  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    throw new OrderProofError('当前环境无法解析图片。')
  }
  const sourceUrl = URL.createObjectURL(file)
  const image = new Image()
  image.decoding = 'async'
  try {
    image.src = sourceUrl
    if (typeof image.decode === 'function') await image.decode()
    else await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('decode failed'))
    })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('invalid image')
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      dispose: () => { image.src = '' },
    }
  } catch {
    image.src = ''
    throw new OrderProofError('无法解析该图片，请确认文件未损坏。')
  } finally {
    URL.revokeObjectURL(sourceUrl)
  }
}

/**
 * 在与原图完全相同尺寸的 Canvas 上绘制原图与多行斜向重复水印。
 * 不裁剪、不拉伸，也不会改写原截图中的任何交易文字或数值。
 */
export async function renderOrderProofWatermark(
  image: Pick<DecodedProofImage, 'source' | 'width' | 'height'>,
  lines: string[],
  config: OrderProofWatermarkConfig,
): Promise<RenderedOrderProof> {
  if (typeof document === 'undefined') throw new OrderProofError('当前浏览器无法生成水印图片。')
  if (!image.width || !image.height) throw new OrderProofError('图片尺寸无效，无法生成水印。')
  if (lines.length < 3) throw new OrderProofError('默认水印内容不完整。')

  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d')
  if (!context) throw new OrderProofError('当前浏览器不支持 Canvas 图片处理。')

  try {
    context.drawImage(image.source, 0, 0, image.width, image.height)

    const shortEdge = Math.min(image.width, image.height)
    const adaptiveScale = clamp(shortEdge / 1200, 0.65, 3)
    const maximumFontSize = Math.max(14, shortEdge * 0.16)
    const fontSize = Math.round(clamp(config.fontSize * adaptiveScale, 14, maximumFontSize))
    const lineHeight = Math.round(fontSize * 1.3)

    context.save()
    context.globalAlpha = clamp(config.opacity, 0.1, 0.6)
    context.fillStyle = '#3f3a46'
    context.font = `600 ${fontSize}px "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`
    context.textAlign = 'left'
    context.textBaseline = 'top'

    const measuredWidth = Math.max(...lines.map((line) => context.measureText(line || ' ').width))
    const blockHeight = fontSize + Math.max(0, lines.length - 1) * lineHeight
    const horizontalGap = Math.max(fontSize * 5, measuredWidth * 0.55)
    const verticalGap = Math.max(fontSize * 5, blockHeight * 0.8)
    const stepX = Math.max(fontSize * 8, measuredWidth + horizontalGap)
    const stepY = Math.max(fontSize * 8, blockHeight + verticalGap)
    const diagonal = Math.ceil(Math.hypot(image.width, image.height))

    context.translate(image.width / 2, image.height / 2)
    context.rotate((config.angle * Math.PI) / 180)

    let row = 0
    for (let y = -diagonal; y <= diagonal; y += stepY) {
      const offset = row % 2 === 0 ? 0 : stepX / 2
      for (let x = -diagonal - stepX + offset; x <= diagonal + stepX; x += stepX) {
        lines.forEach((line, index) => {
          context.fillText(line, x, y + index * lineHeight)
        })
      }
      row += 1
    }
    context.restore()

    const blob = await canvasToPng(canvas)
    return { blob, width: canvas.width, height: canvas.height }
  } catch (error) {
    if (error instanceof OrderProofError) throw error
    throw new OrderProofError('水印图片生成失败，请重试或换一张尺寸较小的图片。')
  }
}

export function orderProofDownloadName(carpoolId: string, sequence: number) {
  const safeId = carpoolId.replace(/[\\/:*?"<>|]/g, '-').trim() || '拼车'
  return `拼到啦-${safeId}-凭证-${sequence}.png`
}

function canvasToPng(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new OrderProofError('浏览器未能导出水印图片。'))
    }, 'image/png')
  })
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(maximum, Math.max(minimum, value))
}
