import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Avatar, Button, Card, EmptyState, PageHeader, inputClass, textareaClass } from '../components/UI'
import { useToast } from '../components/Toast'
import { useAppStore } from '../store'
import type { EventProduct, PurchaseGuarantees, PurchaseMode } from '../types'
import { formatFullDateTime, money, navigate } from '../utils'
import { eventOf, groupOf, latestCutDeadline, lineupForProduct, lineupSourceOf, lineupSourceText, memberPriceOf, productsOf, type LineupSource } from '../lib/catalog'
import { guaranteeText, purchaseModeDescription, purchaseModeText } from '../lib/share'
import {
  BUNDLE_SETS_RANGE,
  bundlePositionKey,
  bundlePositionCount,
  bundlePositionsOf,
  defaultBundlePlan,
  resizeBundlePlan,
  restoreBundlePlan,
  toggleBundleMember,
  toggleBundleOpened,
  type BundlePlan,
  type BundlePosition,
} from '../lib/bundle'
import { MIN_RESERVE_HOURS, PACKAGE_ITEMS_RANGE } from '../config'
import { getRoute } from '../utils'
import type { OpenItemInput, QuoteVersionSnapshot } from '../lib/shareOps'
import { fetchPlatformOffers, type PlatformOffer, type PlatformOfferProduct } from '../lib/platformOffersApi'

interface FormState {
  title: string
  description: string
  rules: string
  fallbackRule: string
}

const initialForm: FormState = {
  title: '',
  description: '',
  rules: '每个份额对应 1 件商品；截团前如需调整，请先与车主沟通；本页面为模拟演示，不产生真实交易。',
  fallbackRule: '未凑齐时车主会按已确认规则处理；不会未经车员同意分摊额外费用。',
}

/**
 * V2.0 发布拼车页面（单页六个业务分区）。
 * 团体与活动由当前活动页面传入，不允许换成与上下文不一致的对象。
 */
export function CreatePage() {
  const { currentUser, createCarpool, permissions, saveDraft } = useAppStore()
  const showToast = useToast()
  const { searchParams } = getRoute()
  const groupId = searchParams.get('group') ?? ''
  const eventId = searchParams.get('event') ?? ''
  const draftId = searchParams.get('draft') ?? ''

  const { data } = useAppStore()
  const group = groupOf(data, groupId)
  const event = eventOf(data, eventId)
  const products = productsOf(data, eventId)
  const draft = (data.drafts ?? []).find((item) => (
    item.id === draftId
    && item.ownerId === currentUser.id
    && item.groupId === groupId
    && item.eventId === eventId
  ))

  const [form, setForm] = useState<FormState>(initialForm)
  const [mode, setMode] = useState<PurchaseMode>('bundle')
  /** 开放份额：bundle 模式按「商品 × 成员位置」，single 模式按商品 */
  const [openItems, setOpenItems] = useState<OpenItemInput[]>([])
  /** 凑套方案：商品 → 套数与每套成员（V2.1 按套次 × 成员展开） */
  const [bundlePlans, setBundlePlans] = useState<Record<string, BundlePlan>>({})
  /** 车主自留的凑套位置（位置键 → 是否认领） */
  const [ownerClaims, setOwnerClaims] = useState<Record<string, boolean>>({})
  /** 车主优先自购（普通拼邮） */
  const [ownerHeld, setOwnerHeld] = useState<Array<{ productId: string; member?: string; quantity: number }>>([])
  const [guarantees, setGuarantees] = useState<PurchaseGuarantees>({ fullSetOrdered: true, memberDesign: true })
  const [internationalFreight, setInternationalFreight] = useState('0')
  const [minAmount, setMinAmount] = useState('600')
  const [maxPackageItems, setMaxPackageItems] = useState('20')
  const [deadline, setDeadline] = useState('')
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const [submitting, setSubmitting] = useState(false)

  // ---------- M1.3 平台报价 ----------
  const [offersLoading, setOffersLoading] = useState(false)
  const [offersError, setOffersError] = useState<string | null>(null)
  const [platformOffers, setPlatformOffers] = useState<PlatformOffer[]>([])
  const [selectedPlatformCode, setSelectedPlatformCode] = useState<string>('')
  /** 车主勾选开放的平台商品 product_key */
  const [pickedProductKeys, setPickedProductKeys] = useState<string[]>([])
  /** 车员价覆盖（product_key → 元）；未设置时使用 group_price.amount */
  const [riderPriceOverrides, setRiderPriceOverrides] = useState<Record<string, number | null>>({})
  /** 邮费收取方式 */
  const [shippingChargeMode, setShippingChargeMode] = useState<'included' | 'extra' | 'pending'>('pending')
  /** 特典归属 */
  const [giftAttribution, setGiftAttribution] = useState<'fill' | 'lottery' | 'priced' | 'no_snatch'>('no_snatch')

  const latestCut = latestCutDeadline(event)

  // 拉取平台报价（活动变化时重置所有平台相关状态）
  useEffect(() => {
    setPlatformOffers([])
    setSelectedPlatformCode('')
    setPickedProductKeys([])
    setRiderPriceOverrides({})
    setOffersError(null)
    if (!eventId) return
    let cancelled = false
    setOffersLoading(true)
    fetchPlatformOffers(eventId)
      .then((res) => {
        if (cancelled) return
        setPlatformOffers(res.platforms)
      })
      .catch((err) => {
        if (cancelled) return
        setOffersError(err instanceof Error ? err.message : '无法读取平台报价')
      })
      .finally(() => {
        if (!cancelled) setOffersLoading(false)
      })
    return () => { cancelled = true }
  }, [eventId])

  // 切换平台时重置勾选、车员价、特典归属等
  const selectPlatform = (code: string) => {
    setSelectedPlatformCode(code)
    setPickedProductKeys([])
    setRiderPriceOverrides({})
  }

  const selectedOffer = useMemo(
    () => platformOffers.find((offer) => offer.platform_code === selectedPlatformCode) ?? null,
    [platformOffers, selectedPlatformCode],
  )

  /** 平台商品的有效车员价：优先取车主覆盖，其次 group_price.amount；缺失返回 null */
  const riderPriceFor = (product: PlatformOfferProduct): number | null => {
    const override = riderPriceOverrides[product.product_key]
    if (override !== undefined) return override
    const base = product.group_price?.amount
    return typeof base === 'number' && Number.isFinite(base) ? base : null
  }

  /** 勾选/取消开放平台商品 */
  const togglePickedProduct = (product: PlatformOfferProduct, picked: boolean) => {
    if (picked) {
      // 限购拦截：同一平台订单累计件数（这里以开放的商品数粗粒度判断 per_order_limit）
      if (product.per_order_limit !== null && product.per_order_limit !== undefined) {
        const nextCount = pickedProductKeys.length + 1
        if (nextCount > product.per_order_limit) {
          setOffersError(`「${product.platform_product_name ?? product.product_key}」per_order_limit=${product.per_order_limit}，第 ${nextCount} 件将被平台拦截。`)
          return
        }
      }
      setOffersError(null)
      setPickedProductKeys((current) => [...current, product.product_key])
      // 默认车员价 = group_price.amount（缺失则 null，不默认为 0）
      if (riderPriceOverrides[product.product_key] === undefined) {
        setRiderPriceOverrides((current) => ({
          ...current,
          [product.product_key]: riderPriceFor(product),
        }))
      }
    } else {
      setPickedProductKeys((current) => current.filter((key) => key !== product.product_key))
    }
  }

  useEffect(() => {
    if (!latestCut) return
    const suggested = new Date(new Date(latestCut).getTime() - 3600 * 1000)
    setDeadline((current) => current || suggested.toISOString().slice(0, 16))
  }, [latestCut])

  useEffect(() => {
    if (!draft) return
    const restoredItems: OpenItemInput[] = draft.data.productGroups.flatMap((item) => {
      const product = products.find((entry) => entry.id === item.productId)
      if (!product) return []
      return [{
        productId: item.productId,
        member: item.member,
        quantity: item.quantity,
        price: item.price,
        name: product.name,
        spec: product.spec,
        category: product.category,
      }]
    })
    setForm({
      title: draft.title === '未命名草稿' ? '' : draft.title,
      description: draft.data.description,
      rules: draft.data.rules,
      fallbackRule: draft.data.fallbackRule,
    })
    setMode(draft.data.purchaseMode)
    setOpenItems(restoredItems)
    setOwnerHeld(draft.data.ownerHeld)
    setGuarantees(draft.data.guarantees)
    setInternationalFreight(String(draft.data.internationalFreight))
    setMinAmount(String(draft.data.minAmount))
    setMaxPackageItems(String(draft.data.maxPackageItems))
    setDeadline(draft.data.deadline ? draft.data.deadline.slice(0, 16) : '')
    // 凑套草稿：按商品聚合全部「套次 × 成员」记录再还原，避免同一成员的多套位置互相覆盖
    const plans: Record<string, BundlePlan> = {}
    const claims: Record<string, boolean> = {}
    const productIds = [...new Set(draft.data.productGroups.map((item) => item.productId))]
    productIds.forEach((productId) => {
      const members = lineupForProduct(data, eventId, productId)
      const plan = restoreBundlePlan(
        productId,
        members,
        draft.data.productGroups.filter((item) => item.productId === productId),
      )
      if (plan) plans[productId] = plan
    })
    draft.data.ownerHeld.forEach((held) => {
      if (!held.member) return
      const count = Math.max(1, held.quantity)
      const start = held.setIndex ?? 0
      for (let index = 0; index < count; index += 1) {
        claims[bundlePositionKey(held.productId, held.member, start + index)] = true
      }
    })
    setBundlePlans(plans)
    setOwnerClaims(claims)
  }, [draft?.id])

  const changeMode = (nextMode: PurchaseMode) => {
    setMode(nextMode)
    setOpenItems([])
    setOwnerHeld([])
    setBundlePlans({})
    setOwnerClaims({})
    setGuarantees({ fullSetOrdered: nextMode === 'bundle', memberDesign: nextMode === 'bundle' })
    setForm((current) => ({
      ...current,
      fallbackRule: nextMode === 'bundle'
        ? '开放成员位置未全部凑齐时，车主会按发布规则处理；不会未经车员同意分摊额外费用。'
        : '未达最低成团金额时按未成团规则处理；车主可以在允许期限内延期，不会未经车员同意分摊额外费用。',
    }))
    setErrors({})
  }

  const updateField = (field: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }

  const openKey = (productId: string, member?: string) => `${productId}::${member ?? ''}`

  const updatePlan = (productId: string, plan: BundlePlan) => {
    setBundlePlans((current) => ({ ...current, [productId]: plan }))
  }

  const setOpenQuantity = (productId: string, member: string | undefined, quantity: number) => {
    setOpenItems((current) => {
      const key = openKey(productId, member)
      const index = current.findIndex((item) => openKey(item.productId, item.member) === key)
      const product = products.find((item) => item.id === productId)
      if (!product) return current
      const price = memberPriceOf(product, member)
      const nextItem: OpenItemInput = {
        productId,
        member,
        quantity: Math.max(0, Math.min(50, quantity)),
        price,
        name: product.name,
        spec: product.spec,
        category: product.category,
      }
      if (index < 0) return nextItem.quantity > 0 ? [...current, nextItem] : current
      const copy = [...current]
      copy[index] = nextItem
      return nextItem.quantity > 0 ? copy : copy.filter((item) => openKey(item.productId, item.member) !== key)
    })
    setErrors((current) => ({ ...current, items: undefined }))
  }

  const openQuantityOf = (productId: string, member?: string) => {
    const key = openKey(productId, member)
    return openItems.find((item) => openKey(item.productId, item.member) === key)?.quantity ?? 0
  }

  /** 阶段 4：AI 审核商品允许车主自定义拼车价格（与官方参考价分离） */
  const setItemPrice = (productId: string, member: string | undefined, price: number) => {
    const key = openKey(productId, member)
    setOpenItems((current) => {
      const index = current.findIndex((item) => openKey(item.productId, item.member) === key)
      if (index < 0) return current
      const copy = [...current]
      copy[index] = { ...copy[index], price: Math.max(0, price) }
      return copy
    })
  }

  const setHeldQuantity = (productId: string, member: string | undefined, quantity: number) => {
    const key = openKey(productId, member)
    const opened = openQuantityOf(productId, member)
    const packageCapacity = Math.max(PACKAGE_ITEMS_RANGE.min, Math.min(PACKAGE_ITEMS_RANGE.max, Number(maxPackageItems) || 1))
    const maximum = mode === 'single' ? packageCapacity : opened
    setOwnerHeld((current) => {
      const index = current.findIndex((item) => openKey(item.productId, item.member) === key)
      const copy = index >= 0 ? [...current] : [...current, { productId, member, quantity: 0 }]
      const normalized = Math.max(0, Math.min(maximum, Math.floor(quantity)))
      if (index >= 0) copy[index] = { ...copy[index], quantity: normalized }
      return copy.filter((item) => item.quantity > 0)
    })
  }

  const heldQuantityOf = (productId: string, member?: string) => {
    const key = openKey(productId, member)
    return ownerHeld.find((item) => openKey(item.productId, item.member) === key)?.quantity ?? 0
  }

  const freightNumber = Number(internationalFreight) || 0
  const minAmountNumber = Number(minAmount) || 0
  const packageItems = Math.max(PACKAGE_ITEMS_RANGE.min, Math.min(PACKAGE_ITEMS_RANGE.max, Number(maxPackageItems) || 1))

  /**
   * 凑套方案：每个商品读取「商品指定阵容 → 活动指定阵容 → 团体官方名单」，
   * 再按「套次 × 成员」展开成位置。
   */
  const bundleEntries = useMemo(() => products.map((product) => {
    const members = lineupForProduct(data, eventId, product.id)
    const plan = bundlePlans[product.id] ?? defaultBundlePlan(product.id, members, 1, false)
    return {
      product,
      members,
      plan,
      source: lineupSourceOf(data, eventId, product.id),
      positions: plan.opened ? bundlePositionsOf(plan) : [],
    }
  }), [products, bundlePlans, data, eventId])

  const bundleOpenItems: OpenItemInput[] = useMemo(() => bundleEntries.flatMap(({ product, positions }) => (
    positions.map((position) => ({
      productId: product.id,
      member: position.member,
      setIndex: position.setIndex,
      quantity: 1,
      price: memberPriceOf(product, position.member),
      name: product.name,
      spec: product.spec,
      category: product.category,
    }))
  )), [bundleEntries])

  const bundleOwnerHeld = useMemo(() => bundleEntries.flatMap(({ product, positions }) => (
    positions
      .filter((position) => ownerClaims[bundlePositionKey(product.id, position.member, position.setIndex)])
      .map((position) => ({
        productId: product.id,
        member: position.member,
        setIndex: position.setIndex,
        quantity: 1,
      }))
  )), [bundleEntries, ownerClaims])

  const selectedProductCount = mode === 'single'
    ? openItems.filter((item) => item.quantity > 0).length
    : bundleEntries.filter((entry) => entry.plan.opened).length
  const totalShares = mode === 'single'
    ? (selectedProductCount > 0 ? packageItems : 0)
    : bundleOpenItems.length
  const heldTotal = mode === 'single'
    ? ownerHeld.reduce((sum, item) => sum + item.quantity, 0)
    : bundleOwnerHeld.length
  const estimatedGoods = mode === 'single'
    ? openItems.reduce((sum, item) => sum + item.quantity * item.price, 0)
    : bundleOpenItems.reduce((sum, item) => sum + item.quantity * item.price, 0)

  const validate = () => {
    const next: Record<string, string | undefined> = {}
    if (form.title.trim().length < 4) next.title = '请填写至少 4 个字的拼车标题。'
    if (form.description.trim().length < 10) next.description = '请至少用 10 个字说明拼车安排。'
    if (form.rules.trim().length < 10) next.rules = '请至少用 10 个字说明拼车规则。'
    if (form.fallbackRule.trim().length < 10) next.fallbackRule = '请至少用 10 个字说明未凑齐时如何处理。'
    if (!totalShares) next.items = '请至少开放一个商品或成员位置。'
    if (!deadline) next.deadline = '请选择招募截止时间。'
    else if (latestCut && new Date(deadline).getTime() > new Date(latestCut).getTime()) {
      next.deadline = `不能晚于平台最晚允许截团时间（${formatFullDateTime(latestCut)}）。`
    }
    if (freightNumber < 0) next.freight = '国际运费不能为负数。'
    if (mode === 'single') {
      if (minAmountNumber <= 0) next.minAmount = '最低成团金额需要大于 0。'
      if (packageItems < PACKAGE_ITEMS_RANGE.min) next.packageItems = '包裹最大件数至少为 1。'
      if (heldTotal > packageItems) next.items = '车主自购总件数不能超过整车包裹上限。'
    }
    setErrors(next)
    return Object.keys(next).length === 0
  }

  const buildInput = () => {
    const singleItems = openItems.map((item) => ({ ...item, quantity: packageItems }))
    return {
      sourceDraftId: draft?.id,
      title: form.title.trim(),
      groupId,
      eventId,
      description: form.description.trim(),
      rules: form.rules.trim(),
      purchaseMode: mode,
      openItems: mode === 'bundle' ? bundleOpenItems : singleItems,
      guarantees: mode === 'bundle' ? { ...guarantees, fullSetOrdered: true } : guarantees,
      fallbackRule: form.fallbackRule.trim(),
      deadline: new Date(deadline).toISOString(),
      internationalFreight: freightNumber,
      minAmount: mode === 'single' ? minAmountNumber : 0,
      maxPackageItems: mode === 'single' ? packageItems : 0,
      ownerHeld: mode === 'bundle' ? bundleOwnerHeld : ownerHeld,
      platformEventId: selectedOffer ? `${eventId}::${selectedOffer.platform_code}` : undefined,
      quoteVersionSnapshot: selectedOffer ? buildQuoteSnapshot(selectedOffer) : undefined,
    }
  }

  /** M1.3 把当前选中的平台报价快照压缩为车次快照结构 */
  const buildQuoteSnapshot = (offer: PlatformOffer): QuoteVersionSnapshot => ({
    platformCode: offer.platform_code,
    platformName: offer.platform_name,
    offerVersion: offer.offer_version,
    publishedAt: offer.published_at,
    shipping: offer.shipping
      ? {
        baseAmount: offer.shipping.base_amount,
        perUnit: offer.shipping.per_unit,
        unit: offer.shipping.unit,
      }
      : null,
    giftRule: offer.gift_rule
      ? {
        thresholdAmount: offer.gift_rule.threshold_amount,
        thresholdCurrency: offer.gift_rule.threshold_currency,
        basis: offer.gift_rule.basis,
        itemDescription: offer.gift_rule.item_description,
        perOrderLimit: offer.gift_rule.per_order_limit,
        stackable: offer.gift_rule.stackable,
      }
      : null,
    ruleStatus: offer.rule_status,
    items: offer.products
      .filter((product) => pickedProductKeys.includes(product.product_key))
      .map((product) => ({
        productKey: product.product_key,
        platformProductName: product.platform_product_name,
        riderPrice: riderPriceFor(product),
        priceUnit: product.price_unit,
        perOrderLimit: product.per_order_limit,
        perParcelLimit: product.per_parcel_limit,
        limitScope: product.limit_scope,
      })),
  })

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!permissions.canCreate) {
      showToast(permissions.reason, 'error')
      return
    }
    if (!validate()) {
      showToast('还有信息没有填写完整，请检查标记项。', 'error')
      return
    }
    setSubmitting(true)
    const result = await createCarpool(buildInput())
    setSubmitting(false)
    if (!result.ok || !result.data) {
      showToast(result.message, 'error')
      return
    }
    showToast('拼车已发布，已出现在对应活动广场。', 'success')
    navigate(`/detail/${result.data.id}`)
  }

  const saveDraftAction = () => {
    const result = saveDraft({
      id: draft?.id,
      groupId,
      eventId,
      title: form.title || '未命名草稿',
      data: {
        description: form.description,
        rules: form.rules,
        purchaseMode: mode,
        productGroups: mode === 'bundle'
          ? bundleOpenItems.map((item) => ({
            productId: item.productId,
            member: item.member,
            quantity: item.quantity,
            price: item.price,
            setIndex: item.setIndex,
          }))
          : openItems.map((item) => ({ productId: item.productId, member: item.member, quantity: item.quantity, price: item.price })),
        guarantees,
        fallbackRule: form.fallbackRule,
        deadline,
        internationalFreight: freightNumber,
        minAmount: minAmountNumber,
        maxPackageItems: packageItems,
        ownerHeld: mode === 'bundle'
          ? bundleOwnerHeld
          : ownerHeld,
      },
    })
    showToast(result.message, result.ok ? 'success' : 'error')
  }

  if (!group || !event) {
    return (
      <EmptyState
        title="请先选择一个活动"
        description="发布拼车需要从具体活动页面进入，以确保团体与活动信息正确。"
        action={<Button onClick={() => navigate('/')}>返回拼车广场</Button>}
      />
    )
  }

  return (
    <>
      <PageHeader
        eyebrow="Create a Carpool"
        title="发起一辆拼车"
        description={`在「${group.name} · ${event.name}」下发布拼车，发布后会立即出现在该活动的拼车广场。`}
      />

      {!permissions.canCreate && (
        <Card className="mb-5 border-danger/20 bg-dangerSoft p-5">
          <p className="text-sm font-bold text-danger">暂时无法发起拼车</p>
          <p className="mt-1 text-sm leading-6 text-danger/85">{permissions.reason}</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => navigate('/reputation')}>查看我的信誉</Button>
            <Button size="sm" variant="ghost" onClick={() => navigate('/complaints?tab=appeals')}>提交申诉</Button>
          </div>
        </Card>
      )}

      <form onSubmit={submit} noValidate className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-5">
          {/* 01 基本信息 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="01" title="基本信息" hint="团体与活动来自当前活动页面，不可更换" />
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="已选团体">
                <div className="flex min-h-11 items-center gap-2.5 rounded-xl border border-linen bg-cream px-3.5">
                  <span className="grid h-6 w-6 place-items-center rounded-lg text-[10px] font-black text-white" style={{ backgroundColor: group.color }} aria-hidden="true">
                    {group.shortName.slice(0, 2)}
                  </span>
                  <span className="text-sm font-semibold text-ink">{group.name}</span>
                </div>
              </Field>
              <Field label="已选活动">
                <div className="flex min-h-11 items-center rounded-xl border border-linen bg-cream px-3.5">
                  <span className="text-sm font-semibold text-ink">{event.name}</span>
                </div>
              </Field>
              <Field label="拼车标题" required error={errors.title} className="sm:col-span-2">
                <input className={inputClass} value={form.title} onChange={(e) => updateField('title', e.target.value)} placeholder="例如：A 版立牌整套凑套" maxLength={40} />
              </Field>
              <Field label="拼车说明" required error={errors.description} className="sm:col-span-2">
                <textarea className={textareaClass} value={form.description} onChange={(e) => updateField('description', e.target.value)} placeholder="说明下单、到货和发货安排" maxLength={300} />
              </Field>
              <Field label="拼车模式" className="sm:col-span-2">
                <div className="grid gap-3 sm:grid-cols-2">
                  {(['bundle', 'single'] as PurchaseMode[]).map((item) => (
                    <button
                      key={item}
                      type="button"
                      onClick={() => changeMode(item)}
                      aria-pressed={mode === item}
                      className={`rounded-2xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60 ${
                        mode === item ? 'border-sage bg-sageSoft shadow-card' : 'border-linen bg-white hover:border-sage/40'
                      }`}
                    >
                      <span className={`block text-sm font-bold ${mode === item ? 'text-primaryDark' : 'text-ink'}`}>{purchaseModeText[item]}</span>
                      <span className="mt-2 block text-xs leading-5 text-muted">{purchaseModeDescription[item]}</span>
                    </button>
                  ))}
                </div>
              </Field>
            </div>
          </Card>

          {/* 01.5 平台报价（M1.3） */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="01+" title="平台报价选择" hint="从已发布的平台快照中选择一个，作为本车报价与限购依据" />
            {offersLoading && (
              <p className="rounded-xl border border-dashed border-linen px-4 py-6 text-center text-xs text-muted">正在读取平台报价…</p>
            )}
            {!offersLoading && offersError && (
              <p className="rounded-xl bg-dangerSoft px-4 py-3 text-xs leading-5 text-danger" role="alert">{offersError}</p>
            )}
            {!offersLoading && !offersError && platformOffers.length === 0 && (
              <p className="rounded-xl border border-dashed border-linen px-4 py-6 text-center text-xs text-muted">该活动暂无可选的平台报价。可继续按原有流程发布，不影响后续修改。</p>
            )}
            {!offersLoading && !offersError && platformOffers.length > 0 && (
              <div className="space-y-5">
                <div className="flex flex-wrap gap-2">
                  {platformOffers.map((offer) => (
                    <button
                      key={offer.platform_code}
                      type="button"
                      onClick={() => selectPlatform(offer.platform_code)}
                      aria-pressed={selectedPlatformCode === offer.platform_code}
                      className={`rounded-2xl border px-4 py-2.5 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60 ${
                        selectedPlatformCode === offer.platform_code
                          ? 'border-sage bg-sageSoft text-primaryDark shadow-card'
                          : 'border-linen bg-white text-ink hover:border-sage/40'
                      }`}
                    >
                      {offer.platform_name}
                      <span className="ml-2 text-[11px] font-semibold text-muted">v{offer.offer_version}</span>
                    </button>
                  ))}
                </div>

                {selectedOffer && (
                  <div className="space-y-4">
                    {/* 报价快照 */}
                    <div className="grid gap-3 rounded-2xl bg-cream p-4 text-xs leading-5 sm:grid-cols-2">
                      <div>
                        <p className="font-bold text-ink">{selectedOffer.platform_name}</p>
                        <p className="mt-1 text-muted">
                          版本 v{selectedOffer.offer_version}
                          {selectedOffer.published_at && <span> · 发布于 {formatFullDateTime(selectedOffer.published_at)}</span>}
                        </p>
                      </div>
                      <div>
                        <p className="font-bold text-ink">运费</p>
                        <p className="mt-1">
                          {formatShipping(selectedOffer)}
                        </p>
                      </div>
                      <div>
                        <p className="font-bold text-ink">满赠规则</p>
                        <p className="mt-1">{formatGiftRule(selectedOffer)}</p>
                      </div>
                      <div>
                        <p className="font-bold text-ink">规则状态</p>
                        <p className="mt-1 text-muted">{formatRuleStatus(selectedOffer)}</p>
                      </div>
                    </div>

                    {/* 商品勾选 */}
                    <div className="space-y-2">
                      <p className="text-sm font-bold text-ink">开放哪些商品（按平台报价快照）</p>
                      {selectedOffer.products.length === 0 && (
                        <p className="rounded-xl border border-dashed border-linen px-3.5 py-3 text-[11px] text-muted">该平台暂未发布具体商品报价。</p>
                      )}
                      {selectedOffer.products.map((product) => {
                        const picked = pickedProductKeys.includes(product.product_key)
                        const riderPrice = riderPriceFor(product)
                        return (
                          <div key={product.product_key} className="rounded-2xl border border-linen bg-white p-4">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <label className="flex items-center gap-2 text-sm font-bold text-ink">
                                <input
                                  type="checkbox"
                                  className="h-4 w-4 rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
                                  checked={picked}
                                  onChange={(event) => togglePickedProduct(product, event.target.checked)}
                                />
                                {product.platform_product_name ?? product.product_key}
                              </label>
                              <span className="text-[11px] text-muted">{product.product_key}</span>
                            </div>
                            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
                              <span>团购价：{riderPrice === null ? '缺失' : money(riderPrice)}</span>
                              <span>单价单位：{product.price_unit ?? '待确认'}</span>
                              <span>每单上限：{formatPerOrderLimit(product)}</span>
                              <span>每包上限：{formatPerParcelLimit(product)}</span>
                              <span>限购范围：{formatLimitScope(product)}</span>
                            </div>
                            {picked && (
                              <div className="mt-3 rounded-lg bg-cream p-3">
                                <label className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-bold text-ink">车员价（元/件）</span>
                                  <input
                                    type="number"
                                    min="0"
                                    step="1"
                                    className={`${inputClass} max-w-[160px]`}
                                    value={riderPrice === null ? '' : riderPrice}
                                    onChange={(event) => {
                                      const value = event.target.value
                                      setRiderPriceOverrides((current) => ({
                                        ...current,
                                        [product.product_key]: value === '' ? null : Math.max(0, Number(value) || 0),
                                      }))
                                    }}
                                  />
                                  <span className="text-[11px] text-muted">默认按团购价；缺失时留空发布前补价</span>
                                </label>
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>

                    {/* 车主规则区 */}
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="邮费收取方式">
                        <select
                          className={inputClass}
                          value={shippingChargeMode}
                          onChange={(event) => setShippingChargeMode(event.target.value as typeof shippingChargeMode)}
                        >
                          <option value="included">含在车员价</option>
                          <option value="extra">额外收取</option>
                          <option value="pending">待确认</option>
                        </select>
                      </Field>
                      <Field label="特典归属">
                        <select
                          className={inputClass}
                          value={giftAttribution}
                          onChange={(event) => setGiftAttribution(event.target.value as typeof giftAttribution)}
                        >
                          <option value="fill">归凑满者</option>
                          <option value="lottery">抽签</option>
                          <option value="priced">按调价</option>
                          <option value="no_snatch">不吞满赠</option>
                        </select>
                      </Field>
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>

          {/* 02 商品与开放数量 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="02" title={mode === 'bundle' ? '凑套方案（套次 × 成员）' : '商品与开放数量'} hint="商品来自活动商品目录" />
            {errors.items && <p className="mb-4 text-xs font-medium text-danger" role="alert">{errors.items}</p>}
            {mode === 'bundle' && (
              <p className="mb-4 rounded-xl bg-cream px-4 py-3 text-xs leading-5 text-primaryDark">
                成员名单按「商品指定阵容 → 活动指定阵容 → 团体官方名单」读取；勾选每套包含的成员后，系统按「套次 × 成员」生成可认领的位置。
              </p>
            )}
            <div className="space-y-4">
              {mode === 'bundle'
                ? bundleEntries.map((entry) => (
                  <BundleProductCard
                    key={entry.product.id}
                    product={entry.product}
                    members={entry.members}
                    plan={entry.plan}
                    source={entry.source}
                    positions={entry.positions}
                    claims={ownerClaims}
                    onToggleOpened={(opened) => updatePlan(entry.product.id, toggleBundleOpened(entry.plan, opened))}
                    onChangeSets={(sets) => updatePlan(entry.product.id, resizeBundlePlan(entry.plan, sets))}
                    onToggleMember={(member, setIndex, included) => updatePlan(entry.product.id, toggleBundleMember(entry.plan, member, setIndex, included))}
                    onToggleClaim={(key) => setOwnerClaims((current) => ({ ...current, [key]: !current[key] }))}
                  />
                ))
                : products.map((product) => {
                  const currentPrice = openItems.find((item) => item.productId === product.id && !item.member)?.price ?? product.price
                  return (
                <div key={product.id} className="rounded-2xl border border-linen bg-cream/60 p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-ink">{product.name} · {product.spec}</p>
                      <p className="mt-0.5 text-[11px] text-muted">
                        {product.category} · {money(currentPrice)}
                        {product.source === 'ai-reviewed' && product.officialPriceKrw && (
                          <span className="ml-1 text-muted">（官方参考 {product.officialPriceKrw.toLocaleString()} KRW）</span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-xs font-semibold text-ink">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
                        checked={openQuantityOf(product.id) > 0}
                        onChange={(e) => setOpenQuantity(product.id, undefined, e.target.checked ? 1 : 0)}
                      />
                      开放这个商品
                    </label>
                    <span className="text-[11px] text-muted">普通拼邮的件数上限由整车包裹容量决定</span>
                  </div>

                  {product.source === 'ai-reviewed' && openQuantityOf(product.id) > 0 && (
                    <div className="mt-3 rounded-lg bg-cream p-3">
                      <label className="block">
                        <span className="mb-1 block text-xs font-bold text-ink">车主拼车售价（元/件）</span>
                        <input
                          type="number"
                          min="0"
                          step="1"
                          className={`${inputClass} max-w-[200px]`}
                          value={currentPrice}
                          onChange={(e) => setItemPrice(product.id, undefined, Number(e.target.value))}
                        />
                        <span className="mt-1 block text-[11px] text-muted">
                          官方参考价 {product.officialPriceKrw?.toLocaleString() ?? '—'} KRW，车主自行定价
                        </span>
                      </label>
                    </div>
                  )}
                </div>
                  )
                })}
            </div>

            {mode === 'single' && (
              <div className="mt-5 grid gap-5 sm:grid-cols-2">
                <Field label="最低成团金额" required error={errors.minAmount} hint="达到后可手动截团">
                  <div className="relative">
                    <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">¥</span>
                    <input className={`${inputClass} pl-8`} value={minAmount} onChange={(e) => setMinAmount(e.target.value)} type="number" min="1" step="1" />
                  </div>
                </Field>
                <Field label="整车国际包裹最大商品件数" required error={errors.packageItems} hint={`${PACKAGE_ITEMS_RANGE.min}–${PACKAGE_ITEMS_RANGE.max} 件`}>
                  <input className={inputClass} value={maxPackageItems} onChange={(e) => setMaxPackageItems(e.target.value)} type="number" min={PACKAGE_ITEMS_RANGE.min} max={PACKAGE_ITEMS_RANGE.max} />
                </Field>
              </div>
            )}
          </Card>

          {/* 03 车主优先自购 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="03" title="车主优先自购" hint="不需要模拟付款，确认后直接占位" />
            <p className="text-sm leading-6 text-muted">
              自购份额会计入招募进度、采购清单与国际运费分摊，并单独保存为「车主自购记录」，不会伪造车主向自己付款的交易。
            </p>
            <div className="mt-4 space-y-2">
              {mode === 'bundle' ? (
                bundleOwnerHeld.length ? (
                  bundleOwnerHeld.map((held) => (
                    <div key={bundlePositionKey(held.productId, held.member ?? '', held.setIndex ?? 0)} className="flex flex-wrap items-center gap-3 rounded-xl border border-linen bg-white px-3.5 py-2.5">
                      <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">
                        {products.find((product) => product.id === held.productId)?.name} · 第{(held.setIndex ?? 0) + 1}套 · {held.member}
                      </span>
                      <span className="text-[11px] text-muted">在「凑套方案」中取消勾选即可撤销自留</span>
                    </div>
                  ))
                ) : (
                  <p className="rounded-xl border border-dashed border-linen px-4 py-6 text-center text-xs text-muted">在「凑套方案」中勾选要自留的成员位置后，这里会列出明细。</p>
                )
              ) : (
                openItems.filter((item) => item.quantity > 0).map((item) => (
                  <div key={openKey(item.productId, item.member)} className="flex flex-wrap items-center gap-3 rounded-xl border border-linen bg-white px-3.5 py-2.5">
                    <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">
                      {item.name} {item.spec}{item.member ? ` · ${item.member}` : ''}
                    </span>
                    <span className="text-[11px] text-muted">
                      单品自购不设个人限购，仍受整车包裹容量约束
                    </span>
                    <input
                      className="h-9 w-16 rounded-lg border border-linen bg-white px-2 text-sm text-ink outline-none focus:border-sage focus:ring-2 focus:ring-sage/25"
                      value={heldQuantityOf(item.productId, item.member)}
                      onChange={(e) => setHeldQuantity(item.productId, item.member, Number(e.target.value) || 0)}
                      type="number"
                      min="0"
                      max={packageItems}
                      title="车主自购份数"
                    />
                    <span className="text-[11px] text-muted">份自购</span>
                  </div>
                ))
              )}
              {mode === 'single' && !openItems.some((item) => item.quantity > 0) && (
                <p className="rounded-xl border border-dashed border-linen px-4 py-6 text-center text-xs text-muted">先在上一步开放商品后，才能选择自购份额。</p>
              )}
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">发布后、截团前，车主仍然可以追加自购剩余份额；已被车员付款占用的份额不会被覆盖。</p>
          </Card>

          {/* 04 费用设置 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="04" title="费用设置" hint="国际运费在发车时一次确定" />
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="整车国际运费总额" required error={errors.freight}>
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">¥</span>
                  <input className={`${inputClass} pl-8`} value={internationalFreight} onChange={(e) => setInternationalFreight(e.target.value)} type="number" min="0" step="0.01" />
                </div>
              </Field>
              <Field label="未凑齐处理规则" required error={errors.fallbackRule}>
                <textarea className={textareaClass} value={form.fallbackRule} onChange={(e) => updateField('fallbackRule', e.target.value)} maxLength={300} />
              </Field>
            </div>

            <div className="mt-5 rounded-2xl bg-cream p-4">
              <p className="text-xs font-bold text-primaryDark">国际运费 AA 分摊规则</p>
              <ul className="mt-2 space-y-1.5 text-xs leading-5 text-primaryDark/85">
                <li>· {mode === 'bundle' ? '整套凑套：按成员位置份数均摊' : '普通拼邮：按商品件数均摊'}</li>
                <li>· 每份商品或成员位置的国际运费权重相同</li>
                <li>· 车主自购部分同样参与分摊</li>
                <li>· 截团时按最终有效数量自动计算并生成账单，不需要车主再次录入</li>
                <li>· 国内打包费与国内运费在到货后的发货阶段另行结算</li>
              </ul>
            </div>

            <div className="mt-5">
              <p className="mb-2 text-sm font-bold text-ink">款式保障（两个开关互相独立）</p>
              <div className="space-y-2">
                <GuaranteeToggle
                  checked={mode === 'bundle' ? true : guarantees.fullSetOrdered}
                  disabled={mode === 'bundle'}
                  onChange={(value) => setGuarantees((current) => ({ ...current, fullSetOrdered: value }))}
                  label={guaranteeText.fullSetOrdered.label}
                  description={mode === 'bundle' ? '整套凑套模式固定开启：实际采购时按完整套数购买。' : guaranteeText.fullSetOrdered.description}
                />
                <GuaranteeToggle
                  checked={guarantees.memberDesign}
                  onChange={(value) => setGuarantees((current) => ({ ...current, memberDesign: value }))}
                  label={guaranteeText.memberDesign.label}
                  description={guaranteeText.memberDesign.description}
                />
              </div>
            </div>
          </Card>

          {/* 05 招募时间 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="05" title="招募时间" hint="平台统一保留最低采购预留时间" />
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="官方下单截止时间">
                <div className="flex min-h-11 items-center rounded-xl border border-linen bg-cream px-3.5 text-sm font-semibold text-ink">
                  {formatFullDateTime(event.orderDeadline)}
                </div>
              </Field>
              <Field label="平台最晚允许截团时间">
                <div className="flex min-h-11 items-center rounded-xl border border-linen bg-cream px-3.5 text-sm font-semibold text-ink">
                  {latestCut ? formatFullDateTime(latestCut) : '—'}
                </div>
              </Field>
              <Field label="招募截止时间" required error={errors.deadline} className="sm:col-span-2" hint={`官方截止 − ${MIN_RESERVE_HOURS} 小时预留`}>
                <input className={inputClass} value={deadline} onChange={(e) => { setDeadline(e.target.value); setErrors((c) => ({ ...c, deadline: undefined })) }} type="datetime-local" />
              </Field>
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">
              最低采购预留时间为 {MIN_RESERVE_HOURS} 小时（统一配置项）。招募截止时间不得超过平台最晚允许截团时间。
            </p>
          </Card>

          {/* 06 规则与预览 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="06" title="拼车规则与发布" hint="草稿统一在车主管理中查看" />
            <Field label="拼车规则" required error={errors.rules}>
              <textarea className={textareaClass} value={form.rules} onChange={(e) => updateField('rules', e.target.value)} maxLength={300} />
            </Field>
          </Card>
        </div>

        <aside className="lg:sticky lg:top-24">
          <Card className="overflow-hidden">
            <div className="border-b border-linen bg-cream/70 px-5 py-4">
              <p className="font-serif text-sm italic text-sageDeep">发布预览</p>
            </div>
            <div className="p-5">
              <div className="flex items-center gap-2.5">
                <Avatar user={currentUser} size="sm" />
                <div>
                  <p className="text-xs font-bold text-ink">{currentUser.nickname}</p>
                  <p className="text-[11px] text-muted">将作为本车车主</p>
                </div>
              </div>
              <div className="mt-5">
                <p className="text-xs font-semibold text-sageDeep">{group.name} · {event.name}</p>
                <h3 className={`mt-2 font-serif text-lg font-semibold leading-7 ${form.title ? 'text-bark' : 'text-muted/40'}`}>{form.title || '你的拼车标题会显示在这里'}</h3>
              </div>
              <div className="mt-4 rounded-xl bg-cream px-4 py-3">
                <p className="font-serif text-xs italic text-sageDeep">{purchaseModeText[mode]}</p>
                <p className="mt-1.5 text-xs leading-5 text-primaryDark">
                  {mode === 'bundle'
                    ? '全部成员位置被有效占用后自动截团'
                    : `最低成团 ${money(minAmountNumber)}，包裹上限 ${packageItems} 件`}
                </p>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl bg-cream p-4">
                <div>
                  <p className="text-[11px] text-muted">{mode === 'single' ? '开放商品' : '开放份额'}</p>
                  <p className="mt-1 font-black text-ink">{mode === 'single' ? `${selectedProductCount} 种` : `${totalShares} 份`}</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted">车主自购</p>
                  <p className="mt-1 font-black text-ink">{heldTotal} 份</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted">{mode === 'single' ? '最低成团金额' : '商品款预估'}</p>
                  <p className="mt-1 font-black text-ink">{money(mode === 'single' ? minAmountNumber : estimatedGoods)}</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted">整车国际运费</p>
                  <p className="mt-1 font-black text-ink">{money(freightNumber)}</p>
                </div>
              </div>
            </div>
            <div className="border-t border-linen p-5">
              <Button type="submit" size="lg" loading={submitting} className="w-full" disabled={!permissions.canCreate}>正式发布</Button>
              <Button type="button" variant="secondary" className="mt-2 w-full" onClick={saveDraftAction}>保存草稿</Button>
              <Button type="button" variant="ghost" className="mt-2 w-full" onClick={() => navigate(`/event/${group.id}/${event.id}`)}>返回活动广场</Button>
              <p className="mt-3 text-center text-[11px] leading-5 text-muted">发布后立即出现在「{event.name}」的拼车广场</p>
            </div>
          </Card>
        </aside>
      </form>
    </>
  )
}

/**
 * 凑套商品卡片（V2.1）。
 * 按「套次 × 成员」生成位置：先定套数，再逐套勾选成员，最后勾选自己要认领的位置。
 */
function BundleProductCard({
  product,
  members,
  plan,
  source,
  positions,
  claims,
  onToggleOpened,
  onChangeSets,
  onToggleMember,
  onToggleClaim,
}: {
  product: EventProduct
  members: string[]
  plan: BundlePlan
  source: LineupSource
  positions: BundlePosition[]
  claims: Record<string, boolean>
  onToggleOpened: (opened: boolean) => void
  onChangeSets: (sets: number) => void
  onToggleMember: (member: string, setIndex: number, included: boolean) => void
  onToggleClaim: (key: string) => void
}) {
  const setIndexes = Array.from({ length: plan.sets }, (_, index) => index)
  const claimedCount = positions.filter((position) => claims[bundlePositionKey(product.id, position.member, position.setIndex)]).length

  return (
    <div className="rounded-2xl border border-linen bg-cream/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-ink">{product.name} · {product.spec}</p>
          <p className="mt-0.5 text-[11px] text-muted">
            {product.category} · {money(product.price)}
          </p>
          <p className="mt-1 text-[11px] font-semibold text-sageDeep">
            成员名单：{lineupSourceText[source]}（{members.length} 位）
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs font-semibold text-ink">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
            checked={plan.opened}
            onChange={(event) => onToggleOpened(event.target.checked)}
          />
          开放凑套
        </label>
      </div>

      {!members.length && (
        <p className="mt-3 rounded-xl border border-dashed border-linen px-3.5 py-3 text-[11px] leading-5 text-muted">
          该商品没有可用成员名单，无法凑套。可以在活动商品目录中配置商品阵容，或补齐团体官方名单后再来发布。
        </p>
      )}

      {plan.opened && members.length > 0 && (
        <>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold text-ink">凑几套</span>
            <input
              className="h-9 w-16 rounded-lg border border-linen bg-white px-2 text-sm text-ink outline-none focus:border-sage focus:ring-2 focus:ring-sage/25"
              value={plan.sets}
              onChange={(event) => onChangeSets(Number(event.target.value) || 1)}
              type="number"
              min={BUNDLE_SETS_RANGE.min}
              max={BUNDLE_SETS_RANGE.max}
              title="凑套套数"
            />
            <span className="text-[11px] text-muted">
              共 {bundlePositionCount(plan)} 个成员位置（{members.length} 位成员 × {plan.sets} 套）
            </span>
          </div>

          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[340px] text-left">
              <thead>
                <tr>
                  <th className="pb-1 pr-3 text-[11px] font-bold text-muted">成员 / 套次</th>
                  {setIndexes.map((setIndex) => (
                    <th key={setIndex} className="px-2 pb-1 text-[11px] font-bold text-muted">第{setIndex + 1}套</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {members.map((member) => (
                  <tr key={member}>
                    <th scope="row" className="py-1 pr-3 text-xs font-semibold text-ink">{member}</th>
                    {setIndexes.map((setIndex) => {
                      const included = (plan.lineup[member] ?? []).includes(setIndex)
                      return (
                        <td key={setIndex} className="px-2 py-1">
                          <input
                            type="checkbox"
                            className="h-4 w-4 rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
                            checked={included}
                            onChange={(event) => onToggleMember(member, setIndex, event.target.checked)}
                            aria-label={`${member} 第${setIndex + 1}套`}
                          />
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 rounded-xl border border-linen bg-white p-3">
            <p className="text-xs font-bold text-ink">车主自留位置（已选 {claimedCount} / {positions.length}）</p>
            <p className="mt-1 text-[11px] text-muted">自留位置不产生模拟付款，确认后直接占位并参与运费分摊。</p>
            {positions.length ? (
              <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                {positions.map((position) => {
                  const key = bundlePositionKey(product.id, position.member, position.setIndex)
                  return (
                    <label key={key} className="flex items-center gap-2 rounded-lg bg-cream px-2.5 py-1.5 text-[11px] text-ink">
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
                        checked={Boolean(claims[key])}
                        onChange={() => onToggleClaim(key)}
                        aria-label={`自留 第${position.setIndex + 1}套 ${position.member}`}
                      />
                      <span>第{position.setIndex + 1}套 · {position.member}</span>
                      <span className="ml-auto flex-none text-muted">{money(memberPriceOf(product, position.member))}</span>
                    </label>
                  )
                })}
              </div>
            ) : (
              <p className="mt-2 text-[11px] text-muted">还没有勾选任何成员位置。</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function SectionTitle({ index, title, hint }: { index: string; title: string; hint?: string }) {
  return (
    <div className="mb-6 flex items-center gap-3">
      <span className="grid h-8 w-8 flex-none place-items-center rounded-xl bg-sageSoft text-sm font-black text-sageDeep">{index}</span>
      <div>
        <h2 className="font-serif text-lg font-semibold text-bark">{title}</h2>
        {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
      </div>
    </div>
  )
}

function GuaranteeToggle({
  checked,
  disabled,
  onChange,
  label,
  description,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
  label: string
  description: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex w-full items-start gap-3 rounded-xl border p-4 text-left transition focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-sage/60 ${
        disabled ? 'cursor-not-allowed border-linen bg-cream' : checked ? 'border-sage bg-sageSoft' : 'border-linen bg-white hover:border-sage/40'
      }`}
    >
      <span className={`mt-0.5 grid h-5 w-5 flex-none place-items-center rounded-full border-2 text-[10px] ${checked ? 'border-bark bg-bark text-cream' : 'border-linen'}`} aria-hidden="true">
        {checked ? '✓' : ''}
      </span>
      <span className="min-w-0">
        <span className={`block text-sm font-bold ${checked ? 'text-primaryDark' : 'text-ink'}`}>{label}</span>
        <span className="mt-1 block text-xs leading-5 text-muted">{description}</span>
      </span>
    </button>
  )
}

function Field({ label, required, error, hint, className, children }: { label: string; required?: boolean; error?: string; hint?: string; className?: string; children: ReactNode }) {
  return (
    <label className={className}>
      <span className="mb-2 flex items-center justify-between gap-3 text-sm font-bold text-ink">
        <span>{label}{required && <span className="ml-1 text-danger">*</span>}</span>
        {hint && <span className="text-[11px] font-normal text-muted">{hint}</span>}
      </span>
      {children}
      {error && <span className="mt-2 block text-xs font-medium text-danger" role="alert">{error}</span>}
    </label>
  )
}

/** M1.3 运费公式展示：base_amount + per_unit/unit；null 时 K4 显示「运费待确认（购物车结算）」 */
function formatShipping(offer: PlatformOffer): string {
  const shipping = offer.shipping
  if (!shipping || shipping.base_amount === null || shipping.base_amount === undefined) {
    return '运费待确认（购物车结算）'
  }
  const parts: string[] = []
  if (typeof shipping.base_amount === 'number') parts.push(`¥${shipping.base_amount}`)
  if (typeof shipping.per_unit === 'number' && shipping.per_unit > 0 && shipping.unit) {
    parts.push(`+¥${shipping.per_unit}/${shipping.unit === 'per_order' ? '单' : shipping.unit}`)
  }
  return parts.length ? parts.join(' ') : '运费待确认（购物车结算）'
}

/** M1.3 满赠规则展示 */
function formatGiftRule(offer: PlatformOffer): string {
  const gift = offer.gift_rule
  if (!gift) return '无满赠规则'
  // PINKYPOP 等 basis 为 pending_review 时显示「待确认」
  if (gift.basis === 'pending_review') return '待确认'
  const threshold = gift.threshold_amount
  const currency = gift.threshold_currency === 'CNY' ? '¥' : gift.threshold_currency ?? ''
  if (threshold === null || threshold === undefined) return '待确认'
  const limit = gift.per_order_limit
    ? `（每单限 ${gift.per_order_limit}${gift.stackable === false ? '，不叠加' : ''}）`
    : ''
  return `${currency}${threshold} 满一张${gift.item_description ? ` · ${gift.item_description}` : ''}${limit}`
}

/** 规则状态展示 */
function formatRuleStatus(offer: PlatformOffer): string {
  if (offer.rule_status === 'verified') return '已核实'
  if (offer.rule_status === 'pending_review') return '待审核'
  return offer.rule_status || '未知'
}

/** per_order_limit 展示 */
function formatPerOrderLimit(product: PlatformOfferProduct): string {
  if (product.per_order_limit === null || product.per_order_limit === undefined) return '待确认'
  return `每单限 ${product.per_order_limit} 件`
}

/** per_parcel_limit 展示：PINKYPOP BAG per_parcel_limit=1 时标「打包待确认」 */
function formatPerParcelLimit(product: PlatformOfferProduct): string {
  if (product.per_parcel_limit === null || product.per_parcel_limit === undefined) return '—'
  return `每包 ${product.per_parcel_limit} 件${product.limit_scope === null || product.limit_scope === 'pending_review' ? ' · 打包待确认' : ''}`
}

/** limit_scope 展示：null/pending_review 时「待确认」，不自动设为约束 */
function formatLimitScope(product: PlatformOfferProduct): string {
  if (product.limit_scope === null || product.limit_scope === undefined || product.limit_scope === 'pending_review') {
    return '待确认'
  }
  if (product.limit_scope === 'per_order') return '按单'
  if (product.limit_scope === 'per_parcel') return '按包'
  return product.limit_scope
}
