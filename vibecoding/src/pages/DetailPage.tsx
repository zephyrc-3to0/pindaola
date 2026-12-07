import { useEffect, useMemo, useState } from 'react'
import { OrderProofSection } from '../components/order-proof/OrderProofSection'
import { Avatar, Button, Card, EmptyState, InfoRow, ProgressBar, StatusBadge, inputClass } from '../components/UI'
import { useToast } from '../components/Toast'
import { useAppStore } from '../store'
import { formatFullDateTime, internationalStatusText, money, navigate } from '../utils'
import { getInternationalShipment } from '../lib/logistics'
import { eventOf, groupOf, productsOf } from '../lib/catalog'
import { guaranteeText, isFulfilledPhase, isReservationAlive, purchaseModeOf, purchaseModeText } from '../lib/share'
import { recruitmentStateOf, validOccupancyOf } from '../lib/recruitOps'
import { formatCents } from '../lib/money'

/**
 * V2.0 拼车详情：左右双栏。
 * 左侧展示车主信息、车次进度、商品列表、招募规则、费用说明与物流信息；
 * 右侧为车员选购区：
 * - 动态开放商品（openProducts）：选商品 + 成员款式（如指定款）+ 数量；
 * - 固定 slot（历史车 / 凑套位置）：直接勾选 slot 后走原「选份额 → 确认页」流程。
 */
export function DetailPage({ carpoolId }: { carpoolId: string }) {
  const { data, currentUser, permissions, confirmRuleChange, ownerSelfPurchase, dynamicClaim } = useAppStore()
  const showToast = useToast()
  const carpool = data.carpools.find((item) => item.id === carpoolId)
  const perm = permissions

  const owner = carpool ? data.users.find((user) => user.id === carpool.ownerId) : undefined
  const event = eventOf(data, carpool?.eventId)
  const group = groupOf(data, carpool?.groupId)
  const state = useMemo(() => recruitmentStateOf(data, carpoolId), [data, carpoolId])
  const occupancy = useMemo(() => validOccupancyOf(data, carpoolId), [data, carpoolId])
  const chat = data.chats.find((item) => item.carpoolId === carpoolId)
  const shipment = getInternationalShipment(data, carpoolId)
  const isOwner = carpool?.ownerId === currentUser.id
  const userSlots = carpool?.positions.filter((slot) => slot.occupantId === currentUser.id) ?? []
  const isParticipant = userSlots.length > 0 && !isOwner
  const mode = purchaseModeOf(carpool)
  const pendingChange = carpool?.pendingRuleChange
  const needsRuleConsent = Boolean(
    pendingChange
    && pendingChange.status === 'pending'
    && pendingChange.requiredUserIds.includes(currentUser.id)
    && !pendingChange.confirmedUserIds.includes(currentUser.id),
  )

  // 车员端动态选购状态
  // 成员选择初始留空（undefined/''）：车员必须主动点选一个成员才能提交。
  const [selectedProductId, setSelectedProductId] = useState<string>('')
  const [selectedMember, setSelectedMember] = useState<string>('')
  const [claimQuantity, setClaimQuantity] = useState<number>(1)
  const [claimSubmitting, setClaimSubmitting] = useState(false)
  // 确认模态框：所有动态商品（无论有无成员）在模拟付款前都先弹确认弹窗，
  // 展示商品名、数量、费用与规则，勾选「同意规则」后才调用 dynamicClaim。
  const [claimConfirmVisible, setClaimConfirmVisible] = useState(false)
  const [claimAgreed, setClaimAgreed] = useState(false)

  // 旧「勾选 slot」选购状态（历史车 / 凑套位置入口）
  const [selectedSlots, setSelectedSlots] = useState<string[]>([])

  useEffect(() => {
    setSelectedProductId('')
    setSelectedMember('')
    setClaimQuantity(1)
    setClaimConfirmVisible(false)
    setClaimAgreed(false)
    setSelectedSlots([])
  }, [carpoolId, currentUser.id])

  const openProducts = carpool?.openProducts ?? []
  const selectedProduct = openProducts.find((def) => def.productId === selectedProductId)

  // 整车余量（件数）
  const totalCapacity = carpool?.maxPackageItems ?? 0
  const remainingCapacity = Math.max(0, totalCapacity - occupancy.totalSlots)

  // 同商品已占位件数（含车主自购 + 已付款车员）
  const occupiedByProduct = (productId: string) => carpool?.positions.filter((slot) => {
    if (!slot.occupantId) return false
    const g = (carpool?.shareGroups ?? []).find((grp) => grp.slotIds.includes(slot.id))
    return g?.productId === productId
  }).length ?? 0

  // per_order_limit 剩余可定件数（仅 limitScope === 'per_order' 才显示硬剩余）
  const perOrderRemaining = (productId: string) => {
    const def = openProducts.find((item) => item.productId === productId)
    if (!def) return null
    if (def.perOrderLimit === null || def.perOrderLimit === undefined || def.perOrderLimit <= 0) return null
    if (def.limitScope !== 'per_order') return null // 非 per_order 作用域不硬拦截
    const occupied = occupiedByProduct(productId)
    return Math.max(0, Math.floor(def.perOrderLimit) - occupied)
  }

  // ---------- 固定 slot 入口（历史车 / 凑套位置） ----------
  // 只要「车员有未占 slot 可领」的分组存在，就展示固定 slot 认领卡片。
  // - 历史车（openProducts 为空但 positions 已有预生成 slot）：全部 slot 都属于 claimableGroups；
  // - 凑套位置（bundleOpenItems 展开的 slot）：属于 claimableGroups；
  // - 混合车（openProducts + 凑套并存）：凑套位置仍走此入口，开放商品走 openProducts 入口；
  // - 动态开放商品的空占位 group（初始 slotIds 为空）自动被 freeSlots.length 过滤掉。
  const claimableGroups = useMemo(() => {
    if (!carpool) return []
    return (carpool.shareGroups ?? []).filter((group) => {
      const slots = carpool.positions.filter((slot) => group.slotIds.includes(slot.id))
      return slots.some((slot) => !slot.occupantId)
    })
  }, [carpool])
  const hasFixedSlotsToClaim = claimableGroups.length > 0

  if (!carpool || !owner) {
    return <EmptyState title="没有找到这辆拼车" description="它可能已经被移除，返回活动广场查看其他正在招募的车次。" action={<Button onClick={() => navigate('/')}>返回拼车广场</Button>} />
  }

  const recruiting = carpool.status === 'recruiting' && !state.mustFail

  const handleRuleConsent = (approve: boolean) => {
    const result = confirmRuleChange(carpool.id, approve)
    showToast(result.message, result.ok ? 'success' : 'error')
  }

  const handleSelfPurchase = (groupId: string, quantity: number) => {
    const result = ownerSelfPurchase(carpool.id, groupId, quantity)
    showToast(result.message, result.ok ? 'success' : 'error')
    return result
  }

  /**
   * 动态认领前的校验（模态框展示前先跑一次）。
   * 通过则返回 { ok: true, qty }；失败返回 { ok: false }。
   */
  const validateDynamicClaim = (): { ok: true; qty: number } | { ok: false } => {
    if (!selectedProduct) {
      showToast('请先选择要认领的商品。', 'error')
      return { ok: false }
    }
    if (selectedProduct.members.length > 0 && !selectedMember) {
      showToast('请先选择成员。', 'error')
      return { ok: false }
    }
    const qty = Math.max(1, Math.floor(claimQuantity))
    if (!Number.isInteger(qty) || qty <= 0) {
      showToast('认领数量必须是大于 0 的整数。', 'error')
      return { ok: false }
    }
    if (remainingCapacity < qty) {
      showToast(`整车包裹只剩 ${remainingCapacity} 件容量，请减少数量。`, 'error')
      return { ok: false }
    }
    const perLimit = perOrderRemaining(selectedProduct.productId)
    if (perLimit !== null && qty > perLimit) {
      showToast(`该商品每单限 ${selectedProduct.perOrderLimit} 件，当前剩余可定 ${perLimit} 件。`, 'error')
      return { ok: false }
    }
    return { ok: true, qty }
  }

  /**
   * 提交动态认领：
   * - 所有动态商品（无论有无成员款式）在模拟付款前都先弹确认模态框；
   * - 模态框内勾选「同意规则」后才调用 dynamicClaim 完成预留 + 模拟付款。
   * - 无成员的按件商品也复用同一确认弹窗，不跳转 ConfirmPage。
   */
  const handleDynamicClaimSubmit = () => {
    const validated = validateDynamicClaim()
    if (!validated.ok) return
    // 所有动态商品统一走确认模态框（含按件商品）
    setClaimAgreed(false)
    setClaimConfirmVisible(true)
  }

  const submitDynamicClaim = (qty: number) => {
    if (!selectedProduct) return
    setClaimSubmitting(true)
    const result = dynamicClaim(carpool.id, {
      productId: selectedProduct.productId,
      member: selectedProduct.members.length > 0 ? selectedMember : undefined,
      quantity: qty,
    })
    setClaimSubmitting(false)
    setClaimConfirmVisible(false)
    if (!result.ok) {
      showToast(result.message, 'error')
      return
    }
    showToast(result.message, 'success')
    setSelectedProductId('')
    setSelectedMember('')
    setClaimQuantity(1)
  }

  // ---------- 固定 slot 入口（历史车 / 凑套位置） ----------
  // 与 600ac9a 之前的 DetailPage 行为一致：车员在历史车 / 凑套位置卡片上勾选 slot，
  // 然后跳到 ConfirmPage 走「选份额 → 确认 → 模拟付款」原流程。
  const toggleSlot = (slotId: string) => {
    if (!carpool) return
    const slot = carpool.positions.find((item) => item.id === slotId)
    if (!slot || slot.occupantId || !recruiting) return
    if (slot.reservation && slot.reservation.userId !== currentUser.id) return
    if (slot.reservation && isReservationAlive(slot)) {
      setSelectedSlots((current) => current.filter((id) => id !== slotId))
      return
    }
    if (isOwner) {
      showToast('车主自购不经过模拟付款，请使用商品下方的“补充自购”。', 'error')
      return
    }
    const remaining = remainingCapacity
    if (selectedSlots.length >= Math.max(0, remaining) && remaining > 0) {
      showToast(`本车剩余包裹容量 ${remaining} 件，请减少选择数量。`, 'error')
      return
    }
    setSelectedSlots((current) => (
      current.includes(slotId) ? current.filter((id) => id !== slotId) : [...current, slotId]
    ))
  }

  const goToConfirm = () => {
    if (!selectedSlots.length) {
      showToast('请先选择需要购买的份额。', 'error')
      return
    }
    navigate(`/confirm/${carpool.id}?slots=${encodeURIComponent(selectedSlots.join(','))}`)
  }

  const memberList = carpool.positions.filter((slot) => slot.occupantId && slot.occupantId !== carpool.ownerId)
  const riders = [...new Set(memberList.map((slot) => slot.occupantId!))]

  // 渲染开放商品列表（车员端选购区）
  const renderOpenProductPicker = () => {
    if (!openProducts.length) return null
    return (
      <div className="space-y-4">
        <p className="text-xs font-semibold text-sageDeep">选择开放商品 + 成员款式 + 数量</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {openProducts.map((def) => {
            const isSelected = selectedProductId === def.productId
            const occupied = occupiedByProduct(def.productId)
            const perLimit = perOrderRemaining(def.productId)
            const remaining = Math.min(remainingCapacity, perLimit ?? remainingCapacity)
            return (
              <button
                key={def.productId}
                type="button"
                onClick={() => {
                  setSelectedProductId(def.productId)
                  // 成员选择初始留空：车员必须主动点选一个成员才提交，不再默认选中第一个
                  setSelectedMember('')
                }}
                aria-pressed={isSelected}
                className={`rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60 ${
                  isSelected
                    ? 'border-bark bg-bark text-cream shadow-button'
                    : 'border-linen bg-white text-ink hover:border-sage/40 hover:shadow-card'
                }`}
              >
                <p className="truncate text-sm font-bold">{def.name} · {def.spec}</p>
                <p className={`mt-1 text-[11px] ${isSelected ? 'text-cream/80' : 'text-muted'}`}>
                  {money(def.riderPrice)} / 件 · 已占 {occupied} 件
                  {def.perOrderLimit !== null && <span> · 每单限 {def.perOrderLimit} 件</span>}
                </p>
                {remaining > 0 && (
                  <p className={`mt-0.5 text-[11px] ${isSelected ? 'text-cream/70' : 'text-sageDeep'}`}>
                    剩余可定 {remaining} 件
                  </p>
                )}
              </button>
            )
          })}
        </div>

        {selectedProduct && (
          <div className="rounded-xl border border-linen bg-cream p-4 space-y-3">
            <p className="text-sm font-bold text-ink">{selectedProduct.name} · {selectedProduct.spec}</p>

            {selectedProduct.members.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs font-semibold text-ink">
                  选择成员款式<span className="ml-1 text-muted font-normal">（未选）</span>
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {selectedProduct.members.map((member) => (
                    <button
                      key={member}
                      type="button"
                      onClick={() => setSelectedMember(member)}
                      aria-pressed={selectedMember === member}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                        selectedMember === member
                          ? 'border-sage bg-sageSoft text-primaryDark'
                          : 'border-linen bg-white text-muted hover:border-sage/40 hover:text-ink'
                      }`}
                    >
                      {member}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] text-muted">
                  必须主动点选一个成员款式才能提交认领。
                </p>
              </div>
            )}

            <div className="flex items-center gap-3">
              <span className="text-xs font-semibold text-ink">认领数量</span>
              <input
                className={`${inputClass} w-20`}
                value={claimQuantity}
                onChange={(e) => setClaimQuantity(Math.max(1, Math.floor(Number(e.target.value) || 1)))}
                type="number"
                min="1"
                max={Math.min(remainingCapacity, perOrderRemaining(selectedProduct.productId) ?? remainingCapacity)}
              />
              <span className="text-[11px] text-muted">
                剩余可定 {Math.min(remainingCapacity, perOrderRemaining(selectedProduct.productId) ?? remainingCapacity)} 件
              </span>
            </div>

            <Button
              size="lg"
              className="w-full"
              loading={claimSubmitting}
              onClick={handleDynamicClaimSubmit}
              disabled={!perm.canJoin}
            >
              {perm.canJoin
                ? '下一步：确认并模拟付款'
                : '信誉分不足，暂时无法购买'}
            </Button>
            <p className="text-[11px] leading-5 text-muted">
              所有动态商品都会先展示确认弹窗（商品名 / 数量 / 费用 / 规则），勾选「同意规则」后才模拟付款。
              {selectedProduct && selectedProduct.members.length > 0 && (
                <>指定款商品必须先主动点选一个成员款式。</>
              )}
            </p>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <button className="mb-5 inline-flex min-h-10 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-muted transition hover:bg-white hover:text-ink focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60" onClick={() => navigate(carpool.eventId ? `/event/${carpool.groupId}/${carpool.eventId}` : '/')}>
        <span aria-hidden="true">←</span> 返回活动广场
      </button>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="space-y-5">
          <Card className="overflow-hidden">
            <div className="relative border-b border-linen bg-detail px-5 py-7 sm:px-8 sm:py-9">
              <div className="hero-grid absolute inset-0 opacity-30" aria-hidden="true" />
              <div className="relative">
                <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <StatusBadge status={carpool.status} />
                    <span className="rounded-full border border-sage/30 bg-white px-2.5 py-1 text-xs font-semibold text-primaryDark">
                      {purchaseModeText[mode]}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-muted">{formatFullDateTime(carpool.deadline)} 截团</p>
                </div>
                {group && <p className="text-sm font-semibold text-sageDeep">{group.name} · {event?.name ?? carpool.eventName}</p>}
                <h1 className="mt-3 max-w-3xl text-balance font-serif text-3xl font-semibold leading-tight tracking-[-0.02em] text-bark sm:text-4xl">{carpool.title}</h1>
                <p className="mt-4 text-base text-muted">{carpool.productName}</p>
                <div className="mt-7 flex items-center gap-3 border-t border-linen/80 pt-5">
                  <Avatar user={owner} />
                  <button
                    onClick={() => navigate(`/user/${owner.id}`)}
                    className="rounded-lg text-left transition hover:text-primary focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60"
                  >
                    <p className="text-sm font-bold text-ink">{owner.nickname}</p>
                    <p className="mt-0.5 text-xs text-muted">
                      本车车主{owner.province ? ` · ${owner.province}` : ''} · 点击查看公开主页
                    </p>
                  </button>
                </div>
              </div>
            </div>
            <div className="grid gap-4 p-5 sm:grid-cols-3 sm:p-7">
              <Metric label="已认领" value={`${state.occupiedSlots} / ${state.openSlots} 份`} />
              <Metric label="有效金额" value={money(state.amountCents / 100)} />
              <Metric label="当前状态" value={state.hint} small />
            </div>
            <div className="px-5 pb-5 sm:px-7 sm:pb-7">
              <ProgressBar used={state.occupiedSlots} total={state.openSlots} />
            </div>
          </Card>

          {needsRuleConsent && pendingChange && (
            <Card className="border-warning/25 bg-warningSoft p-5 sm:p-6">
              <p className="font-serif text-sm italic text-warning">规则变更待确认</p>
              <h2 className="mt-2 font-serif font-semibold text-bark">车主修改了本车的拼车规则</h2>
              <p className="mt-2 text-sm leading-6 text-warning/90">
                这次修改会影响你已有订单的权益、价格或退款安排，需要你确认后才会生效。已下单的商品与价格不会被覆盖。
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button onClick={() => handleRuleConsent(true)}>确认这次变更</Button>
                <Button variant="danger" onClick={() => handleRuleConsent(false)}>驳回</Button>
              </div>
            </Card>
          )}

          {/* 车员端动态选购区（openProducts：选商品 + 成员 + 数量） */}
          {recruiting && !isOwner && openProducts.length > 0 && (
            <Card className="p-5 sm:p-7">
              <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="font-serif text-sm italic text-sageDeep">Open Products</p>
                  <h2 className="mt-2 font-serif text-xl font-semibold tracking-tight text-bark">开放商品与选购</h2>
                </div>
                <p className="text-xs text-muted">
                  {totalCapacity > 0
                    ? `整车还可容纳 ${remainingCapacity} 件`
                    : `当前还有 ${Math.max(0, state.openSlots - state.occupiedSlots)} 个成员位置可认领`}
                </p>
              </div>
              {renderOpenProductPicker()}
            </Card>
          )}

          {/* 历史车 / 凑套位置：车员勾选固定 slot 后走原「选份额 → 确认页」流程 */}
          {recruiting && !isOwner && hasFixedSlotsToClaim && (
            <Card className="p-5 sm:p-7">
              <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="font-serif text-sm italic text-sageDeep">Pick Slots</p>
                  <h2 className="mt-2 font-serif text-xl font-semibold tracking-tight text-bark">
                    {mode === 'bundle' ? '凑套位置认领' : '固定位置认领'}
                  </h2>
                </div>
                <p className="text-xs text-muted">
                  {totalCapacity > 0 ? `整车还可容纳 ${remainingCapacity} 件` : '未设整车件数上限'}
                </p>
              </div>

              <div className="space-y-4">
                {claimableGroups.map((groupItem) => {
                  const product = productsOf(data, carpool.eventId).find((item) => item.id === groupItem.productId)
                  const slots = carpool.positions.filter((slot) => groupItem.slotIds.includes(slot.id))
                  const freeSlots = slots.filter((slot) => !slot.occupantId)
                  if (!freeSlots.length) return null
                  return (
                    <div key={groupItem.id}>
                      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-ink">
                            {product ? `${product.name} · ${product.spec}` : groupItem.name}
                            {groupItem.member ? ` · ${groupItem.member}` : ''}
                          </p>
                          <p className="mt-0.5 text-[11px] text-muted">
                            {product?.category ?? '周边'} · {money(groupItem.price)} / 份
                          </p>
                        </div>
                        <span className="text-[11px] font-semibold text-muted">可认领 {freeSlots.length} 份</span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                        {slots.map((slot) => {
                          const occupant = slot.occupantId ? data.users.find((user) => user.id === slot.occupantId) : undefined
                          const isMine = slot.occupantId === currentUser.id
                          const reservedByOther = Boolean(slot.reservation && slot.reservation.userId !== currentUser.id && isReservationAlive(slot))
                          const isSelected = selectedSlots.includes(slot.id)
                          const disabled = Boolean(slot.occupantId || reservedByOther)
                          return (
                            <button
                              key={slot.id}
                              type="button"
                              disabled={disabled}
                              onClick={() => toggleSlot(slot.id)}
                              className={`relative min-h-[84px] rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60 ${
                                isSelected
                                  ? 'border-bark bg-bark text-cream shadow-button'
                                  : slot.occupantId
                                    ? isMine
                                      ? 'border-sage/40 bg-sageSoft text-sageDeep'
                                      : 'cursor-not-allowed border-linen bg-cream text-muted/60'
                                    : reservedByOther
                                      ? 'cursor-not-allowed border-warning/25 bg-warningSoft text-warning'
                                      : disabled
                                        ? 'cursor-not-allowed border-linen bg-white text-muted/60'
                                        : 'border-linen bg-white text-ink hover:border-sage/40 hover:shadow-card'
                              }`}
                            >
                              <span className="block truncate text-sm font-bold">{slot.label}</span>
                              <span className={`mt-2 block truncate text-[11px] ${isSelected ? 'text-cream/80' : isMine ? 'text-sageDeep' : 'text-muted'}`}>
                                {isSelected ? '已选择' : isMine ? '我的份额' : occupant ? `${occupant.nickname} 已占` : reservedByOther ? '他人预留中' : money(groupItem.price)}
                              </span>
                              {typeof slot.setIndex === 'number' && (
                                <span className="absolute left-2.5 top-2.5 rounded-full bg-white/75 px-1.5 py-0.5 text-[10px] font-bold text-primaryDark">
                                  第{slot.setIndex + 1}套
                                </span>
                              )}
                              {isSelected && (
                                <span className="absolute right-2.5 top-2.5 grid h-5 w-5 place-items-center rounded-full bg-white/20 text-[10px]">✓</span>
                              )}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>

              {selectedSlots.length > 0 && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sage/25 bg-sageSoft/60 px-4 py-3">
                  <p className="text-sm font-bold text-primaryDark">已选择 {selectedSlots.length} 份</p>
                  <Button size="lg" onClick={goToConfirm}>去确认页并模拟付款 →</Button>
                </div>
              )}
            </Card>
          )}

          {/* 已认领份额展示（历史订单 + 已付款车员） */}
          {(carpool.shareGroups?.length ?? 0) > 0 && (
            <Card className="p-5 sm:p-7">
              <div className="mb-5">
                <p className="font-serif text-sm italic text-sageDeep">Occupied Shares</p>
                <h2 className="mt-2 font-serif text-xl font-semibold tracking-tight text-bark">已认领份额</h2>
              </div>
              <div className="space-y-4">
                {(carpool.shareGroups ?? []).map((groupItem) => {
                  const product = productsOf(data, carpool.eventId).find((item) => item.id === groupItem.productId)
                  const slots = carpool.positions.filter((slot) => groupItem.slotIds.includes(slot.id))
                  if (!slots.length) return null
                  const occupied = slots.filter((slot) => slot.occupantId).length
                  return (
                    <div key={groupItem.id}>
                      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
                        <div>
                          <p className="text-sm font-bold text-ink">
                            {product ? `${product.name} · ${product.spec}` : groupItem.name}
                            {groupItem.member ? ` · ${groupItem.member}` : ''}
                          </p>
                          <p className="mt-0.5 text-[11px] text-muted">
                            {product?.category ?? '周边'} · {money(groupItem.price)} / 份
                          </p>
                        </div>
                        <span className="text-[11px] font-semibold text-muted">已认领 {occupied} / {slots.length} 份</span>
                      </div>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
                        {slots.map((slot) => {
                          const occupant = slot.occupantId ? data.users.find((user) => user.id === slot.occupantId) : undefined
                          const isMine = slot.occupantId === currentUser.id
                          const reservedByOther = Boolean(slot.reservation && slot.reservation.userId !== currentUser.id)
                          return (
                            <div
                              key={slot.id}
                              className={`relative min-h-[84px] rounded-xl border p-3 text-left ${
                                slot.occupantId
                                  ? isMine
                                    ? 'border-sage/40 bg-sageSoft text-sageDeep'
                                    : 'border-linen bg-cream text-muted/60'
                                  : reservedByOther
                                    ? 'border-warning/25 bg-warningSoft text-warning'
                                    : 'border-linen bg-white text-ink'
                              }`}
                            >
                              <span className="block truncate text-sm font-bold">{slot.label}</span>
                              <span className={`mt-2 block truncate text-[11px] ${isMine ? 'text-sageDeep' : 'text-muted'}`}>
                                {isMine ? '我的份额' : occupant ? `${occupant.nickname} 已占` : reservedByOther ? '他人预留中' : money(groupItem.price)}
                              </span>
                              {typeof slot.setIndex === 'number' && (
                                <span className="absolute left-2.5 top-2.5 rounded-full bg-white/75 px-1.5 py-0.5 text-[10px] font-bold text-primaryDark">
                                  第{slot.setIndex + 1}套
                                </span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )
                })}
              </div>

              {/* 车主发布后补充自购（仅凑套位置） */}
              {isOwner && recruiting && (carpool.shareGroups ?? []).filter((g) => g.kind === 'bundle').length > 0 && (
                <div className="mt-5 rounded-xl border border-sage/25 bg-sageSoft/60 px-3.5 py-2.5">
                  <p className="text-[11px] font-bold text-primaryDark">发布后补充自购 · 凑套位置</p>
                  <p className="mt-1 text-[11px] text-sageDeep/80">车主自购不经过模拟付款，直接占用剩余份额。</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(carpool.shareGroups ?? []).filter((g) => g.kind === 'bundle').map((g) => {
                      const freeSlots = carpool.positions.filter((slot) => g.slotIds.includes(slot.id) && !slot.occupantId)
                      if (!freeSlots.length) return null
                      return (
                        <div key={g.id} className="flex items-center gap-2">
                          <span className="text-[11px] text-muted">{g.name}</span>
                          <input
                            className="h-8 w-16 rounded-lg border border-linen bg-white px-2 text-sm text-ink outline-none focus:border-sage focus:ring-2 focus:ring-sage/25"
                            defaultValue={0}
                            min="0"
                            max={freeSlots.length}
                            type="number"
                            id={`held-${g.id}`}
                          />
                          <Button size="sm" variant="secondary" onClick={() => {
                            const input = document.getElementById(`held-${g.id}`) as HTMLInputElement | null
                            const quantity = Number(input?.value) || 0
                            if (quantity <= 0) {
                              showToast('请输入要补充自购的份数。', 'error')
                              return
                            }
                            const result = handleSelfPurchase(g.id, quantity)
                            if (result.ok && input) input.value = '0'
                          }}>补充自购</Button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </Card>
          )}

          <Card className="p-5 sm:p-7">
            <h2 className="font-serif text-xl font-semibold tracking-tight text-bark">拼车说明</h2>
            <p className="mt-4 whitespace-pre-wrap text-pretty text-sm leading-7 text-muted">{carpool.description}</p>
            <div className="my-6 h-px bg-cream" />
            <h3 className="font-serif font-semibold text-bark">招募规则</h3>
            <p className="mt-3 whitespace-pre-wrap text-pretty text-sm leading-7 text-muted">{carpool.rules}</p>
            <div className="my-6 h-px bg-cream" />
            <h3 className="font-serif font-semibold text-bark">未凑齐处理规则</h3>
            <p className="mt-3 whitespace-pre-wrap text-pretty text-sm leading-7 text-muted">{carpool.fallbackRule}</p>
          </Card>

          <Card className="p-5 sm:p-7">
            <h2 className="font-serif text-xl font-semibold tracking-tight text-bark">费用说明</h2>
            <div className="mt-4 space-y-2">
              <InfoRow label="整车国际运费">{formatCents(carpool.internationalFreightCents ?? 0)}</InfoRow>
              <InfoRow label="分摊方式">{mode === 'bundle' ? '按成员位置份数均摊' : '按商品件数均摊'}</InfoRow>
              <InfoRow label={guaranteeText.fullSetOrdered.label}>{carpool.guarantees?.fullSetOrdered ? '已承诺' : '未承诺'}</InfoRow>
              <InfoRow label={guaranteeText.memberDesign.label}>{carpool.guarantees?.memberDesign ? '已承诺' : '未承诺'}</InfoRow>
              {mode === 'single' && (
                <>
                  <InfoRow label="最低成团金额">{formatCents(carpool.minAmountCents ?? 0)}</InfoRow>
                  <InfoRow label="包裹最大件数">{carpool.maxPackageItems ?? 0} 件</InfoRow>
                </>
              )}
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">
              首次购买只支付商品款；国际运费在截团后按有效份数自动分摊并生成账单；国内打包费与国内运费在到货后另行结算。
            </p>
          </Card>

          <OrderProofSection carpoolId={carpool.id} />

          {isFulfilledPhase(carpool) && (
            <Card className="p-5 sm:p-7">
              <p className="font-serif text-sm italic text-sageDeep">Logistics</p>
              <h2 className="mt-2 font-serif text-xl font-semibold tracking-tight text-bark">国际物流</h2>
              <div className="mt-4 space-y-2">
                <InfoRow label="物流公司">{shipment?.carrier || '未录入'}</InfoRow>
                <InfoRow label="物流单号">{shipment?.trackingNumber || '未录入'}</InfoRow>
                <InfoRow label="当前状态">{shipment ? internationalStatusText[shipment.status] : '未录入'}</InfoRow>
              </div>
              <Button variant="secondary" className="mt-4" onClick={() => navigate(isOwner ? `/shipping/manage/${carpool.id}` : `/shipping/${carpool.id}`)}>
                {isOwner ? '管理物流' : '查看物流'}
              </Button>
            </Card>
          )}
        </div>

        <aside className="space-y-5 lg:sticky lg:top-24">
          <Card className="p-5">
            <h2 className="font-serif text-base font-semibold text-bark">车次概览</h2>
            <div className="mt-4 space-y-2">
              <InfoRow label="购买方式">{purchaseModeText[mode]}</InfoRow>
              <InfoRow label="已认领">{state.occupiedSlots} / {state.openSlots} 份</InfoRow>
              <InfoRow label="有效金额">{money(state.amountCents / 100)}</InfoRow>
              <InfoRow label="国际运费">{formatCents(carpool.internationalFreightCents ?? 0)}</InfoRow>
              <InfoRow label="截团时间">{formatFullDateTime(carpool.deadline)}</InfoRow>
              {carpool.expiredAt && <InfoRow label="招募截止于">{formatFullDateTime(carpool.expiredAt)}</InfoRow>}
              {carpool.cutAt && <InfoRow label="实际截团">{formatFullDateTime(carpool.cutAt)}</InfoRow>}
            </div>
            {recruiting && !isOwner && (
              <div className="mt-4 rounded-xl bg-cream p-3 text-[11px] leading-5 text-muted">
                {isParticipant
                  ? '你可以在截团前继续加购；每次付款保留一笔独立交易记录。'
                  : '选择开放商品与成员款式后直接提交，模拟付款成功后正式占位。'}
              </div>
            )}
            {!recruiting && (
              <div className="mt-3 rounded-xl bg-cream px-4 py-3 text-sm leading-6 text-muted">
                {carpool.status === 'expired' && '招募截止时间已到但尚未成团，正在等待车主选择延期或流团。'}
                {carpool.status === 'cut' && '本车已截团，不再接受新的购买。'}
                {carpool.status === 'purchasing' && '本车已进入采购履约阶段。'}
                {carpool.status === 'completed' && '本车已完成履约。'}
                {carpool.status === 'failed' && '本车已流团，购买的商品款会生成模拟退款记录。'}
              </div>
            )}
          </Card>

          {riders.length > 0 && (
            <Card className="p-5">
              <h2 className="font-serif text-base font-semibold text-bark">本车成员 <span className="text-muted">{riders.length}</span></h2>
              <div className="mt-3 space-y-2">
                {riders.map((userId) => {
                  const user = data.users.find((item) => item.id === userId)
                  if (!user) return null
                  const positions = carpool.positions.filter((slot) => slot.occupantId === userId).map((slot) => slot.label)
                  return (
                    <button
                      key={userId}
                      onClick={() => navigate(`/user/${user.id}`)}
                      className="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition hover:bg-cream focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/50"
                    >
                      <Avatar user={user} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-bold text-ink">{user.nickname}</span>
                        <span className="block truncate text-[11px] text-muted">{positions.join('、')}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            </Card>
          )}

          {chat && (
            <Button size="lg" className="w-full" onClick={() => navigate(`/chat/${chat.id}`)}>进入拼车群聊 <span aria-hidden="true">→</span></Button>
          )}
          {isOwner && (
            <Button variant="secondary" size="lg" className="w-full" onClick={() => navigate(`/manage/${carpool.id}`)}>管理我的车次</Button>
          )}
        </aside>
      </div>

      {/* 指定款动态认领确认模态框：展示商品名 / 成员 / 件数 / 费用 / 规则，勾选同意规则后才模拟付款 */}
      {claimConfirmVisible && selectedProduct && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-bark/50 px-4 py-8"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dynamic-claim-confirm-title"
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-cream p-6 shadow-card sm:p-8">
            <p className="font-serif text-sm italic text-sageDeep">Confirm Purchase</p>
            <h3 id="dynamic-claim-confirm-title" className="mt-2 font-serif text-2xl font-semibold tracking-tight text-bark">
              确认购买信息
            </h3>
            <p className="mt-3 text-sm leading-6 text-muted">
              付款成功后才会正式占位并生成有效订单；付款失败不会占用任何份额。首次购买只支付商品款。
            </p>

            <div className="mt-6 space-y-3 rounded-xl border border-linen bg-white p-4">
              <div className="flex items-baseline justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-ink">{selectedProduct.name} · {selectedProduct.spec}</p>
                  <p className="mt-1 text-[11px] text-muted">
                    成员款式：{selectedProduct.members.length > 0 ? selectedMember || '（未选择）' : '按件购买，无成员款式'}
                  </p>
                </div>
                <span className="flex-none text-sm font-semibold text-ink">{money(selectedProduct.riderPrice * claimQuantity)}</span>
              </div>
              <div className="grid gap-2 text-sm sm:grid-cols-2">
                <InfoRow label="数量">{claimQuantity} 件</InfoRow>
                <InfoRow label="单价">{money(selectedProduct.riderPrice)} / 件</InfoRow>
                <InfoRow label="商品款合计">{money(selectedProduct.riderPrice * claimQuantity)}</InfoRow>
                <InfoRow label="国际运费">{formatCents(carpool.internationalFreightCents ?? 0)}（整车，截团后按份数 AA）</InfoRow>
              </div>
            </div>

            <div className="mt-4 rounded-xl border border-sage/20 bg-sageSoft/70 px-4 py-3 text-xs leading-5 text-sageDeep">
              <p className="font-bold">国际运费后续 AA 提示</p>
              <p className="mt-1">
                整车国际运费在发车时确定，截团后按你的有效份数自动分摊并生成账单，届时再单独完成模拟支付。
                {mode === 'bundle' ? '整套凑套按成员位置份数均摊。' : '普通拼邮按商品件数均摊。'}
                车主自购部分同样参与分摊。
              </p>
            </div>

            <div className="mt-4 rounded-xl border border-linen bg-white p-4">
              <p className="font-serif text-sm font-semibold text-bark">招募与交易规则</p>
              <p className="mt-2 whitespace-pre-wrap text-xs leading-6 text-muted">{carpool.rules}</p>
              <div className="mt-3 rounded-xl bg-cream px-4 py-3">
                <p className="text-[11px] font-bold text-ink">未凑齐 / 未成团时的处理</p>
                <p className="mt-1 text-[11px] leading-5 text-muted">{carpool.fallbackRule}</p>
              </div>
            </div>

            <label className="mt-5 flex cursor-pointer items-start gap-3 rounded-xl border border-sage/30 bg-sageSoft/50 p-4">
              <input
                type="checkbox"
                checked={claimAgreed}
                onChange={(event) => setClaimAgreed(event.target.checked)}
                className="mt-0.5 h-5 w-5 flex-none rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
              />
              <span className="text-sm leading-6 text-ink">
                我已阅读并确认本次购买的商品名称规格、成员款式、数量、商品款合计、国际运费 AA 规则与招募交易规则（规则版本 v{carpool.rulesVersion ?? 1}）。
              </span>
            </label>

            <div className="mt-6 flex flex-wrap gap-3">
              <Button variant="secondary" className="flex-1" onClick={() => setClaimConfirmVisible(false)}>
                取消返回
              </Button>
              <Button
                size="lg"
                className="flex-1"
                loading={claimSubmitting}
                disabled={!claimAgreed}
                onClick={() => {
                  if (!claimAgreed) {
                    showToast('请先阅读并确认本次购买的商品、费用与交易规则。', 'error')
                    return
                  }
                  const validated = validateDynamicClaim()
                  if (!validated.ok) {
                    setClaimConfirmVisible(false)
                    return
                  }
                  submitDynamicClaim(validated.qty)
                }}
              >
                确认并完成模拟支付
              </Button>
            </div>
            <p className="mt-3 text-center text-[11px] leading-5 text-muted">
              付款成功后才正式占位并生成有效订单
            </p>
          </div>
        </div>
      )}
    </>
  )
}

function Metric({ label, value, small }: { label: string; value: string; small?: boolean }) {
  return (
    <div className="rounded-xl bg-cream px-4 py-3">
      <p className="text-[11px] font-medium text-muted">{label}</p>
      <p className={`mt-1 font-black tracking-tight text-ink ${small ? 'text-xs leading-5 text-left' : 'text-lg'}`}>{value}</p>
    </div>
  )
}
