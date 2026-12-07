# agents.md

本文件是本仓库内编码代理的执行手册。项目背景与最短命令入口见 `CLAUDE.md`；这里重点说明如何在不破坏现有流程闭环、存量数据兼容和本地模拟边界的前提下完成改动。

## 1. 开始任务前先定位改动层级

按以下顺序追踪一项功能，避免只改页面表象：

1. **模型与持久化**：`src/types.ts`、`src/data.ts`、`src/data.v2.ts`
2. **纯领域规则**：`src/lib/*.ts` 与 `src/lib/*Ops.ts`
3. **React 状态边界**：`src/store.tsx`
4. **路由与页面**：`src/App.tsx`、`src/pages/`
5. **复用展示**：`src/components/`、`tailwind.config.js`
6. **验收脚本**：`tests/` 与 `package.json` 中对应命令
7. **用户文档**：行为、命令、路由或限制改变时更新 `README.md`

如果改动涉及一个业务动作，优先从对应 `*Ops.ts` 找到现有状态迁移，再向上接入 store 和页面。不要先在组件内写第二份校验逻辑。

## 2. 代码分层约定

### 2.1 领域写操作

`shareOps.ts`、`recruitOps.ts`、`feeOps.ts`、`logisticsOps.ts`、`reputationOps.ts`、`v2Ops.ts` 都是可直接被 Node 测试驱动的纯状态迁移模块。新增操作应遵循现有形状：

```ts
interface OpResult<T = undefined> {
  ok: boolean
  message: string
  next: AppData
  data?: T
}
```

要求：

- 成功和需要落库的失败路径都显式返回最终 `next`；例如付款失败后释放预留。
- 使用不可变更新，不就地修改传入的 `AppData`。局部构建新车次时可以先构造内部对象，返回前仍需形成新状态树。
- 权限、状态前置条件、输入规范化和幂等判断在 Ops 层再次校验，不能只依赖表单禁用。
- 同一个业务事件涉及订单、支付、账单、通知、群公告、参与关系时，在一次状态迁移中保持一致。
- 时间统一存 ISO 字符串；ID 使用 `uid(prefix)`，种子和目录数据则使用人工稳定 ID。

### 2.2 Store

`src/store.tsx` 是唯一的 React 写入口。它负责：

- 组合 Ops；
- 根据当前模拟用户执行权限入口检查；
- 把 `result.next` 提交给 React 状态；
- 提供面向页面的 `ActionResult`；
- 执行 localStorage 加载、持久化和每分钟招募截止扫描。

新增领域动作时，同时扩充 `AppStoreValue` 类型与 provider 实现。页面只调用 store action；不要在页面中直接改 `data`，也不要新增独立的业务 localStorage 键。

### 2.3 查询与派生

只读计算放在领域 helper：

- `catalog.ts`：团体、活动、商品、阵容优先级、最晚截团时间；
- `bundle.ts`：套次 × 成员位置与草稿还原；
- `share.ts`：份额、预留、订单/规则/费用快照；
- `recruitOps.ts`：有效占用与招募状态（虽含 Ops，也提供核心派生）；
- `participation.ts`：参与订单聚合；
- `chat.ts`：群聊访问与未读数；
- `logistics.ts`、`reputation.ts`：展示状态和信誉派生；
- `money.ts`：整数分转换、展示和尾差策略。

同一派生值出现在两个页面时，应提取或复用 helper，而不是维护两套筛选条件。

## 3. 持久化和迁移

### 3.1 AppData / localStorage

业务状态以完整 `AppData` 保存到 `daban-carpool-mvp-v1`。修改模型时必须完成四件事：

1. 更新 `src/types.ts`；
2. 给 `createInitialData()` 和种子数据提供有效值；
3. 在 `normalizeData()` 为旧浏览器数据补缺省值或执行迁移；
4. 增加覆盖“旧数据读取后仍可用”的测试，并按需要提升 `DATA_VERSION`。

不要假设 localStorage 中总是当前结构。历史车次允许缺少 V2 字段，并可能保留 legacy 平铺位置；迁移不能把这类用户数据当成无效数据删除。

目录迁移使用稳定 ID 合并：存量业务记录应保留，新增团体/活动/商品种子追加进去。只有明确列入退休名单的固定演示 ID 才能被精确清理；禁止按“结构较旧”等宽泛条件批量删除。

### 3.2 凭证 Blob / IndexedDB

凭证图片不能进入 localStorage 或 `AppData` 的 data URL。现役流程是：

1. `orderProof.ts` 校验文件、解码并在原尺寸 Canvas 上实际绘制水印；
2. `proofStorage.ts` 在单个 IndexedDB 事务中保存一批 Blob；
3. store/`v2Ops.ts` 发布只包含 `storageKey` 等信息的元数据；
4. 新元数据成功后删除旧 Blob；
5. 任一步失败，删除本批新 Blob，旧已发布版本继续可见。

固定水印前三行始终为“车主昵称 / 拼到啦 / 拼车编号”，自定义文字只能追加。不要用 CSS 覆盖层代替像素重绘，也不要在非成员视图中预取 Blob。

## 4. 关键业务闭环

### 4.1 库存、购买和订单

- `Carpool.positions[]` 是唯一库存真相；占用必须落到具体 slot。
- 车员链路：选份额 → 预留 → 模拟付款 → 有效订单 → 正式占位。
- `purchaseSharesOp` 用于同一状态迁移内完成页面上的预留与付款，避免 React 读取到预留前状态。
- 车主不能进入车员付款链路；自购记录放在 `ownerPurchases`，没有订单、支付或退款。
- 首次成功占位创建一份 `Participation` 并按需建群；同车加购不能重复创建。
- 每张订单必须保留 item/fee/rules 快照。展示历史订单时优先使用快照，而不是当前目录价格或当前规则。

### 4.2 多套凑套与普通拼邮

- 凑套位置身份是“商品 × 第 N 套 × 成员”；`setIndex` 为 0 起。
- 阵容解析优先级固定为：商品指定阵容 → 活动指定阵容 → 团体官方成员。
- 凑套全部开放位置被有效占用后自动截团。
- 普通拼邮的 `maxPackageItems` 是整车全局容量，不因开放多个商品而倍增。
- 有效占用和成团金额都包含车主自购；车主自购不计车员人数和车员信誉奖励。

### 4.3 状态、费用与履约

状态主链：

```text
recruiting → cut → purchasing → completed
     └────→ expired → 延期后 recruiting / 结束后 failed
```

- 招募时间由车主自填或主动采用有真实来源的参考值；占位截止（`PLACEHOLDER_ORDER_DEADLINE`）标为「待确认」，不再扣 `MIN_RESERVE_HOURS` 自动出平台最晚截团，也不参与限制发布。
- 流团只退款真实存在的车员商品款支付，且重复扫描不得重复退款。
- 截团时按最终有效份数分摊国际运费；车主账单为 `booked`，不向自己付款。
- 金额字段带 `Cents` 时必须是整数分。UI/目录中的元值通过 `toCents()`/`formatCents()` 进入交易和展示边界。
- 清关进入 `domestic_transit` 或更后状态后开启地址收集。
- V2 车次发货前需要：有效地址、国内费用已付、无未处理费用异议。每位车员可独立发货和签收。
- 保存的地址簿与订单地址快照相互独立；删除地址簿记录不能改写已提交订单地址。

### 4.4 群聊同步与隐私

重要业务动作应在对应 Ops 中调用 `postOwnerNotice()`，由系统以车主身份追加 `notice: true` 的只读公告。新增公告时同时检查：

- 是否确实发生了新状态变化；备注编辑、重复保存同状态等操作不刷公告；
- 没有车员和既有群聊时不创建空群；
- 公告进入既有消息时间线、最新消息预览和未读统计；
- 只写协作所需信息，不写收件人姓名、手机号、详细地址、支付流水 ID、异议原文、个人国内快递单号；
- 失败、超时、释放预留不伪装成“已收款”。

## 5. 路由与页面

项目使用手写 hash 路由，不安装或假设存在 React Router。

新增页面路由时检查：

1. `src/App.tsx` 的 pathname/segment 分支；
2. `src/utils.ts` 是否需要专用 path builder；
3. `components/Layout.tsx` 的一级导航激活范围；
4. 旧链接是否需要 `Redirect`；
5. `tests/ia.flow.test.ts` 与 `tests/render.smoke.test.tsx`。

首页 → 团体页 → 活动页的搜索上下文必须保留：

- `/?q=keyword`
- `/group/:groupId?q=keyword&event=:eventId`
- `/event/:groupId/:eventId?q=keyword`

对 query 值使用 `URLSearchParams` 或 `encodeURIComponent`，不要手拼未编码用户输入。

## 6. UI 与文案

- 继续使用 Tailwind 3，不引入第二套 CSS-in-JS 或组件库。
- 品牌颜色、阴影、圆角、字体来自 `tailwind.config.js`；通用控件优先扩展 `components/UI.tsx`。
- 页面宽度和全局壳由 `Layout` 统一；桌面/移动导航都要保持可用。
- 复用现有 focus ring、禁用态、loading 态和 `prefers-reduced-motion` 处理。
- 面向用户的产品名只用「拼到啦」。
- 所有支付、物流、管理员、账号、权限和地址场景都保持“本地课程演示”语义，不能暗示真实服务已接入。
- 涉及隐私的数据不应进入群公告、列表摘要或跨账号可见区域。

## 7. 测试选择

这些测试是顺序执行断言的脚本，不是测试框架。新增用例沿用文件内的 `check()`/失败计数模式，并保证失败时 `process.exit(1)`。

| 改动范围 | 至少运行 |
| --- | --- |
| 地址、国际/国内物流、发货 | `npm test` |
| 信誉、投诉、申诉、履约完成 | `npm run test:reputation` |
| 预留、付款、占位、规则快照 | `npm run test:share` |
| V2 招募、费用、参与订单、异常 | `npm run test:v2` |
| 路由、导航、消息双栏、页面信息架构 | `npm run test:ia` + `npm run test:render` |
| 历史修复与跨模块回归 | `npm run test:incremental` |
| 首页、搜索、团体页、活动入口 | `npm run test:group` |
| 成员阵容、多套凑套、草稿、自购套次 | `npm run test:bundle` |
| 水印文本、权限、Blob/元数据发布 | `npm run test:proof` |
| 数据淘汰与存量迁移 | `npm run test:retired` |
| 自动流程公告、去重、隐私与未读 | `npm run test:chat-sync` |

跨模块或持久化模型改动运行：

```bash
npm run test:all
npm run build
```

`test:render` 通过 React 服务端渲染和最小浏览器 mock 验证页面；需要 Canvas、IndexedDB、Blob URL 等真实浏览器能力的交互，除了脚本断言外还应在 `npm run dev` 下手动走对应模拟账号流程。

## 8. 发布相关

- Cloudflare Pages/普通构建使用根路径 base `/`。
- GitHub Pages workflow 使用 `npm run build -- --mode github-pages`，base 为 `/ai-carpool-assistant/`。
- 路由必须保持 hash 形式，部署端不需要 SPA rewrite。
- CI 使用 Node 22，顺序为 `npm ci` → `npm run test:all` → GitHub Pages 模式构建。

不要把 `dist/`、`.tmp-test/` 或浏览器测试 profile 加入版本控制。
