/**
 * 首页轮播海报 + 团体主页的定向回归。
 * 覆盖两条验收路径：海报 → 活动拼车页；搜索团名 → 团体卡片 → 团体主页 → 活动拼车页。
 * 运行：npm run test:group
 */
import { createElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { createInitialData, STORAGE_KEY } from '../src/data'
import { ToastProvider } from '../src/components/Toast'
import { AppStoreProvider } from '../src/store'
import { SquarePage } from '../src/pages/SquarePage'
import { GroupPage } from '../src/pages/GroupPage'
import { filterGroupsByName, posterEventsOf } from '../src/lib/catalog'
import { eventPath, getRoute, groupPath, squarePath } from '../src/utils'

let failures = 0
let checks = 0

function check(label: string, condition: boolean, detail = '') {
  checks += 1
  if (condition) console.log(`  ✓ ${label}`)
  else {
    failures += 1
    console.log(`  ✗ ${label}${detail ? ` → ${detail}` : ''}`)
  }
}

function section(title: string) {
  console.log(`\n${title}`)
}

const localStore: Record<string, string> = {}
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => localStore[key] ?? null,
    setItem: (key: string, value: string) => { localStore[key] = value },
    removeItem: (key: string) => { delete localStore[key] },
  },
  configurable: true,
})

// 模拟 hash 路由：navigate() 写入 window.location.hash
let currentHash = '#/'
Object.defineProperty(globalThis, 'window', {
  value: {
    get location() {
      return { hash: currentHash, pathname: '/', search: '' }
    },
    set location(value: { hash: string; pathname?: string; search?: string }) {
      currentHash = value.hash
    },
  },
  configurable: true,
})

function renderPage(element: ReactNode) {
  localStore[STORAGE_KEY] = JSON.stringify(createInitialData())
  return renderToString(createElement(
    ToastProvider,
    null,
    createElement(AppStoreProvider, null, element),
  ))
}

/** 去掉 React 服务端渲染在相邻文本节点之间插入的注释，便于按整段文案断言 */
function plain(html: string) {
  return html.replace(/<!-- -->/g, '')
}

/** 模拟点击跳转：写入 hash 后用真实路由解析函数读取 */
function jump(path: string) {
  currentHash = `#${path}`
  return getRoute()
}

const data = createInitialData()
const groups = data.groups
const events = data.events

section('团名搜索：就地筛选团体卡片')
{
  check('空关键词返回全部团体', filterGroupsByName(groups, '').length === groups.length)
  check('纯空格关键词返回全部团体', filterGroupsByName(groups, '   ').length === groups.length)
  check('按团名命中 NCT DREAM', filterGroupsByName(groups, 'NCT').map((item) => item.id).join() === 'g-nct')
  check('忽略大小写命中 TWICE', filterGroupsByName(groups, 'twice').map((item) => item.id).join() === 'g-twice')
  check('按简称命中 Stray Kids', filterGroupsByName(groups, 'skz').map((item) => item.id).join() === 'g-skz')
  check('无匹配时返回空集合', filterGroupsByName(groups, '并不存在的团体').length === 0)
}

section('首页海报数据')
{
  const posters = posterEventsOf(events)
  check('海报数量不超过 5 张', posters.length <= 5 && posters.length > 0)
  check('热门活动排在最前', posters[0]?.hot === true)
  check('每个海报活动都能找到所属团体', posters.every((event) => groups.some((group) => group.id === event.groupId)))
}

section('路径约定与 hash 路由解析')
{
  check('广场路径带搜索词', squarePath('NCT DREAM') === '/?q=NCT%20DREAM')
  check('广场路径无搜索词', squarePath('') === '/' && squarePath('  ') === '/')
  check('团体主页路径带定位与搜索词', groupPath('g-nct', 'evt-dreamscape', 'NCT') === '/group/g-nct?event=evt-dreamscape&q=NCT')
  check('团体主页路径只带搜索词', groupPath('g-nct', undefined, 'NCT') === '/group/g-nct?q=NCT')
  check('活动页路径带搜索词', eventPath('g-nct', 'evt-dreamscape', 'NCT') === '/event/g-nct/evt-dreamscape?q=NCT')

  const groupRoute = jump(groupPath('g-nct', 'evt-dreamscape', 'NCT DREAM'))
  check('团体主页可被路由解析', groupRoute.pathname === '/group/g-nct')
  check('团体主页解析出定位活动', groupRoute.searchParams.get('event') === 'evt-dreamscape')
  check('团体主页解析出搜索词', groupRoute.searchParams.get('q') === 'NCT DREAM')

  const squareRoute = jump(squarePath('NCT DREAM'))
  check('返回广场后仍在首页', squareRoute.pathname === '/')
  check('返回广场保留搜索词', squareRoute.searchParams.get('q') === 'NCT DREAM')

  const eventRoute = jump(eventPath('g-nct', 'evt-dreamscape', 'NCT DREAM'))
  check('活动拼车页可被路由解析', eventRoute.pathname === '/event/g-nct/evt-dreamscape')
  check('活动拼车页保留搜索词', eventRoute.searchParams.get('q') === 'NCT DREAM')
}

section('验收路径一：首页海报 → 活动拼车页')
{
  const poster = posterEventsOf(events)[0]
  const group = groups.find((item) => item.id === poster.groupId)!
  check('海报活动属于某个团体', Boolean(group))

  const route = jump(eventPath(poster.groupId, poster.id, ''))
  check('海报点击直接进入该活动的拼车页', route.pathname === `/event/${poster.groupId}/${poster.id}`)
  check('拼车页对应活动存在且属于该团体', events.some((event) => event.id === poster.id && event.groupId === poster.groupId))
  check('海报跳转保留来源搜索词', jump(eventPath(poster.groupId, poster.id, 'NCT')).searchParams.get('q') === 'NCT')

  // 每张海报都要能跳到自己的活动页
  const allCorrect = posterEventsOf(events).every((event) => {
    const target = jump(eventPath(event.groupId, event.id, ''))
    return target.pathname === `/event/${event.groupId}/${event.id}`
  })
  check('每张活动海报都跳转到正确的活动页', allCorrect)
}

section('验收路径二：搜索团名 → 团体卡片 → 团体主页 → 活动拼车页')
{
  const matched = filterGroupsByName(groups, 'NCT')
  check('搜索命中团体卡片', matched.length === 1 && matched[0].id === 'g-nct')

  const groupRoute = jump(groupPath(matched[0].id, undefined, 'NCT'))
  check('团体卡片进入团体主页', groupRoute.pathname === '/group/g-nct')
  check('团体卡片携带搜索词', groupRoute.searchParams.get('q') === 'NCT')

  const groupEvent = events.find((event) => event.groupId === matched[0].id)!
  const eventRoute = jump(eventPath(matched[0].id, groupEvent.id, 'NCT'))
  check('团体主页活动卡片进入活动拼车页', eventRoute.pathname === `/event/g-nct/${groupEvent.id}`)

  const backRoute = jump(squarePath('NCT'))
  check('从团体主页返回广场保留搜索词', backRoute.pathname === '/' && backRoute.searchParams.get('q') === 'NCT')
}

section('首页渲染：简介海报 + 活动海报 + 团名搜索 + 团体卡片')
{
  const html = renderPage(createElement(SquarePage))
  const text = plain(html)
  const poster = posterEventsOf(events)[0]
  const group = groups.find((item) => item.id === poster.groupId)!

  check('渲染出热门活动区块', html.includes('近期热门活动'))
  check('简介海报是轮播的第一张', html.includes('data-testid="intro-poster"'))
  check('简介海报排在活动海报之前', html.indexOf('data-testid="intro-poster"') < html.indexOf('data-testid="poster"'))
  check('简介海报沿用原标题', text.includes('找到合适的活动，') && text.includes('和同好搭一辆车。'))
  check('简介海报沿用原说明文案', text.includes('按团体与活动浏览正在招募的周边拼车'))
  check('网站简介只出现一次', (text.match(/找到合适的活动，/g) ?? []).length === 1)
  check('轮播下方不再有独立简介区块', text.indexOf('data-testid="intro-poster"') < text.indexOf('艺人团体目录'))
  check('页码按实际海报数量显示', text.includes(`1 / ${posterEventsOf(events).length + 1}`), text.slice(text.indexOf('1 / '), text.indexOf('1 / ') + 10))
  check('圆点数量与海报数量一致', (html.match(/aria-label="切换到第 \d+ 张海报/g) ?? []).length === posterEventsOf(events).length + 1)

  check('海报展示活动名', html.includes(poster.bannerTitle ?? poster.name))
  check('海报展示所属团体', html.includes(group.name))
  check('海报展示官方下单截止', html.includes('官方下单截止'))
  check('活动海报入口改为进入活动拼车页', (html.match(/进入活动拼车页 →/g) ?? []).length === posterEventsOf(events).length)
  check('提供上一张 / 下一张手动切换', html.includes('上一张海报') && html.includes('下一张海报'))

  check('提供团名搜索框', html.includes('搜索团体名称'))
  check('搜索框紧邻团体目录标题', html.indexOf('艺人团体目录') < html.indexOf('搜索团体名称'))
  check('搜索框位于团体卡片之前', html.indexOf('搜索团体名称') < html.indexOf('data-testid="group-card"'))
  check('团体卡片渲染全部团体', (html.match(/data-testid="group-card"/g) ?? []).length === groups.length)
  check('团体卡片展示活动数量', html.includes('个活动'))
  check('团体卡片移除活动直达入口', !html.includes('进入 →'))
  check('团体卡片保留团体主页入口', html.includes('进入团体主页 →'))
  check('团体卡片展示团名', groups.every((item) => html.includes(item.name)))
}

section('首页渲染：搜索后的就地筛选')
{
  const html = renderPage(createElement(SquarePage, { initialQuery: 'NCT' }))
  // 团体卡片区域：首页海报轮播里也会出现其他团体的名字，因此只截取卡片区域判断
  const cardRegion = html.slice(html.indexOf('data-testid="group-card"'))
  check('搜索后只保留匹配团体卡片', (html.match(/data-testid="group-card"/g) ?? []).length === 1)
  check('搜索后保留匹配团体', cardRegion.includes('NCT DREAM'))
  check('搜索后隐藏其他团体卡片', !cardRegion.includes('SEVENTEEN'))
  check('搜索结果有计数提示', html.includes('匹配到 1 个团体'))

  const cleared = renderPage(createElement(SquarePage, { initialQuery: '' }))
  check('清空搜索恢复全部团体', (cleared.match(/data-testid="group-card"/g) ?? []).length === groups.length)
}

section('团体主页渲染')
{
  const group = groups[0]
  const groupEvents = events.filter((event) => event.groupId === group.id)
  const html = renderPage(createElement(GroupPage, { groupId: group.id, backQuery: 'NCT' }))

  check('团体主页展示团名', html.includes(group.name))
  check('团体主页展示封面', html.includes('团体封面'))
  check('团体主页展示活动列表', groupEvents.every((event) => html.includes(event.name)))
  check('团体主页提供返回拼车广场入口', html.includes('返回拼车广场'))
  check('团体主页活动卡片标记可点击', (html.match(/data-testid="group-event"/g) ?? []).length === groupEvents.length)

  const focusedEvent = groupEvents[1]
  const focusedHtml = renderPage(createElement(GroupPage, { groupId: group.id, focusEventId: focusedEvent.id, backQuery: '' }))
  const segments = focusedHtml.split('data-testid="group-event"')
  const focusedSegment = segments.find((item) => item.includes(`data-event-id="${focusedEvent.id}"`)) ?? ''
  check('团体主页支持按 event 参数定位活动卡片', focusedSegment.includes('data-focused="true"'))
  check('其他活动卡片不被定位', segments.filter((item) => item.includes('data-focused="true"')).length === 1)
}

if (failures > 0) {
  console.error(`\n失败：${failures}/${checks} 项检查未通过`)
  process.exit(1)
}

console.log(`\n全部通过：${checks}/${checks} 项定向检查通过`)
