# 拼到啦 · 项目状态（所有 AI 工具开工前必读，收尾必更新）

## 硬规矩（补项九立下）

- **种子版本同步**：`vibecoding/public/simulated-cars.json` 任何字段变化，必须同步递增
  [seedCarpools.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts) 的 `SEED_VERSION`（当前 `20261212`）。
  否则旧 profile 不会覆盖种子数据，新配置不生效。

## 当前状态（2026-12-12 收尾·D33 补项十四）

- **简报**：`Trae修复简报-D33补项十四-2026-12-12.md`。
- **分支**：`debug-create-page`（已 push `8084ccd`，等柔部署/Muse 验收）。
- **提交1**：`885b62d` — `fix(D33): supplement14 frontend - model empty-lines treated as failure`
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：模型返回空 lines 时抛错走前端规则解析（前端规则也空 → 失败分支 setLines([]) + onFailed(true)）
- **提交2**：`8084ccd` — `fix(D33): supplement14 backend - product-alias guard + clear-and-rebind members + member-prefix binding`
  - [nlu_api.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/backend/nlu_api.py)：
    - `parse` 路由加守卫：`_detect_product(text) is None` 时跳过模型直接走规则解析（避免 xyzxyz 被模型 hallucinate 成 PHOTO×3）
    - `_model_parse` 后处理：先清空所有 line.member，再按规则重新绑定（模型经常错绑成员）
    - 新增 `_apply_member_prefix_bindings`：「<成员><商品>」句式（「楷灿 PHOTO SET×3」）绑该商品行
- **单元测试**（python）：`楷灿 PHOTO SET×3 + INVITATION×1` → PHOTO×3 HAECHAN、INV×1 不限 ✓；`xyzxyz` 无商品别名 → 跳过模型 ✓
- **浏览器实测证据**（dev @5193）：PHOTO×5 → 3 卡；xyzxyz 解析后**仍显示 3 卡且无失败提示**——证实是模型通道 hallucinate 而非前端规则失败分支，故加后端守卫
- **测试**：`npm run build` 通过；`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）。
- **待 Muse 线上复测**：xyzxyz 失败提示、无卡片、无高亮、无示例；点载入示例后示例正常出现；主案例 PHOTO 行 HAECHAN、车②整单 ¥301；补项十三通过项不回退。

## 当前状态（2026-12-12 收尾·D33 补项十三）

- **简报**：`Trae修复简报-D33补项十三-2026-12-12.md`。
- **分支**：`debug-create-page`（已 push `c9409b8`，等柔部署/Muse 验收）。
- **提交1**：`4a3d917` — `fix(D33): supplement13 frontend - rowPoolConsume, draft restore, failed-zero, manual-add guard`
  - [RecommendList.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/RecommendList.tsx)：`rowPoolConsume` 全行单一池游标（指定成员行先扣、任意行按行序共享剩余池）；`failed=true` 时 req 返回 []、picked 空、高亮全清（xyzxyz 不回退示例三卡）
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：按 eventId 草稿持久化（localStorage `pindaola_calc_draft_<eventId>`，lines+nlText 保存与恢复）；手动添加区条件从 `platforms.length > 0` 改为 `products.length > 0`（aespa 无平台报价时也能手动建清单）
  - [PriceAssistantFab.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PriceAssistantFab.tsx)：PurchaseCalculatorPanel 加 `key={eventId}`，切活动时重新挂载恢复对应草稿
- **提交2**：`c9409b8` — `fix(D33): supplement13 backend - model preference binding + multi-member enumeration expansion`
  - [nlu_api.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/backend/nlu_api.py)：
    - 删除 `text_member` 全局覆盖（修复「PHOTO 3个+INV 1个+PHOTO 要楷灿的」INV 行被绑 HAECHAN）
    - `_PREFERENCE_MEMBER_RE` + `_apply_preference_bindings`：「<商品>要<成员>」绑到已有行 member，不新增行
    - `_ENUM_MEMBERS_RE` + `_expand_member_enumeration`：「<M1>，<M2>和<M3>的<商品>」按成员逐个展开 N 行
    - `_find_product_key` 双向包含匹配（「蛋糕娃」命中「蛋糕娃娃」别名）
- **后端单元测试**（python）：
  - 偏好绑定：PHOTO×3 HAECHAN、INV×1 不限 ✓
  - 枚举展开：JAEMIN×1、HAECHAN×1、JENO×1（蛋糕娃娃三行三成员）✓
- **测试**：`npm run build` 通过；`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）。
- **待 Muse 线上复测**：偏好句 PHOTO 行 HAECHAN + 车②整单 ¥301；蛋糕娃句三行三成员；三行场景全车封顶 3/7；切活动/刷新草稿恢复；xyzxyz 归零无示例；aespa 可手动建清单；所有补项 1-12 不回退。

## 当前状态（2026-12-12 收尾·D33 收口轮）

- **简报**：`D33收口包-2026-12-12.md`。一轮做完两个简报，分开 commit。
- **分支**：`debug-create-page`（已 push `963d26d`）。
- **提交1**：`6b5f122` — `fix(D33): supplement12 - preference phrase binds existing row, multi-row pool sequential cap`
  - [frontendNluParser.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/frontendNluParser.ts)：新增 `hasExplicitQuantity(chunk)` + `PREFERENCE_PHRASE_RE`；通用 alias 命中分支里，若 chunk 有成员、无明确数量、含偏好词（「要/请/希望/偏好/给/来/最好/尽量/优先」），则绑定同 productId 已有行的 member、不 push 新行。
  - Smoke：`PHOTO SET 3个，INVITATION KIT 1个，PHOTO 要楷灿的` → 两行（PHOTO×3+HAECHAN / INV×1 不限）；`楷灿 PHOTO×1 + PHOTO×1` 仍两行独立（不回退补项十一）。
- **提交2**：`963d26d` — `fix(deploy): apiBase empty-string falls back to tunnel default`
  - [apiBase.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/apiBase.ts)：`injectedBase` 为空串也回退 `DEFAULT_API_BASE`（不再 `??` nullish）。
  - **构建产物证据**：`VITE_API_BASE=''` 跑 `npm run build`，产物 `dist/assets/index-BJDovvqu.js` grep `trycloudflare` 命中——空串回退生效。
- **入口复用证据**（简报第6项）：
  - 底层实体构造唯一入口：[shareOps.ts:209 buildV2Carpool](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/shareOps.ts#L209)
  - 用户自建车调用链：[CreatePage.tsx:769](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L769) `createCarpool(buildInput())` → [store.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/store.tsx) 内部调 `buildV2Carpool`
  - 种子车调用链：[seedCarpools.ts:97 buildSeedCarpool](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts#L97) 同构复用 `buildV2Carpool`（顶部注释明确声明）；riderClaims 在 [seedCarpools.ts:163-172](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts#L163-L172) 复用 shareOps 的 position 占位机制（ownerSelfQty 优先，再按 riderClaims 占车员位）。
- **测试**：`npm run build` 通过；`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）。
- **待 Muse 线上复测**（收口包 1-5 项）：偏好句两行、三行封顶 3/7、构建产物 API_BASE=隧道、按活动草稿持久化、所有补项 1-11 不回退。

## 当前状态（2026-12-12 收尾·前端接口切隧道）

- **简报**：`Trae简报-前端接口切隧道地址-2026-12-12.md`。
- **分支**：`debug-create-page`（已 push `f808c50`，等柔部署/Muse 线上复测）。
- **提交**：`f808c50` — `chore(deploy): default API_BASE points to Cloudflare quick tunnel`
- **改动**（[apiBase.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/apiBase.ts)）：`DEFAULT_API_BASE = https://consist-release-obtained-assistance.trycloudflare.com`；`VITE_API_BASE` 构建期 env 仍可覆盖。
- **隧道活性验证**（本机直连）：`/api/public/events` 返回两活动（NCT DREAM WELCOME / aespa FAN MEETING）；`/api/public/nlu/health` = `{"status":"ok","engine":"model+rule"}`。
- **不回退项**：`nluApi.parseNaturalLanguage` 已带 `event_id` POST，失败抛错由 PurchaseCalculatorPanel catch 走本地规则；`platformOffersApi` 已走 `apiUrl()`，切隧道后发车页平台报价与上架校验自动打隧道，快照仍作离线兜底。
- **测试**：`npm run build` 通过；`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）。
- **注意**：隧道为快速隧道，服务器或隧道进程重启地址会变，需同步改 `DEFAULT_API_BASE` 重新部署（Muse 监测并通知）。

## 当前状态（2026-12-12 收尾·D33 补项十一）

- **简报**：`Trae修复简报-D33补项十一-2026-12-12.md`。
- **分支**：`debug-create-page`（已 push `a841083`，等柔部署/Muse 验收）。
- **提交**：`a841083` — `fix(D33): supplement11 - parser no longer merges same-product lines, chunk-local member binding`
- **根因**：补项十加了 rowId，但 `parseTextFrontend` 内部仍按 productId 做 existing.lookup 合并，把「楷灿 PHOTO×1 + PHOTO×1」坍成一行，并把全局 detectMember 兜底绑定到每个 chunk（第二行也被动带 HAECHAN）。rowId 在，镜像绑定仍在。
- **改动**（[frontendNluParser.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/frontendNluParser.ts)）：
  - 删除三处 existing.lookup 合并（精确前缀 / 品类展开 / 通用别名），每个 chunk 独立 push 一行
  - 成员绑定改为 chunk 局部 `detectMember(chunk)`，去掉全局 fallback
  - 多成员枚举「HAECHAN 和 JENO 的蛋糕娃娃」仍走 `detectEnumerationLines` 展开两行
- **种子**：未改，SEED_VERSION 保持 `20261212`。
- **测试**：`npm run build` 通过；`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）。
- **手动 smoke**：
  - `楷灿 PHOTO SET×1 + PHOTO SET×1` → row0 HAECHAN×1 + row1 不限×1（两行独立）
  - `HAECHAN 和 JENO 的蛋糕娃娃` → row0 HAECHAN×1 + row1 JENO×1（枚举展开）
  - `PHOTO SET 3个，INVITATION KIT 1个，PHOTO 要楷灿的` → 三行（PHOTO×3 不限、INVITATION×1 不限、PHOTO×1 HAECHAN）
- **余位池只扣一次 / 缺项成员推导**：补项十已落地（recommendForCar + perRowBreakdown 按行算 free/gap 并写文案），本轮无回归。
- **待 Muse 复测**：枚举双行后改一行成员/数量另一行不变；楷灿位剩 1 时「楷灿×1+不限×1」可买 1/2；双行 3+3 封顶 3/6；蛋糕娃句两卡缺项成员正确。

## 当前状态（2026-12-11 收尾·D33 补项十）

- **简报**：`Trae修复简报-D33补项十-2026-12-11.md`。
- **分支**：`debug-create-page`（已 push `2cc227d`，等柔部署/Muse 验收）。
- **提交**：`2cc227d` — `fix(D33): supplement10 - derived highlight single-source, rowId dual-row, per-row gap text`
  - [purchaseCalculator.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/purchaseCalculator.ts)：`CalculatorLine` 加 `rowId: string` 行唯一键
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：解析行/手动加行均生成 rowId；列表 key/member/quantity/delete 全按 rowId（不再用 productId 镜像绑定）；同商品可手动加第二行（按钮不再禁用）
  - [RecommendList.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/RecommendList.tsx)：`picked` useMemo 单一来源（过滤零覆盖→排序→slice≤3），高亮从 picked 经 `useLayoutEffect` 派生（首帧生效、xyzxyz 全归零）；新增 `perRowBreakdown` 按行写「买N件/缺M件」替代旧 reason 解析文案
  - [published-catalog.flow.test.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/tests/published-catalog.flow.test.ts)：测试 calc 输入补 rowId 字段
- **种子**：`simulated-cars.json` 本轮未改，SEED_VERSION 保持 `20261212`（硬规矩：JSON 改才递增）。
- **测试**：`npm run build` 通过；`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）。
- **浏览器走查**（dev @5192，WELCOME event）：PHOTO×5 → 推荐卡恰好 3 张；xyzxyz → 推荐与高亮全归零、显示核对入口；同商品手动加第二行按钮不禁用、两行独立改值；缺项文案格式 `PHOTO SET·任意 买3件 缺2件 / PHOTO SET·任意 买1件`；首帧推荐不滚动。
- **未复验项**：广场「恰好高亮 3 辆分级」——当前 profile 下 WELCOME event 广场 0 拼车 listings（种子迁移待 Muse 老 profile 走查），不属本轮代码回归。

## 当前状态（2026-12-11 收尾·D33 补项九）

- **简报**：`Trae修复简报-D33补项九-2026-12-11.md`。
- **分支**：`debug-create-page`（已 push，等柔部署/Muse 验收）。
- **提交**：待 push（见下方命令）
  - [seedCarpools.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts)：SEED_VERSION=20261212
  - [RecommendList.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/RecommendList.tsx)：
    - 自动分级高亮派生（pickedIdsKey useMemo + useEffect 守卫，不用 effect 同步两份状态）
    - coveredQty 双行余位只消费一次（与 recommendForCar 同口径）
    - 缺项文案直写「缺 N 件」+ 成员名正确
- **清理**：删 `fix-import.patch`
- **测试**：`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）；build 通过。
- **浏览器走查**（dev @5191）：示例解析后**自动高亮 4 卡**（无需手动点）；失败态**高亮全清**（0 卡）+ 显示核对入口；马克零命中；12 种子车。

## 当前状态（2026-12-11 收尾·D33 补项八）

- **简报**：`Trae修复简报-D33补项八-2026-12-11.md`。
- **分支**：`debug-create-page`（已 push `1fa3063`，等柔部署/Muse 验收）。
- **提交**：`1fa3063` — `fix(D33): supplement8 - GPT-aligned seed data, parser fixes, remove MARK, dual-row match`
  - [simulatedCars.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/simulatedCars.ts)：SimOpenSlot 加 `ownerSelfQty`；SimCar 加 `riderClaims`（指定车员逐笔认领）
  - [simulated-cars.json](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/public/simulated-cars.json)：逐笔对齐 GPT（车⑤14/20、车⑥1/4、车⑧2/4）；删车⑥/车⑧马克
  - [seedCarpools.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts)：SEED_VERSION=20261211；先占车主自购位、再按 riderClaims 占车员位
  - [frontendNluParser.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/frontendNluParser.ts)：×数量格式、多成员枚举展开、normalizeMemberName 导出
  - [simulatedCars.ts recommendForCar](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/simulatedCars.ts)：同商品双行余位只消费一次
  - [RecommendList.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/RecommendList.tsx)：手动分级高亮切换
- **测试**：`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）；build 通过。
- **浏览器走查**（dev @5190）：车⑤14/20(70%)、车⑥1/4(25%)、车⑧2/4(50%)、马克零命中、手动高亮 2 卡描边+推荐标。
- **遗留**：自动分级高亮（推荐生成即高亮）因 React Hooks 顺序问题回退为手动切换；`fix-import.patch` 残留。

## 当前状态（2026-12-11 收尾·D33 补项七）

- **简报**：`Trae修复简报-D33补项七-2026-12-11.md`。
- **分支**：`debug-create-page`（已 push `1648b52`，等柔部署/Muse 验收）。
- **提交**：`1648b52` — `fix(D33): supplement7 - ownerSelfQty positions, member normalization, failure cleanup, graded highlight`
  - [simulatedCars.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/simulatedCars.ts)：SimOpenSlot 加 `ownerSelfQty?: number` 字段
  - [seedCarpools.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts)：positions 总量 = open + ownerSelfQty；前 ownerSelfQty 个占给车主
  - [frontendNluParser.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/frontendNluParser.ts)：加 CN_TO_EN 反向映射（楷灿→HAECHAN 等），detectMember 返回英文代码
  - [RecommendList.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/RecommendList.tsx)：coveredQty 用 replay.cells 计算实际可买量；failed prop 显示核对入口；分级高亮（≤3车、持续保持、各自切换）
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：加 onFailed 回调
  - [PriceAssistantFab.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PriceAssistantFab.tsx)：本地失败态 calcLines 有数据时自动清除
  - [EventSquarePage.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/EventSquarePage.tsx)：highlightedCarIds Set（≤3车同时高亮）
- **测试**：`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）；`npm run build` 通过。
- **浏览器走查**（dev @5188）：
  - 车⑤：12/20 份（自购 4 件计入 positions，不再是 12/16）
  - 失败态：输入 xyzxyz → 推荐区显示「上次解析未识别到商品，请核对输入或手动添加清单」
  - 示例加载后自动清除失败态
- **待验收**（Muse 复测）：车⑤ positions 含自购位 / 成员名归一不丢行 / 空成员部分匹配卡 / 失败清旧推荐 / 多车分级高亮。
- **遗留**：`fix-import.patch` 残留临时文件未提交。

## 当前状态（2026-12-11 收尾·D33 补项六）

- **简报**：`Trae修复简报-D33补项六-2026-12-10.md`。
- **分支**：`debug-create-page`（已 push `ca3775e`，等柔部署/Muse 验收）。
- **提交**：`ca3775e` — `fix(D33): supplement6 - owner self-purchase in positions, GPT titles, versioned seed, locate highlight`
  - [simulatedCars.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/simulatedCars.ts)：SimCar 接口加 `title`（GPT 标题）+ `rulesText`（规则全文）
  - [simulated-cars.json](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/public/simulated-cars.json)：12 辆车补 title/rulesText 字段
  - [seedCarpools.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts)：
    - 修复1：open=0 但 ownerClaims 包含的成员仍展开 position（车④帝努/车⑤A/B/车②帝努）
    - 修复2：标题用 GPT `car.title`，规则全文用 `car.rulesText`
    - 修复5：`mergeSeedData` 版本化（`SEED_VERSION=20261210`），旧种子车/用户/自购记录先删再注入
  - [store.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/store.tsx)：`applySeedCarpools` 加 `seedVersion` 参数
  - [EventSquarePage.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/EventSquarePage.tsx)：
    - 修复4：定位滚动后目标车卡加 `border-2 border-sageDeep` 描边 +「推荐」badge（3 秒自动移除）
    - 传 `SEED_VERSION` 到 `applySeedCarpools`
- **测试**：`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）；`npm run build` 通过。
- **浏览器走查**（dev @5187）：
  - 12 辆车 GPT 标题正确（如「YETI 楷灿照片套3+邀请函1，邮费待确认」「艾肯 楷灿照片套3+邀请函1，四件邮费44」）
  - 详情页规则全文可见（定金/满赠抽签/截团后流程）
  - 定位滚动后目标车卡描边+推荐标（截图：d33-supp6-locate-highlight.png）
- **待验收**（Muse 复测）：车主自购份额进入 positions / 标题用 GPT 标题 / 规则全文 / 成员空不阻塞 / 定位高亮 / 版本化旧种子覆盖。
- **遗留**：`fix-import.patch` 残留临时文件未提交。

## 当前状态（2026-12-10 收尾·D33 GPT 12 车配置 + 真实创建流程）

- **简报**：`Trae简报-GPT模拟车配置-2026-12-10.md`。
- **分支**：`debug-create-page`（已 push `5a741fb`，等柔部署/Muse 验收）。
- **核心约束（简报明文）**：种子车不得绕过创建流程直接拼 JSON，必须走应用自身创建/认领流程生成，与用户自建车不可区分，详情页可正常打开。
- **提交**：`5a741fb` — `feat(D33): GPT 12-car seed via real creation flow + supplementary items`
  - `public/simulated-cars.json`：重写为 GPT 12 车（车主地区/计划量/开放/认领/余位/调价/截团时间）。车⑪ PHOTO SET 团购价修正 ¥56（商品款 ¥263 + 邮费 ¥44 = ¥307）。
  - [lib/seedCarpools.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts)：重写为真实创建流程。`buildSeedCarpool()` 用 buildV2Carpool 同构逻辑构造 Carpool 实体（positions + shareGroups + occupantId + OwnerPurchase 审计）；`mergeSeedData()` 幂等注入 AppData。12 个模拟车主（柚子汽水/星黛奶盖/桃子慢慢/栗子布丁/泡泡苏打/午后葡萄/月亮冰茶/棉花岛主/蓝莓小站/蜜瓜云朵/银河薄荷/芝士泡芙）+ 14 个车员昵称。
  - [store.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/store.tsx)：新增 `applySeedCarpools(cars, productNames)` action。
  - [EventSquarePage.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/EventSquarePage.tsx)：种子车经 store 进 `data.carpools`，与自建车同列同卡同详情路由（`detail/seed-sim-car-2` 可打开）。等待 products 加载完成才 seed（避免商品名为空）。
  - 补项四：成员空可匹配（不再阻塞）；失败清旧结果（`setLines([])`）；载入示例按钮加 (示例) 角标；首选卡 `border-2 border-sageDeep` +「推荐」badge。
- **测试**：`npm run test:all` 全绿（81/81 + 13/13 NLU + 13/13 sim）；`npm run build` 通过。
- **待验收**（Muse 复测）：12 辆车标题/车主地区/进度/截团逐辆一致；推荐三卡 ¥301/¥307/总价待确认 + 首选描边推荐标；详情可打开；失败文案 + 示例；成员空不阻塞。
- **遗留**：`fix-import.patch` 残留临时文件未提交。

## 当前状态（2026-12-09 收尾·D33 模拟车实体化专项）

- **简报**：`Trae专项简报-模拟车实体化-2026-12-09 (2).md`。
- **分支**：`debug-create-page`（已 push `bea4950`，等柔部署/Muse 验收）。
- **提交**：`bea4950` — `feat(D33): materialize sim cars as seed carpools in normal list`
  - 新增 [lib/seedCarpools.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/seedCarpools.ts)：12 辆模拟车转 Carpool 实体（id=`seed-{car.id}`），与自建车同结构；`seedProgressOf` 从事件流回放得开放总量/已占/提示文案；`SEED_OWNERS`（12 个模拟账号，昵称+地区）+ `seedOwnerToUser`（注入 data.users 供车卡渲染）
  - 新增 [lib/memberNames.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/memberNames.ts)：成员英文名→中文名全站统一表（JENO=**帝努**，不再用「诺诺」）
  - [EventSquarePage.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/EventSquarePage.tsx)：种子车并入 `listed`（自建车 + 种子车同列同卡同筛选排序）；种子车主注入 `enrichedUsers`；车卡加 `id={carpool.id}` 锚点；`progressOf` 区分种子车（回放）与自建车（`recruitmentStateOf`）；`onLocate` 滚动到 `seed-{carId}` 锚点
  - 删除 `SimCarsPanel.tsx` 独立模拟车行（已并入正常列表）
  - [RecommendList.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/RecommendList.tsx)：cars 加载中给「正在读取车辆数据…」轻提示（不阻塞推荐卡渲染，**即时显示**）；自开金额复用计算器同口径（取可计算平台最低预计合计）；用 `memberNames` 渲染成员
  - [PriceAssistantFab.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PriceAssistantFab.tsx) / [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：上报逐平台计算结果给推荐卡（`onCalculationsChange`）
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：失败文案改「**没识别到商品，请核对或手动添加**」+「**载入示例**」按钮（一键填入主案例句 PHOTO SET×3 + INVITATION KIT×1 + 楷灿）
  - [SimHeatmapPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/SimHeatmapPanel.tsx) / [frontendNluParser.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/frontendNluParser.ts)：用 `memberNames`；`MEMBERS` 加「帝努」识别别名
- **测试**：`npm run test:all` 全绿（81/81 + 13/13 NLU + 10/10 sim）；`npm run build` 通过。
- **待验收**（Muse 复测）：页面无独立模拟车行；12 辆模拟车与自建车同列同卡（车主/进度/截止齐全）；主案例推荐三卡+高亮+定位滚动到种子车卡；PHOTO×5 自开 ¥323；失败句核对入口 + 载入示例；成员名统一「帝努」。
- **遗留**：
  1. 模拟车详情页 `/detail/seed-{carId}` 仍走正常 detail 路由，但 seed 车不在 `data.carpools` 中，详情页会显示「没有找到这个拼车」——本轮范围只做广场列表实体化，详情页跳转是已知边界（简报未要求改详情页）。
  2. `fix-import.patch` 为残留临时文件，未提交，待清理。

## 当前状态（2026-12-09 收尾·M2 解释轮：AI 解释生成 + 金额一致性校验 + 经验引用）

- **本轮基线**：`62d781c`（成员逐行绑定）。
- **简报**：`Trae简报-AI解释生成与经验引用-2026-12-09.md`。
- **分支**：`debug-create-page`（未 push，等柔部署/Muse 验收）。
- **后端提交**：`30dbfa6` — [nlu_api.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/backend/nlu_api.py)
  - POST /api/public/nlu/explain：接收计算器逐平台结果+汇总结论+偏好+情境标签
  - 模板解释 `_template_explain`：金额全部取自计算器字段拼装（YETI 商品款¥266+邮费¥35=合计¥301；艾肯¥307 差¥97）
  - **金额一致性校验** `_amounts_match`：抽取解释文本 ¥金额 vs 计算器白名单（goodsTotal/shipping/grandTotal/满赠门槛与差），集合外金额→丢弃模型解释回退模板
  - 模型通道 `_model_explain`：复用 get_model_client，prompt 禁编造数字/绝对化表述；不可用回退模板
  - 经验库 `_match_experiences`：从 data/experience_library.json 按标签检索至多 2 条（低可信「参考」语气）
- **经验库提交**：`6c8ef6f`（后端）+ `30df297`（前端）
  - 从素材《拼车策略经验库素材-全平台搜集-2026-12-08.md》C01–C60 筛出 17 条与解释区情境相关案例（平台选择6/满赠5/随机4/限购2/时限1/大件3），前后端两份 JSON 同步；车主运营/选车主/调价/转单类不进解释区检索池
  - [build_experience_library.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/scripts/build_experience_library.py)：一次性转写脚本
- **前端提交**：`e179f3c` —
  - [nluApi.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/nluApi.ts)：explainCalculations 客户端
  - [explainBuilder.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/explainBuilder.ts)：本地模板解释 + 情境标签派生（平台选择/满赠/随机/限购）+ 经验库检索（Pages 回退口径）
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：结果下方「AI 解释」卡，标注「模型解释/模板解释」；经验引用低可信「有用户经验提到…」
  - [experience-library.json](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/public/experience-library.json)：随快照分发（暂空数组占位）
- **测试**：`npm run test:all` 全绿（81/81，新增 9 条模板解释/标签/经验检索用例）；`npm run build` 成功；后端导入冒烟 OK。
- **浏览器走查**（dev @5183 模拟 Pages）**PASS**：AI 解释卡标注「模板解释」✅；文本含 ¥301/¥307/¥97 与计算器一致 ✅；无「最优/保证」✅；Console 无红字（截图 explain-main-case.jpg）。
- **经验库走查**（dev @5184）**PASS**：满赠情境引用到 C18（满赠按韩币原价，高）+ C01（多平台价差综合比，高），带来源与可信度（截图 explain-experience.jpg）。
- **校验升级提交**：`2ccf5e9`（已 push）— 按 GPT 增补意见升级：
  - 结论句（平台+金额+满赠状态）改由模板 `_conclusion_sentence` 生成拼在模型输出前，模型只补理解/取舍（prompt 禁再写金额）
  - 校验升级为逐平台绑定 `_platform_bindings_match`：「平台名/code + ¥金额」必须落在该平台白名单内，挡住金额说反平台（YETI¥307/艾肯¥301 全局白名单=True 但绑定=False→回退模板）
- **模型通道修复**：`87bfc01`（已 push）— 解释模型通道静默失败修复：
  - `_model_explain` max_tokens 300→1200（Qwen 思考型模型思考 token 吃满 300 导致正文过短恒回退模板）
  - except + 正文过短分支加 `[nlu_explain]` 日志（异常类型/信息/原文前80字），不再静默
  - 注：首次误落 main（910980e，内容相同），已 cherry-pick 到 debug-create-page=87bfc01，main 未 reset
- **模型返回「[1]」修复**：`4265e8e`（已 push）— 修复简报二：
  - 日志实锤模型把编号 prompt 理解成引用只回「[1]」（len=3），token 额度已不是问题
  - EXPLAIN_SYSTEM_PROMPT 去编号清单改纯段落，明确「直接输出一两句连贯中文，不要编号/引用标记/列表」
  - 抽 `_call` 闭包，正文过短（<10）用更直白 user_text 重试一次，仍短回退模板留日志
  - 注：首次误落 main（1c429f8，内容相同），已 cherry-pick 到 debug-create-page=4265e8e
- **遗留**：
  1. 模型解释标注验收（验收1「标注模型解释」）待服务器部署 4265e8e 后复核（Muse 在线复测 source=model、解释=模板结论句+模型取舍补充）。
  2. debug-create-page 已全部 push（62d781c..4265e8e），等柔部署 + Muse 在线验收。
  3. main 多了两个误落提交（910980e / 1c429f8，内容与 87bfc01 / 4265e8e 相同），等柔决定是否合并回 main 演示基线。

## 当前状态（2026-12-08 收尾·M2 模型通道 + 歧义确认）

- **本轮基线**：`67829bd`（三级回退解析）。
- **简报**：`Trae简报-模型通道与歧义确认-2026-12-08.md`。
- **后端提交**：`a3d951b` — [nlu_api.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/backend/nlu_api.py)
  - ModelScope 模型通道（复用 get_model_client，MODELSCOPE_API_KEY 配置）
  - Prompt 给 28 件全量目录 + 成员名单，输出 JSON lines/preference/budget
  - 校验 product_key（29725~29752）、qty 正整数、member 在名单内；失败/超时回退规则
  - 限流保留，模型超时上限由 PINDAO_LLM_TIMEOUT 控制
- **前端提交**：`b26f285` — 歧义候选确认
  - [frontendNluParser.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/frontendNluParser.ts)：歧义别名（帽子/玩偶/娃娃）返回候选列表不静默选一；精确前缀（40CM/10CM/蛋糕/好运）直接解析跳过歧义
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：歧义行渲染黄色提示「（歧义，请点选：...）」
- **浏览器走查**（dev @5182，未连后端）**全 PASS**：
  - 一顶帽子 → BALL CAP/DOLL HAT 候选 ✅
  - 两个玩偶 → 4 候选（GOOD LUCK/40CM/10CM/CAKE DOLL）✅
  - 40CM 娃娃 → 直接 40CM DOLL 无歧义提示 ✅
  - Console 无红字 ✅
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功；后端导入冒烟 OK。
- **待办**：柔在服务器拉取重建后，Muse 在线验收五条样例（模型通道三条 + 泛化两条 + 歧义确认）。

## 当前状态（2026-12-08 收尾·M2 补项：三级回退解析）

- **本轮基线**：`0c63039`（M2 自然语言层）。
- **简报**：`Trae修复简报-自然语言层补项-2026-12-08.md`（增补段）。
- **三级回退**：①后端模型通道（实时）→ ②前端规则解析（Pages/离线）→ ③手动清单。
- **新增**：[frontendNluParser.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/frontendNluParser.ts) — 别名按真实目录尾号（29725~29752）映射，覆盖 28 件全量中文别名。
- **改动**：[PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx) — 三级回退 handleNlParse，标注 parse_source（模型解析/本地规则解析），按钮「解析购买需求」。
- **浏览器走查**（dev @5181，未连后端模拟 Pages 混合内容）**五条样例全 PASS**：
  - ①主案例 PHOTO SET×3（楷灿）+ INVITATION KIT×1 → YETI v3 ¥301（达档）< 艾肯 v2 ¥307（差 ¥97）✅
  - ②随机卡A二十张 → RANDOM TRADING CARD A ver.×20 ✅
  - ③JENO 蛋糕娃娃×2 → CAKE DOLL×2（JENO）✅
  - ④小卡册×2 + 随机卡B×1 → POCKET BAG×2 + RANDOM B×1 ✅
  - ⑤40CM 娃娃 + 帽子 → 40CM DOLL×1 + BALL CAP×1 ✅
  - 标注「来源：本地规则解析」✅；Console 无红字 ✅
- **解释生成顺延下一轮**（GPT 意见采纳一半）。
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。

## 当前状态（2026-12-08 收尾·M2：自然语言理解层）

- **本轮基线**：`ba15e25`（路径 C 快照进 Pages）。
- **简报**：`Trae简报-自然语言理解层-2026-12-08.md`。
- **后端提交**：`5670431` — [nlu_api.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/backend/nlu_api.py)
  - POST /api/public/nlu/parse：规则解析（中文量词/成员/偏好），单 IP 限流 20/分钟，密钥不外露
  - 三条样例冒烟：①主案例句 PHOTO×3+INVITATION×1（楷灿、最低价）✅ ②随机卡A×20 ✅ ③带成员句 ✅
- **前端提交**：待提交 —
  - [nluApi.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/nluApi.ts)：客户端
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：自然语言输入框 + AI 解析按钮 + 可编辑清单
- **浏览器走查**（dev @5180，VITE_API_BASE=http://47.110.75.208:8000）**全 PASS**：
  - 输入框 + AI 解析按钮出现 ✅
  - 解析失败（远端 404）显示「解析失败，可继续用手动清单」不白屏（验收第4条）✅
  - 手动 PHOTO SET×3+INVITATION×1 → YETI v3 ¥301（达档）< 艾肯 v2 ¥307（差 ¥97）✅
  - 改件数 PHOTO 3→6 → YETI ¥481 / 艾肯 ¥493 实时重算 ✅
  - Console 无红色 error ✅
- **注意**：远端后端尚未部署新 NLU 端点（404），待 Muse 部署后三条样例走查截图复核。
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。

## 当前状态（2026-12-08 收尾·路径 C：已发布目录+平台报价快照进 Pages）

- **本轮基线**：`73491a3`（计算器补项二）。
- **简报**：`路径C工具简报-快照进Pages-2026-12-06.md`。
- **执行前只读核对**：GET /api/public/events = NCT DREAM 28 件 + aespa 14 件；platform-offers = AIKEN v2=25 / K4 v2=28 / PINKYPOP v3=28 / YETI v3=27 ✅
- **新增**：
  - [scripts/export-published-snapshot.mjs](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/scripts/export-published-snapshot.mjs)：拉取已发布目录+平台报价写入 public/published-snapshot.json（幂等、失败非零退出不覆盖旧快照）
  - [public/published-snapshot.json](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/public/published-snapshot.json)：快照（2 活动 28+14 件、四平台 108 条）
- **回退链**：
  - [store.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/store.tsx#L255-L294)：实时 API 成功用实时；失败读快照；快照失败保留种子
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx#L20-L56)：计算器面板走同一回退链，面板标注「已发布目录快照 · 四平台 108 条 · 报价快照」
- **浏览器走查**（dev @5173，未连后端模拟 Pages 混合内容）**全 PASS**：
  - 广场出现 NCT DREAM 28 件 + aespa 14 件（快照数据）✅
  - 计算器面板标注「已发布目录快照」✅
  - 主案例 YETI v3 ¥301（达档）< 艾肯 v2 ¥307（差 ¥97）✅
  - 逐平台版本标注 YETI v3 / AIKEN v2 / PINKYPOP v3 / K4 v2 ✅
  - Console 无混合内容报错、无红色 error ✅
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。

## 当前状态（2026-12-08 收尾·D25.2：K4 韩币取官方目录 + 随机判定取目录随机属性）

- **本轮基线**：`71ec9df`（计算器验收补四项）。
- **简报**：`Trae修复简报-计算器验收补项二-2026-12-08.md`。
- **两处补项**：
  1. **K4 韩币价改取官方目录**：`krwOf = officialPriceKrw`（不再用平台快照 list_amount，线上为 null）。回测1 K4TOWN v2 满赠显示「满赠 1 份（韩币原价 ₩70,000，每满 ₩70,000 1 份）」（PHOTO SET ₩15,000×3 + INVITATION KIT ₩25,000 = ₩70,000）✅
  2. **指定成员随机判定改取目录随机属性**：`isRandomProduct` = `randomAttribute` 含「随机/RANDOM」（不再用 shipping_exception 代理）。清单行新增「成员(可选)」输入框：
     - RANDOM A + RENJUN → 各平台行「随机发货，指定成员待确认」✅
     - PHOTO SET + RENJUN → 各平台行「指定款成员已支持」✅
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。
- **浏览器走查**（dev @5173，VITE_API_BASE=http://47.110.75.208:8000）**全 PASS**：K4 满赠 1 份、RANDOM A 随机待确认、PHOTO SET 指定款已支持、Console 无红字 ✅

## 当前状态（2026-12-08 收尾·D25.1：计算器验收补四项）

- **本轮基线**：`8880451`（购买推荐计算器）。
- **简报**：`Trae修复简报-计算器验收补项-2026-12-08.md`。
- **四项补项**：
  1. **PINKYPOP 邮费不给金额**：per_parcel 平台 shippingEstimate=null、grandTotal=null，basis 显示「预计 N 包，邮费以购物车结算为准」，不进比较，与 K4 并列展示。
  2. **满赠按 basis/币种算**：order_rmb_price（YETI/艾肯）人民币商品款 vs threshold；product_krw_list（K4）韩币原价求和每满 ₩70,000 得 1 份（stackable）；pending_review（PINKYPOP）标「满赠待确认」。
  3. **按单限购拦截**：per_order_limit（limit_scope=per_order）超限 → 该平台标「超限」并指出商品与上限，不进比较；null 只提示不拦截。
  4. **指定成员 + YETI 纯名**：随机商品标「随机发货，指定成员待确认」；YETI 展示为纯「YETI」（不改接口 platform_name 数据）。
- **浏览器走查**（dev @5173，VITE_API_BASE=http://47.110.75.208:8000）**六条回测全 PASS**：
  - 回测1 主案例：YETI ¥301 达档 < 艾肯 ¥307 差 ¥97；PINKYPOP 商品款 ¥276 邮费待确认；K4 商品款 ¥280 满赠 1 份 ✅
  - 回测2 艾肯 ¥360 恰达档 ✅
  - 回测3 PHONE CASE：YETI/艾肯缺报价；PINKYPOP ¥110 vs K4 ¥112 ✅
  - 回测4 BAG×4：YETI 超限（上限 3）；PINKYPOP ¥560/4 包 ✅
  - 回测5 随机卡A×12+PHOTO×6：PINKYPOP ¥642/2 包 ✅
  - 回测6 随机卡A×20：PINKYPOP 1 包 ✅
  - 逐平台版本标注（YETI v3/艾肯 v2/PINKYPOP v3/K4 v2）✅
  - 无「最优/保证」表述 ✅
  - Console 无红色 error ✅
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。

## 当前状态（2026-12-08 收尾·D25：购买推荐计算器 + 单 SKU 包裹修正）

- **提交一（单 SKU 包裹修正）**：`d4a2079`
  - [CreatePage.tsx freightEstimate](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L586-L594)：单一商品时包裹数 = ceil(件数 ÷ 该商品每包上限)，不再套四项最大值。随机卡 A×20 → 1 包；混买仍用四项最大值。
- **提交二（购买推荐计算器）**：待提交
  - [purchaseCalculator.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/purchaseCalculator.ts)：核心计算（逐平台、确定性、无 AI）
  - [PurchaseCalculatorPanel.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/components/PurchaseCalculatorPanel.tsx)：活动页面板
  - [EventSquarePage.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/EventSquarePage.tsx#L183)：引入面板
- **口径 1-7**：
  1. 读官方目录 + 平台发布快照（公开接口 platform-offers）；逐平台固定 offer_version 并标注；
  2. 不读车次 riderPrice，商品款用 group_price；
  3. 费用未知平台（base_amount=null）不进「预计更低」结论；
  4. 无「最优/保证」表述，用「可计算方案中…预计更低」；
  5. WELCOME 标注「历史活动回测，报价为发布时快照」；
  6. 逐平台输出：能否买齐、商品款合计、预计邮费/包裹、满赠状态与差额、结论解释；
  7. 满赠按商品款合计判断（不含邮费）。
- **主案例回测**（PHOTO SET×3 + INVITATION KIT×1）：
  - YETI v3：预计合计 ¥301（商品款 ¥266 + 邮费 ¥35），满赠已达档 ✅
  - 艾肯 v2：预计合计 ¥307（商品款 ¥263 + 邮费 ¥44），满赠还差 ¥97 ✅
  - PINKYPOP v3：预计合计 ¥302（商品款 ¥276 + 邮费 ¥26，快照有 base_amount=26）
  - K4 v2：邮费待确认，并列展示不进比较 ✅
  - 结论：「可计算方案中，YETI（椰岛）预计合计更低（¥301）」✅
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。
- **浏览器走查**（dev @5173，VITE_API_BASE=http://47.110.75.208:8000）：计算器卡片出现、清单添加、逐平台结果、版本标注、无「最优/保证」、Console 无红字 ✅

## 当前状态（2026-12-08 收尾·D24：第一步删全部自购入口，车主购买只在第二步）

- **本轮基线**：`4845caf`（D23 包裹口径按构成估算）。
- **简报**：`Trae修复简报-开车页功能切分-2026-12-08.md`。
- **改动**：
  - [CreatePage.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx)：第一步删自购入口 + step2 增加凑套位置认领
  - [ia.flow.test.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/tests/ia.flow.test.ts)：断言更新
- **第一步删除**：
  1. 第 03 节「车主优先自购」Card 整体删除；
  2. UnifiedProductRow 行内「指定款成员」单选按钮组；
  3. UnifiedProductRow 行内「车主自购件数」输入框（D22 已删，本轮彻底清理 props）；
  4. UnifiedProductRow 行内凑套位置「车主自留位置」勾选区。
- **第二步保留/新增**：
  1. 多成员分条认领（JENO×2、HAECHAN×1 分条显示）；
  2. 凑套位置认领区（bundleOk 商品位置勾选，计入限购与整车余量）；
  3. 两出口：「认领完成并上架（N 件）」/「本车我不自购」。
- **清理**：UnifiedProductRow 签名删除 heldMember/onHeldMemberChange/heldQuantity/onHeldQuantityChange/claims/onToggleClaim props。
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。
- **浏览器走查**（dev @5174，VITE_API_BASE=http://47.110.75.208:8000）**10/10 全 PASS**：
  - 第一步无成员单选/无自购件数/无凑套自留勾选 ✅
  - 第一步无第 03 节 Card ✅
  - 第二步多成员分条认领（CAKE DOLL JENO×2、HAECHAN×1）✅
  - 四平台明信片价 ¥38/¥37/¥39/¥40 ✅
  - YETI 预拼 20 → ¥83 ✅
  - 认领完成并上架成功跳转详情页 ✅
  - 车员视角 PHOTO SET 选 RENJUN 认领 1 件成功 ✅
  - Console 无红色 error ✅

## 当前状态（2026-12-08 收尾·D23：包裹口径按构成估算 + 车员侧走查）

- **本轮基线**：`3e6d60f`（D22 两步发车）。
- **简报**：`Trae修复简报-D22验收补项-2026-12-08.md`。
- **改动**：
  - [CreatePage.tsx freightEstimate](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L536-L589)：D23 包裹口径
  - [ia.flow.test.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/tests/ia.flow.test.ts)：per_parcel 断言更新
- **D23 包裹口径**：
  - per_order 平台（YETI/AIKEN）：金额 = base + per_unit × (预拼件数 − 1)，自动给金额（YETI 预拼 20 → ¥83）。
  - per_parcel 平台（PINKYPOP）：包裹数按预拼清单构成估算（开放件数 + 车主认领件数，按商品分组）。
    - 单一商品：ceil(件数 ÷ 该商品每包上限)；
    - 混买取四项最大值各自向上取整：总件数÷15、大件÷1、随机小物÷30、其余÷5（同组共享额度为演示保守假设）；
    - 无商品构成 → 显示「待选商品后估算」，不给数字；
    - 显示「预计 N 包 · 邮费以购物车结算为准」，**不自动给金额、不显示「采用此估算」按钮**，金额车主手填。
- **测试**：`npm run test:all` 全绿（140/140）；`npm run build` 成功。
- **浏览器走查**（dev @5174，VITE_API_BASE=http://47.110.75.208:8000）**三组全 PASS**：
  - D23 包裹口径：1a YETI ¥83 ✅、1b PINKYPOP 待选商品后估算 ✅、1c 随机卡A×12+PHOTO SET×6→2包 ✅、1d 6件大件→6包 ✅、1e PINKYPOP 无金额无「采用此估算」按钮 ✅
  - 限购共享车员侧归零：2a 车主认领 BAG×3 上架 ✅、2b 车员视角 BAG 剩余 0、认领被拦截「该商品每单限 3 件，当前剩余可定 0 件」✅
  - 车员认领两项：3a PHOTO SET 选 RENJUN 认领 1 件模拟付款成功 ✅、3b RANDOM A 显示随机、凑套禁用、按件认领可用（成功按件认领 1 件）✅
  - Console 无红色 error ✅

## 当前状态（2026-12-08 收尾·D22：两步发车，车主认领作为发车环节）

- **本轮基线**：`27aedc7`（M1.3 round 11：自购件数写入 + 邮费按预拼件数）。
- **简报**：`Trae简报-车主优先认领发车环节-2026-12-08.md`。
- **改动文件**：
  - [CreatePage.tsx](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx)：拆两步状态机（info/claim）
  - [ia.flow.test.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/tests/ia.flow.test.ts)：更新发布页断言
- **核心机制**：
  1. **第一步（info）**：填发车信息（选活动/平台、开放商品、限购显示、邮费估算、招募截止、规则）。移除行内「车主自购件数」输入；按钮改为「下一步：车主认领 →」。
  2. **第二步（claim）**：车主优先认领面板，**与车员认领同一套选择逻辑**（商品卡片列表、成员款式单选、数量整数、per_order 限购计数、整车余量）。认领写入 `ownerHeld` 暂存。
  3. **两出口**：`认领完成并上架（N 件）`（ownerHeld≥1）或 `本车我不自购（直接上架）`（显式放弃优先权，清空 ownerHeld）→ `createCarpool` 上架。
  4. **草稿不可见**：两步未完成前不调用 `createCarpool`，草稿（CarpoolDraft）本就独立于广场（Carpool 列表），天然不上架。
- **限购共享**：step2 `claimRemainingOf(productId)` = `min(perOrderLimit − 已认领, packageItems − heldTotal)`，与车员端 `remainingPerOrderPiecesOf` 同一口径。
- **openProductDefs 提为组件级 useMemo**：buildInput 与 step2 认领列表同源（pickedProductKeys → OpenProductDef[]）。
- **测试**：`npm run test:all` 全绿（69/69、75/75、119/119、116/116、140/140、37/37、40/40、77/77、72/72）；`npm run build` 成功。
- **浏览器走查**（dev @5173，VITE_API_BASE=http://47.110.75.208:8000 直连远端后端）**8/8 全 PASS**：
  1. 四平台明信片价：YETI ¥38、艾肯 ¥37、PINKYPOP ¥39、K4 ¥40 ✅
  2. 第一步按钮「下一步：车主认领 →」，无行内自购输入 ✅
  3. 第二步认领面板出现（商品卡片/成员单选/数量/添加认领）✅
  4. 添加认领成功，已认领清单显示「POSTCARD · RENJUN × 2 件」✅
  5. 「认领完成并上架（2 件）」跳转详情页 ✅
  6. 广场列表出现该车（NCT DREAM 团体 5→6 辆）✅
  7. 半成品草稿不在广场（6 辆未增加）✅
  8. Console 无红色 error（仅 Vite HMR 开发期警告）✅

## 当前状态（2026-12-08 收尾·M1.3 round 11：开车页两项修复）

- **本轮基线**：`4cf2cad`（M1.5.2：PINKYPOP 29748 挪组）。
- **范围**（D21 新分工，只修简报两项）：
  1. **自购件数首次填不进去**：[CreatePage.tsx setHeldQuantity](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L280-L291) 原为新条目写死 `quantity: 0`，normalized 只在 `index>=0` 时写入，新条目随即被 `filter(quantity>0)` 滤掉。修复：新条目直接 `copy.push({productId, member, quantity: normalized})`，不再写 0。
  2. **预计邮费只剩基础费**：[freightEstimate](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L437-L461) 原取 `totalPieces`（已占位件数，发布前为 0）。改为取预拼件数 `packageItems`：`base + per_unit × (packageItems − 1)`。
- **PINKYPOP 按包裹计费口径**（回报中说明）：
  - `per_parcel` 时包裹数 = `Math.max(1, Math.ceil(packageItems / 15))`，按公告「混合购买时一个包裹最多 15 件」估算；
  - 邮费 = `base + per_unit × (包裹数 − 1)`；
  - 计费依据文案标注「预拼 N 件，按混合购买上限 15 件/包裹估算为 M 个包裹，实际包裹数待打包时复核」；
  - 实际打包时仍按单品 `per_parcel_limit`（大件 1 / 随机小物 30 / 其余 5）复核，此为预拼阶段估算。
- **测试**：
  - `tests/ia.flow.test.ts` 更新 per_parcel 断言（原「按 1 个包裹保守估算」→「按预拼件数估算包裹数并标注口径」）。
  - `npm run test:all` 全绿：69/69、75/75、119/119、116/116、139/139、37/37、40/40、77/77、72/72。
  - `npm run build` 成功。
- **浏览器走查记录**（dev server @5173）：
  - 发布一辆演示车并跳转详情页：**PASS**（标题/说明/运费/招募截止/勾选本地种子商品→正式发布→detail 页）。
  - Console 无红色 error：**PASS**（仅 warn：后端 500 目录加载失败）。
  - 四平台明信片价（¥38/¥37/¥39/¥40）、自购填数、邮费随预拼件数变化：**BLOCKED**——后端 `127.0.0.1:8000` 未启动（`ECONNREFUSED`），`fetchPlatformOffers` 返回 500，平台报价区不可见。此为环境限制，清单外问题记已知限制，不当轮修。
- **已知限制**：后端 PG(55432) 与 API(8000) 本地均未运行；平台报价走查、DB 导入实测、复跑结果均待后端/PG 启动后补。

## 当前状态（2026-12-07 收尾·M1.5.2：PINKYPOP 29748 从随机小物组挪到其余）

- **本轮基线**：`70df362`（M1.5.1：PINKYPOP 打包数按公告三组纠正）。
- **改动**：仅 PINKYPOP 的 29748（RANDOM DOLL BADGE）从「随机小物组 per_parcel=30」挪到「其余 per_parcel=5」。
- **公告原文三组（更新后）**：
  - 09/10/11/12/13（29733/29734/29735/29736/29737 大件组，5 个）→ 每包最多 **1 件**
  - 03/04/25/26/27/28（29727/29728/29749/29750/29751/29752 随机小物组，6 个）→ 每包最多 **30 件**
  - 其余 17 个（29725/29726/29729/29730/29731/29732/29738~29748）→ 每包最多 **5 件**
- **离线冒烟（已 PASS）**：29748=5；随机小物组 6 个全=30；其余 17 个全=5；大件组 5 个全=1；PINKYPOP 总数 28；全平台 108 条不变。
- **108 条报价原样保留**；开车和上车流程照旧。
- **DB 实测仍 BLOCKED**（PG 55432 未运行）。复跑 `python -m backend.import_welcome_samples <review_task_id>` 期望 `products_corrected: 1`（仅 29748 从 30→5）；再跑一次应 `products_corrected: 0`。

## 当前状态（2026-12-07 收尾·M1.5.1：PINKYPOP 打包数按公告三组纠正）

- **本轮基线**：`a60a688`（M1.5：WELCOME 四平台报价矩阵 108 条）。
- **问题**：原代码把 PINKYPOP 全部写成 `per_parcel_limit=15`（除 29737=1），是把公告里「混合购买时一个包裹最多 15 件」的混合购买上限误当成单品打包数。
- **公告原文三组**（来源：PINKYPOP 微博原帖）：
  - 09/10/11/12/13（29733/29734/29735/29736/29737 大件组）→ 每包最多 **1 件**
  - 03/04/25/26/27/28（29727/29728/29748/29749/29750/29751/29752 随机小物组）→ 每包最多 **30 件**
  - 其余 16 个（29725/29726/29729/29730/29731/29732/29738/29739/29740/29741/29742/29743/29744/29745/29746/29747）→ 每包最多 **5 件**
- **改动**（仅 [import_welcome_samples.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/backend/import_welcome_samples.py)）：
  - `PLATFORM_PRICES` 元组从三元组 `(price, per_order_limit, limit_scope)` 升级为四元组 `(price, per_order_limit, per_parcel_limit, limit_scope)`，YETI/AIKEN/K4 的 per_parcel_limit 全填 None。
  - PINKYPOP 矩阵按公告三组填 1/5/30。
  - `_build_samples` 直接取 `per_parcel_limit`，移除原先 `15 if limit_scope == 'per_parcel' ... else 1` 的派生 hack。
  - **upsert 主流程**：已有行不再 `continue` 跳过，而是同步纠正 `per_parcel_limit` / `per_order_limit` / `limit_scope` / 价格 / 平台名；新增行按矩阵创建。两种情况都不产生重复记录。results 新增 `products_added` / `products_corrected` 计数。
- **数量不变**：108 条非空报价原样保留（YETI 27 + AIKEN 25 + PINKYPOP 28 + K4 28）；开车和上车流程照旧。
- **离线冒烟（已 PASS）**：
  - 108 条不变；
  - PINKYPOP 大件组 5 个全=1、随机小物组 7 个全=30、其余 16 个全=5；
  - 旧 5 条已有值（29726=15→5、29727=15→30、29728=15→30、29729=15→5、29737=1 不变）会被 upsert 同步纠正。
- **DB 实测仍 BLOCKED**（PG 55432 未运行）。复跑命令：
  ```
  python -m backend.import_welcome_samples <review_task_id>
  ```
  期望输出：`products_added: 0`、`products_corrected: 5`（仅 PINKYPOP 旧 5 条被纠正）；再跑一次应 `products_corrected: 0`。

## 当前状态（2026-12-07 收尾·M1.5：WELCOME 四平台报价矩阵全量补齐 108 条）

- **本轮基线**：`f153c74`（round 10：RANDOM A 无成员单选 + 发布门控兜底）。
- **改动范围**：仅报价数据与导入流程，不涉及前端、不涉及采集/解析。
- **数据源**：用户提供的 `WELCOME-四平台报价对照.csv`（28 个官方商品键 29725~29752 × 4 平台 YETI/AIKEN/PINKYPOP/K4）。
- **改动文件**：[import_welcome_samples.py](file:///d:/Desktop/课程/项目：ai拼车助手/project/pindao_collector_v2/backend/import_welcome_samples.py)
  - 原 4 个硬编码 sample 函数（YETI 5 / AIKEN 4 / PINKYPOP 5 / K4 4 = 18 条）替换为矩阵驱动：
    - `WELCOME_PRODUCTS`：28 个官方键 + 官方名（按 CSV 顺序 29725~29752）。
    - `PLATFORM_RULES`：4 平台 shipping / gift_rule / evidence_url（保留原配置，证据 URL 替换为新浪原帖，与 CSV 来源列一致）。
    - `PLATFORM_PRICES`：platform_code → product_key → (price_cny, per_order_limit, limit_scope)。
    - `_build_samples()`：从矩阵构造 SAMPLES，**空价格格（price=None）直接跳过不创建行**。
- **数量核算（离线冒烟已 PASS）**：
  - 28 键 × 4 平台 = 112 单元格；
  - 4 个空价格格（29730 YETI、29730 AIKEN、29733 AIKEN、29734 AIKEN）→ **108 条非空报价**；
  - 各平台条数：YETI 27、AIKEN 25、PINKYPOP 28、K4 28；
  - 已有 18 条（YETI 5 + AIKEN 4 + PINKYPOP 5 + K4 4）走幂等跳过；
  - **新增 90 条**（YETI 22 + AIKEN 21 + PINKYPOP 23 + K4 24）。
- **幂等保证**：upsert 逻辑不变（按 platform_event_id + product_key）；重复执行不产生重复记录；空价格格不创建行；短键升级 / 占位证据 URL 修复逻辑保留。
- **限购口径**（沿用既有结论，与 round 9 前端口径一致）：
  - YETI：29726/29727/29728/29729 per_order=30；29737 per_order=3；其余不限购；
  - PINKYPOP：全部 per_parcel=15；29737 per_parcel=1；
  - AIKEN / K4：不限购（pending_review）。
- **验证（离线）**：
  - `python -c "import backend.import_welcome_samples"` 导入 OK，samples=4。
  - 离线冒烟（临时脚本，已删除）：108 条非空、4 空价格格、各平台键完整、条数全 PASS。
- **BLOCKED（DB 实测）**：本地 PostgreSQL 55432 未运行（pgdata 目录为空壳）。需在 PG 运行后执行：
  ```
  python -m backend.migrate
  python -m backend.import_welcome_samples <review_task_id>
  ```
  复跑同一命令第二次，应看到所有平台 `skipped`、`imported=[]`、无新增 platform_products 行。

## 当前状态（2026-12-07 收尾·M1.3 round 10：RANDOM A 无成员单选 + 发布门控兜底）

- **本轮基线**：`5f86d2d`（round 9：统一 per_order 口径 + bundleEligible 双门控）。
- **任务 1：RANDOM A 动态认领无成员单选**。
  - 问题：`buildInput` 的 `openProducts.members` 直接取 `verifiedMembersOf`，RANDOM A 样本（randomAttribute='6款随机1款' + shownVariants=['概念卡','自拍卡']）会把这两个单件构成写入 `openProducts[].members`，导致车员端动态认领出现「选择成员款式」按钮，与「A ver. 只显示为商品版本、无成员单选」口径矛盾。
  - [catalog.ts claimableMembersOf](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/catalog.ts#L122-L144) 新增纯函数：动态认领成员单选列表的唯一权威来源。规则：`randomBundleEligible(product)=true`（明确随机发货，含 RANDOM A 待核实 与 正向凑套）一律返回空数组；指定款 / randomAttribute 为空时返回 `verifiedMembersOf`（已核实名单 / shownVariants）。
  - [CreatePage.tsx buildInput](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L522-L544)：`openProductDefs` 的 `members` 改用 `claimableMembersOf(data, product)`；`riderPrice` 回退也用 `claimableMembers[0]`。
- **任务 2：发布门控兜底（bundleEligible 二次过滤）**。
  - [CreatePage.tsx buildInput](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L546-L557)：发布载荷里 `bundleOpenItems` 与 `bundleOwnerHeld` 均按 `bundleEligible(product)` 二次过滤；`purchaseMode` / `guarantees.fullSetOrdered` 改用过滤后的 `items.length`。防止草稿恢复 / 并发状态把缺成员池或整套定义未核实的凑套位置写进已发布车次。
- **测试**：
  - `tests/published-catalog.flow.test.ts` 新增 `claimableMembersOf` 6 条断言：RANDOM A（随机 + shownVariants 单件构成）无成员单选；正向凑套样本仍无动态成员单选；指定款（否定词）返回 shownVariants 供单选；空 randomAttribute 返回 shownVariants 供单选；`verifiedMembersOf` 不受影响（凑套阵容仍回退 shownVariants）。
- **验证**：`npm run build` 成功；`npm run test:all` 全绿 72/72。

## 当前状态（2026-12-07 收尾·M1.3 round 9：限购口径统一 + 凑套门控 bundleEligible）

- **本轮基线**：`de2a5f4`（round 8：member blank default, unified confirm, RANDOM A bundle disabled）。
- **任务 1：限购口径统一为 `limitScope === 'per_order'` 才硬拦截**。
  - 四处校验统一改为「仅当 `limitScope === 'per_order'` 时才做按单硬拦截」；`pending_review` / `null` / 空 / `per_parcel` 都不硬拦截、只展示。
  - [CreatePage.tsx perOrderLimitOf](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L301-L307)：`item.limit_scope !== 'per_order'` 时返回 null（原先是 `=== 'per_parcel'` 才跳过）。
  - [shareOps.ts validatePerOrderLimit](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/shareOps.ts#L1077-L1079)：快照构建 `limitByProduct` 时 `item.limitScope !== 'per_order'` 跳过（原先是 `=== 'per_parcel'` 才跳过）。
  - [shareOps.ts dynamicClaimOp](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/shareOps.ts#L1198-L1202)：`def.limitScope !== 'per_order'` 时 effectiveLimit=null（原先是 `=== 'per_parcel'` 才跳过）。
  - [recruitOps.ts ownerSelfPurchaseOp](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/recruitOps.ts#L255-L289)：新增 per_order 硬拦截块（原先没有），优先读 `quoteVersionSnapshot.items`，其次读 `openProducts` 元数据；仅 `limitScope === 'per_order'` 时硬拦截。
  - [DetailPage.tsx perOrderRemaining](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/DetailPage.tsx#L82-L90)：展示侧剩余可定件数同步改为 `def.limitScope !== 'per_order'` 返回 null。
- **任务 2：凑套开启须同时有「主商品随机已核实 + 整套定义已核实」**。
  - [catalog.ts](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/lib/catalog.ts#L88-L109) 新增两个纯函数：
    - `packageContentsVerified(product)`：`packageContents` 为数组且至少一条 `item` 非空字符串。
    - `bundleEligible(product)` = `randomBundleEligible(product) && packageContentsVerified(product)`，作为凑套开启的唯一门控。
  - [CreatePage.tsx bundleEntries](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L345-L375)：每行新增 `contentsVerified` / `bundleOk` 字段；`plan` 在 `bundleOk=false` 时强制 `opened=false`，`positions` 也只在 `bundleOk && plan.opened` 时生成。
  - [CreatePage.tsx UnifiedProductRow](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L1366-L1400)：凑套开关区和凑套配置面板都改用 `bundleOk`（替换原先的 `randomConfirmed && !randomPending`）。
  - [CreatePage.tsx 草稿恢复](file:///d:/Desktop/课程/项目：ai拼车助手/project/vibecoding/src/pages/CreatePage.tsx#L221-L250)：恢复草稿时仅当 `bundleEligible(product)` 为 true 才还原凑套 plan 和 ownerClaims；否则不生成凑套位置、不生成凑套 slot。
- **测试**：
  - `tests/share.flow.test.ts` 新增 section 21「限购口径统一：limitScope 三种口径」（7 条断言）：同一 `perOrderLimit=1`，`per_order` 硬拦截、`pending_review` 不拦截、`null` 不拦截。
  - `tests/published-catalog.flow.test.ts` 新增 `bundleEligible` 11 条领域断言：RANDOM A（随机属性 + 空 packageContents）不允许凑套；正向样本（随机属性 + 6 个成员卡 packageContents）允许凑套；否定词/空 randomAttribute/非 ai-reviewed 均不允许。
- **验证**：`npm run build` 成功（vite 5.60s）；`npm run test:all` 全绿（logistics 69 / reputation 75 / share 119 / v2 116 / ia 139 / render 24 / incremental 30 / group 65 / bundle 97 / proof 37 / retired 40 / chat-sync 77 / published 66）。

## 当前状态（2026-12-07 收尾·修复轮：动态认领四件套补齐）

- **本轮修复核心**：在 27831c6 上补齐四件事——成员选择初始留空、所有动态商品统一确认弹窗、RANDOM A 凑套入口「待核实」并禁用、混合车凑套满了但整车有余量时按件商品仍可认领。
- **DetailPage.tsx**：
  - 成员选择初始留空（`setSelectedMember('')`）：车员点击开放商品后不再默认选中第一个成员，必须主动点选才能提交；未选时提交提示「请先选择成员。」。
  - `handleDynamicClaimSubmit` 统一所有动态商品（无论有无成员款式）走确认模态框：无成员的按件商品也复用同一弹窗展示商品名 / 数量 / 费用 / 规则，勾选「同意规则」后才调用 `dynamicClaim`；不跳转 ConfirmPage。
  - 按钮文案统一为「下一步：确认并模拟付款」，下方提示所有动态商品都先弹确认弹窗。
- **catalog.ts**：新增 `randomBundlePending(product)`：当 `randomAttribute` 命中「随机 / RANDOM / 랜덤」且未否定，但 `packageContents` 缺失/空数组时返回 true。此时凑套入口显示「凑套 · 待核实」（warning 样式），disabled checkbox，文案「套组构成待核实，仅按件认领」。
- **CreatePage.tsx**：`bundleEntries` 新增 `randomPending` 字段；`UnifiedProductRow` 接收 `randomPending` 并在凑套开关区显示「待核实」禁用态。
- **recruitOps.ts `recruitmentStateOf`**：混合车（`purchaseMode==='bundle' && maxPackageItems>0 && openProducts.length>0`）按整车件数判定 openSlots，凑套位置满了但整车有余量时不再自动截团，按件动态商品仍可继续认领。
- **shareOps.ts `dynamicClaimOp`**：保持 per_order_limit 只在 `limitScope='per_order'`（或空）时硬拦截；per_parcel / pending_review / null 不硬拦截。同一口径与 `validatePerOrderLimit`、`ownerSelfPurchaseOp` 一致。
- **测试**：
  - `tests/share.flow.test.ts` 新增 section 20「混合车：凑套位置满了但整车有余量，按件商品仍可认领」（9 条断言），验证混合车 maxPackageItems=10 → 4 个凑套 slot 全部被车主占满 → 按件动态商品仍可认领 1 件。
  - `tests/published-catalog.flow.test.ts` 新增 `randomBundlePending` 4 条领域断言。
- **验证**：`npm run build` 成功（vite 4.04s）；`npm run test:all` 全绿（logistics 69 / reputation 75 / share 112 / v2 116 / ia 139 / render 24 / incremental 30 / group 65 / bundle 97 / proof 37 / retired 40 / chat-sync 77 / published 55）。

## 当前状态（2026-12-07 收尾·修复轮：动态认领四件套）

- **本轮修复核心**：在 f8bb805（dynamic claim 一步完成认领+付款）基础上补齐四件事——数量上限按整车余量动态计算、指定款（有成员）商品走确认模态框、恢复历史车/凑套位置的固定 slot 入口、混合车统一整车件数上限。
- **DetailPage.tsx**：
  - 数量 `max = min(整车剩余余量, per_order_limit 剩余)`；同一普通商品在余量允许时可买第二件（除非 per_order_limit 明确限制）。
  - 新增 `claimConfirmVisible` / `claimAgreed` 状态与确认模态框（`role="dialog"`）：展示商品名/规格、成员款式、件数、单价、商品款合计、国际运费 AA、招募规则、未凑齐规则。指定款商品（`selectedProduct.members.length > 0`）点提交后先弹模态框，勾选「同意规则」才调用 `dynamicClaim`；按件商品保持一步认领。
  - 新增 `claimableGroups` / `hasFixedSlotsToClaim`：只要有「未占 slot 的分组」就展示「凑套位置认领 / 固定位置认领」卡片，车员勾选 slot 后跳转 `/confirm/:id?slots=...` 走原 `reserveSlotsOp → confirmOrderOp` 流程。混合车（openProducts + 凑套并存）两个入口都展示。
- **shareOps.ts**：
  - `buildV2Carpool`：`maxPackageItems` 改为 `bundle && openProducts.length === 0 ? 0 : Math.max(1, input.maxPackageItems)`——纯凑套车保持 0，混合车/普通拼邮尊重车主输入。
  - `reserveSlotsOp` / `confirmOrderOp` / `dynamicClaimOp` 去掉 `purchaseMode === 'single'` 限制，统一按 `carpool.maxPackageItems > 0` 校验整车件数（按件 + 凑套 + 车主自购）。
- **recruitOps.ts `ownerSelfPurchaseOp`**：同样去掉 `purchaseMode === 'single'` 限制，混合车车主自购也走整车件数上限校验。
- **验证**：`npm run build` 成功（vite 5.71s）；`npm run test:all` 全绿（share 103/103、v2 116/116、ia 139/139、render 24/24、bundle 97/97、chat-sync 77/77、published 51/51 等）。

## 当前状态（2026-12-07 收尾：固定 slot → 动态选商品+数量）

- **本轮改造核心**：发布时不再为「开放商品」预生成固定 slot；开放商品元数据写入 `carpool.openProducts`，车员上车时通过 `dynamicClaimOp` 按整车余量与 per_order 限购动态创建 slot 并完成模拟付款。
- **CreatePage.buildInput()**：车主勾选「开放这个商品」（勾选本身占 0 件）→ 收集 productId / riderPrice / perOrderLimit / limitScope / members → 写入 `openProducts`；不再展开为 `pickedOpenSlots`。
- **shareOps.buildV2Carpool()**：仅凑套位置（bundleOpenItems）预生成 slot；动态开放商品只创建空的 shareGroups 占位，车员认领时才按需追加 slot。
- **shareOps.dynamicClaimOp()**：一次状态迁移内完成「余量校验（maxPackageItems - validOccupancyOf.totalSlots）→ per_order 校验（仅 limitScope='per_order' 或空硬拦截，per_parcel/pending_review 不拦截）→ 动态创建 slot → 预留 → 模拟付款」。
- **DetailPage.tsx**：车员端从 `carpool.openProducts` 渲染开放商品列表；选商品 → 选成员款式（如有 verifiedMembersOf）→ 输入数量 → 提交 `dynamicClaim` action；UI 实时显示余量与 per_order 剩余可定件数。
- **store.createCarpool()**：发布门槛改为「至少有一个凑套位置或至少有一个开放商品」；动态开放商品的车主自购不再要求对应预生成 slot。
- **测试**：share.flow.test.ts 新增 17/18/19 三组（动态认领多件、per_order=1 拦截、per_parcel 不拦截），全部通过。
- **验证**：`npm run build` 成功（4.16s）；`npm run test:all` 全绿（share 103/103, render 24/24, bundle 97/97, chat 77/77, published 51/51 等）。

## 当前状态（2026-12-07 基线冻结）

- **基线版本**：GitHub main HEAD `629ad7a`（2026-12-02 23:28，Cafe24 通用适配器），共 22 次提交。本地/服务器/GitHub 三方一致。
- **前端已上线**：https://zephyrc-3to0.github.io/pindaola/（push 自动部署）。
- **后端已上线**：服务器 docker compose 运行中，`GET /api/public/events` 返回 2 个已发布活动（WELCOME DREAMERS 28 件、aespa 14 件）。
- **部署基线已落地**：CORS 环境变量驱动、前端 API_BASE 可注入、Pages workflow 注入 VITE_API_BASE、Dockerfile + docker-compose.yml。
- **AI 上新闭环已跑通**：投稿 → 采集 → Qwen 多模态解析 → 管理员审核 → 版本化发布。真实案例：NCT DREAM 28 件（调优样本）、SUPER JUNIOR 83z 1 件（泛化样本）、aespa FAN MEETING 14 件。
- **拼车交易为前端本地模拟**，无真实用户/支付/多用户后端。

### M1 路线（2026-12-07 确立）
M1 目标：代购平台报价与购买规则理解。Muse 出简报与验收、审 diff、部署后外部验证；Trae 执行代码实现；柔只裁决产品问题。实施顺序：
1. **M1.0 基线冻结**（本步骤）：版本核实、测试存档、PROJECT_STATE 更新、打基线标签。
2. **M1.1 缺陷修复**：修复 A 草稿刷新、修复 B 证据门禁与类型错误。
3. 字段契约确认后建数据模型与迁移（报价表+版本+基数标签+未知状态）。
4. 报价解析目标+实体关联（先离线跑 WELCOME 样本评测）。
5. 报价审核流（复用工作台模式）。
6. 广场展示与 CreatePage 参考读取（三层价格独立标注）。
7. 回归与验收。

### 测试存档（2026-12-07 M1.0 步骤2）
- 前端 `npm run test:all`：**34/34 项通过**。
- 后端导入冒烟：**全部 OK**（ADAPTERS=[XPostAdapter, LinktreeAdapter, SmtownAdapter, Cafe24Adapter]，PROMPT_VERSION=2026-12-02-v4）。
- 后端 DB 测试：**BLOCKED**（本地 PostgreSQL 55432 未运行）。

## 已落地改动（2026-12-01 ~ 12-02）

### 部署基线（2026-12-01）
- 后端 CORS 改为 `PINDAO_CORS_ORIGINS` 环境变量驱动（`backend/main.py`）。
- 前端共享模块 `src/lib/apiBase.ts`，5 个 API 文件统一引用。
- Pages workflow Build site 步骤注入 `VITE_API_BASE`。
- 新增 `Dockerfile`（python:3.12-slim + Playwright chromium + CJK）与 `docker-compose.yml`（postgres:16-alpine + backend）。

### 改动 6：证据隔离 + 商品信息文字区入解析（2026-12-02）
- JSON-LD 证据按商品隔离：`images/<product>/jsonld.json`（修复全员 12000 价格串扰）。
- 新增 `product_info_extractor.py`：从详情页 DOM 提取「상품정보」键值对（소재/사이즈/중량/구성/옵션），存为 `images/<product>/product_info.json`；解析 prompt 注入韩文原文证据段。
- 证据门禁（`parse_worker.py`）：入队前校验 product_info.json 存在且 fields 非空，缺失商品标 evidence_missing 跳过模型调用。
- 价格程序直取（`html_injection.py`）：price_krw 以 JSON-LD offers 为权威值，AI 仅交叉校验。
- 契约类型守卫（`validator.py`）：模型直接输出字符串/列表自动包装，不再一律报「field is not an object」。

### 改动 6 修复：提取器命中真实页面结构（2026-12-02）
- 提取器重写：纯文本兜底（按行匹配「韩文标签 : 值」，遇 [주의사항]/배송/교환 停止）；扩展键表（판매원/제조국/제조 연월/상품）；랜덤 记 random_hint。

### 改动 5：采集活动范围过滤（2026-12-02）
- 新增 `event_filter.py`：以活动名称为爬取范围，三档分类 kept/pending_confirmation/filtered。
- discover 过滤后不下载 filtered/pending 商品图片；stats 记三档计数。
- submission_service 新增 `update_discovery_keyword` 重算 filter_status 与 stats。
- 新增 API `POST /api/admin/submissions/{id}/update-keyword`。

### 改动 2：审核简化（2026-12-02）
- 删除 selection_rule（无法从官网可靠得出）。
- 低风险字段一键批量确认：LOW_RISK_FIELDS = [name, material_size_spec]（shown_variants 复核后移出）。
- 高风险字段逐个确认 + 证据入口：HIGH_RISK_FIELDS = [price_krw, random_attribute, package_contents, shown_variants]。
- 高风险字段确认进度条（全部确认后才能发布）。
- iframe 内嵌官方商品页 + 新窗口打开兜底。
- 无关报错不展示（qualityIssues 过滤纯技术错误）。
- **翻译移除小修**：chinese_summary 全链路移除（字段值保留韩文原文，不做中译）；PROMPT_VERSION → 2026-12-02-v4。
- 随机值归一化：RANDOM/랜덤/随机 一律归为「随机」。
- 套装组成补强：SET/구성 必出清单，单品填 item=商品名 quantity=1。

### 来源白名单扩容（2026-12-02）
- DEFAULT_ALLOWED_DOMAINS 新增 9 个 K-pop 官方商店：ygselect.com（YG）、thejypshop.com（JYP）、starship-square.com（STARSHIP）、cubee.co.kr（CUBE）、fncstore.com（FNC）、bizent.co.kr（RBW）、kqshop.kr（KQ）、vlast.com（PLAVE）。子域匹配自动覆盖 m/en/cn/jp。

### Cafe24 通用适配器（2026-12-02）
- 新增 `adapters/cafe24.py`：can_handle 匹配 8 个 Cafe24 站点；discover 复用「더보기」动态加载 + 活动名三档过滤；extract_image_sources 从 #prdDetail/#contents 提取并粗筛小图；normalize_product_url 去 category/display 后缀。
- product_info_extractor 扩容：支持 YG「[사이즈]/[구성]/[재질]」方括号分节 + 值行；多语种重复块只取第一块韩文。

## 已知缺陷与待清理（M1.1 修复后）

- ~~修复 A（M1.1）~~：草稿刷新缺陷 **已修复**（commit `df62818`）。Plan A：parse_worker 解析完成后同步未发布草稿的 latest_ai_result/model/at；前端字段卡片渲染「最新 AI 值（重新解析）」。ai_snapshot 与 draft 不被覆盖。
- ~~修复 B（M1.1）~~：detail_image_refs 契约 + selection_rule 残留 **已修复**（commit `1170f06`）。html_injection 移除 selection_rule 引用（原会 AttributeError 崩溃）；validator 把 detail_image_refs machine_check_status=failed 纳入商品级 machine_failed 聚合。
- 统计快照与实际数据可不一致（改动 5 已记录，正式修复应让统计从实际数据重算）。
- `vibecoding/pindao_collector/` 历史副本待删（删除前全仓查导入并跑导入冒烟）；`vibecoding/CLAUDE.md` 过时。
- 受理页三档计数与关键词编辑未接入前端组件（后端 API 已就绪）。
- 解析入队二次确认对话框待加（超阈值前端提示件数与预估成本上限）。
- 后端 DB 测试本地 BLOCKED（PostgreSQL 未运行）。
- product_info_extractor 选择器基于 SMTOWN/Cafe24 结构，其他站点需按实际页面补充。
- YG 真实投稿端到端验收待做（cate_no=298，BLACKPINK THE GAME PHOTOCARD COLLECTION）。

## 关键决策（不要推翻，如需变更先记录理由）

- AI 生成草稿、人工审核发布；一车一单不拆单；下架活动禁止新开车但保留历史。
- 官方价仅作参考；价格实验只比主动耗时。
- 团体归类只接受唯一证据命中，无法识别进「团体待归类」。
- 字段值保留韩文原文（不做中译），翻译后续迭代再议（2026-12-02 柔决定）。
- M1 只做数据层 + 已核实信息展示，不做推荐逻辑（范围控制，M2 才做比价推荐）。
- **M1.2 数据底座决策（D-M1-01~07）**：分清官方商品/平台活动/平台商品/车主方案四层；正价与团购价分字段携带币种/基数/单位/范围/条件；改价建版本保留旧版；四态 verified/not_mentioned/pending_review/not_applicable；费用未知不能编码为零；历史公告与当前可购状态分别表达。

## M1.4 平台报价发布接口（2026-12-07）

### 已落地
- **管理员发布接口** `backend/platform_admin_api.py`：`POST /api/admin/platform-events/{id}/publish`，复用 `Depends(require_admin)`。
  - 事务内锁行（SELECT FOR UPDATE）→ 关联匹配（PlatformProduct.product_key ↔ PublishedProduct.product_key，同 review_task_id + status=published）→ 门槛校验（至少一件关联商品带有效正价/团购价）→ 构建 JSON 快照 → 旧 published 版本 superseded → 写新版本（version=历史最大+1）→ PlatformEvent.status=published。
  - 响应：platform_event_id、version、status、published_at、linked_count、unlinked_product_keys。
- **公开 GET 改用快照** `backend/platform_public_api.py`：不再实时组装报价，改为从 `PlatformOfferVersion.snapshot` 读取。未重新发布的修改不直接对外生效。
- **main.py 注册** platform_admin_router。

### 验证（导入冒烟，DB BLOCKED）
- Router 导入 OK，路由路径正确。
- 前端 test:all 34/34 通过。

### BLOCKED
- DB 事务测试：PostgreSQL 55432 未运行。需部署后验证：无令牌 401、404、门槛失败回滚、版本切换、快照隔离（编辑草稿后 GET 仍展示旧值，发布后才展示新值）。

### 待 Muse 处理
- WELCOME 短键到官方键对应表（PHOTO_SET → 真实 product_key）。
- 占位证据链接（`https://x.com/yeti_post_sample` 等）核对或替换。
- 服务器四平台发布后外部验收。

### 导入脚本修正（2026-12-07，独立 commit）
- 商品键从短键（PHOTO_SET/INVITATION_KIT/RANDOM_CARD_A/RANDOM_CARD_B/BAG）升级为官方键（`m.smtownandstore.com|<id>`，交叉核对自 collection_result_v2.csv）。
- 证据 URL 从占位（x.com/..._sample）替换为造梦微博原帖（4 条）。
- 存量修正逻辑：已有平台活动时，`_migrate_short_keys` 原地把短键行改为官方键（保留 id/报价/关联状态）；`_fix_evidence_urls` 原地更新 evidence_ref/source_url/evidence_refs 中的占位 URL；冲突检测（短键与官方键同时存在时回滚报错）。
- 验证：计算清单 YETI ¥266 / 艾肯 ¥263 / K4 ¥280 不变；18 条商品（YETI 5/AIKEN 4/PINKYPOP 5/K4 4）；BAG 限购口径正确。

## M1.2 平台报价数据底座（2026-12-07）

### 已落地
- **迁移 0005_platform_offers.sql**：新增 4 表（platform_events / platform_products / platform_offer_versions / platform_evidence），幂等可重复执行。
- **ORM 模型** `backend/platform_models.py`：PlatformEvent / PlatformProduct / PlatformOfferVersion / PlatformEvidence。
- **公开读取接口** `backend/platform_public_api.py`：`GET /api/public/events/{event_id}/platform-offers`，只返回已发布版本（status=published 的 platform_offer_versions），未关联（link_status=unlinked）和草稿不出现。
- **样本导入** `backend/import_welcome_samples.py`：WELCOME 四平台（YETI/艾肯/PINKYPOP/K4）按原始证据录入，幂等（按 platform_code + product_key upsert），状态 pending_review 待审核。
- **main.py 注册** platform_public_router。

### 验证结果（内存验证，无需 DB）
- 计算清单：PHOTO_SET×3 + INVITATION_KIT×1 = YETI ¥266 / 艾肯 ¥263 / K4 ¥280（全部命中）。
- 限购口径：YETI BAG per_order=3；PINKYPOP BAG per_parcel=1（正确区分每单/每包）。
- K4 运费 base=None（未知，不编码为零）。
- 满赠基数：艾肯=order_rmb_price（人民币）；K4=product_krw_list（韩币原价）。
- 后端导入冒烟：全部 OK；前端 test:all 34/34 通过。

### BLOCKED
- DB 迁移与读写测试：PostgreSQL 55432 未运行。需 `python -m backend.migrate` 建表后用 `python -m backend.import_welcome_samples <review_task_id>` 导入样本，再审核发布后验证公开接口。

### 未决字段
- PINKYPOP 满赠计入金额及拆包计费（basis=pending_review）。
- K4 具体计入商品的韩币原价需核对证据。
- 偶像便利店补充样本待导入（独立于首批四平台）。

### 下一步（按 M1 路线）
- 开车页 B：接口消费者选平台、勾开放商品、设整车上限、调整车主定价。
- 购买策略推荐：用同一发布版本，数据缺项用条件式结论。
- AI 自动导入。

## M1.3 开车页 Plan B 前端实现（2026-12-07）

### 已落地
- **新建 `vibecoding/src/lib/platformOffersApi.ts`**：fetch 调用 `GET /api/public/events/{event_id}/platform-offers`，前缀走 `apiUrl(API_BASE)`；导出 `PlatformOfferResponse / PlatformOffer / PlatformOfferProduct / ShippingRule / GiftRule` 与 `fetchPlatformOffers(eventId)`。404 时按空列表返回，不阻断发布流程。
- **CreatePage 新增「平台报价选择」卡片**（位于基本信息与商品开放数量之间）：
  - 拉取/失败/空态三种 UI；活动上下文变化时通过 useEffect 重置所有平台相关 state。
  - 平台按钮列表：从 API 响应渲染 platform_code，选中后展开报价快照。
  - 报价快照：平台名、offer_version、published_at、运费公式（`¥26 + ¥3/单`）、满赠规则（`¥266 满一张`）、规则状态（verified/pending_review）。
  - K4 运费 base_amount 为 null 时显示「运费待确认（购物车结算）」；PINKYPOP gift_rule.basis 为 pending_review 时显示「待确认」。
  - 商品勾选：product_key、platform_product_name、group_price（缺失显示「缺失」，不当 0）；勾选后默认车员价 = group_price.amount，可单独修改。
  - 限购校验：per_order_limit 累计拦截（第 N+1 件提示平台拦截）；per_parcel_limit 显示「每包 N 件」并在 limit_scope 为 null/pending_review 时追加「打包待确认」；limit_scope 缺省不自动设为约束。
  - 车主规则区：邮费收取方式（含在车员价/额外收取/待确认）、特典归属（归凑满者/抽签/按调价/不吞满赠）。
- **发布快照**：`buildInput()` 附带 `platformEventId = `${eventId}::${platform_code}`` 与 `quoteVersionSnapshot`（offer_version、published_at、shipping、gift_rule、items[product_key/riderPrice/限购规则]）。
- **类型扩展**：`types.ts` Carpool 新增 `platformEventId?` 与 `quoteVersionSnapshot?`；`shareOps.ts` 新增 `QuoteVersionSnapshot` 并由 `buildV2Carpool` 写入新 Carpool 字段，旧流程/旧数据缺失时按 undefined 兼容。

### 不破坏既有逻辑
- bundle/single 模式逻辑完全保留；平台报价区是前置步骤，未选平台时发布与原流程一致（platformEventId / quoteVersionSnapshot 为 undefined）。
- 切换活动（eventId 变化）通过 useEffect 重置平台状态；切换平台通过 selectPlatform 重置勾选、车员价。

### 验证
- `npm run build`：成功（tsc -b + vite build，3.86s）。
- `npm run test:all`：全绿（logistics / reputation / share / v2 / ia / render / incremental / group / bundle / proof / retired / chat-sync / published 34/34 全部通过）。

### 未决
- 车主规则区的「邮费收取方式」「特典归属」目前仅 UI state，尚未写入 quoteVersionSnapshot 持久化（避免过度扩展；后续 M1.4 详情页展示时再决定是否纳入快照）。
- 限购拦截目前以「勾选商品数」粗粒度判断 per_order_limit，未结合实际订单车数；待车员下单链路接入后再细化。

## 开车页体验修订（2026-12-07，基线 7736dee）

### 已落地
- **统一商品列表**：移除 CreatePage 的「普通拼邮／整套凑套」整车必选项（PurchaseMode 单选卡片删除）；选完平台后在唯一一份「商品与开放设置」列表按商品行配置。每行合并：平台代购价、开放勾选、车员价、限购、已核实款式/成员、车主购买数量。车员价默认平台团购价，保留改价能力。删除以已勾选商品种类数拦截 per_order_limit 的粗粒度逻辑。
- **成员名单数据链路修复**：`publishedCatalog.ts` 把审核商品 `members` 初始化为空数组、`shownVariants` 单独保存，导致 `lineupForProduct` 读 `members` 时回退到活动/团体名单冒充商品已核实成员。新增 `catalog.ts` 的 `verifiedMembersOf(productId)`：只读商品自身 `members` 或 `ai-reviewed` 的 `shownVariants`（按 `/、,，` 拆分款式原文）；`lineupForProduct` / `lineupSourceOf` 改为「商品已核实名单 → 活动指定阵容 → 团体官方名单」，随机属性仍阻断凑套回退。
- **车主与车员共用选购**：修复平台勾选（`pickedProductKeys`）与自购区只渲染 `openItems` 的状态分裂——行内开放勾选直接读写 `openItems`，自购区只读汇总；车主自购与车员开放共用「整车计划件数 − 已购件数」同一剩余。
- **国际运费估算**：非 K4 平台按 `base_amount + per_unit × (total_pieces − 1)` 自动计算「预计国际运费」参考值并展示计费依据；车主点击「采用此估算」才写入正式运费（保存 `freightSource`），旧值失效时提示复核；K4 继续显示「运费待确认（购物车结算）」并允许手填。
- **招募截止**：新草稿保持空白，不再 effect 自动预填；官方截止 − MIN_RESERVE_HOURS 只作参考，车主主动「采用此时间」才带入。
- **车主规则精简**：「邮费收取方式」「特典归属」改自由文本输入，原枚举转为可点击示例（点击后继续改字）；「拼车说明」与「拼车规则」合并为单一「拼车说明与规则」输入，预览与详情只展示一份。正式字段（文本、运费、来源）通过 `NewCarpoolInput` / `CarpoolDraftData` 持久化。
- **类型与持久化**：`CarpoolDraftData` 新增 `notesRules / deadlineSource / freightSource / shippingChargeText / giftAttributionText / pickedProductKeys / riderPriceOverrides / bundlePlans`；`Carpool` 新增 `deadlineSource / freightSource / shippingChargeText / giftAttributionText`；`QuoteVersionSnapshot` 新增 `shippingChargeText / giftAttributionText`；`buildV2Carpool` 写入新字段。

### 验证
- `npm run build`：成功（tsc -b + vite build，4.05s）。
- `npm run test:all`：全绿（含 published-catalog 35/35、bundle 97/97、render 24/24、ia 同步更新）。

## 开车页体验修订·第二轮（2026-12-07，基线 2b75258）

### 本轮补齐（核对上一轮已完成项后只补缺口）
- **凑套资格门控精确化**：新增 `catalog.ts#randomBundleEligible(product)`，只有 `randomAttribute` 明确命中「随机 / RANDOM / 랜덤」归一化文案的 `ai-reviewed` 商品才展开凑套开关；赠品随机（`증정품은 랜덤`）等与主商品购买单位无关的文案不算随机款。固定套装按原购买单位按件选购，不显示凑套控件。
- **per_order_limit 拦截按件数累计**：CreatePage 新增 `perOrderLimitOf / cumulativePiecesOf / remainingPerOrderPiecesOf`，从「勾选种类数」粗粒度改为「同商品实际件数累计（车员开放 + 车主自购 + 凑套位置件数）」。YETI BAG 每单限 3 件时，车主买 1 件后车员同商品开放最多 2 件，第 4 件在输入钳制与 `validate()` 双处拦截并提示；行内展示「每单限 N 件；同商品剩余可定 M 件」。`limit_scope=per_parcel` / 缺失 / `pending_review` 时不拦截、只展示。
- **国际运费估算补口**：正式运费保持空白不自动填；车主「采用此估算」才写入并记 `freightSource`；切平台/改件数只更新参考值、旧值保留 + `staleFreight` 提示复核；K4 显示「运费待确认（购物车结算）」+ 可手填；`unit=per_parcel`（PINKYPOP）按 1 个包裹保守估算并标注「实际包裹数待打包时复核」。
- **招募截止来源与冲突**：新增 `deadlineSource`（采用参考时间 / 车主手填）；UTC 字符串经 `toLocalInput / fromLocalInput` 互转；展示官方活动截止与平台最晚截团的来源与时区（`timezoneLabelOf`：含 Z/±HH:mm 标 UTC，无偏移标「本地时区（占位）」）；`event.orderDeadline` 明确标注为演示占位值（后端审核未回传真实官方截止）；`deadlineConflict` 在切平台后保留车主已选值并与新较早值冲突时红色提示。
- **车主规则说明精简**：删除第 04 步（费用设置）与第 06 步（拼车规则与发布）中重复的「拼车说明与规则」textarea，全页只剩第 01 步一处可编辑输入；草稿/预览/发布/重载都读第 01 步 `form.notesRules`；校验只要求填一次（`validate().notesRules`）。
- **D17 持久化**：`NewCarpoolInput` 新增 `deadlineSource`，`buildV2Carpool` 写入 `Carpool.deadlineSource`；发布载荷正式字段（deadline / internationalFreight / notesRules / shippingChargeText / giftAttributionText / freightSource / deadlineSource）只读车主已确认输入，不再直接读参考值。

### 改动文件
- `vibecoding/src/pages/CreatePage.tsx`（门控接入、限购累计、招募来源/冲突、删除重复 textarea、per_parcel 估算标注、timezoneLabelOf）
- `vibecoding/src/lib/catalog.ts`（新增 `randomBundleEligible`）
- `vibecoding/src/lib/shareOps.ts`（`NewCarpoolInput.deadlineSource` + `buildV2Carpool` 写入）
- `vibecoding/tests/ia.flow.test.ts`（新增 8 条结构性回归）
- `vibecoding/tests/published-catalog.flow.test.ts`（新增 `randomBundleEligible` 5 条）

### 验证
- `npm run build`：成功（tsc -b + vite build，3.46s）。
- `npm run test:all`：全绿（logistics 69/69、reputation 75/75、share 85/85、v2 116/116、ia 134/134、render 24/24、incremental 30/30、group 65/65、bundle 97/97、proof 37/37、retired 40/40、chat-sync 77/77、published 45/45）。

### 后端待补数据缺口
- `EventInfo.orderDeadline` 仍是前端演示占位值，需后端审核流程回传真实官方下单截止（含时区）。
- 平台报价快照（`PlatformOfferVersion.snapshot`）暂未携带「平台侧下单截止时间」字段，公开接口需扩展后才能在前端展示「官方活动 vs 平台」双来源并自动取较早值。
- `limit_scope=pending_review / null` 的商品限购口径待审核确认后才转为硬约束。

## 更新日志

- 2026-12-07：M1.0 基线冻结。版本核实 629ad7a 三方一致；测试存档（前端 34/34、后端导入 OK）；PROJECT_STATE 更新至 12-07 现实（后端已上线、M1 路线、D9-D12 缺陷清单）。打基线标签 `baseline-2026-12-07`。
- 2026-12-02：Cafe24 通用适配器 + 白名单扩容 + 翻译移除小修 + 审核简化 + 改动 5/6 全部落地。
- 2026-12-01：部署基线代码落地（CORS + API_BASE + Docker）。
- 2026-12-01：建立本文件与根目录协作规则。

## 开车页三项收尾（2026-12-07，基线 8e73100）

### 1. 截止时间
- `src/lib/catalog.ts` 新增 `PLACEHOLDER_ORDER_DEADLINE='2026-12-31T23:59:59+08:00'` 与 `isPlaceholderOrderDeadline()`；`latestCutDeadline()` 不再用 `MIN_RESERVE_HOURS` 扣预留，占位值/缺失时返回空串。
- `src/lib/publishedCatalog.ts` 改用 `PLACEHOLDER_ORDER_DEADLINE` 常量（值不变，但被标记为「待确认」）。
- `src/pages/CreatePage.tsx` 第 05 步：官方活动下单截止为占位时显示「待确认」；平台下单截止显示「暂无截止来源」；「采用此时间」按钮仅在 `!deadlinePending` 时出现；`validate()` 占位值不参与限制发布；切平台保留车主已选截止（`confirmPlatformSwitch` 本就不重置 `deadline/deadlineSource`），冲突时提示。
- `src/config.ts` 的 `MIN_RESERVE_HOURS` 标记 `@deprecated`；CreatePage 不再 import。

### 2. 指定与随机
- `randomBundleEligible()` 新增 `RANDOM_NEGATION = /非随机|不是随机|不随机|指定|可指定|可选款式|可挑款|挑选|固定|确定|랜덤아님|지정/` 先行排除否定文案，再判 `/随机|RANDOM|랜덤/i`。
- 新增 `randomAttributeIsSpecified()`：明确「指定/固定/可挑款」时返回 true。
- `lineupForProduct` / `lineupSourceOf` 改为只在 `randomBundleEligible(product)` 为 true 时拦截指定成员名单；指定款（含 shown_variants）车员可选一个成员款、买一件。
- CreatePage 商品行新增 `specifiedConfirmed` 与「已确认指定款：车员可选一个成员款、买一件，不提供凑套配置」文案；凑套开关只在 `randomConfirmed` 时显示。
- 后端语义核对：`pindao_parser/prompt.py` L21「random_attribute: 页面明确标注的随机属性（如"随机"、"랜덤"、"RANDOM"）；无则 null」；`review_schemas.py` 列为 HIGH_RISK_FIELDS（人工审核确认后才发布）；`public_api.py` L205/L220 直接透传 `payload.get("random_attribute")`。前端判断与后端语义一致。

### 3. 商品列表和限购
- 全页仍只有一份「商品与开放设置」（`bundleEntries.map(<UnifiedProductRow>)`），第 01 步保留唯一的「拼车说明与规则」textarea（`notesRulesInputs === 1`），第 06 步保留发布按钮。
- 勾选「开放这个商品」只是标记开放（`pickedProductKeys`），不占数量；实际数量由车主自购（`ownerHeld`）+ 车员占位（`openItems`）计算。
- 限购按 `cumulativePiecesOf() = openItems + ownerHeld + bundleOpenItems` 计入（per_order_limit）。
- 已选平台但某商品无报价时行内显示「当前平台无报价」badge；官网参考价（`officialPriceKrw`）单独显示为「官网参考价 … KRW」。

### 验证
- `npm run build`：成功（tsc -b + vite build，3.28s）。
- `npm run test:all`：全绿（logistics 69 / reputation 75 / share 85 / v2 116 / ia 136 / render 24 / incremental 30 / group 65 / bundle 97 / proof 37 / retired 40 / chat-sync 77 / published 46）。

### 未决
- 平台报价快照（`PlatformOffer`）目前不携带平台下单截止时间字段，后端补齐后 CreatePage 第 05 步的「平台下单截止」才能显示真实值。

## 开车页收尾·第三轮（2026-12-07，基线 f655b9b）

### 任务 1：移除「车员开放件数」输入与必填依赖
- `src/pages/CreatePage.tsx`：删除 UnifiedProductRow 中「车员开放件数」number 输入框（原 L1273–1281）、`setOpenQuantity()`、`openQuantityOf()` 与行内 `onOpenQuantityChange` props。勾选「开放这个商品」（`pickedProductKeys`）本身占用 0 件。
- `validate()` 发布校验不再要求「开放件数 > 0」：新门槛为 `pickedProductKeys.length === 0 && bundleOpenItems.length === 0` 时才报 `请至少勾选一个「开放这个商品」。`，勾选后、尚无车员占位时可以发布模拟车。
- `buildInput()`：发布前 `openItems` 为空（车员后续上车占位才写入）；唯一例外是 WELCOME 指定款车主自购了某成员时，把该自购展开为对应「商品×成员」的开放位置，使旧的 ownerHeld → position 落位逻辑继续可用。
- `cumulativePiecesOf()` 重命名语义为「车主自购（ownerHeld）+ 车员实际占位（openItems/riderPlaced）+ 凑套位置件数」共用 per_order_limit；每单限 1 件的商品，车主自购 1 件后同商品累计已达上限，车员无法再占 1 件。
- 车主自定义售价 `itemPriceOf/setItemPrice` 改为按商品独立维护（`customItemPrices` state），不再写入 openItems。

### 任务 2：WELCOME 实验默认（指定款按件购买 + 成员单选）
- `src/lib/catalog.ts` 新增 `isWelcomeExperimentEvent(event, product)`：活动 ID / 活动名 / 主商品名 任一命中 `WELCOME|DREAMERS`、商品为 `ai-reviewed`、且 `randomBundleEligible(product) === false` 时命中。已明确随机的主商品保留现有凑套入口。命中是本地实验开关，不写入后端审核数据；其他活动的未知状态照旧。
- `CreatePage.tsx` 的 `bundleEntries` 每行计算 `welcomeExperiment = isWelcomeExperimentEvent(event, product) && verifiedMembersOf(data, product.id).length > 0`；UnifiedProductRow 在勾选开放后展示「指定款成员」单选按钮组（来自 `verified`），车主自购与车员上车共用同一成员款（`heldMemberByProduct[productId]` 同步写入 `ownerHeld[].member`、默认 1 件）。没有已核实成员款式时不显示成员选择器，只按件购买。

### 改动文件
- `vibecoding/src/pages/CreatePage.tsx`（移除开放件数输入/校验、cumulativePiecesOf 语义、WELCOME 成员选择器与 state）
- `vibecoding/src/lib/catalog.ts`（新增 `isWelcomeExperimentEvent`）
- `vibecoding/tests/ia.flow.test.ts`（更新统一商品行断言、新增 3 条结构性回归）
- `vibecoding/tests/published-catalog.flow.test.ts`（新增 `isWelcomeExperimentEvent` 5 条领域断言）

### 验证
- `npm run build`：成功（tsc -b + vite build，4.45s）。
- `npm run test:all`：全绿（logistics 69 / reputation 75 / share 85 / v2 116 / ia 139 / render 24 / incremental 30 / group 65 / bundle 97 / proof 37 / retired 40 / chat-sync 77 / published 51）。

### 未决
- ~~车员「实际占位（riderPlaced）」链路尚未接入 CreatePage 发布后的购买页~~ 本轮已接入：勾选开放的商品在发布时展开为实际开放份额（openItems），车员在 DetailPage 按成员/件认领，ConfirmPage 确认后正式占位。

## 开放商品 → 发布 → 车员选购 → 确认占位 链路补齐（2026-12-07，基线 8e73d40）

### 任务 1：发布时保存开放商品
- `CreatePage.tsx#buildInput()`：把 `pickedProductKeys` 勾选开放的商品展开为实际开放份额（`pickedOpenSlots`），不再为空：
  - WELCOME 指定款（`isWelcomeExperimentEvent` + `verifiedMembersOf` 非空）：为每个已核实成员生成 1 个开放份额（带 `member` 字段），车员上车时直接选对应成员份额；
  - 其他商品（含 RANDOM A 随机款）：生成 1 个按件开放份额（无 `member`），车员按件认领；
  - 车员价优先用 `riderPriceFor`（车主覆盖 > group_price），缺失回退商品目录价。
- `shareOps.ts#buildV2Carpool()`：单模式下若 `item.member` 非空（WELCOME 指定款），按「商品 × 成员」成组（`groupKey` 含 member），label 也带成员名后缀；否则按原逻辑按商品成组。旧车 / 无 member 的车行为完全不变。
- 勾选「开放这个商品」本身占 0 件；开放份额数量 = 展开后的实际份数（WELCOME 每个成员 1 份，其他 1 份）。

### 任务 2：车员上车选购
- 车员上车页面 = `DetailPage.tsx`（左侧商品份额卡片 + 右侧「选购」侧栏）。开放份额发布后即出现在商品分组中，车员点击选择份额后进入 `ConfirmPage`。
- 成员选择器复用发布时已展开的份额：WELCOME 指定款按成员成组（MARK / JENO / … 各一组），车员选哪个成员的份额就是买那个成员款式，无需在车员端再做成员选择器。
- `ConfirmPage.tsx` 的商品与数量列表（L131–153）已通过 `groupItem.member` 和 `slot.setIndex` 展示所选成员和「数量 1」，无需新增成员选择器。
- RANDOM A 随机款：按件开放 1 个份额，凑套入口不展开（`randomBundleEligible` 为 true 时车主已主动开启凑套的才会有凑套位置）。

### 任务 3：提交占位时校验余量
- `shareOps.ts#validatePerOrderLimit()`（L926–978）：新增纯函数，按商品级累计校验：
  - 从 `carpool.quoteVersionSnapshot.items` 读取每个商品的 `perOrderLimit` 和 `limitScope`；
  - 仅当 `perOrderLimit > 0` 且 `limitScope ≠ 'per_parcel'` 时启用；
  - 同商品已占位件数 = `carpool.positions` 中该商品分组下所有 `occupantId` 非空的份额（含车主自购 + 已付款车员）；
  - 本次预留件数 = `reservedSlots` 中该商品分组下的份额数；
  - 两者之和 > 上限时返回错误消息字符串。
- `confirmOrderOp()`（L521–526）：在整车包裹容量校验后、生成订单前调用 `validatePerOrderLimit`，不通过时释放预留并拦截。
- 限购按商品级（不是按成员、不是按个人）：车主自购 MARK 件后，车员再占同商品 JENO 件会被拦截。

### 改动文件
- `vibecoding/src/pages/CreatePage.tsx`（buildInput 展开 pickedOpenSlots）
- `vibecoding/src/lib/shareOps.ts`（buildV2Carpool 单模式成员成组 + label 带成员名；新增 validatePerOrderLimit；confirmOrderOp 调用）
- `vibecoding/tests/share.flow.test.ts`（新增 section 15/16 共 5 条 per_order_limit 领域断言）

### 验证
- `npm run build`：成功（tsc -b + vite build，4.28s）。
- `npm run test:all`：全绿（logistics 69 / reputation 75 / share 90 / v2 116 / ia 139 / render 24 / incremental 30 / group 65 / bundle 97 / proof 37 / retired 40 / chat-sync 77 / published 51，总计 905 项）。
