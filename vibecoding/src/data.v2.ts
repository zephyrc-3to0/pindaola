/**
 * V2.0 演示数据：团体 / 活动 / 活动商品目录，以及 V2.0 车次与交易样例。
 *
 * - car-v2-bundle：整套凑套，招募中，演示自动截团与车主自购
 * - car-v2-single：普通拼邮，招募中，演示最低金额 + 包裹件数规则
 * - car-v2-freight：已截团，演示国际运费 AA 账单与模拟支付
 */
import type {
  AppData,
  ArtistGroup,
  Carpool,
  EventInfo,
  EventProduct,
  FreightBill,
  OwnerPurchase,
  Participation,
  PaymentRecord,
} from './types'

/**
 * 团体封面：本地演示不依赖外部图片资源，
 * 用团体主色生成一张内嵌 SVG 封面（data URL），保证离线可用且体积可控。
 * 主体文字放在画面中部，任意比例裁切（首页卡片与团体主页封面）都不会切掉字。
 */
function buildCover(shortName: string, color: string) {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">`,
    `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">`,
    `<stop offset="0%" stop-color="${color}"/><stop offset="100%" stop-color="#241f3c"/>`,
    `</linearGradient></defs>`,
    `<rect width="640" height="360" fill="url(#bg)"/>`,
    `<circle cx="530" cy="60" r="160" fill="#ffffff" opacity="0.10"/>`,
    `<circle cx="70" cy="330" r="130" fill="#ffffff" opacity="0.07"/>`,
    `<text x="46" y="212" font-family="PingFang SC,Microsoft YaHei,sans-serif" font-size="96" font-weight="800" fill="#ffffff" opacity="0.94">${escape(shortName)}</text>`,
    `</svg>`,
  ].join('')
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

export const demoGroups: ArtistGroup[] = [
  {
    id: 'g-nct', name: 'NCT DREAM', shortName: 'NCT', color: '#7557c8',
    description: 'SM Entertainment 旗下男子组合，官方周边覆盖专辑、小卡与应援物。',
    memberCount: 6, aliases: ['NCT DREAM', 'NCT', '엔시티 드림', '엔시티드림'],
    source: 'NCT 日本官方网站 NCT DREAM 唱片页 https://nct-jp.net/en/discography/?c=single',
    members: [
      { id: 'nct-renjun', name: 'RENJUN' },
      { id: 'nct-jeno', name: 'JENO' },
      { id: 'nct-haechan', name: 'HAECHAN' },
      { id: 'nct-jaemin', name: 'JAEMIN' },
      { id: 'nct-chenle', name: 'CHENLE' },
      { id: 'nct-jisung', name: 'JISUNG' },
    ],
  },
  {
    id: 'g-svt', name: 'SEVENTEEN', shortName: 'SVT', color: '#268778',
    description: '韩国人气男子组合，巡演与专辑周边种类丰富。',
    memberCount: 13, aliases: ['SEVENTEEN', 'SVT', '세븐틴'],
    source: 'PLEDIS Entertainment 官方艺人页 https://www.pledis.co.kr/artist/detail/seventeen/profile/',
    members: [
      { id: 'svt-scoups', name: 'S.COUPS' },
      { id: 'svt-jeonghan', name: 'JEONGHAN' },
      { id: 'svt-joshua', name: 'JOSHUA' },
      { id: 'svt-jun', name: 'JUN' },
      { id: 'svt-hoshi', name: 'HOSHI' },
      { id: 'svt-wonwoo', name: 'WONWOO' },
      { id: 'svt-woozi', name: 'WOOZI' },
      { id: 'svt-the8', name: 'THE8' },
      { id: 'svt-mingyu', name: 'MINGYU' },
      { id: 'svt-dk', name: 'DK' },
      { id: 'svt-seungkwan', name: 'SEUNGKWAN' },
      { id: 'svt-vernon', name: 'VERNON' },
      { id: 'svt-dino', name: 'DINO' },
    ],
  },
  {
    id: 'g-skz', name: 'Stray Kids', shortName: 'SKZ', color: '#bb6b42',
    description: '自作曲风鲜明的男子组合，巡演周边以服饰类为主。',
    memberCount: 8, aliases: ['Stray Kids', 'SKZ', '스트레이 키즈'],
    source: 'JYP Entertainment 官方艺人页 https://straykids.jype.com/profile',
    members: [
      { id: 'skz-bangchan', name: 'BANGCHAN' },
      { id: 'skz-leeknow', name: 'LEEKNOW' },
      { id: 'skz-changbin', name: 'CHANGBIN' },
      { id: 'skz-hyunjin', name: 'HYUNJIN' },
      { id: 'skz-han', name: 'HAN' },
      { id: 'skz-felix', name: 'FELIX' },
      { id: 'skz-seungmin', name: 'SEUNGMIN' },
      { id: 'skz-in', name: 'I.N' },
    ],
  },
  {
    id: 'g-twice', name: 'TWICE', shortName: 'TWICE', color: '#5676a9',
    description: '女子组合，专辑与演唱会周边常年热销。',
    memberCount: 9, aliases: ['TWICE', '트와이스'],
    source: 'JYP Entertainment 官方艺人页 https://twice.jype.com/profile',
    members: [
      { id: 'twice-nayeon', name: 'NAYEON' },
      { id: 'twice-jeongyeon', name: 'JEONGYEON' },
      { id: 'twice-momo', name: 'MOMO' },
      { id: 'twice-sana', name: 'SANA' },
      { id: 'twice-jihyo', name: 'JIHYO' },
      { id: 'twice-mina', name: 'MINA' },
      { id: 'twice-dahyun', name: 'DAHYUN' },
      { id: 'twice-chaeyoung', name: 'CHAEYOUNG' },
      { id: 'twice-tzuyu', name: 'TZUYU' },
    ],
  },
  {
    id: 'g-txt', name: 'TOMORROW X TOGETHER', shortName: 'TXT', color: '#3f6fb5',
    description: 'HYBE 旗下男子组合，专辑与演唱会周边以小卡和套装为主。',
    memberCount: 5, aliases: ['TOMORROW X TOGETHER', 'TXT', '투모로우바이투게더', 'Tomorrow by Together'],
    source: 'BIGHIT MUSIC 官方艺人页 https://ibighit.com/zh/txt/profile/',
    members: [
      { id: 'txt-soobin', name: 'SOOBIN' },
      { id: 'txt-yeonjun', name: 'YEONJUN' },
      { id: 'txt-beomgyu', name: 'BEOMGYU' },
      { id: 'txt-taehyun', name: 'TAEHYUN' },
      { id: 'txt-hueningkai', name: 'HUENINGKAI' },
    ],
  },
  {
    id: 'g-aespa', name: 'aespa', shortName: 'aespa', color: '#a3457e',
    description: 'SM 旗下女子组合，虚拟与现实概念周边种类丰富。',
    memberCount: 4, aliases: ['aespa', '에스파', 'æspa'],
    source: 'aespa 日本官方网站 https://aespa-official.jp/',
    members: [
      { id: 'aespa-karina', name: 'KARINA' },
      { id: 'aespa-winter', name: 'WINTER' },
      { id: 'aespa-giselle', name: 'GISELLE' },
      { id: 'aespa-ningning', name: 'NINGNING' },
    ],
  },
  {
    id: 'g-ive', name: 'IVE', shortName: 'IVE', color: '#2f7f9e',
    description: 'Starship 旗下女子组合，专辑与巡演周边以套装和小卡为主。',
    memberCount: 6, aliases: ['IVE', '아이브', 'I.VE'],
    source: 'STARSHIP Entertainment 官方艺人页 https://www.starship-ent.com/musician/ive',
    members: [
      { id: 'ive-yujin', name: 'YUJIN' },
      { id: 'ive-gaeul', name: 'GAEUL' },
      { id: 'ive-rei', name: 'REI' },
      { id: 'ive-wonyoung', name: 'WONYOUNG' },
      { id: 'ive-liz', name: 'LIZ' },
      { id: 'ive-leeseo', name: 'LEESEO' },
    ],
  },
  {
    id: 'g-lsf', name: 'LE SSERAFIM', shortName: 'LSF', color: '#c2543f',
    description: 'SOURCE MUSIC 旗下女子组合，巡演与限量周边热门。',
    memberCount: 5, aliases: ['LE SSERAFIM', 'LSF', '르세라핌', 'Lesserafim'],
    source: 'SOURCE MUSIC 官方艺人页 https://sourcemusic.com/artist/profile/LE%20SSERAFIM?lang=en',
    members: [
      { id: 'lsf-sakura', name: 'SAKURA' },
      { id: 'lsf-chaewon', name: 'KIM CHAEWON' },
      { id: 'lsf-yunjin', name: 'HUH YUNJIN' },
      { id: 'lsf-kazuha', name: 'KAZUHA' },
      { id: 'lsf-eunchae', name: 'HONG EUNCHAE' },
    ],
  },
  {
    id: 'g-illit', name: 'ILLIT', shortName: 'ILLIT', color: '#5c7d3f',
    description: 'BELIFT LAB 旗下女子组合，出道曲相关特典小卡热门。',
    memberCount: 5, aliases: ['ILLIT', '일릿'],
    source: 'BELIFT LAB 官方艺人页 https://beliftlab.com/artist/profile/ILLIT?lang=en',
    members: [
      { id: 'illit-yunah', name: 'YUNAH' },
      { id: 'illit-minju', name: 'MINJU' },
      { id: 'illit-moka', name: 'MOKA' },
      { id: 'illit-wonhee', name: 'WONHEE' },
      { id: 'illit-iroha', name: 'IROHA' },
    ],
  },
].map((group) => ({ ...group, cover: buildCover(group.shortName, group.color) }))

export const demoEvents: EventInfo[] = [
  {
    id: 'evt-dreamscape',
    groupId: 'g-nct',
    name: 'DREAMSCAPE 快闪店',
    orderDeadline: '2026-12-18T20:00',
    productIds: ['p-ds-agency-a', 'p-ds-agency-b', 'p-ds-lightstick'],
    bannerTitle: 'DREAMSCAPE 快闪店',
    bannerSubtitle: 'NCT DREAM 新成员立牌首次贩售，凑套与拆车同步开放',
    hot: true,
  },
  {
    id: 'evt-winter',
    groupId: 'g-nct',
    name: '冬日特典',
    orderDeadline: '2026-12-08T22:00',
    productIds: ['p-winter-photocard', 'p-winter-set'],
    bannerTitle: '冬日特典小卡',
    bannerSubtitle: '特典小卡随机发货，按成员位置拼车可提高指定款式到手率',
  },
  {
    id: 'evt-fml',
    groupId: 'g-svt',
    name: 'FML 专辑',
    orderDeadline: '2026-12-25T18:00',
    productIds: ['p-fml-album', 'p-fml-photocard'],
    bannerTitle: 'FML 正版专辑',
    bannerSubtitle: '首周特典随机发货，可选择专辑与特典小卡一起拼车',
    hot: true,
  },
  {
    id: 'evt-rockstar',
    groupId: 'g-skz',
    name: 'ROCK-STAR 巡演',
    orderDeadline: '2027-01-15T20:00',
    productIds: ['p-rs-hoodie', 'p-rs-photocard'],
    bannerTitle: 'ROCK-STAR 巡演周边',
    bannerSubtitle: '巡演卫衣限量发售，整车国际运费到货后统一结算',
  },
  {
    id: 'evt-ready',
    groupId: 'g-twice',
    name: 'READY TO BE 演唱会',
    orderDeadline: '2027-02-10T20:00',
    productIds: ['p-rtb-album', 'p-rtb-lightstick'],
    bannerTitle: 'READY TO BE 演唱会',
    bannerSubtitle: '官方应援棒与专辑同步开售',
  },
  // ---------- 新增团体的演示活动 ----------
  {
    id: 'evt-txt-hub',
    groupId: 'g-txt',
    name: 'HUB 演唱会周边（演示）',
    orderDeadline: '2027-03-20T20:00',
    productIds: ['p-txt-poster', 'p-txt-photocard', 'p-txt-album'],
    bannerTitle: 'HUB 演唱会周边（演示）',
    bannerSubtitle: '演示活动：TXT 五人官方周边，用于演示凑套发车流程',
    demo: true,
  },
  {
    id: 'evt-aespa-armageddon',
    groupId: 'g-aespa',
    name: 'Armageddon 专辑（演示）',
    orderDeadline: '2027-03-28T20:00',
    productIds: ['p-aespa-album', 'p-aespa-lightstick', 'p-aespa-poster'],
    bannerTitle: 'Armageddon 专辑（演示）',
    bannerSubtitle: '演示活动：aespa 四人官方周边，用于演示凑套发车流程',
    demo: true,
  },
  {
    id: 'evt-ive-concert',
    groupId: 'g-ive',
    name: "I'VE IVE 演唱会（演示）",
    orderDeadline: '2027-04-10T20:00',
    productIds: ['p-ive-poster', 'p-ive-photocard', 'p-ive-subunit-card', 'p-ive-album'],
    bannerTitle: "I'VE IVE 演唱会（演示）",
    bannerSubtitle: '演示活动：IVE 六人官方周边，其中一款小卡只覆盖部分成员',
    demo: true,
  },
  {
    id: 'evt-lsf-easy',
    groupId: 'g-lsf',
    name: 'EASY 巡演（演示）',
    orderDeadline: '2027-04-18T20:00',
    productIds: ['p-lsf-poster', 'p-lsf-album', 'p-lsf-lightstick'],
    bannerTitle: 'EASY 巡演（演示）',
    bannerSubtitle: '演示活动：LE SSERAFIM 五人官方周边，用于演示凑套发车流程',
    demo: true,
  },
  {
    id: 'evt-illit-magnetic',
    groupId: 'g-illit',
    name: 'MAGNETIC 特典（演示）',
    orderDeadline: '2027-04-26T20:00',
    productIds: ['p-illit-photocard', 'p-illit-album'],
    bannerTitle: 'MAGNETIC 特典（演示）',
    bannerSubtitle: '演示活动：ILLIT 五人官方特典周边，用于演示凑套发车流程',
    demo: true,
  },
]

export const demoEventProducts: EventProduct[] = [
  {
    id: 'p-ds-agency-a', eventId: 'evt-dreamscape', name: '成员亚克力立牌', category: '立牌', spec: 'A 版',
    price: 68, members: ['RENJUN', 'JENO', 'HAECHAN', 'JAEMIN', 'CHENLE', 'JISUNG'],
  },
  {
    id: 'p-ds-agency-b', eventId: 'evt-dreamscape', name: '成员亚克力立牌', category: '立牌', spec: 'B 版',
    price: 78, members: ['RENJUN', 'JENO', 'HAECHAN', 'JAEMIN', 'CHENLE', 'JISUNG'],
  },
  {
    id: 'p-ds-lightstick', eventId: 'evt-dreamscape', name: '应援棒挂件', category: '挂件', spec: '标准版',
    price: 45, members: [],
  },
  {
    id: 'p-winter-photocard', eventId: 'evt-winter', name: '成员随机小卡', category: '小卡', spec: '冬日特典',
    price: 32, members: ['RENJUN', 'JENO', 'HAECHAN', 'JAEMIN', 'CHENLE', 'JISUNG'],
  },
  {
    id: 'p-winter-set', eventId: 'evt-winter', name: '特典小卡套装', category: '套装', spec: '七人全款',
    price: 210, members: [],
  },
  {
    id: 'p-fml-album', eventId: 'evt-fml', name: '正版权专辑', category: '专辑', spec: '标准版',
    price: 168, members: [],
  },
  {
    id: 'p-fml-photocard', eventId: 'evt-fml', name: '首周特典小卡', category: '小卡', spec: '随机版',
    price: 88, members: [],
  },
  {
    id: 'p-rs-hoodie', eventId: 'evt-rockstar', name: '巡演卫衣', category: '服饰', spec: '巡演限定',
    price: 588, members: [],
  },
  {
    id: 'p-rs-photocard', eventId: 'evt-rockstar', name: '巡演现场小卡', category: '小卡', spec: '现场版',
    price: 45, members: [],
  },
  {
    id: 'p-rtb-album', eventId: 'evt-ready', name: '正版权专辑', category: '专辑', spec: '标准版',
    price: 138, members: [],
  },
  {
    id: 'p-rtb-lightstick', eventId: 'evt-ready', name: '官方应援棒', category: '周边', spec: '官方版',
    price: 268, members: [],
  },
  // ---------- 新增团体的演示商品 ----------
  // TXT：海报套装指定五人阵容；特典小卡同样指定阵容；专辑未指定阵容，使用团体名单
  {
    id: 'p-txt-poster', eventId: 'evt-txt-hub', name: '成员海报套装', category: '海报', spec: '官方版',
    price: 88, members: ['SOOBIN', 'YEONJUN', 'BEOMGYU', 'TAEHYUN', 'HUENINGKAI'],
  },
  {
    id: 'p-txt-photocard', eventId: 'evt-txt-hub', name: '演唱会特典小卡', category: '小卡', spec: '现场版',
    price: 42, members: ['SOOBIN', 'YEONJUN', 'BEOMGYU', 'TAEHYUN', 'HUENINGKAI'],
  },
  {
    id: 'p-txt-album', eventId: 'evt-txt-hub', name: '正版权专辑', category: '专辑', spec: '标准版',
    price: 158, members: [],
  },
  // aespa：应援棒未指定阵容，使用团体四人名单
  {
    id: 'p-aespa-album', eventId: 'evt-aespa-armageddon', name: '正版权专辑', category: '专辑', spec: '标准版',
    price: 148, members: [],
  },
  {
    id: 'p-aespa-lightstick', eventId: 'evt-aespa-armageddon', name: '官方应援棒', category: '周边', spec: '官方版',
    price: 288, members: [],
  },
  {
    id: 'p-aespa-poster', eventId: 'evt-aespa-armageddon', name: '成员海报套装', category: '海报', spec: '官方版',
    price: 92, members: ['KARINA', 'WINTER', 'GISELLE', 'NINGNING'],
  },
  // IVE：小卡套装覆盖全员，限定小卡只覆盖部分成员
  {
    id: 'p-ive-poster', eventId: 'evt-ive-concert', name: '成员海报套装', category: '海报', spec: '官方版',
    price: 96, members: ['YUJIN', 'GAEUL', 'REI', 'WONYOUNG', 'LIZ', 'LEESEO'],
  },
  {
    id: 'p-ive-photocard', eventId: 'evt-ive-concert', name: '演唱会特典小卡', category: '小卡', spec: '现场版',
    price: 46, members: ['YUJIN', 'GAEUL', 'REI', 'WONYOUNG', 'LIZ', 'LEESEO'],
  },
  {
    id: 'p-ive-subunit-card', eventId: 'evt-ive-concert', name: '限定小卡（部分成员）', category: '小卡', spec: '限定版',
    price: 38, members: ['YUJIN', 'REI', 'WONYOUNG'],
  },
  {
    id: 'p-ive-album', eventId: 'evt-ive-concert', name: '正版权专辑', category: '专辑', spec: '标准版',
    price: 152, members: [],
  },
  // LE SSERAFIM
  {
    id: 'p-lsf-poster', eventId: 'evt-lsf-easy', name: '成员海报套装', category: '海报', spec: '官方版',
    price: 98, members: ['SAKURA', 'KIM CHAEWON', 'HUH YUNJIN', 'KAZUHA', 'HONG EUNCHAE'],
  },
  {
    id: 'p-lsf-album', eventId: 'evt-lsf-easy', name: '正版权专辑', category: '专辑', spec: '标准版',
    price: 158, members: [],
  },
  {
    id: 'p-lsf-lightstick', eventId: 'evt-lsf-easy', name: '官方应援棒', category: '周边', spec: '官方版',
    price: 298, members: [],
  },
  // ILLIT
  {
    id: 'p-illit-photocard', eventId: 'evt-illit-magnetic', name: 'MAGNETIC 特典小卡', category: '小卡', spec: '特典版',
    price: 44, members: ['YUNAH', 'MINJU', 'MOKA', 'WONHEE', 'IROHA'],
  },
  {
    id: 'p-illit-album', eventId: 'evt-illit-magnetic', name: '正版权专辑', category: '专辑', spec: '标准版',
    price: 142, members: [],
  },
]

const bundleMembers = ['MARK', 'RENJUN', 'JENO', 'HAECHAN', 'JAEMIN', 'CHENLE', 'JISUNG']

export const demoV2Carpools: Carpool[] = [
  {
    id: 'car-v2-bundle',
    title: 'DREAMSCAPE A 版立牌整套凑套',
    eventName: 'DREAMSCAPE 快闪店',
    productName: '成员亚克力立牌',
    price: 68,
    ownerId: 'u-owner',
    deadline: '2026-12-18T18:00',
    description: '按成员位置凑齐一整套 A 版立牌，全部成员位置被认领后自动截团。',
    rules: '每个成员位置 1 份；车主自购份额不产生付款；截团后按有效份数分摊整车国际运费。',
    status: 'recruiting',
    groupId: 'g-nct',
    eventId: 'evt-dreamscape',
    orderDeadline: '2026-12-18T20:00',
    internationalFreightCents: 12000,
    purchaseMode: 'bundle',
    guarantees: { fullSetOrdered: true, memberDesign: true },
    feeRules: { unitPrice: 68, serviceFee: 0, shippingFee: 0 },
    rulesVersion: 1,
    requiresDomesticFee: true,
    fallbackRule: '未凑齐时车主会补齐缺失的成员位，仍按整套下单；不会未经车员同意分摊额外费用。',
    shareGroups: bundleMembers.map((member) => ({
      id: `grp-v2-${member.toLowerCase()}`,
      kind: 'bundle' as const,
      name: member,
      version: 'A 版',
      productId: 'p-ds-agency-a',
      member,
      price: 68,
      quantity: 1,
      slotIds: [`v2b-${member.toLowerCase()}`],
    })),
    positions: bundleMembers.map((member) => ({
      id: `v2b-${member.toLowerCase()}`,
      label: `A 版 ${member}`,
      groupId: `grp-v2-${member.toLowerCase()}`,
      price: 68,
    })),
    createdAt: '2026-11-18T03:00:00.000Z',
  },
  {
    id: 'car-v2-single',
    title: '冬日特典小卡拼邮车',
    eventName: '冬日特典',
    productName: '成员随机小卡',
    price: 32,
    ownerId: 'u-third',
    deadline: '2026-12-08T20:00',
    description: '按件数拼邮，达到最低金额后车主可以手动截团，包裹装满时系统自动截团。',
    rules: '每人最多购买 4 件；整车国际包裹上限 20 件；整车最低成团金额 600 元。',
    status: 'recruiting',
    groupId: 'g-nct',
    eventId: 'evt-winter',
    orderDeadline: '2026-12-08T22:00',
    internationalFreightCents: 9000,
    minAmountCents: 60000,
    maxPackageItems: 20,
    purchaseMode: 'single',
    guarantees: { fullSetOrdered: false, memberDesign: false },
    feeRules: { unitPrice: 32, serviceFee: 0, shippingFee: 0 },
    rulesVersion: 1,
    requiresDomesticFee: true,
    fallbackRule: '未达最低成团金额时车主按实际数量下单，差价不退；也可以继续招募到截单时间。',
    shareGroups: [{
      id: 'grp-v2-single-card',
      kind: 'product',
      name: '成员随机小卡',
      version: '冬日特典',
      productId: 'p-winter-photocard',
      price: 32,
      quantity: 20,
      slotIds: Array.from({ length: 20 }, (_, index) => `v2s-${index + 1}`),
    }],
    positions: Array.from({ length: 20 }, (_, index) => ({
      id: `v2s-${index + 1}`,
      label: `冬日特典 ${index + 1}`,
      groupId: 'grp-v2-single-card',
      price: 32,
    })),
    createdAt: '2026-11-18T05:00:00.000Z',
  },
  {
    id: 'car-v2-freight',
    title: 'DREAMSCAPE B 版立牌小团',
    eventName: 'DREAMSCAPE 快闪店',
    productName: '成员亚克力立牌',
    price: 78,
    ownerId: 'u-fourth',
    deadline: '2026-11-28T20:00',
    description: '已截团的车次，用于演示国际运费自动 AA 分摊与账单支付。',
    rules: '整车国际运费 100 元在截团后按有效份数均摊；未支付运费不影响车主采购。',
    status: 'cut',
    cutAt: '2026-11-19T06:00:00.000Z',
    groupId: 'g-nct',
    eventId: 'evt-dreamscape',
    orderDeadline: '2026-11-29T20:00',
    internationalFreightCents: 10000,
    purchaseMode: 'bundle',
    guarantees: { fullSetOrdered: true, memberDesign: true },
    feeRules: { unitPrice: 78, serviceFee: 0, shippingFee: 0 },
    rulesVersion: 1,
    requiresDomesticFee: true,
    fallbackRule: '本车已截团，不再接受新的认领。',
    shareGroups: [
      { id: 'grp-v2f-mark', kind: 'bundle', name: 'MARK', version: 'B 版', productId: 'p-ds-agency-b', member: 'MARK', price: 78, quantity: 1, slotIds: ['v2f-mark'] },
      { id: 'grp-v2f-renjun', kind: 'bundle', name: 'RENJUN', version: 'B 版', productId: 'p-ds-agency-b', member: 'RENJUN', price: 78, quantity: 1, slotIds: ['v2f-renjun'] },
      { id: 'grp-v2f-jeno', kind: 'bundle', name: 'JENO', version: 'B 版', productId: 'p-ds-agency-b', member: 'JENO', price: 78, quantity: 1, slotIds: ['v2f-jeno'] },
    ],
    positions: [
      { id: 'v2f-mark', label: 'B 版 MARK', groupId: 'grp-v2f-mark', price: 78, occupantId: 'u-rider', orderId: 'order-v2-1' },
      { id: 'v2f-renjun', label: 'B 版 RENJUN', groupId: 'grp-v2f-renjun', price: 78, occupantId: 'u-third', orderId: 'order-v2-2' },
      // 车主自购份额：占用位置但没有订单，也不产生模拟付款
      { id: 'v2f-jeno', label: 'B 版 JENO', groupId: 'grp-v2f-jeno', price: 78, occupantId: 'u-fourth' },
    ],
    createdAt: '2026-11-15T02:00:00.000Z',
  },
]

export const demoV2Orders: AppData['orders'] = [
  {
    id: 'order-v2-1',
    carpoolId: 'car-v2-freight',
    userId: 'u-rider',
    slotIds: ['v2f-mark'],
    amount: 78,
    paidAt: '2026-11-18T06:00:00.000Z',
    itemSnapshot: { groupId: 'grp-v2f-mark', kind: 'bundle', name: 'MARK', version: 'B 版', unitPrice: 78, quantity: 1, slotLabels: ['B 版 MARK'] },
    feeSnapshot: { unitPrice: 78, quantity: 1, serviceFee: 0, shippingFee: 0, total: 78 },
    rulesSnapshot: { rulesVersion: 1, rules: '整车国际运费 100 元在截团后按有效份数均摊。', fallbackRule: '本车已截团，不再接受新的认领。', guarantees: { fullSetOrdered: true, memberDesign: true }, publishedAt: '2026-11-15T02:00:00.000Z' },
  },
  {
    id: 'order-v2-2',
    carpoolId: 'car-v2-freight',
    userId: 'u-third',
    slotIds: ['v2f-renjun'],
    amount: 78,
    paidAt: '2026-11-18T06:05:00.000Z',
    itemSnapshot: { groupId: 'grp-v2f-renjun', kind: 'bundle', name: 'RENJUN', version: 'B 版', unitPrice: 78, quantity: 1, slotLabels: ['B 版 RENJUN'] },
    feeSnapshot: { unitPrice: 78, quantity: 1, serviceFee: 0, shippingFee: 0, total: 78 },
    rulesSnapshot: { rulesVersion: 1, rules: '整车国际运费 100 元在截团后按有效份数均摊。', fallbackRule: '本车已截团，不再接受新的认领。', guarantees: { fullSetOrdered: true, memberDesign: true }, publishedAt: '2026-11-15T02:00:00.000Z' },
  },
]

export const demoV2OwnerPurchases: OwnerPurchase[] = [
  { id: 'ownbuy-seed-1', carpoolId: 'car-v2-freight', productId: 'p-ds-agency-b', member: 'JENO', quantity: 1, unitPrice: 78, confirmedAt: '2026-11-18T06:10:00.000Z' },
]

export const demoV2Payments: PaymentRecord[] = [
  { id: 'pay-seed-1', carpoolId: 'car-v2-freight', userId: 'u-rider', kind: 'goods', amountCents: 7800, status: 'paid', refId: 'order-v2-1', createdAt: '2026-11-18T06:00:00.000Z' },
  { id: 'pay-seed-2', carpoolId: 'car-v2-freight', userId: 'u-third', kind: 'goods', amountCents: 7800, status: 'paid', refId: 'order-v2-2', createdAt: '2026-11-18T06:05:00.000Z' },
]

export const demoV2FreightBills: FreightBill[] = [
  { id: 'freight-seed-1', carpoolId: 'car-v2-freight', userId: 'u-rider', units: 1, amountCents: 3334, ownsRemainder: true, status: 'pending', createdAt: '2026-11-19T06:00:00.000Z' },
  { id: 'freight-seed-2', carpoolId: 'car-v2-freight', userId: 'u-third', units: 1, amountCents: 3333, ownsRemainder: false, status: 'pending', createdAt: '2026-11-19T06:00:00.000Z' },
  // 车主自购份额只做记账，不产生向自己的模拟付款
  { id: 'freight-seed-3', carpoolId: 'car-v2-freight', userId: 'u-fourth', units: 1, amountCents: 3333, ownsRemainder: false, status: 'booked', createdAt: '2026-11-19T06:00:00.000Z' },
]

export const demoV2Participations: Participation[] = [
  { id: 'part-seed-1', carpoolId: 'car-v2-freight', userId: 'u-rider', createdAt: '2026-11-18T06:00:00.000Z' },
  { id: 'part-seed-2', carpoolId: 'car-v2-freight', userId: 'u-third', createdAt: '2026-11-18T06:05:00.000Z' },
]
