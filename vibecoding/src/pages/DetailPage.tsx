import { useEffect, useMemo, useState } from 'react'
import { OrderProofSection } from '../components/order-proof/OrderProofSection'
import { Avatar, Button, Card, EmptyState, InfoRow, ProgressBar, StatusBadge, inputClass } from '../components/UI'
import { useToast } from '../components/Toast'
import { useAppStore } from '../store'
import { formatFullDateTime, internationalStatusText, money, navigate } from '../utils'
import { getInternationalShipment } from '../lib/logistics'
import { eventOf, groupOf, productsOf } from '../lib/catalog'
import { guaranteeText, isFulfilledPhase, purchaseModeOf, purchaseModeText } from '../lib/share'
import { recruitmentStateOf, validOccupancyOf } from '../lib/recruitOps'
import { formatCents } from '../lib/money'

/**
 * V2.0 拼车详情：左右双栏。
 * 左侧展示车主信息、车次进度、商品列表、招募规则、费用说明与物流信息；
 * 右侧为车员选购区（动态选商品+成员+数量）。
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
  const [selectedProductId, setSelectedProductId] = useState<string>('')
  const [selectedMember, setSelectedMember] = useState<string>('')
  const [claimQuantity, setClaimQuantity] = useState<number>(1)
  const [claimSubmitting, setClaimSubmitting] = useState(false)

  useEffect(() => {
    setSelectedProductId('')
    setSelectedMember('')
    setClaimQuantity(1)
  }, [carpoolId, currentUser.id])

  const openProducts = carpool?.openProducts ?? []
  const selectedProduct = openProducts.find((def) => def.productId === selectedProductId)

  // 整车余量（件数）
  const totalCapacity = mode === 'single' ? (carpool?.maxPackageItems ?? 0) : 0
  const remainingCapacity = Math.max(0, totalCapacity - occupancy.totalSlots)

  // 同商品已占位件数（含车主自购 + 已付款车员）
  const occupiedByProduct = (productId: string) => carpool?.positions.filter((slot) => {
    if (!slot.occupantId) return false
    const g = (carpool?.shareGroups ?? []).find((grp) => grp.slotIds.includes(slot.id))
    return g?.productId === productId
  }).length ?? 0

  // per_order_limit 剩余可定件数
  const perOrderRemaining = (productId: string) => {
    const def = openProducts.find((item) => item.productId === productId)
    if (!def) return null
    if (def.perOrderLimit === null || def.perOrderLimit === undefined || def.perOrderLimit <= 0) return null
    if (def.limitScope === 'per_parcel') return null // 每包限购不硬拦截
    const occupied = occupiedByProduct(productId)
    return Math.max(0, Math.floor(def.perOrderLimit) - occupied)
  }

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

  const handleDynamicClaim = () => {
    if (!selectedProduct) {
      showToast('请先选择要认领的商品。', 'error')
      return
    }
    if (selectedProduct.members.length > 0 && !selectedMember) {
      showToast('该商品需要选择一个成员款式。', 'error')
      return
    }
    const qty = Math.max(1, Math.floor(claimQuantity))
    if (!Number.isInteger(qty) || qty <= 0) {
      showToast('认领数量必须是大于 0 的整数。', 'error')
      return
    }
    // 余量校验
    if (remainingCapacity < qty) {
      showToast(`整车包裹只剩 ${remainingCapacity} 件容量，请减少数量。`, 'error')
      return
    }
    // per_order 校验
    const perLimit = perOrderRemaining(selectedProduct.productId)
    if (perLimit !== null && qty > perLimit) {
      showToast(`该商品每单限 ${selectedProduct.perOrderLimit} 件，当前剩余可定 ${perLimit} 件。`, 'error')
      return
    }
    setClaimSubmitting(true)
    const result = dynamicClaim(carpool.id, {
      productId: selectedProduct.productId,
      member: selectedProduct.members.length > 0 ? selectedMember : undefined,
      quantity: qty,
    })
    setClaimSubmitting(false)
    if (!result.ok) {
      showToast(result.message, 'error')
      return
    }
    showToast(result.message, 'success')
    setSelectedProductId('')
    setSelectedMember('')
    setClaimQuantity(1)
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
                  setSelectedMember(def.members.length > 0 ? def.members[0] : '')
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
                <p className="mb-1.5 text-xs font-semibold text-ink">选择成员款式</p>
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
              onClick={handleDynamicClaim}
              disabled={!perm.canJoin}
            >
              {perm.canJoin ? '确认认领并模拟付款' : '信誉分不足，暂时无法购买'}
            </Button>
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

          {/* 车员端动态选购区（替代旧的固定 slot 列表） */}
          {recruiting && !isOwner && openProducts.length > 0 && (
            <Card className="p-5 sm:p-7">
              <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="font-serif text-sm italic text-sageDeep">Open Products</p>
                  <h2 className="mt-2 font-serif text-xl font-semibold tracking-tight text-bark">开放商品与选购</h2>
                </div>
                <p className="text-xs text-muted">
                  {mode === 'single' ? `整车还可容纳 ${remainingCapacity} 件` : `当前还有 ${Math.max(0, state.openSlots - state.occupiedSlots)} 个成员位置可认领`}
                </p>
              </div>
              {renderOpenProductPicker()}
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
