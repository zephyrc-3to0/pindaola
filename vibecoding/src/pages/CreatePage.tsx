import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Avatar, Button, Card, EmptyState, PageHeader, inputClass, textareaClass } from '../components/UI'
import { useToast } from '../components/Toast'
import { useAppStore } from '../store'
import type { EventProduct, PurchaseGuarantees } from '../types'
import { formatFullDateTime, money, navigate, toLocalInput, fromLocalInput } from '../utils'
import { eventOf, groupOf, isWelcomeExperimentEvent, latestCutDeadline, deadlineSourceText, isPlaceholderOrderDeadline, lineupForProduct, lineupSourceOf, lineupSourceText, memberPriceOf, productsOf, randomBundleEligible, randomBundlePending, randomAttributeIsSpecified, bundleEligible, packageContentsVerified, claimableMembersOf, verifiedMembersOf, type LineupSource } from '../lib/catalog'
import { guaranteeText } from '../lib/share'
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
import { PACKAGE_ITEMS_RANGE } from '../config'
import { getRoute } from '../utils'
import type { OpenItemInput, OpenProductDef, QuoteVersionSnapshot } from '../lib/shareOps'
import { fetchPlatformOffers, type PlatformOffer, type PlatformOfferProduct } from '../lib/platformOffersApi'

interface FormState {
  title: string
  /** 「拼车说明与规则」：合并后的单一可编辑输入 */
  notesRules: string
}

const NOTES_RULES_PLACEHOLDER = '说明下单、到货、发货安排与拼车规则；这一处填写后发布、预览与车次详情都只展示这一份内容。'

/**
 * V2.0 发布拼车页面（单页六个业务分区）。
 * 团体与活动由当前活动页面传入，不允许换成与上下文不一致的对象。
 *
 * M1.5 开车页体验修订：
 * - 移除「普通拼邮／整套凑套」整车必选项；选完平台后在唯一一份商品与开放设置列表按商品行配置。
 * - 车主也是购买者：同一列表、同一份限购与剩余数量；自购区只读汇总。
 * - 非 K4 平台按整车计划件数自动计算「预计国际运费」参考值，车主点击「采用此估算」才写入正式运费。
 * - 招募截止保持空白；官方截止 − 预留只作为参考，车主主动「采用此时间」才带入。
 * - 邮费收取方式 / 特典归属改为自由文本；原选项作为可点击示例。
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

  const [form, setForm] = useState<FormState>({ title: '', notesRules: '' })
  /**
   * 开放份额（车员占位用）：按「商品 × 成员款式」记录数量。
   * 2026-12-07 收尾：车主不再在行内预设开放件数；
   * openItems 只由「车员后续上车占位」写入，当前为空数组。
   */
  const [openItems, setOpenItems] = useState<OpenItemInput[]>([])
  /** WELCOME 实验：指定款车主已选成员（productId → 成员名） */
  const [heldMemberByProduct, setHeldMemberByProduct] = useState<Record<string, string | undefined>>({})
  /** 凑套方案：商品 → 套数与每套成员（车主主动开启凑套后才存在） */
  const [bundlePlans, setBundlePlans] = useState<Record<string, BundlePlan>>({})
  /** 车主自留的凑套位置（位置键 → 是否认领） */
  const [ownerClaims, setOwnerClaims] = useState<Record<string, boolean>>({})
  /** 车主优先自购（按件商品的行内选购；凑套位置见 ownerClaims） */
  const [ownerHeld, setOwnerHeld] = useState<Array<{ productId: string; member?: string; quantity: number; setIndex?: number }>>([])
  /**
   * D22 两步发车状态机：
   * - 'info'：第一步填发车信息（选活动/平台、开放商品、限购显示、邮费估算、招募截止、规则）；
   * - 'claim'：第二步车主优先认领（复用与车员相同的认领界面，认领完成或显式放弃才上架）。
   * 两步未完成前保持草稿态，不上架、广场不可见。
   */
  const [step, setStep] = useState<'info' | 'claim'>('info')
  /** step2 认领面板的选中态（与详情页认领卡片同一套选择逻辑） */
  const [claimProductId, setClaimProductId] = useState<string>('')
  const [claimMember, setClaimMember] = useState<string>('')
  const [claimQuantity, setClaimQuantity] = useState<number>(1)
  const [guarantees, setGuarantees] = useState<PurchaseGuarantees>({ fullSetOrdered: false, memberDesign: false })
  const [internationalFreight, setInternationalFreight] = useState('')
  /** 正式运费的采用来源（仅车主确认后写入）；未采用估算或手填时为空 */
  const [freightSource, setFreightSource] = useState('')
  const [minAmount, setMinAmount] = useState('600')
  const [maxPackageItems, setMaxPackageItems] = useState('20')
  /** 招募截止保持空白，车主自行填写或主动「采用此时间」 */
  const [deadline, setDeadline] = useState('')
  /** 车主已确认的招募截止采用来源（采用参考时间 / 车主手填）；未确认时为空 */
  const [deadlineSource, setDeadlineSource] = useState('')
  const [errors, setErrors] = useState<Record<string, string | undefined>>({})
  const [submitting, setSubmitting] = useState(false)

  // ---------- M1.3 平台报价 ----------
  const [offersLoading, setOffersLoading] = useState(false)
  const [offersError, setOffersError] = useState<string | null>(null)
  const [platformOffers, setPlatformOffers] = useState<PlatformOffer[]>([])
  const [selectedPlatformCode, setSelectedPlatformCode] = useState<string>('')
  /** 车主勾选开放的平台商品 product_key（与商品行状态同一份） */
  const [pickedProductKeys, setPickedProductKeys] = useState<string[]>([])
  /** 车员价覆盖（product_key → 元）；未设置时使用 group_price.amount */
  const [riderPriceOverrides, setRiderPriceOverrides] = useState<Record<string, number | null>>({})
  /** 邮费收取方式（自由文本，原选项作为可点击示例） */
  const [shippingChargeText, setShippingChargeText] = useState('')
  /** 特典归属（自由文本） */
  const [giftAttributionText, setGiftAttributionText] = useState('')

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

  /**
   * 切换平台：先标出受影响的内容（已勾选商品 / 车员价 / 已开启凑套），
   * 车主确认后再清空切换。保留车主已填的招募截止、运费与自由文本。
   */
  const confirmPlatformSwitch = (code: string) => {
    if (code === selectedPlatformCode) return
    const affected = pickedProductKeys.length + Object.keys(riderPriceOverrides).length
    if (affected > 0) {
      const ok = window.confirm(
        `切换到「${platformOffers.find((offer) => offer.platform_code === code)?.platform_name ?? code}」将清空当前已勾选的 ${pickedProductKeys.length} 个平台商品与 ${Object.keys(riderPriceOverrides).length} 项车员价。\n是否继续切换？`,
      )
      if (!ok) return
    }
    setSelectedPlatformCode(code)
    setPickedProductKeys([])
    setRiderPriceOverrides({})
  }

  const selectedOffer = useMemo(
    () => platformOffers.find((offer) => offer.platform_code === selectedPlatformCode) ?? null,
    [platformOffers, selectedPlatformCode],
  )

  /** 平台商品的有效车员价：优先取车主覆盖，其次 group_price.amount；缺失返回 null */
  const riderPriceFor = (product: PlatformOfferProduct | undefined | null): number | null => {
    if (!product) return null
    const override = riderPriceOverrides[product.product_key]
    if (override !== undefined) return override
    const base = product.group_price?.amount
    return typeof base === 'number' && Number.isFinite(base) ? base : null
  }

  /** 勾选/取消开放平台商品（同一份状态供商品行、开放设置和发布消费） */
  const togglePickedProduct = (product: PlatformOfferProduct, picked: boolean) => {
    if (picked) {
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

  // 招募截止保持空白：程序不自动填写，只展示参考值

  // 草稿恢复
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
    // 兼容旧草稿：notesRules 缺失时把 description + rules 合并恢复；都为空才给默认提示文案
    const legacyNotes = [draft.data.description, draft.data.rules].filter((value) => value && value.trim()).join('\n')
    setForm({
      title: draft.title === '未命名草稿' ? '' : draft.title,
      notesRules: draft.data.notesRules?.trim() || legacyNotes,
    })
    setOpenItems(restoredItems)
    setOwnerHeld(draft.data.ownerHeld.filter((held) => !held.member))
    setGuarantees(draft.data.guarantees)
    setInternationalFreight(String(draft.data.internationalFreight ?? ''))
    setFreightSource(draft.data.freightSource ?? '')
    setMinAmount(String(draft.data.minAmount ?? 600))
    setMaxPackageItems(String(draft.data.maxPackageItems ?? 20))
    setDeadline(draft.data.deadline ? toLocalInput(draft.data.deadline) : '')
    setDeadlineSource(draft.data.deadlineSource ?? '')
    setShippingChargeText(draft.data.shippingChargeText ?? '')
    setGiftAttributionText(draft.data.giftAttributionText ?? '')
    if (draft.data.pickedProductKeys) setPickedProductKeys(draft.data.pickedProductKeys)
    if (draft.data.riderPriceOverrides) setRiderPriceOverrides(draft.data.riderPriceOverrides)

    // 凑套草稿：按商品聚合全部「套次 × 成员」记录再还原
    // 但仅当商品当前仍满足 bundleEligible（randomConfirmed && packageContentsVerified）时才还原；
    // 否则视为草稿已失效的凑套位置，不还原凑套 plan，也不生成凑套 slot。
    const plans: Record<string, BundlePlan> = {}
    const claims: Record<string, boolean> = {}
    const productIds = [...new Set(draft.data.productGroups.map((item) => item.productId))]
    productIds.forEach((productId) => {
      const product = products.find((entry) => entry.id === productId)
      if (!bundleEligible(product)) return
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
      // 草稿恢复时凑套位置同样需要 bundleEligible 才恢复自留
      const product = products.find((entry) => entry.id === held.productId)
      if (!bundleEligible(product)) return
      const count = Math.max(1, held.quantity)
      const start = held.setIndex ?? 0
      for (let index = 0; index < count; index += 1) {
        claims[bundlePositionKey(held.productId, held.member, start + index)] = true
      }
    })
    setBundlePlans(plans)
    setOwnerClaims(claims)
  }, [draft?.id])

  const updateField = (field: keyof FormState, value: string) => {
    setForm((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
  }

  const openKey = (productId: string, member?: string) => `${productId}::${member ?? ''}`

  const updatePlan = (productId: string, plan: BundlePlan) => {
    setBundlePlans((current) => ({ ...current, [productId]: plan }))
  }

  /** 车主认领数量（按件商品）：与后续车员占位共用同一剩余数量与每单限购 */
  const setHeldQuantity = (productId: string, member: string | undefined, quantity: number) => {
    const key = openKey(productId, member)
    const packageCapacity = Math.max(PACKAGE_ITEMS_RANGE.min, Math.min(PACKAGE_ITEMS_RANGE.max, Number(maxPackageItems) || 1))
    // 剩余 = 整车计划件数 − 已被占用件数（车主自购 + 后续车员占位 openItems + 凑套位置）
    const occupiedByProduct = (items: Array<{ productId: string; member?: string; quantity: number }>) => (
      items.filter((item) => item.productId === productId).reduce((sum, item) => sum + item.quantity, 0)
    )
    const alreadyHeld = occupiedByProduct(ownerHeld.filter((item) => openKey(item.productId, item.member) !== key))
    const opened = occupiedByProduct(openItems)
    const maximum = Math.max(0, packageCapacity - alreadyHeld - opened - bundleOpenItems.filter((item) => item.productId === productId).length)
    // per_order_limit 按同商品实际件数累计：车主自购不得让累计（车主自购 + 车员占位）超过每单上限
    const perOrderLimit = perOrderLimitOf(productId)
    const perOrderMax = perOrderLimit === null
      ? maximum
      : Math.max(0, Math.min(maximum, perOrderLimit - alreadyHeld - opened - bundleOpenItems.filter((item) => item.productId === productId).length))
    setOwnerHeld((current) => {
      const index = current.findIndex((item) => openKey(item.productId, item.member) === key)
      const copy = [...current]
      const normalized = Math.max(0, Math.min(perOrderMax, Math.floor(quantity)))
      if (index >= 0) {
        copy[index] = { ...copy[index], quantity: normalized }
      } else {
        // 首次为该商品/成员建自购条目时，直接写入 normalized 件数（写 0 会被下方 filter 滤掉）
        copy.push({ productId, member, quantity: normalized })
      }
      return copy.filter((item) => item.quantity > 0)
    })
  }

  const heldQuantityOf = (productId: string, member?: string) => {
    const key = openKey(productId, member)
    return ownerHeld.find((item) => openKey(item.productId, item.member) === key)?.quantity ?? 0
  }

  // 开放商品元数据列表（pickedProductKeys → OpenProductDef[]），buildInput 与 step2 共用
  const openProductDefs = useMemo<OpenProductDef[]>(() => products
    .filter((product) => pickedProductKeys.includes(product.id))
    .map((product) => {
      const claimableMembers = claimableMembersOf(data, product)
      const riderPrice = riderPriceFor(selectedOffer?.products.find((p) => p.product_key === product.id))
      const offerProduct = selectedOffer?.products.find((p) => p.product_key === product.id)
      return {
        productId: product.id,
        name: product.name,
        spec: product.spec,
        category: product.category,
        riderPrice: riderPrice ?? memberPriceOf(product, claimableMembers[0]),
        catalogPrice: product.price,
        members: claimableMembers,
        perOrderLimit: offerProduct?.per_order_limit ?? null,
        perParcelLimit: offerProduct?.per_parcel_limit ?? null,
        limitScope: offerProduct?.limit_scope ?? null,
      }
    }), [products, pickedProductKeys, data, selectedOffer])

  // ---------- D22 step2 车主优先认领（与车员认领同一套选择/限购计数） ----------
  /** step2 可认领的开放商品列表（与车员端 openProducts 同源：pickedProductKeys） */
  const claimableOpenProducts = useMemo(() => {
    if (!selectedOffer) return []
    return openProductDefs.filter((def) => pickedProductKeys.includes(def.productId))
  }, [openProductDefs, pickedProductKeys, selectedOffer])

  const selectedClaimProduct = claimableOpenProducts.find((def) => def.productId === claimProductId)

  /** 该商品已被车主认领的件数（step2 暂存 ownerHeld） */
  const heldPiecesOfProduct = (productId: string) => ownerHeld
    .filter((item) => item.productId === productId)
    .reduce((sum, item) => sum + item.quantity, 0)

  /** step2 该商品剩余可认领件数（限购共享：平台限购 − 车主已认领） */
  const claimRemainingOf = (productId: string): number => {
    const perLimit = perOrderLimitOf(productId)
    const held = heldPiecesOfProduct(productId)
    if (perLimit === null) return Math.max(0, packageItems - heldTotal)
    return Math.max(0, Math.min(perLimit - held, packageItems - heldTotal))
  }

  /** step2 添加一次认领（校验同详情页：成员必选、数量整数、不超限购/余量） */
  const addClaimToHeld = () => {
    if (!selectedClaimProduct) {
      showToast('请先选择要认领的商品。', 'error')
      return
    }
    if (selectedClaimProduct.members.length > 0 && !claimMember) {
      showToast('请先选择成员。', 'error')
      return
    }
    const qty = Math.max(1, Math.floor(claimQuantity))
    if (!Number.isInteger(qty) || qty <= 0) {
      showToast('认领数量必须是大于 0 的整数。', 'error')
      return
    }
    const remaining = claimRemainingOf(selectedClaimProduct.productId)
    if (qty > remaining) {
      showToast(`该商品当前剩余可认领 ${remaining} 件，请减少数量。`, 'error')
      return
    }
    setHeldQuantity(selectedClaimProduct.productId, selectedClaimProduct.members.length > 0 ? claimMember : undefined, qty)
    setClaimQuantity(1)
    showToast(`已认领 ${selectedClaimProduct.name} × ${qty} 件`, 'success')
  }

  /** step2 移除一次车主认领 */
  const removeHeld = (productId: string, member: string | undefined) => {
    const key = openKey(productId, member)
    setOwnerHeld((current) => current.filter((item) => openKey(item.productId, item.member) !== key))
  }

  /** step2 出口 1：认领完成（≥1 件）→ 上架 */
  const confirmAndPublish = () => {
    if (heldTotal <= 0) {
      showToast('请至少认领 1 件，或点「本车我不自购」放弃优先权。', 'error')
      return
    }
    publishAction()
  }

  /** step2 出口 2：本车我不自购（显式放弃优先权）→ 上架 */
  const waiveAndPublish = () => {
    setOwnerHeld([])
    publishAction()
  }

  /** 阶段 4：车主自定义拼车售价（按商品独立维护，不再写入 openItems） */
  const [customItemPrices, setCustomItemPrices] = useState<Record<string, number | undefined>>({})
  const itemPriceOf = (product: EventProduct) => customItemPrices[product.id] ?? product.price
  const setItemPrice = (productId: string, price: number) => {
    setCustomItemPrices((current) => ({ ...current, [productId]: Math.max(0, price) }))
    setErrors((current) => ({ ...current, items: undefined }))
  }

  /**
   * per_order_limit 拦截：按「同商品实际件数累计」（车主自购 + 车员开放同商品件数）。
   * 以 YETI BAG 每单限 3 件为例：车主买 1 件后车员同商品开放最多 2 件，合计第 4 件拦截。
   * 统一口径：仅当 limitScope === 'per_order' 时硬拦截；
   * limitScope=pending_review / null / 空 / per_parcel 都不硬拦截，只展示。
   */
  const perOrderLimitOf = (productId: string): number | null => {
    if (!selectedOffer) return null
    const item = selectedOffer.products.find((offerProduct) => offerProduct.product_key === productId)
    if (!item || item.limit_scope !== 'per_order') return null
    if (item.per_order_limit === null || item.per_order_limit === undefined || item.per_order_limit <= 0) return null
    return Math.floor(item.per_order_limit)
  }

  /**
   * 同商品已累计件数（per_order_limit 口径）。
   * 2026-12-07 收尾：累计 = 车主自购（ownerHeld）+ 车员实际占位（riderPlaced）+ 凑套位置件数。
   * 发布前 openItems 由车主不再预设，只代表「当前已被车员占位的件数」；
   * 勾选「开放这个商品」本身占用 0 件。
   */
  const cumulativePiecesOf = (productId: string) => {
    const riderPlaced = openItems
      .filter((item) => item.productId === productId)
      .reduce((sum, item) => sum + item.quantity, 0)
    const held = ownerHeld
      .filter((item) => item.productId === productId)
      .reduce((sum, item) => sum + item.quantity, 0)
    const bundlePieces = bundleOpenItems.filter((item) => item.productId === productId).length
    return riderPlaced + held + bundlePieces
  }

  /** 同商品还可增加的件数（受 per_order_limit 约束）；无上限时返回 null */
  const remainingPerOrderPiecesOf = (productId: string): number | null => {
    const limit = perOrderLimitOf(productId)
    if (limit === null) return null
    return Math.max(0, limit - cumulativePiecesOf(productId))
  }

  const freightNumber = (() => {
    const value = Number(internationalFreight)
    return Number.isFinite(value) && value >= 0 ? value : 0
  })()
  const minAmountNumber = Number(minAmount) || 0
  const packageItems = Math.max(PACKAGE_ITEMS_RANGE.min, Math.min(PACKAGE_ITEMS_RANGE.max, Number(maxPackageItems) || 1))

  /**
   * 凑套方案：每个商品读取「商品已核实名单 → 活动指定阵容 → 团体官方名单」，
   * 再按「套次 × 成员」展开成位置。只有购买规则已确认存在随机发货的商品，
   * 才允许车主主动开启凑套。
   */
  const bundleEntries = useMemo(() => products.map((product) => {
    const members = lineupForProduct(data, eventId, product.id)
    const plan = bundlePlans[product.id] ?? defaultBundlePlan(product.id, members, 1, false)
    const verified = verifiedMembersOf(data, product.id)
    const randomConfirmed = randomBundleEligible(product)
    // RANDOM A：randomAttribute 命中「随机 / RANDOM」但 packageContents 待核实
    // → 凑套入口显示「待核实」并禁用，车员按件认领
    const randomPending = randomBundlePending(product)
    // 整套定义是否已核实（packageContents 非空且有成员/款式列表）
    const contentsVerified = packageContentsVerified(product)
    // 凑套开启统一门控：randomConfirmed && contentsVerified
    const bundleOk = bundleEligible(product)
    const specifiedConfirmed = randomAttributeIsSpecified(product)
    // WELCOME 实验：仅在 WELCOME 活动、主商品未确认随机且已有已核实成员款式时，
    // 展开「指定款按件购买 + 单选成员款」。其他活动保持现有行为。
    const welcomeExperiment = isWelcomeExperimentEvent(event, product) && verified.length > 0
    return {
      product,
      members,
      plan: bundleOk ? plan : { ...plan, opened: false },
      verified,
      randomConfirmed,
      randomPending,
      contentsVerified,
      bundleOk,
      specifiedConfirmed: specifiedConfirmed || welcomeExperiment,
      welcomeExperiment,
      source: lineupSourceOf(data, eventId, product.id),
      positions: bundleOk && plan.opened ? bundlePositionsOf(plan) : [],
    }
  }), [products, bundlePlans, data, eventId, event])

  /** 凑套开放位置（仅已开启凑套的商品） */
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

  /** 车主自留的凑套位置（只读汇总） */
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

  /** 整车计划总件数：开放份数 + 车主认领数量（凑套位置按 1 件计） */
  const totalPieces = useMemo(() => {
    const opened = openItems.reduce((sum, item) => sum + item.quantity, 0)
    const held = ownerHeld.reduce((sum, item) => sum + item.quantity, 0)
    return opened + held + bundleOpenItems.length
  }, [openItems, ownerHeld, bundleOpenItems])

  /** 已勾选「开放这个商品」的商品种类数（pickedProductKeys）+ 凑套开放位置数 */
  const selectedProductCount = pickedProductKeys.length + bundleOpenItems.length
  const totalShares = totalPieces
  const heldTotal = ownerHeld.reduce((sum, item) => sum + item.quantity, 0) + bundleOwnerHeld.length
  const estimatedGoods = (
    openItems.reduce((sum, item) => sum + item.quantity * item.price, 0)
    + bundleOpenItems.reduce((sum, item) => sum + item.quantity * item.price, 0)
    + ownerHeld.reduce((sum, item) => {
      const product = products.find((entry) => entry.id === item.productId)
      return sum + item.quantity * memberPriceOf(product, item.member)
    }, 0)
  )

  // ---------- 国际运费估算（非 K4 平台） ----------
  /**
   * 平台运费口径（D23）：
   * - per_order 平台（YETI/AIKEN）：金额 = base + per_unit × (预拼件数 − 1)，自动给金额。
   * - per_parcel 平台（PINKYPOP）：包裹数按预拼清单构成估算，不自动给金额，金额车主手填。
   *   单一商品：ceil(件数 ÷ 该商品每包上限)；混买取四项最大值各自向上取整：
   *   总件数÷15、大件÷1、随机小物÷30、其余÷5（同组共享额度为演示保守假设）。
   *   无商品构成（仅预拼总件数）→ 不给数字，显示「待选商品后估算」。
   */
  const freightEstimate = useMemo(() => {
    if (!selectedOffer) return null
    const shipping = selectedOffer.shipping
    if (!shipping || shipping.base_amount === null || shipping.base_amount === undefined) return null
    const base = Number(shipping.base_amount)
    const perUnit = typeof shipping.per_unit === 'number' ? shipping.per_unit : 0
    const pieces = Math.max(0, packageItems)
    const perParcel = shipping.unit === 'per_parcel'

    // per_order 平台：按预拼件数自动给金额（YETI 预拼 20 → ¥26 + ¥3×19 = ¥83）
    if (!perParcel) {
      const estimate = base + (perUnit > 0 ? perUnit * Math.max(0, pieces - 1) : 0)
      const basis = `基础费 ¥${base}${perUnit > 0 ? ` + ¥${perUnit} × ${Math.max(0, pieces - 1)} 件加价` : ''}（预拼 ${pieces} 件，首件含在基础费内）`
      return { amount: estimate, basis, parcels: 1, perParcel: false }
    }

    // per_parcel 平台（PINKYPOP）：D23 按构成估算包裹数
    // 预拼清单构成 = 开放件数 + 车主认领件数（按商品）
    let big = 0
    let random = 0
    let rest = 0
    let total = 0
    openProductDefs.forEach((def) => {
      const opened = openItems.filter((item) => item.productId === def.productId).reduce((sum, item) => sum + item.quantity, 0)
      const held = ownerHeld.filter((item) => item.productId === def.productId).reduce((sum, item) => sum + item.quantity, 0)
      const qty = opened + held
      total += qty
      if (def.perParcelLimit === 1) big += qty
      else if (def.perParcelLimit === 30) random += qty
      else rest += qty
    })

    // 无商品构成 → 待选商品后估算，不给数字
    if (total === 0) {
      return { amount: null, basis: '待选商品后估算（需先勾选开放商品并认领）', parcels: 0, perParcel: true }
    }

    // 混买取四项最大值各自向上取整
    const byTotal = Math.ceil(total / 15)
    const byBig = Math.ceil(big / 1)
    const byRandom = Math.ceil(random / 30)
    const byRest = Math.ceil(rest / 5)
    const parcels = Math.max(byTotal, byBig, byRandom, byRest)
    const basis = `预计 ${parcels} 包（总件数÷15=${byTotal}、大件÷1=${byBig}、随机小物÷30=${byRandom}、其余÷5=${byRest}，取最大值；同组共享额度为演示保守假设），邮费以购物车结算为准`
    return { amount: null, basis, parcels, perParcel: true }
  }, [selectedOffer, packageItems, openProductDefs, openItems, ownerHeld])

  /** K4 继续显示「运费待确认（购物车结算）」并允许手填 */
  const isK4 = selectedOffer?.platform_code === 'K4'

  /** 已有正式运费在参考值失效时提示复核 */
  const staleFreight = Boolean(internationalFreight) && Boolean(selectedOffer) && !freightEstimate && !isK4

  /**
   * 招募截止冲突提示：车主已选截止晚于「真实已知下单截止」时提示。
   * 占位值不参与比较（待确认），也不会阻止发布。
   */
  const deadlineConflict = (() => {
    if (!deadline) return ''
    const chosen = new Date(fromLocalInput(deadline)).getTime()
    if (Number.isNaN(chosen)) return ''
    if (latestCut && chosen > new Date(latestCut).getTime()) {
      return `冲突提示：当前招募截止晚于已知的下单截止时间（${formatFullDateTime(latestCut)}）；切平台后已保留你的原选值，请按新口径调整或确认沿用。`
    }
    return ''
  })()

  /** 官方/平台下单截止是否待确认（占位值） */
  const deadlinePending = isPlaceholderOrderDeadline(event?.orderDeadline)
  /** 招募时间参考来源文案（无真实来源时显示「暂无截止来源」） */
  const cutSourceLabel = deadlineSourceText(event)

  const validate = () => {
    const next: Record<string, string | undefined> = {}
    if (form.title.trim().length < 4) next.title = '请填写至少 4 个字的拼车标题。'
    if (form.notesRules.trim().length < 10) next.notesRules = '请至少用 10 个字说明拼车安排与规则。'
    // 2026-12-07 收尾：发布不再要求「车员开放件数 > 0」。
    // 只要勾选了至少一个「开放这个商品」（pickedProductKeys）或存在凑套开放位置即可发布；
    // 勾选本身占用 0 件，尚无车员占位时也能发布模拟车。
    if (pickedProductKeys.length === 0 && bundleOpenItems.length === 0) {
      next.items = '请至少勾选一个「开放这个商品」。'
    }
    if (!deadline) next.deadline = '请选择招募截止时间。'
    else if (latestCut && new Date(fromLocalInput(deadline)).getTime() > new Date(latestCut).getTime()) {
      next.deadline = `不能晚于已知的下单截止时间（${formatFullDateTime(latestCut)}）。`
    }
    if (freightNumber < 0) next.freight = '国际运费不能为负数。'
    if (minAmountNumber <= 0) next.minAmount = '最低成团金额需要大于 0。'
    if (packageItems < PACKAGE_ITEMS_RANGE.min) next.packageItems = '包裹最大件数至少为 1。'
    if (heldTotal > packageItems) next.items = '车主自购总件数不能超过整车包裹上限。'
    // per_order_limit 按同商品实际件数累计兜底校验（输入钳制之外防止越界）
    const overLimitProduct = products.find((product) => {
      const limit = perOrderLimitOf(product.id)
      return limit !== null && cumulativePiecesOf(product.id) > limit
    })
    if (overLimitProduct) {
      const limit = perOrderLimitOf(overLimitProduct.id)!
      next.items = `「${overLimitProduct.name}」每单限 ${limit} 件（含车主自购与车员实际占位的同商品件数累计），请把同商品总件数降到 ${limit} 件以内。`
    }
    setErrors(next)
    return Object.keys(next).length === 0
  }

  /**
   * 发布载荷。2026-12-07 收尾：
   * - 车主勾选「开放这个商品」本身占 0 件，不再展开为固定 slot；
   * - 开放商品元数据（productId、车员价、限购规则、可选手动款式）写入 openProducts；
   * - 车员上车时通过 dynamicClaimOp 按余量与 per_order 限购动态创建 slot；
   * - 车主自购（ownerHeld）直接占位，不额外生成开放份额。
   */
  const buildInput = () => {
    const ownerHeldItems = ownerHeld.map((held) => ({ ...held, setIndex: undefined }))

    // 开放商品元数据（openProductDefs 已提为组件级 useMemo，与 step2 认领列表同源）
    // 发布门控：bundleOpenItems 二次过滤，只保留 bundleEligible=true 的商品凑套位置。
    // UI 层已禁用凑套开关，但发布载荷仍按 bundleEligible 兜底，防止草稿恢复/并发状态
    // 把缺成员池或整套定义未核实的凑套位置写进已发布车次。
    const items: OpenItemInput[] = bundleOpenItems.filter((item) => {
      const product = products.find((entry) => entry.id === item.productId)
      return bundleEligible(product)
    })
    // 车主自留凑套位置同样只保留 bundleEligible=true 的商品
    const heldBundleItems = bundleOwnerHeld.filter((held) => {
      const product = products.find((entry) => entry.id === held.productId)
      return bundleEligible(product)
    })
    return {
      sourceDraftId: draft?.id,
      title: form.title.trim(),
      groupId,
      eventId,
      description: form.notesRules.trim(),
      rules: form.notesRules.trim(),
      // 移除整车模式必选项；行内凑套商品按 bundle 语义展开位置，其余按件开放
      purchaseMode: items.length ? 'bundle' as const : 'single' as const,
      openItems: items,
      openProducts: openProductDefs,
      guarantees: {
        fullSetOrdered: guarantees.fullSetOrdered || items.length > 0,
        memberDesign: guarantees.memberDesign,
      },
      fallbackRule: form.notesRules.trim(),
      deadline: fromLocalInput(deadline),
      deadlineSource,
      internationalFreight: freightNumber,
      minAmount: minAmountNumber,
      maxPackageItems: packageItems,
      ownerHeld: [
        ...ownerHeldItems,
        ...heldBundleItems,
      ],
      platformEventId: selectedOffer ? `${eventId}::${selectedOffer.platform_code}` : undefined,
      quoteVersionSnapshot: selectedOffer ? buildQuoteSnapshot(selectedOffer) : undefined,
      ownerNotesRules: form.notesRules.trim(),
      shippingChargeText: shippingChargeText.trim(),
      giftAttributionText: giftAttributionText.trim(),
      freightSource,
    }
  }

  /** M1.3 把当前选中的平台报价快照压缩为车次快照结构 */
  const buildQuoteSnapshot = (offer: PlatformOffer): QuoteVersionSnapshot => ({
    platformCode: offer.platform_code,
    platformName: offer.platform_name,
    offerVersion: offer.offer_version,
    publishedAt: offer.published_at,
    shippingChargeText: shippingChargeText.trim() || undefined,
    giftAttributionText: giftAttributionText.trim() || undefined,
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

  /** D22 发布动作：两步发车的共用上架出口（step2 认领完成 / 放弃优先权都调它） */
  const publishAction = async () => {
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

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    await publishAction()
  }

  const saveDraftAction = () => {
    const result = saveDraft({
      id: draft?.id,
      groupId,
      eventId,
      title: form.title || '未命名草稿',
      data: {
        description: form.notesRules.trim(),
        rules: form.notesRules.trim(),
        notesRules: form.notesRules.trim(),
        purchaseMode: bundleOpenItems.length ? 'bundle' : 'single',
        productGroups: [
          ...openItems.map((item) => ({ productId: item.productId, member: item.member, quantity: item.quantity, price: item.price })),
          ...bundleOpenItems.map((item) => ({
            productId: item.productId,
            member: item.member,
            quantity: item.quantity,
            price: item.price,
            setIndex: item.setIndex,
          })),
        ],
        guarantees,
        fallbackRule: form.notesRules.trim(),
        deadline,
        deadlineSource,
        internationalFreight: freightNumber,
        freightSource,
        minAmount: minAmountNumber,
        maxPackageItems: packageItems,
        ownerHeld: [
          ...ownerHeld.map((held) => ({ productId: held.productId, member: held.member, quantity: held.quantity, setIndex: undefined })),
          ...bundleOwnerHeld,
        ],
        shippingChargeText,
        giftAttributionText,
        pickedProductKeys,
        riderPriceOverrides,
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
        eyebrow={step === 'info' ? 'Step 1 · 填发车信息' : 'Step 2 · 车主优先认领'}
        title={step === 'info' ? '发起一辆拼车' : '车主认领（与车员认领同一界面）'}
        description={step === 'info'
          ? `在「${group.name} · ${event.name}」下填发车信息，完成后进入第二步车主认领。`
          : '以下认领界面与车员认领完全一致：同一商品列表、同一成员单选、同一限购计数。认领完成或显式放弃后才上架。'}
      />

      {/* D22 step2 车主优先认领面板（step==='claim' 时显示，复用与车员相同的认领逻辑） */}
      {step === 'claim' && (
        <Card className="mb-6">
          <div className="border-b border-linen bg-cream/70 px-5 py-4">
            <p className="font-serif text-sm italic text-sageDeep">第二步 · 车主优先认领</p>
          </div>
          <div className="p-5 space-y-4">
            <p className="text-xs font-semibold text-sageDeep">选择开放商品 + 成员款式 + 数量（与车员认领同一逻辑）</p>
            {claimableOpenProducts.length === 0 ? (
              <p className="text-xs text-muted">尚未勾选开放商品；请返回第一步勾选「开放这个商品」。</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  {claimableOpenProducts.map((def) => {
                    const isSelected = claimProductId === def.productId
                    const held = heldPiecesOfProduct(def.productId)
                    const remaining = claimRemainingOf(def.productId)
                    return (
                      <button
                        key={def.productId}
                        type="button"
                        onClick={() => {
                          setClaimProductId(def.productId)
                          setClaimMember('')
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
                          {money(def.riderPrice)} / 件 · 已认领 {held} 件
                          {def.perOrderLimit !== null && <span> · 每单限 {def.perOrderLimit} 件</span>}
                        </p>
                        {remaining > 0 && (
                          <p className={`mt-0.5 text-[11px] ${isSelected ? 'text-cream/70' : 'text-sageDeep'}`}>
                            剩余可认领 {remaining} 件
                          </p>
                        )}
                      </button>
                    )
                  })}
                </div>

                {selectedClaimProduct && (
                  <div className="rounded-xl border border-linen bg-cream p-4 space-y-3">
                    <p className="text-sm font-bold text-ink">{selectedClaimProduct.name} · {selectedClaimProduct.spec}</p>
                    {selectedClaimProduct.members.length > 0 && (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold text-ink">
                          选择成员款式<span className="ml-1 text-muted font-normal">（未选）</span>
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {selectedClaimProduct.members.map((member) => (
                            <button
                              key={member}
                              type="button"
                              onClick={() => setClaimMember(member)}
                              aria-pressed={claimMember === member}
                              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                                claimMember === member
                                  ? 'border-sage bg-sageSoft text-primaryDark'
                                  : 'border-linen bg-white text-muted hover:border-sage/40 hover:text-ink'
                              }`}
                            >
                              {member}
                            </button>
                          ))}
                        </div>
                        <p className="mt-1.5 text-[11px] text-muted">必须主动点选一个成员款式才能提交认领。</p>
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
                        max={claimRemainingOf(selectedClaimProduct.productId)}
                      />
                      <span className="text-[11px] text-muted">剩余可认领 {claimRemainingOf(selectedClaimProduct.productId)} 件</span>
                      <Button size="sm" onClick={addClaimToHeld}>添加认领</Button>
                    </div>
                  </div>
                )}

                {/* 已认领清单（ownerHeld 暂存） */}
                {ownerHeld.length > 0 && (
                  <div className="rounded-xl border border-linen bg-white p-4">
                    <p className="text-xs font-semibold text-ink">已认领清单（{heldTotal} 件）</p>
                    <ul className="mt-2 space-y-1.5">
                      {ownerHeld.map((held) => {
                        const def = claimableOpenProducts.find((item) => item.productId === held.productId)
                        return (
                          <li key={openKey(held.productId, held.member)} className="flex items-center justify-between text-xs">
                            <span className="text-ink">{def?.name ?? held.productId}{held.member ? ` · ${held.member}` : ''} × {held.quantity} 件</span>
                            <button
                              type="button"
                              className="text-[11px] text-muted hover:text-error"
                              onClick={() => removeHeld(held.productId, held.member)}
                            >
                              移除
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )}
              </>
            )}
          </div>
        </Card>
      )}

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
              <Field label="拼车说明与规则" required error={errors.notesRules} className="sm:col-span-2" hint="一处填写，发布预览与车次详情只展示这一份">
                <textarea className={textareaClass} value={form.notesRules} onChange={(e) => updateField('notesRules', e.target.value)} placeholder={NOTES_RULES_PLACEHOLDER} maxLength={500} />
              </Field>
            </div>
          </Card>

          {/* 01.5 平台报价（M1.3） */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="01+" title="平台报价选择" hint="从已发布的平台快照中选择一个，作为本车报价、运费与限购依据" />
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
                      onClick={() => confirmPlatformSwitch(offer.platform_code)}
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

                    {/* 车主规则区：邮费收取方式 / 特典归属改为自由文本 */}
                    <div className="grid gap-4 sm:grid-cols-2">
                      <Field label="邮费收取方式" hint="自由文本；原选项可点击填入后继续修改">
                        <input
                          className={inputClass}
                          value={shippingChargeText}
                          onChange={(e) => setShippingChargeText(e.target.value)}
                          placeholder="例如：含在车员价 / 额外收取 / 待确认"
                          maxLength={60}
                        />
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {['含在车员价', '额外收取', '待确认'].map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              onClick={() => setShippingChargeText(suggestion)}
                              className="rounded-full border border-linen bg-white px-2.5 py-1 text-[11px] text-muted hover:border-sage/40 hover:text-ink"
                            >
                              {suggestion}
                            </button>
                          ))}
                        </div>
                      </Field>
                      <Field label="特典归属" hint="自由文本；原选项可点击填入后继续修改">
                        <input
                          className={inputClass}
                          value={giftAttributionText}
                          onChange={(e) => setGiftAttributionText(e.target.value)}
                          placeholder="例如：归凑满者 / 抽签 / 按调价 / 不吞满赠"
                          maxLength={60}
                        />
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {['归凑满者', '抽签', '按调价', '不吞满赠'].map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              onClick={() => setGiftAttributionText(suggestion)}
                              className="rounded-full border border-linen bg-white px-2.5 py-1 text-[11px] text-muted hover:border-sage/40 hover:text-ink"
                            >
                              {suggestion}
                            </button>
                          ))}
                        </div>
                      </Field>
                    </div>
                  </div>
                )}
              </div>
            )}
          </Card>

          {/* 02 商品与开放设置（唯一一份列表） */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="02" title="商品与开放设置" hint="按商品行配置开放、车员价、限购与车主购买；行内可主动开启凑套" />
            {errors.items && <p className="mb-4 text-xs font-medium text-danger" role="alert">{errors.items}</p>}
            <p className="mb-4 rounded-xl bg-cream px-4 py-3 text-xs leading-5 text-primaryDark">
              商品成员与可选款式来自已核实的目录资料；只有购买规则已确认随机发货的商品行才提供凑套开关。
              车主也是购买者：在同行选购自己要买的件数或凑套位置，与车员共用同一份限购与剩余数量。
            </p>
            <div className="space-y-4">
              {bundleEntries.map((entry) => (
                <UnifiedProductRow
                  key={entry.product.id}
                  product={entry.product}
                  members={entry.members}
                  verified={entry.verified}
                  randomConfirmed={entry.randomConfirmed}
                  randomPending={entry.randomPending}
                  contentsVerified={entry.contentsVerified}
                  bundleOk={entry.bundleOk}
                  specifiedConfirmed={entry.specifiedConfirmed}
                  plan={entry.plan}
                  source={entry.source}
                  positions={entry.positions}
                  claims={ownerClaims}
                  offerProduct={selectedOffer?.products.find((item) => item.product_key === entry.product.id) ?? null}
                  platformSelected={Boolean(selectedOffer)}
                  picked={pickedProductKeys.includes(entry.product.id)}
                  riderPrice={selectedOffer ? riderPriceFor(selectedOffer.products.find((item) => item.product_key === entry.product.id)) : null}
                  onTogglePicked={(picked) => {
                    const offerProduct = selectedOffer?.products.find((item) => item.product_key === entry.product.id)
                    if (offerProduct) togglePickedProduct(offerProduct, picked)
                    else {
                      // 未覆盖平台报价的活动商品：仍按目录商品开放，不补造报价
                      setPickedProductKeys((current) => (
                        picked ? [...new Set([...current, entry.product.id])] : current.filter((key) => key !== entry.product.id)
                      ))
                    }
                  }}
                  welcomeExperiment={entry.welcomeExperiment}
                  heldMember={heldMemberByProduct[entry.product.id]}
                  onHeldMemberChange={(member) => {
                    setHeldMemberByProduct((current) => ({ ...current, [entry.product.id]: member }))
                    // 切换成员时同步更新 ownerHeld 中的成员占位，默认 1 件
                    setOwnerHeld((current) => {
                      // 按件自购位置不带 setIndex（凑套位置走 ownerClaims）
                      const index = current.findIndex((item) => item.productId === entry.product.id && item.setIndex === undefined)
                      if (index >= 0) {
                        const copy = [...current]
                        copy[index] = { ...copy[index], member, quantity: Math.max(1, copy[index].quantity) }
                        return copy
                      }
                      // 之前没有按件自购，先建一个 1 件占位
                      return [...current, { productId: entry.product.id, member, quantity: 1 }]
                    })
                  }}
                  heldQuantity={heldQuantityOf(entry.product.id, heldMemberByProduct[entry.product.id])}
                  onHeldQuantityChange={(quantity) => setHeldQuantity(entry.product.id, heldMemberByProduct[entry.product.id], quantity)}
                  itemPrice={itemPriceOf(entry.product)}
                  onItemPriceChange={(price) => setItemPrice(entry.product.id, price)}
                  remainingPerOrderPieces={remainingPerOrderPiecesOf(entry.product.id)}
                  perOrderLimit={perOrderLimitOf(entry.product.id)}
                  onToggleOpened={(opened) => updatePlan(entry.product.id, toggleBundleOpened(entry.plan, opened))}
                  onChangeSets={(sets) => updatePlan(entry.product.id, resizeBundlePlan(entry.plan, sets))}
                  onToggleMember={(member, setIndex, included) => updatePlan(entry.product.id, toggleBundleMember(entry.plan, member, setIndex, included))}
                  onToggleClaim={(key) => setOwnerClaims((current) => ({ ...current, [key]: !current[key] }))}
                />
              ))}
            </div>

            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <Field label="最低成团金额" required error={errors.minAmount} hint="达到后可手动截团">
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">¥</span>
                  <input className={`${inputClass} pl-8`} value={minAmount} onChange={(e) => setMinAmount(e.target.value)} type="number" min="1" step="1" />
                </div>
              </Field>
              <Field label="整车国际包裹最大商品件数" required error={errors.packageItems} hint={`${PACKAGE_ITEMS_RANGE.min}–${PACKAGE_ITEMS_RANGE.max} 件；按件商品与凑套位置同车合计`}>
                <input className={inputClass} value={maxPackageItems} onChange={(e) => setMaxPackageItems(e.target.value)} type="number" min={PACKAGE_ITEMS_RANGE.min} max={PACKAGE_ITEMS_RANGE.max} />
              </Field>
            </div>
          </Card>

          {/* 03 车主优先自购（只读汇总） */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="03" title="车主优先自购" hint="只读汇总；请在上方「商品与开放设置」对应商品行选购" />
            <p className="text-sm leading-6 text-muted">
              自购份额会计入招募进度、采购清单与国际运费分摊，并单独保存为「车主自购记录」，不会伪造车主向自己付款的交易。
            </p>
            <div className="mt-4 space-y-2">
              {bundleOwnerHeld.length === 0 && ownerHeld.filter((item) => item.quantity > 0).length === 0 && (
                <p className="rounded-xl border border-dashed border-linen px-4 py-6 text-center text-xs text-muted">在上方商品行勾选开放并填写车主购买数量后，这里会列出自购明细。</p>
              )}
              {bundleOwnerHeld.map((held) => (
                <div key={bundlePositionKey(held.productId, held.member ?? '', held.setIndex ?? 0)} className="flex flex-wrap items-center gap-3 rounded-xl border border-linen bg-white px-3.5 py-2.5">
                  <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">
                    {products.find((product) => product.id === held.productId)?.name} · 第{(held.setIndex ?? 0) + 1}套 · {held.member}
                  </span>
                  <span className="text-[11px] text-muted">在凑套位置中取消勾选即可撤销自留</span>
                </div>
              ))}
              {ownerHeld.filter((item) => item.quantity > 0).map((item) => (
                <div key={openKey(item.productId, item.member)} className="flex flex-wrap items-center gap-3 rounded-xl border border-linen bg-white px-3.5 py-2.5">
                  <span className="min-w-0 flex-1 truncate text-sm font-bold text-ink">
                    {products.find((product) => product.id === item.productId)?.name} {item.member ? `· ${item.member}` : ''}
                  </span>
                  <span className="text-[11px] text-muted">{item.quantity} 件自购（与车员共用剩余数量）</span>
                </div>
              ))}
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">发布后、截团前，车主仍然可以追加自购剩余份额；已被车员付款占用的份额不会被覆盖。</p>
          </Card>

          {/* 04 费用设置 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="04" title="费用设置" hint="国际运费在发车时一次确定；参考值仅用于展示，正式值由车主确认" />
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="整车国际运费总额" required error={errors.freight} hint="可直接手填，或点击下方「采用此估算」带入">
                <div className="relative">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-sm font-semibold text-muted">¥</span>
                  <input className={`${inputClass} pl-8`} value={internationalFreight} onChange={(e) => { setInternationalFreight(e.target.value); setFreightSource('') }} type="number" min="0" step="0.01" />
                </div>
              </Field>
            </div>

            {/* 国际运费参考估算（非 K4） */}
            {selectedOffer && !isK4 && (
              <div className="mt-5 rounded-2xl bg-cream p-4">
                {freightEstimate ? (
                  <>
                    <p className="text-xs font-bold text-primaryDark">预计国际运费（参考值，未写入正式运费）</p>
                    {freightEstimate.amount !== null ? (
                      <p className="mt-1 text-sm font-black text-ink">{money(freightEstimate.amount)}</p>
                    ) : freightEstimate.perParcel && freightEstimate.parcels > 0 ? (
                      <p className="mt-1 text-sm font-black text-ink text-muted">预计 {freightEstimate.parcels} 包 · 邮费以购物车结算为准</p>
                    ) : (
                      <p className="mt-1 text-sm font-black text-ink text-muted">待选商品后估算</p>
                    )}
                    <p className="mt-1 text-[11px] text-muted">计费依据：{freightEstimate.basis}；费率来源：{selectedOffer.platform_name} v{selectedOffer.offer_version} 已核实报价</p>
                    {freightEstimate.amount !== null && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="mt-3"
                        onClick={() => {
                          setInternationalFreight(String(freightEstimate!.amount))
                          setFreightSource(`${selectedOffer.platform_code} v${selectedOffer.offer_version} 已核实运费口径估算（${freightEstimate.basis}）`)
                        }}
                      >
                        采用此估算
                      </Button>
                    )}
                    {staleFreight && (
                      <p className="mt-2 text-[11px] text-danger">已填写的正式运费与当前平台 / 件数口径不一致，请复核后沿用或调整。</p>
                    )}
                  </>
                ) : (
                  <p className="text-xs leading-5 text-muted">
                    该平台缺少已核实的国际运费口径（base_amount），无法自动估算。请直接手填正式运费。
                  </p>
                )}
              </div>
            )}
            {isK4 && (
              <div className="mt-5 rounded-2xl bg-cream p-4">
                <p className="text-xs font-bold text-primaryDark">运费待确认（购物车结算）</p>
                <p className="mt-1 text-[11px] text-muted">K4 邮费以购物车结算为准；请在右侧「整车国际运费总额」直接手填确认后的金额。</p>
              </div>
            )}

            <div className="mt-5 rounded-2xl bg-cream p-4">
              <p className="text-xs font-bold text-primaryDark">国际运费 AA 分摊规则</p>
              <ul className="mt-2 space-y-1.5 text-xs leading-5 text-primaryDark/85">
                <li>· 按商品件数均摊；每份商品或成员位置的国际运费权重相同</li>
                <li>· 车主自购部分同样参与分摊</li>
                <li>· 截团时按最终有效数量自动计算并生成账单，不需要车主再次录入</li>
                <li>· 国内打包费与国内运费在到货后的发货阶段另行结算</li>
              </ul>
            </div>

            <div className="mt-5">
              <p className="mb-2 text-sm font-bold text-ink">款式保障（两个开关互相独立）</p>
              <div className="space-y-2">
                <GuaranteeToggle
                  checked={guarantees.fullSetOrdered}
                  onChange={(value) => setGuarantees((current) => ({ ...current, fullSetOrdered: value }))}
                  label={guaranteeText.fullSetOrdered.label}
                  description={guaranteeText.fullSetOrdered.description}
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
            <SectionTitle index="05" title="招募时间" hint="占位截止标为待确认；招募时间由车主填写或主动采用参考值" />
            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="官方活动下单截止">
                <div className="flex min-h-11 items-center rounded-xl border border-linen bg-cream px-3.5 text-sm font-semibold text-ink">
                  {deadlinePending ? (
                    <span className="text-muted">待确认</span>
                  ) : (
                    <>
                      {formatFullDateTime(event.orderDeadline)}
                      <span className="ml-2 text-[11px] font-normal text-muted">{timezoneLabelOf(event.orderDeadline)}</span>
                    </>
                  )}
                </div>
                <p className="mt-1 text-[11px] leading-5 text-muted">
                  {deadlinePending
                    ? '当前活动目录的 orderDeadline 为演示占位值（后端审核尚未回传真实官方截止），标为「待确认」，不用于「采用此时间」或限制发布。'
                    : '来源：活动目录（后端审核已回传真实官方截止）。'}
                </p>
              </Field>
              <Field label="平台下单截止">
                <div className="flex min-h-11 items-center rounded-xl border border-linen bg-cream px-3.5 text-sm font-semibold text-ink">
                  <span className="text-muted">暂无截止来源</span>
                </div>
                <p className="mt-1 text-[11px] leading-5 text-muted">
                  {selectedOffer
                    ? `已选平台「${selectedOffer.platform_name}」快照暂未携带平台截止，待后端补齐。`
                    : '当前没有所选平台报价，平台下单截止暂无来源。'}
                </p>
              </Field>
              <Field label="招募截止时间" required error={errors.deadline} className="sm:col-span-2" hint={`保持空白，车主自行填写或主动「采用此时间」；采用后记录来源`}>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    className={inputClass}
                    value={deadline}
                    onChange={(e) => {
                      setDeadline(e.target.value)
                      // 车主手动改回手填口径：来源记录为「车主手填」
                      if (e.target.value) setDeadlineSource('车主手填')
                      else setDeadlineSource('')
                      setErrors((c) => ({ ...c, deadline: undefined }))
                    }}
                    type="datetime-local"
                  />
                  {latestCut && !deadlinePending && (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setDeadline(toLocalInput(latestCut))
                        setDeadlineSource(`${cutSourceLabel}（${timezoneLabelOf(latestCut)}）`)
                      }}
                    >
                      采用此时间
                    </Button>
                  )}
                </div>
                {!latestCut && !deadlinePending && (
                  <p className="mt-1 text-[11px] leading-5 text-muted">招募时间暂无真实来源参考，请车主自行填写。</p>
                )}
                {deadlineSource && (
                  <p className="mt-1 text-[11px] leading-5 text-sageDeep">
                    采用来源：{deadlineSource}
                  </p>
                )}
              </Field>
            </div>
            <p className="mt-3 text-xs leading-5 text-muted">
              招募时间由车主自行填写，或主动采用有真实来源的参考值（当前为「{cutSourceLabel}」）。
              切换平台后保留车主已选的招募时间；若与新的已知下单截止冲突，请按提示调整。
              {deadlineConflict && (
                <span className="mt-1 block text-danger">{deadlineConflict}</span>
              )}
            </p>
          </Card>

          {/* 06 规则与预览 */}
          <Card className="p-5 sm:p-7">
            <SectionTitle index="06" title="拼车规则与发布" hint="草稿统一在车主管理中查看" />
            <p className="text-sm leading-6 text-muted">
              拼车说明与规则已在第 01 步「基本信息」统一填写，此处不再重复输入；草稿、预览与发布都只读该份内容。
            </p>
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
                <p className="font-serif text-xs italic text-sageDeep">{bundleOpenItems.length ? '含凑套' : '普通拼邮'}</p>
                <p className="mt-1.5 text-xs leading-5 text-primaryDark">
                  最低成团 {money(minAmountNumber)}，整车计划 {totalShares} 件（包裹上限 {packageItems} 件）
                </p>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-3 rounded-xl bg-cream p-4">
                <div>
                  <p className="text-[11px] text-muted">开放商品</p>
                  <p className="mt-1 font-black text-ink">{selectedProductCount} 种</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted">车主自购</p>
                  <p className="mt-1 font-black text-ink">{heldTotal} 份</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted">最低成团金额</p>
                  <p className="mt-1 font-black text-ink">{money(minAmountNumber)}</p>
                </div>
                <div>
                  <p className="text-[11px] text-muted">整车国际运费</p>
                  <p className="mt-1 font-black text-ink">{money(freightNumber)}</p>
                </div>
              </div>
            </div>
            <div className="border-t border-linen p-5">
              {step === 'info' ? (
                <Button
                  type="button"
                  size="lg"
                  className="w-full"
                  disabled={!permissions.canCreate}
                  onClick={() => {
                    if (!validate()) {
                      showToast('还有信息没有填写完整，请检查标记项。', 'error')
                      return
                    }
                    setStep('claim')
                    window.scrollTo({ top: 0, behavior: 'smooth' })
                  }}
                >
                  下一步：车主认领 →
                </Button>
              ) : (
                <>
                  <Button type="button" size="lg" className="w-full" loading={submitting} onClick={confirmAndPublish}>
                    认领完成并上架（{heldTotal} 件）
                  </Button>
                  <Button type="button" variant="secondary" className="mt-2 w-full" loading={submitting} onClick={waiveAndPublish}>
                    本车我不自购（直接上架）
                  </Button>
                  <Button type="button" variant="ghost" className="mt-2 w-full" onClick={() => setStep('info')}>
                    ← 返回修改发车信息
                  </Button>
                </>
              )}
              <Button type="button" variant="secondary" className="mt-2 w-full" onClick={saveDraftAction}>保存草稿</Button>
              <Button type="button" variant="ghost" className="mt-2 w-full" onClick={() => navigate(`/event/${group.id}/${event.id}`)}>返回活动广场</Button>
              <p className="mt-3 text-center text-[11px] leading-5 text-muted">
                {step === 'info' ? '第二步完成车主认领后才上架，两步未完成前广场不可见' : '认领完成或显式放弃后立即上架到「' + event.name + '」的拼车广场'}
              </p>
            </div>
          </Card>
        </aside>
      </form>
    </>
  )
}

/**
 * 统一商品行：按件选购 + 行内凑套。
 * 商品成员与可选款式的展示独立于拼车模式和随机状态。
 */
function UnifiedProductRow({
  product,
  members,
  verified,
  randomConfirmed,
  randomPending,
  contentsVerified,
  bundleOk,
  specifiedConfirmed,
  welcomeExperiment,
  heldMember,
  onHeldMemberChange,
  plan,
  source,
  positions,
  claims,
  offerProduct,
  platformSelected,
  picked,
  riderPrice,
  onTogglePicked,
  heldQuantity,
  onHeldQuantityChange,
  itemPrice,
  onItemPriceChange,
  remainingPerOrderPieces,
  perOrderLimit,
  onToggleOpened,
  onChangeSets,
  onToggleMember,
  onToggleClaim,
}: {
  product: EventProduct
  members: string[]
  verified: string[]
  randomConfirmed: boolean
  /** RANDOM A：随机属性已确认但套组构成待核实 → 凑套入口显示「待核实」并禁用 */
  randomPending: boolean
  /** 整套定义是否已核实（packageContents 非空） */
  contentsVerified: boolean
  /** 凑套开启统一门控：randomConfirmed && contentsVerified */
  bundleOk: boolean
  specifiedConfirmed: boolean
  /** WELCOME 实验：主商品未确认随机且有已核实成员款式时为 true */
  welcomeExperiment: boolean
  /** 车主已选的指定款成员（单选） */
  heldMember?: string
  onHeldMemberChange: (member: string) => void
  plan: BundlePlan
  source: LineupSource
  positions: BundlePosition[]
  claims: Record<string, boolean>
  offerProduct: PlatformOfferProduct | null
  /** 已选择平台（用于判断「当前平台无报价」标注） */
  platformSelected: boolean
  picked: boolean
  riderPrice: number | null
  onTogglePicked: (picked: boolean) => void
  heldQuantity: number
  onHeldQuantityChange: (quantity: number) => void
  itemPrice: number
  onItemPriceChange: (price: number) => void
  /** per_order_limit 下同商品还可增加的件数；无每单上限时为 null */
  remainingPerOrderPieces: number | null
  /** 每单件数上限；无上限时为 null */
  perOrderLimit: number | null
  onToggleOpened: (opened: boolean) => void
  onChangeSets: (sets: number) => void
  onToggleMember: (member: string, setIndex: number, included: boolean) => void
  onToggleClaim: (key: string) => void
}) {
  const setIndexes = Array.from({ length: plan.sets }, (_, index) => index)
  const claimedCount = positions.filter((position) => claims[bundlePositionKey(product.id, position.member, position.setIndex)]).length
  const price = riderPrice ?? itemPrice
  /** 当前所选平台无该商品报价时明确标注；官网参考价单独显示 */
  const noPlatformOffer = platformSelected && !offerProduct

  return (
    <div className="rounded-2xl border border-linen bg-cream/60 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-bold text-ink">
            {product.name} · {product.spec}
            {noPlatformOffer && (
              <span className="ml-2 rounded-md bg-dangerSoft px-1.5 py-0.5 text-[10px] font-semibold text-danger">当前平台无报价</span>
            )}
          </p>
          <p className="mt-0.5 text-[11px] text-muted">
            {product.category} · {money(price)}
            {product.source === 'ai-reviewed' && product.officialPriceKrw ? (
              <span className="ml-1 text-muted">（官网参考价 {product.officialPriceKrw.toLocaleString()} KRW）</span>
            ) : null}
          </p>
          <p className="mt-1 text-[11px] font-semibold text-sageDeep">
            {specifiedConfirmed
              ? '已确认指定款：车员可选一个成员款、买一件，不提供凑套配置'
              : verified.length
                ? `已核实款式 / 成员：${verified.join(' / ')}（${lineupSourceText[source]}）`
                : lineupSourceText[source] === '暂无可用名单'
                  ? '名单缺失：按件选购，待目录补齐已核实成员后展示'
                  : `名单来源：${lineupSourceText[source]}（${members.length} 位）`}
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs font-semibold text-ink">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
            checked={picked}
            onChange={(event) => onTogglePicked(event.target.checked)}
          />
          开放这个商品
        </label>
      </div>

      {/* 平台报价行内信息 */}
      {offerProduct && (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted">
          <span>团购价：{riderPrice === null ? '缺失' : money(riderPrice)}</span>
          <span>单价单位：{offerProduct.price_unit ?? '待确认'}</span>
          <span>每单上限：{formatPerOrderLimit(offerProduct)}</span>
          <span>每包上限：{formatPerParcelLimit(offerProduct)}</span>
          <span>限购范围：{formatLimitScope(offerProduct)}</span>
        </div>
      )}

      {/* 按件选购区（勾选开放后展示；车员开放件数输入已移除，勾选即开放） */}
      {picked && (
        <div className="mt-3 space-y-2">
          {/* WELCOME 实验：指定款成员单选（车员与车主共用同一选择器） */}
          {welcomeExperiment && verified.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold text-ink">指定款成员</span>
              {verified.map((member) => (
                <button
                  key={member}
                  type="button"
                  onClick={() => onHeldMemberChange(member)}
                  aria-pressed={heldMember === member}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage/30 ${
                    heldMember === member
                      ? 'border-sage bg-sageSoft text-primaryDark'
                      : 'border-linen bg-white text-muted hover:border-sage/40 hover:text-ink'
                  }`}
                >
                  {member}
                </button>
              ))}
              <span className="text-[11px] text-muted">车员上车时也按同一名单选一个成员、占一件</span>
            </div>
          )}
          {/* D22：step1 不再在行内让车主填自购数量；车主认领统一放到 step2，与车员认领同一界面 */}
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[11px] text-muted">车员价：{riderPrice === null ? '缺失，待补价' : money(riderPrice)} · 车主认领请到第二步</span>
          </div>
          {perOrderLimit !== null && (
            <p className="text-[11px] leading-5 text-sageDeep">
              每单限 {perOrderLimit} 件（含车主自购与车员实际占位的同商品件数累计）；同商品剩余可定 {remainingPerOrderPieces} 件。
            </p>
          )}
          {product.source === 'ai-reviewed' && (
            <label className="block">
              <span className="mb-1 block text-xs font-bold text-ink">车主拼车售价（元/件）</span>
              <input
                type="number"
                min="0"
                step="1"
                className={`${inputClass} max-w-[200px]`}
                value={itemPrice}
                onChange={(event) => onItemPriceChange(Number(event.target.value))}
              />
              <span className="mt-1 block text-[11px] text-muted">
                官方参考价 {product.officialPriceKrw?.toLocaleString() ?? '—'} KRW，车主自行定价
              </span>
            </label>
          )}
        </div>
      )}

      {/* 凑套开关：只有购买规则已确认随机发货且套组构成已核实的商品才能开启 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {bundleOk ? (
          <label className="flex items-center gap-2 text-xs font-semibold text-ink">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-sage/40 text-sageDeep focus:ring-2 focus:ring-sage/30"
              checked={plan.opened}
              onChange={(event) => onToggleOpened(event.target.checked)}
            />
            主动开启凑套
          </label>
        ) : randomPending ? (
          <span className="inline-flex items-center gap-1.5 rounded-md border border-warning/30 bg-warningSoft px-2 py-0.5 text-[11px] font-semibold text-warning">
            凑套 · 待核实
            <span className="font-normal text-warning/80">（套组构成待核实，仅按件认领）</span>
            <input
              type="checkbox"
              disabled
              className="h-3.5 w-3.5 rounded border-sage/40 text-sageDeep"
              checked={false}
              aria-label="凑套待核实，已禁用"
            />
          </span>
        ) : specifiedConfirmed ? (
          <span className="text-[11px] text-muted">已确认指定款：车员可选一个成员款、买一件，不提供凑套</span>
        ) : (
          <span className="text-[11px] text-muted">购买规则未确认随机发货：按原购买单位按件开放，不提供凑套</span>
        )}
        {product.randomAttribute?.trim() && (
          <span className="text-[11px] text-sageDeep">{bundleOk ? '随机属性' : randomPending ? '随机属性（套组构成待核实）' : specifiedConfirmed ? '指定属性' : '属性'}：{product.randomAttribute}</span>
        )}
      </div>

      {plan.opened && bundleOk && members.length > 0 && (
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
    parts.push(`+¥${shipping.per_unit}/${shipping.unit === 'per_order' ? '单' : shipping.unit === 'per_parcel' ? '包' : shipping.unit}`)
  }
  return parts.length ? parts.join(' ') : '运费待确认（购物车结算）'
}

/** 给 ISO / 占位时间标注时区：含 Z 或 ±HH:mm 的视为 UTC 偏移；无偏移的本地时间标注「本地时区（占位）」 */
function timezoneLabelOf(iso?: string): string {
  if (!iso) return ''
  if (/Z$|[+-]\d{2}:?\d{2}$/.test(iso)) return 'UTC'
  return '本地时区（占位）'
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
