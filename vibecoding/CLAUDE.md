# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目定位

「拼到啦」是一个 React + TypeScript 的追星周边拼车课程演示项目。它是**纯前端、本地优先的流程模拟器**：没有后端、真实鉴权、支付、物流、短信或跨设备同步。不要把本地权限判断或库存更新描述成生产级安全/并发能力，也不要把演示交易改写成真实交易。

当前产品名统一为「拼到啦」；`DREAM CAR`、`搭伴` 只可能出现在历史版本注释中，不应重新进入面向用户的文案或水印。

更细的改动路径、业务不变量和测试选择见 `agents.md`。

## 常用命令

```bash
npm ci                         # 按 package-lock.json 全新安装
npm run dev                    # Vite 开发服务，默认 http://localhost:5173
npm run build                  # tsc -b 严格类型检查 + Vite 生产构建
npm run preview                # 本地预览 dist
npm run test:all               # 依次运行全部验收与渲染测试
npm run build -- --mode github-pages  # 使用 /ai-carpool-assistant/ base 构建 GitHub Pages
```

项目当前没有 ESLint，也没有 `lint` 脚本；`npm run build` 是完整的静态类型检查入口。

测试不是 Vitest/Jest，而是由 esbuild 打包后直接交给 Node 执行的自包含脚本。每个 `npm run test:*` 对应一个测试文件；例如只运行份额/下单测试：

```bash
npm run test:share
```

可用单文件套件：`test`（物流）、`test:reputation`、`test:share`、`test:v2`、`test:ia`、`test:render`、`test:incremental`、`test:group`、`test:bundle`、`test:proof`、`test:retired`、`test:chat-sync`。这些脚本没有测试名称过滤能力。

## 整体架构

### 应用入口与路由

`src/main.tsx` 只负责挂载 `ToastProvider`、`AppStoreProvider` 和 `App`。项目没有 React Router：

- `src/utils.ts` 的 `navigate()` 写入 `window.location.hash`，`getRoute()` 解析 hash 中的路径和查询串。
- `src/App.tsx` 是唯一的路由分发器，通过 pathname/segments 选择页面，并保留旧路由重定向。
- 新增或修改路由时，要同时检查 `App.tsx`、`components/Layout.tsx` 的导航激活逻辑，以及 `utils.ts` 中的路径构造器。
- 首页、团体页、活动页之间用 hash 查询参数传递搜索上下文：`?q=` 保留搜索词，团体页还支持 `?event=` 定位活动。

### 单一状态树与持久化

`src/types.ts` 定义完整领域模型，`AppData` 是聚合状态树。`src/store.tsx` 是 React 与领域逻辑之间的边界：

1. 从 localStorage 键 `daban-carpool-mvp-v1` 读取数据；
2. 经 `normalizeData()` 做兼容迁移，再清理过期预留并扫描招募截止；
3. 对页面暴露当前模拟账号、派生权限和操作方法；
4. 每次状态变化后把完整 `AppData` 写回 localStorage。

页面应通过 `useAppStore()` 读取数据和调用操作，不要在页面里复制状态机或直接持久化业务集合。

下单凭证是唯一的双存储例外：元数据仍在 `AppData`/localStorage，水印后的图片 Blob 存在 IndexedDB 数据库 `pindao-local-media-v1`。相关职责分布在 `lib/orderProof.ts`（校验与 Canvas 绘制）、`lib/proofStorage.ts`（Blob 事务）和 `components/order-proof/`（发布编排）。

### 数据、种子与迁移

- `src/data.ts`：主种子、`DATA_VERSION`、旧状态/旧结构迁移、已淘汰固定测试数据清理。
- `src/data.v2.ts`：团体、活动、商品及 V2 演示业务数据。
- `normalizeData()` 按稳定 ID 把新增目录项并入已有浏览器数据，同时保留用户产生的车次、订单和 legacy 位置。

修改持久化模型时，必须同步 `types.ts`、初始数据、`normalizeData()` 的缺省/迁移路径和迁移测试；不能仅修改新数据路径。目录实体 ID 以及种子车次 ID 属于兼容契约，不要随意改名。

### 领域层

`src/lib/*Ops.ts` 是业务写操作层。它们不依赖 React，采用不可变状态迁移并统一返回：

```ts
{ ok: boolean, message: string, next: AppData, data?: T }
```

主要边界：

- `shareOps.ts`：车次构建、预留、付款占位、订单快照、规则变更。
- `recruitOps.ts`：有效占用、自购、截团、延期、流团、退款和运费分摊。
- `feeOps.ts`：国际/国内费用和费用异议。
- `logisticsOps.ts`：地址、国际物流、到货检查、国内发货。
- `reputationOps.ts`：履约信誉、投诉、申诉和权限。
- `v2Ops.ts`：凭证元数据、异常、草稿、活动收录。
- `chatOps.ts`：按需建群及车主流程公告。

`catalog.ts`、`bundle.ts`、`share.ts`、`participation.ts`、`chat.ts`、`money.ts` 等提供纯查询、聚合和派生规则。跨页面共用的业务计算应放在这里，而不是复制到组件。

### 展示层

`src/pages/` 负责路由级组合，`src/components/` 放复用 UI 与较大的业务区块。样式使用 Tailwind；品牌颜色、圆角、阴影和字体令牌集中在 `tailwind.config.js`。优先复用 `components/UI.tsx` 的 `Button`、`Card`、`PageHeader`、表单 class 等，不要另造一套视觉令牌。

## 必须保持的领域不变量

- `Carpool.positions[]` 是库存/位置占用的唯一真相；`shareGroups[].slotIds` 只负责分组。
- 车员只有在模拟付款成功并生成有效订单后正式占位；失败、超时和取消必须释放预留。
- 车主自购直接占位，单独记录为 `OwnerPurchase`；不得生成车主给自己的 `Order` 或 `PaymentRecord`。
- 已确认订单保存商品、费用和规则快照；后续目录或规则变化不得重写历史权益。
- 交易与账单使用整数分（`*Cents`），元/分转换和国际运费尾差使用 `lib/money.ts`；分摊总和必须严格等于总额。
- 状态主链为 `recruiting → cut → purchasing → completed`，另有 `expired` 和 `failed`；不要绕过对应 Ops 手改状态。
- 重要收款、截团、物流、地址和履约变化需通过 `postOwnerNotice()` 同步到已有群聊；公告不得泄露姓名、手机号、详细地址、支付流水、异议原文或个人国内单号，也不得因重复保存产生刷屏。
- 没有车员时，不为流程公告创建空群；首位车员付款占位后才按需建群。
- 凭证必须先成功写入新 Blob，再发布新元数据，最后清理旧 Blob；失败时保留旧版本并清理本次临时 Blob。非成员不应触发 IndexedDB 图片读取。
- 演示数据、交易和权限始终明确标注为本地模拟，地址等个人信息使用虚构数据。

## 验证要求

按改动领域先运行最相关的 `test:*` 套件；跨状态树、迁移、路由或公共组件的修改运行 `npm run test:all`。所有代码改动完成前至少运行 `npm run build`。GitHub Actions 在 Node 22 上执行 `npm ci`、`npm run test:all`，再以 `github-pages` 模式构建。
