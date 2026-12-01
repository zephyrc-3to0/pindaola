import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { useToast } from '../Toast'
import { Button, Card, cn, textareaClass } from '../UI'
import { useAppStore } from '../../store'
import type { OrderProofWatermarkConfig, PurchaseVoucher } from '../../types'
import { formatFullDateTime } from '../../utils'
import {
  ORDER_PROOF_ACCEPT,
  ORDER_PROOF_DEFAULT_CONFIG,
  OrderProofError,
  buildOrderProofWatermarkLines,
  decodeOrderProofImage,
  limitCustomWatermarkText,
  orderProofDownloadName,
  renderOrderProofWatermark,
  validateOrderProofFile,
  type DecodedProofImage,
} from '../../lib/orderProof'
import { canViewPublishedOrderProof, latestPublishedOrderProof } from '../../lib/v2Ops'
import {
  ProofStorageError,
  deleteProofImageBlobs,
  loadProofImageBlob,
  saveProofImageBlobs,
} from '../../lib/proofStorage'

interface UploadDraft {
  id: string
  fileName: string
  originalBytes: number
  sourcePreviewUrl: string
  decoded: DecodedProofImage
}

interface GeneratedDraft {
  uploadId: string
  blob: Blob
  previewUrl: string
  width: number
  height: number
  fileName: string
}

/** 拼车详情页中的唯一凭证入口。非本车成员不会渲染，也不会读取本地图片 Blob。 */
export function OrderProofSection({ carpoolId }: { carpoolId: string }) {
  const { data, currentUser } = useAppStore()
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  const owner = carpool ? data.users.find((item) => item.id === carpool.ownerId) : undefined
  const canView = canViewPublishedOrderProof(data, currentUser.id, carpoolId)

  if (!carpool || !owner || !canView) return null

  const proof = latestPublishedOrderProof(data, carpoolId)
  return (
    <OrderProofPanel
      key={carpoolId}
      carpoolId={carpoolId}
      carpoolStatus={carpool.status}
      ownerNickname={owner.nickname}
      isOwner={carpool.ownerId === currentUser.id}
      proof={proof}
    />
  )
}

function OrderProofPanel({
  carpoolId,
  carpoolStatus,
  ownerNickname,
  isOwner,
  proof,
}: {
  carpoolId: string
  carpoolStatus: string
  ownerNickname: string
  isOwner: boolean
  proof?: PurchaseVoucher
}) {
  const [editorOpen, setEditorOpen] = useState(!proof)
  const canPublishNow = ['cut', 'purchasing', 'completed'].includes(carpoolStatus)

  useEffect(() => {
    if (proof) setEditorOpen(false)
  }, [proof?.publishedAt])

  return (
    <Card id="order-proof" data-testid="order-proof-section" className="overflow-hidden">
      <div className="border-b border-linen px-5 py-5 sm:px-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-serif text-sm italic text-sageDeep">Order proof</p>
            <h2 className="mt-2 text-xl font-bold tracking-tight text-ink">下单凭证</h2>
            <p className="mt-2 max-w-2xl text-pretty text-xs leading-5 text-muted">
              车主发布的图片已在像素中写入水印；原始订单截图不会向车员公开。
            </p>
          </div>
          {proof && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-success/20 bg-successSoft px-2.5 py-1 text-xs font-semibold text-success">
              <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
              已发布
            </span>
          )}
        </div>
      </div>

      <div className="p-5 sm:p-7">
        {proof ? (
          <PublishedProofGallery proof={proof} />
        ) : (
          <div className="rounded-xl border border-dashed border-linen bg-cream/70 px-5 py-8 text-center">
            <p className="text-sm font-bold text-ink">车主尚未发布下单凭证</p>
            <p className="mt-2 text-xs leading-5 text-muted">
              发布后，本车车员可以在这里查看带水印的订单截图。
            </p>
          </div>
        )}

        {isOwner && (
          <div className={proof ? 'mt-6 border-t border-linen pt-6' : 'mt-6'}>
            {!canPublishNow ? (
              <div className="rounded-xl border border-sage/25 bg-sageSoft px-4 py-3">
                <p className="text-sm font-bold text-sageDeep">截团后开放凭证发布</p>
                <p className="mt-1.5 text-xs leading-5 text-sageDeep/80">
                  当前车次还未进入采购阶段。截团后可上传同一笔订单的多张截图并制作水印。
                </p>
              </div>
            ) : proof && !editorOpen ? (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-sm font-bold text-ink">需要更新截图？</p>
                  <p className="mt-1 text-xs leading-5 text-muted">新版本发布成功前，车员仍会看到当前版本。</p>
                </div>
                <Button variant="secondary" onClick={() => setEditorOpen(true)}>替换凭证</Button>
              </div>
            ) : (
              <OrderProofEditor
                carpoolId={carpoolId}
                ownerNickname={ownerNickname}
                existingProof={proof}
                onCancel={proof ? () => setEditorOpen(false) : undefined}
                onPublished={() => setEditorOpen(false)}
              />
            )}
          </div>
        )}
      </div>
    </Card>
  )
}

function OrderProofEditor({
  carpoolId,
  ownerNickname,
  existingProof,
  onCancel,
  onPublished,
}: {
  carpoolId: string
  ownerNickname: string
  existingProof?: PurchaseVoucher
  onCancel?: () => void
  onPublished: () => void
}) {
  const { publishOrderProof } = useAppStore()
  const showToast = useToast()
  const [uploads, setUploads] = useState<UploadDraft[]>([])
  const [generated, setGenerated] = useState<GeneratedDraft[]>([])
  const [customText, setCustomText] = useState(existingProof?.customText ?? '')
  const [config, setConfig] = useState<OrderProofWatermarkConfig>(existingProof?.watermarkConfig ?? ORDER_PROOF_DEFAULT_CONFIG)
  const [selecting, setSelecting] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [generationError, setGenerationError] = useState('')
  const [generatedFingerprint, setGeneratedFingerprint] = useState('')
  const uploadsRef = useRef<UploadDraft[]>([])
  const generatedRef = useRef<GeneratedDraft[]>([])
  const generationRun = useRef(0)

  const customLineCount = customText === '' ? 0 : customText.split('\n').length
  const watermarkLines = useMemo(
    () => buildOrderProofWatermarkLines(ownerNickname, carpoolId, customText),
    [carpoolId, customText, ownerNickname],
  )
  const fingerprint = useMemo(
    () => JSON.stringify({ ids: uploads.map((item) => item.id), customText, config }),
    [config, customText, uploads],
  )
  const previewsCurrent = generatedFingerprint === fingerprint && generated.length === uploads.length && generated.length > 0

  useEffect(() => { uploadsRef.current = uploads }, [uploads])
  useEffect(() => { generatedRef.current = generated }, [generated])

  useEffect(() => () => {
    generationRun.current += 1
    uploadsRef.current.forEach(disposeUpload)
    generatedRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl))
  }, [])

  useEffect(() => {
    const runId = ++generationRun.current
    setGenerationError('')

    if (!uploads.length) {
      setGenerating(false)
      setGeneratedFingerprint('')
      setGenerated((current) => {
        current.forEach((item) => URL.revokeObjectURL(item.previewUrl))
        return []
      })
      return () => { generationRun.current += 1 }
    }

    setGenerating(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        const next: GeneratedDraft[] = []
        try {
          for (let index = 0; index < uploads.length; index += 1) {
            const upload = uploads[index]
            const rendered = await renderOrderProofWatermark(upload.decoded, watermarkLines, config)
            next.push({
              uploadId: upload.id,
              blob: rendered.blob,
              previewUrl: URL.createObjectURL(rendered.blob),
              width: rendered.width,
              height: rendered.height,
              fileName: orderProofDownloadName(carpoolId, index + 1),
            })
          }
          if (generationRun.current !== runId) {
            next.forEach((item) => URL.revokeObjectURL(item.previewUrl))
            return
          }
          setGenerated((current) => {
            current.forEach((item) => URL.revokeObjectURL(item.previewUrl))
            return next
          })
          setGeneratedFingerprint(fingerprint)
        } catch (error) {
          next.forEach((item) => URL.revokeObjectURL(item.previewUrl))
          if (generationRun.current !== runId) return
          setGenerationError(error instanceof OrderProofError ? error.message : '水印预览生成失败，请重试。')
        } finally {
          if (generationRun.current === runId) setGenerating(false)
        }
      })()
    }, 240)

    return () => {
      window.clearTimeout(timer)
      generationRun.current += 1
    }
  }, [carpoolId, config, fingerprint, uploads, watermarkLines])

  const pickImages = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (!files.length) return

    setSelecting(true)
    setUploadError('')
    const accepted: UploadDraft[] = []
    const errors: string[] = []

    for (const file of files) {
      try {
        validateOrderProofFile(file)
        const decoded = await decodeOrderProofImage(file)
        accepted.push({
          id: localId('upload'),
          fileName: file.name,
          originalBytes: file.size,
          sourcePreviewUrl: URL.createObjectURL(file),
          decoded,
        })
      } catch (error) {
        const message = error instanceof OrderProofError ? error.message : '图片处理失败。'
        errors.push(`${file.name}：${message}`)
      }
    }

    if (accepted.length) {
      setUploads((current) => [...current, ...accepted])
      showToast(`已加入 ${accepted.length} 张订单截图。`, 'success')
    }
    if (errors.length) {
      const message = errors.join('；')
      setUploadError(message)
      showToast(errors[0], 'error')
    }
    setSelecting(false)
  }

  const removeUpload = (id: string) => {
    setUploads((current) => {
      const target = current.find((item) => item.id === id)
      if (target) disposeUpload(target)
      return current.filter((item) => item.id !== id)
    })
    setGeneratedFingerprint('')
  }

  const publish = async () => {
    if (!previewsCurrent || generating) {
      showToast('请等待所有水印预览生成完成。', 'error')
      return
    }

    setPublishing(true)
    const batchId = localId('batch')
    const storedImages = generated.map((item, index) => {
      const storageKey = `order-proof/${carpoolId}/${batchId}/${index + 1}`
      return {
        storageKey,
        blob: item.blob,
        metadata: {
          id: localId('proof-image'),
          storageKey,
          fileName: item.fileName,
          width: item.width,
          height: item.height,
          size: item.blob.size,
          type: 'image/png' as const,
        },
      }
    })
    let blobsSaved = false

    try {
      await saveProofImageBlobs(storedImages.map(({ storageKey, blob }) => ({ storageKey, blob })))
      blobsSaved = true
      const result = publishOrderProof(carpoolId, {
        watermarkedImages: storedImages.map((item) => item.metadata),
        customText,
        watermarkConfig: config,
      })
      if (!result.ok) {
        await safelyDelete(storedImages.map((item) => item.storageKey))
        showToast(result.message, 'error')
        return
      }

      const oldKeys = existingProof?.watermarkedImages?.map((item) => item.storageKey) ?? []
      if (oldKeys.length) {
        try {
          await deleteProofImageBlobs(oldKeys)
        } catch (error) {
          console.warn('[拼到啦] 旧凭证图片清理失败。', error)
        }
      }
      showToast(result.message, 'success')
      onPublished()
    } catch (error) {
      if (blobsSaved) await safelyDelete(storedImages.map((item) => item.storageKey))
      const message = error instanceof ProofStorageError || error instanceof OrderProofError
        ? error.message
        : '凭证发布失败，请保留当前编辑内容并重试。'
      showToast(message, 'error')
    } finally {
      setPublishing(false)
    }
  }

  return (
    <div data-testid="order-proof-editor">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-ink">{existingProof ? '制作替换版本' : '制作下单凭证'}</h3>
          <p className="mt-1 text-xs leading-5 text-muted">同一笔订单可上传多张截图，发布时会作为一组凭证保存。</p>
        </div>
        {onCancel && <Button size="sm" variant="ghost" onClick={onCancel}>取消替换</Button>}
      </div>

      <div className="mt-5 space-y-6">
        <section aria-labelledby="proof-upload-title">
          <div className="mb-2 flex items-center justify-between gap-3">
            <h4 id="proof-upload-title" className="text-sm font-bold text-ink">1. 上传订单截图</h4>
            <span className="text-[11px] font-medium text-muted">已选 {uploads.length} 张</span>
          </div>
          <label className={cn(
            'flex min-h-32 cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-5 py-6 text-center transition focus-within:ring-4 focus-within:ring-sage/50',
            selecting ? 'cursor-wait border-sage/40 bg-sageSoft' : 'border-linen bg-cream/70 hover:border-sage/40 hover:bg-sageSoft/60',
          )}>
            <span className="grid h-9 w-9 place-items-center rounded-xl border border-sage/30 bg-white text-lg font-semibold text-primary" aria-hidden="true">＋</span>
            <span className="mt-3 text-sm font-bold text-ink">{selecting ? '正在读取图片…' : '选择一张或多张图片'}</span>
            <span className="mt-1 text-[11px] leading-5 text-muted">JPG、JPEG、PNG、WebP · 单张不超过 10 MB</span>
            <input
              type="file"
              accept={ORDER_PROOF_ACCEPT}
              multiple
              disabled={selecting || publishing}
              className="sr-only"
              onChange={(event) => { void pickImages(event) }}
            />
          </label>
          <p className="mt-3 rounded-xl border border-sage/25 bg-sageSoft/60 px-4 py-3 text-xs leading-5 text-sageDeep">
            请确保截图包含购买商品清单、下单时间及订单编号。收件人姓名、电话号码、详细地址等个人信息可提前遮挡。
          </p>
          {uploadError && <p className="mt-2 text-xs leading-5 text-danger" role="alert">{uploadError}</p>}

          {uploads.length > 0 && (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {uploads.map((item, index) => (
                <div key={item.id} className="flex min-w-0 items-center gap-3 rounded-xl border border-linen bg-white p-2.5">
                  <img src={item.sourcePreviewUrl} alt={`原始截图 ${index + 1} 预览`} className="h-16 w-16 flex-none rounded-lg border border-linen bg-cream object-contain" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-bold text-ink">{item.fileName}</p>
                    <p className="mt-1 text-[11px] text-muted">{item.decoded.width} × {item.decoded.height} · {formatFileSize(item.originalBytes)}</p>
                  </div>
                  <Button size="sm" variant="ghost" disabled={publishing} aria-label={`删除 ${item.fileName}`} onClick={() => removeUpload(item.id)}>删除</Button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="proof-watermark-title">
          <h4 id="proof-watermark-title" className="text-sm font-bold text-ink">2. 设置水印</h4>
          <div className="mt-3 grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-linen bg-cream/70 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-bold text-ink">默认内容</p>
                <span className="rounded-full bg-linen/70 px-2 py-0.5 text-[10px] font-bold text-muted">不可删除</span>
              </div>
              <div className="mt-3 whitespace-pre-line rounded-xl bg-white px-4 py-3 font-semibold leading-[1.7] text-ink shadow-sm">
                {ownerNickname}{'\n'}拼到啦{'\n'}{carpoolId}
              </div>
              <p className="mt-2 text-[11px] leading-5 text-muted">固定读取本车真实车主昵称和拼车编号，并保持三行显示。</p>
            </div>

            <label className="block rounded-xl border border-linen bg-white p-4">
              <span className="flex items-center justify-between gap-3">
                <span className="text-xs font-bold text-ink">自定义补充内容</span>
                <span className="text-[10px] font-medium text-muted">{customLineCount} / 3 行</span>
              </span>
              <textarea
                className={`${textareaClass} mt-3 min-h-28`}
                value={customText}
                disabled={publishing}
                onChange={(event) => setCustomText(limitCustomWatermarkText(event.target.value))}
                placeholder={'例如：\n仅供本次拼车使用'}
                aria-describedby="custom-watermark-help"
              />
              <span id="custom-watermark-help" className="mt-2 block text-[11px] leading-5 text-muted">非必填，最多 3 行、每行最多 30 个字符，只会追加在默认三行下方。</span>
            </label>
          </div>

          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <RangeControl
              label="透明度"
              value={Math.round(config.opacity * 100)}
              min={10}
              max={60}
              step={5}
              suffix="%"
              disabled={publishing}
              onChange={(value) => setConfig((current) => ({ ...current, opacity: value / 100 }))}
            />
            <RangeControl
              label="字体大小"
              value={config.fontSize}
              min={18}
              max={64}
              step={2}
              suffix=" px 基准"
              disabled={publishing}
              onChange={(value) => setConfig((current) => ({ ...current, fontSize: value }))}
            />
          </div>
          <p className="mt-2 text-[11px] leading-5 text-muted">水印固定以 -25° 深灰色斜向平铺；实际字号会按每张图片尺寸自适应。</p>
        </section>

        <section aria-labelledby="proof-preview-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h4 id="proof-preview-title" className="text-sm font-bold text-ink">3. 实时水印预览</h4>
            {generating && <span className="text-[11px] font-medium text-primary" role="status">正在更新预览…</span>}
          </div>
          {generationError && <p className="mt-2 text-xs leading-5 text-danger" role="alert">{generationError}</p>}

          {!uploads.length ? (
            <div className="mt-3 rounded-xl border border-dashed border-linen px-5 py-10 text-center text-xs leading-5 text-muted">
              上传订单截图后，这里会显示实际写入图片像素的水印效果。
            </div>
          ) : generated.length ? (
            <div className={cn('mt-3 grid gap-4 sm:grid-cols-2', !previewsCurrent && 'opacity-60')} aria-busy={generating}>
              {generated.map((item, index) => (
                <article key={item.uploadId} className="overflow-hidden rounded-2xl border border-linen bg-cream">
                  <div className="flex min-h-56 items-center justify-center bg-linen/70 p-3">
                    <img src={item.previewUrl} alt={`第 ${index + 1} 张带水印凭证预览`} className="max-h-[420px] w-full object-contain" />
                  </div>
                  <div className="flex items-center justify-between gap-3 border-t border-linen bg-white px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-ink">凭证 {index + 1}</p>
                      <p className="mt-0.5 text-[10px] text-muted">{item.width} × {item.height} PNG</p>
                    </div>
                    <Button size="sm" variant="secondary" disabled={!previewsCurrent || publishing} onClick={() => downloadBlob(item.blob, item.fileName)}>
                      下载水印图
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="mt-3 rounded-xl border border-linen bg-cream px-5 py-10 text-center text-xs text-muted" aria-busy="true">正在生成实际水印图片…</div>
          )}
        </section>
      </div>

      <div className="mt-6 flex flex-col-reverse gap-3 border-t border-linen pt-5 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[11px] leading-5 text-muted">下载不会自动发布；点击确认发布后，本车车员才能查看。</p>
        <div className="flex gap-2 sm:justify-end">
          {onCancel && <Button variant="ghost" disabled={publishing} onClick={onCancel}>取消</Button>}
          <Button loading={publishing} disabled={!previewsCurrent || generating || selecting} onClick={() => { void publish() }}>
            {existingProof ? '确认替换并发布' : '确认发布'}
          </Button>
        </div>
      </div>
    </div>
  )
}

function PublishedProofGallery({ proof }: { proof: PurchaseVoucher }) {
  const images = proof.watermarkedImages ?? []
  const [loaded, setLoaded] = useState<Array<{ storageKey: string; url?: string; error?: string }>>([])
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)

  useEffect(() => {
    let active = true
    const urls: string[] = []
    setLoaded([])

    void Promise.all(images.map(async (image) => {
      try {
        const blob = await loadProofImageBlob(image.storageKey)
        if (!blob) return { storageKey: image.storageKey, error: '图片未在当前设备找到' }
        const url = URL.createObjectURL(blob)
        urls.push(url)
        if (!active) URL.revokeObjectURL(url)
        return { storageKey: image.storageKey, url }
      } catch (error) {
        return {
          storageKey: image.storageKey,
          error: error instanceof ProofStorageError ? error.message : '图片读取失败',
        }
      }
    })).then((result) => {
      if (active) setLoaded(result)
    })

    return () => {
      active = false
      urls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [proof.id, proof.publishedAt])

  const selected = selectedIndex === null ? undefined : loaded[selectedIndex]

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-ink">本次订单共 {images.length} 张凭证</p>
          <p className="mt-1 text-[11px] text-muted">发布于 {formatFullDateTime(proof.publishedAt ?? proof.createdAt)}</p>
        </div>
        <span className="text-[11px] font-medium text-muted">点击图片放大查看</span>
      </div>

      {!loaded.length && images.length > 0 ? (
        <div className="mt-4 rounded-xl bg-cream px-4 py-8 text-center text-xs text-muted" role="status">正在读取已发布凭证…</div>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {images.map((image, index) => {
            const item = loaded[index]
            return item?.url ? (
              <button
                key={image.id}
                type="button"
                onClick={() => setSelectedIndex(index)}
                className="group overflow-hidden rounded-xl border border-linen bg-cream text-left transition hover:border-sage/40 hover:shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/60"
                aria-label={`放大查看第 ${index + 1} 张下单凭证`}
              >
                <span className="flex aspect-[4/3] items-center justify-center overflow-hidden bg-linen p-2">
                  <img src={item.url} alt={`第 ${index + 1} 张下单凭证`} className="h-full w-full object-contain transition duration-200 group-hover:scale-[1.02]" />
                </span>
                <span className="flex items-center justify-between gap-2 border-t border-linen bg-white px-3 py-2">
                  <span className="text-xs font-bold text-ink">凭证 {index + 1}</span>
                  <span className="text-[10px] text-muted">{image.width} × {image.height}</span>
                </span>
              </button>
            ) : (
              <div key={image.id} className="flex aspect-[4/3] flex-col items-center justify-center rounded-xl border border-dashed border-linen bg-cream px-3 text-center">
                <p className="text-xs font-bold text-ink">凭证 {index + 1}</p>
                <p className="mt-1 text-[10px] leading-4 text-danger">{item?.error ?? '正在读取…'}</p>
              </div>
            )
          })}
        </div>
      )}

      {selected?.url && selectedIndex !== null && (
        <ProofLightbox
          url={selected.url}
          alt={`第 ${selectedIndex + 1} 张下单凭证大图`}
          label={`凭证 ${selectedIndex + 1} / ${images.length}`}
          onClose={() => setSelectedIndex(null)}
        />
      )}
    </div>
  )
}

function ProofLightbox({ url, alt, label, onClose }: { url: string; alt: string; label: string; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-ink/80 p-3 backdrop-blur-sm sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="modal-enter flex max-h-full w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-white shadow-float">
        <div className="flex items-center justify-between gap-3 border-b border-linen px-4 py-3">
          <p className="text-sm font-bold text-ink">{label}</p>
          <Button size="sm" variant="ghost" onClick={onClose}>关闭</Button>
        </div>
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-linen p-3 sm:p-5">
          <img src={url} alt={alt} className="max-h-[calc(100vh-8rem)] max-w-full object-contain" />
        </div>
      </div>
    </div>
  )
}

function RangeControl({
  label,
  value,
  min,
  max,
  step,
  suffix,
  disabled,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  suffix: string
  disabled?: boolean
  onChange: (value: number) => void
}) {
  return (
    <label className="rounded-xl border border-linen bg-white p-4">
      <span className="flex items-center justify-between gap-3">
        <span className="text-xs font-bold text-ink">{label}</span>
        <output className="text-xs font-bold text-sageDeep">{value}{suffix}</output>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-4 h-2 w-full cursor-pointer appearance-none rounded-full bg-linen accent-sageDeep disabled:cursor-not-allowed disabled:opacity-50"
      />
    </label>
  )
}

function disposeUpload(upload: UploadDraft) {
  upload.decoded.dispose()
  URL.revokeObjectURL(upload.sourcePreviewUrl)
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

async function safelyDelete(storageKeys: string[]) {
  try {
    await deleteProofImageBlobs(storageKeys)
  } catch (error) {
    console.warn('[拼到啦] 未发布凭证图片清理失败。', error)
  }
}

function localId(prefix: string) {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  return `${prefix}-${random}`
}

function formatFileSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
