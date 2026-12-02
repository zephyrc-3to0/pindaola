# 拼到啦 · 项目状态（所有 AI 工具开工前必读，收尾必更新）

## 当前状态（2026-12-02）

- 前端已上线 GitHub Pages：https://zephyrc-3to0.github.io/pindaola/（push 自动部署）。
- 部署基线代码已落地（2026-12-01）：后端 CORS 环境变量驱动、前端 API_BASE 可注入、Pages workflow 注入 VITE_API_BASE、新增 Dockerfile + docker-compose.yml。npm run test:all 全绿（869 项），生产构建通过。
- 后端线上部署待执行：服务器 docker compose up -d → 验证 /api/public/events → 前端审核台连后端 → 公网闭环截图。
- **改动 5 已落地（2026-12-02）：采集活动范围过滤**。投稿 aespa 分类页抓整个类目 96 件、目标活动只有 14 件的问题正式修复：
  - 新增 `pindao_collector/event_filter.py`：以活动名称为爬取范围（链接只决定入口），关键词匹配三档分类（kept/pending_confirmation/filtered），处理标题变体（大小写、[PRE-ORDER] 后缀、韩文部分）；匹配不上进待确认而不是直接丢弃。
  - `discover.py`：发现后按关键词过滤，过滤掉的商品不下载图片；无关键词时保持现行为（全收），受理页提示总件数。
  - `runner.py`：stats 记 discovered/kept/pending_confirmation/filtered；filtered/pending_confirmation 不下载图片但保留在 manifest。
  - `contract.py`：DiscoveredProduct 加 `filter_status`；Hints 加 `discovery_keyword`（默认取 event_name）。
  - `submission_service.py`：accept 时把 event_name 写入 task.hints；新增 `update_discovery_keyword` 函数，管理员调关键词后按新关键词重算所有商品的 filter_status 与 stats（复用已下载图片，不重复下载）。
  - `submission_api.py`：新增 `POST /api/admin/submissions/{id}/update-keyword`。
  - 前端 `submissionApi.ts`：SubmissionRecord 扩展 collection_stats 三档字段 + discovery_keyword；新增 `submissionAdminApi.updateKeyword`。
  - 验证：单元测试通过（14 件目标全部 kept、非 aespa 被 filtered、无关键词时全收、三档计数合计=discovered）；前端 test:all 全绿；后端 DB 测试因 PostgreSQL 未运行标记 BLOCKED。
  - 待办：真实环境用 aespa 分类页 + 关键词「2026 aespa FAN MEETING」投稿，验收「发现 96、收录 14、过滤 82」；受理页 UI 展示三档计数与关键词编辑框（当前后端已支持，前端展示组件待接入 SubmissionAdminPanel）。
- **改动 2 已落地（2026-12-02）：审核简化 + 详情翻译**。审核台从逐字段确认简化为核心字段 + 批量确认，实验前完成：
  - **删除 selection_rule**：schema 白名单、prompt 字段清单、validator 反猜测规则、ParsedProduct 字段、review_schemas REVIEW_FIELDS、publish payload 全部移除；历史草稿中的旧字段遍历 REVIEW_FIELDS 时自动忽略不报错（兼容）。
  - **新增 chinese_summary**：schema 白名单 + ParsedProduct + prompt 指示模型「忠实翻译韩文商品信息为一句 60 字内中文摘要，只翻译不改编」；validator 对其独立校验；publish payload 输出；审核页中文与韩文原文对照展示。
  - **低风险字段一键批量确认**：LOW_RISK_FIELDS = [name, shown_variants, material_size_spec, chinese_summary]；前端「一键批量确认低风险字段」按钮一次发多个 confirm decisions（复用后端 save_field_decisions 循环写审计，口径与逐个确认一致）。
  - **高风险字段**：HIGH_RISK_FIELDS = [price_krw, random_attribute, package_contents, shown_variants]；仍逐个确认并保留证据入口。
  - **进度条**：审核页顶部显示「已确认 x / 共 y 个高风险字段」，全部确认后才能发布（保持发布门槛不变）。
  - **打开官方商品页**：每件商品提供 detail_page_url 新窗口入口，审核员在工作台内对照。
  - **无关报错不展示**：qualityIssues 过滤掉纯技术错误（field_errors 里类型错误等），只展示与审核决策相关的提示（价格冲突、字段缺失、图片覆盖不全）。
  - PROMPT_VERSION 升至 2026-12-02-v3。
  - 验证：后端模块导入 OK；前端生产构建通过（tsc + vite）；test:all 全绿；后端 DB 测试 BLOCKED（PostgreSQL 未运行）。
  - 待办：真实活动数据走一遍审核（低风险批量 + 高风险逐个 + 中文对照 + 发布）；审核操作步数对比记录进 PROJECT_STATE（旧版逐字段 vs 新版批量+逐个）。
- **复核修复已落地（2026-12-02，Muse checker 复核 14bee6c）**：三处小修：
  1. **shown_variants 双清单**：从 LOW_RISK_FIELDS 移除（成员款式影响凑套判断，仍高风险逐个确认）；LOW_RISK = [name, material_size_spec, chinese_summary]。
  2. **随机属性程序直填**：parser.py 模型输出后，product_info 的 hints.random_hint=true 时 random_attribute 直接程序填「随机」（evidence 引用文字原文行，source=page_text）；模型漏填则程序补、模型填了非随机则以程序值为准并记 conflict（text_evidence_wins）+ needs_review；模型已填随机则保持不变。
  3. **死代码清理**：删除 pindao_collector/parser.py（阶段 1A stub，含已删 selection_rule 与过时字段名 material_size_weight/business_type，无任何代码 import）；__init__.py 注释更新指向 pindao_parser/。
  - 验证：单元测试通过（LOW_RISK 不含 shown_variants、随机程序直填 value=随机 source=page_text、模型非随机时 conflict+needs_review）；前端 test:all 全绿；后端导入 OK。
- **翻译移除小修已落地（2026-12-02 柔决定）**：先去掉翻译，字段值保留韩文原文：
  - **移除 chinese_summary**：schemas.py PARSE_FIELDS + ParsedProduct 字段、prompt.py 字段清单与摘要指示、validator.py 摘要校验、review_schemas.py REVIEW_FIELDS/LOW_RISK_FIELDS、review_service.py publish payload、reviewApi.ts ReviewField 类型、ReviewWorkbenchPage.tsx FIELD_LABELS 与摘要对照块——全部移除；PROMPT_VERSION → 2026-12-02-v4。
  - **prompt 改为保留韩文原文**：字段值（材质、组成、规格）不翻译，evidence 照常引用原文行；反猜测铁律第 5 条改为「字段值保留韩文原文」。
  - **随机值归一化**：parser.py 随机程序直填加 `_norm_random`（RANDOM/랜덤/随机 一律归为「随机」）；模型已填随机类也归一为「随机」保持统一。
  - **套装组成补强**：prompt 指示商品名含 SET 或 상품行含 구성/SET 时必须给出组成清单；单品无组成信息时填单品本身（item=商品名原文，quantity=1），不得留空。
  - **审核台分屏布局**：左侧证据区顶部加 iframe 内嵌官方商品页（detail_page_url），sandbox 限制；保留「新窗口打开 ↗」兜底按钮。
  - 历史草稿兼容：旧草稿含 chinese_summary 时遍历 REVIEW_FIELDS 自动忽略不报错。
  - 验证：后端导入 OK（PARSE_FIELDS / REVIEW_FIELDS / LOW_RISK / PROMPT_VERSION 正确）；前端生产构建通过；test:all 全绿。
- **来源白名单扩容已落地（2026-12-02，YG/JYP 泛化测试前置）**：
  - `pindao_collector/security.py` DEFAULT_ALLOWED_DOMAINS 新增 9 个 K-pop 官方商店主域：ygselect.com（YG）、thejypshop.com（JYP）、shop.weverse.io（HYBE，已有）、starship-square.com（STARSHIP）、cubee.co.kr（CUBE）、fncstore.com（FNC）、bizent.co.kr（RBW）、kqshop.kr（KQ）、vlast.com（PLAVE）。domain_allowed 已支持子域匹配（host.endswith("." + d)），主域即覆盖 m/en/cn/jp 等子域。
  - 前端文案同步：SquarePage 投稿弹窗来源说明更新为「SM/YG/JYP/HYBE/STARSHIP/CUBE/FNC/RBW/KQ/PLAVE 等官方商城」；SubmissionAdminPanel 受理页 placeholder 更新为多站示例。
  - 验证：白名单单元测试通过（9 个新站全部放行、子域 m/en 匹配正常、evil.com 正确拒绝）；前端 test:all 全绿。
  - 待办：各站页面结构不同，采集/提取适配按泛化测试结果另行排期；白名单只解决「能投稿」。
- **Cafe24 通用适配器已落地（2026-12-02，YG 泛化测试）**：
  - 新增 `adapters/cafe24.py` Cafe24Adapter：can_handle 匹配 8 个 Cafe24 建站商店域名（ygselect.com、thejypshop.com、starship-square.com、cubee.co.kr、fncstore.com、bizent.co.kr、kqshop.kr、vlast.com，含子域）；discover 复用「더보기」动态加载 + 商品链接提取 + 活动名三档过滤（与 SMTOWN 同口径）；extract_image_sources 从 #prdDetail/#contents 提取并按 URL 关键词粗筛 logo/icon/banner/ico/svg 小图（宁多勿少，解析侧证据门禁兜底）；normalize_product_url 去掉 category/display 后缀、保留 product id。
  - 注册进 `adapters/__init__.py` ADAPTERS（SmtownAdapter 之后）。
  - `product_info_extractor.py` 扩容：支持 Cafe24/YG「[사이즈]/[구성]/[재질] 方括号分节 + 值行」格式（新增 `_BRACKET_HEADER`）；多语种重复块（ENGLISH/中文/日本語）只取第一块韩文（`_LANG_BLOCK`），避免重复污染；构成清单行（- PHOTOCARD 8p (8 of 16 random)）原样保留进 product_info 文本；SM 的「라벨:값」格式保持兼容。
  - 验证：单元测试通过（YG 样本 size=55 X 85 (MM) / material=PAPER, POLYESTER / package_contents 含清单行、多语种不重复、SM 回归兼容）；后端导入冒烟 OK（ADAPTERS 含 Cafe24Adapter）；前端 test:all 全绿。
  - 待办：YG 真实投稿（cate_no=298，BLACKPINK THE GAME PHOTOCARD COLLECTION）端到端验收；与 SM 基线同口径对比字段命中（价格/材质/组成/随机/款式）记入评测文件。
- **改动 6 修复已落地（2026-12-02）：商品信息提取器未命中真实页面结构**。回归实测发现 material_size_spec/package_contents/random_attribute 仍为空，根因是提取器只遍历 table/dl 结构，未命中真实 SM 详情页「상품정보」纯文本逐行结构：
  - 重写 `product_info_extractor.py`：新增纯文本兜底（定位「상품정보」容器或全文 innerText，按行匹配「韩文标签 : 值」，遇 [주의사항]/배송/교환 等模板区块标题即停止）；扩展键表（판매원→manufacturer、제조국/원산지→origin、제조 연월→manufactured_at、상품→product_name）；상품 行含「랜덤」记 random_hint=true，「(1pc)」记 quantity_hint。
  - 证据门禁（`parse_worker.py`）：入队前校验 product_info.json 存在且 fields 非空，缺失商品标 `evidence_missing` 跳过模型调用（status=blocked），不再静默解析出全空字段。
  - 价格程序直取（改动 7 第一步合并，`html_injection.py`）：price_krw 以 JSON-LD offers 为权威值；JSON-LD 缺失但 AI 有值时标 `model_only` + needs_review；双方不一致时 html_wins 并记 conflict。
  - 契约类型守卫（`validator.py` `_field_from`）：模型直接输出字符串/列表（如 shown_variants="A / B / C"）不再一律报「field is not an object」，自动包为 value + 低置信度；仅非字符串/列表的非标类型（如数字）仍报错。
  - 验证：用用户提供的真实页面文本样本单元测试全部命中（material=POLYESTER, METAL / size=6.5 X 6.8 / weight=15g / manufacturer=SM ENTERTAINMENT / random_hint=true / quantity_hint=1pc，[주의사항] 后正确停止）；证据门禁、契约守卫、价格直取单元测试通过；前端 test:all 全绿；后端 DB 测试 BLOCKED（PostgreSQL 未运行）。
  - 待办：真实环境回归（14 件 FAN MEETING 重跑）验证 product_info.json 存在率 14/14、材质命中率 ≥10/14、证据门禁人为删文件测试；存量回填路径（轻量重访详情页提取文字区不重下图片）待部署后执行。
- **改动 6 已落地（2026-12-02）：证据隔离 + 商品信息文字区入解析**。两个公网首跑复盘的根因已修：
  - 缺陷一（价格串扰）：JSON-LD 证据从共用 `images/jsonld.json` 改为按商品隔离 `images/<product>/jsonld.json`，读取侧随 manifest 的 `html_evidence_path` 天然按商品读取；图片清空逻辑保护证据文件不被删。
  - 缺陷二（材质尺寸全漏）：新增 `product_info_extractor.py`，采集时从详情页 DOM 提取「상품정보」键值对（소재/사이즈/중량/구성/옵션）存为 `images/<product>/product_info.json`；解析 prompt 把韩文原文作为文本证据段注入（PROMPT_VERSION 升至 2026-12-02-v2），material_size_spec / package_contents / shown_variants 优先从文本提取并翻译；`ParsedProduct.product_info_evidence` 挂载原文供审核台区分文本 vs 图片证据。
  - 验证：纯单元测试通过（键归一化、证据按商品隔离无串扰、prompt 注入、缺失路径兜底）；前端 test:all 全绿；后端 DB 测试因本地 PostgreSQL 55432 未运行标记 BLOCKED（未伪造通过）。
  - 待办：用同一活动（2026 aespa FAN MEETING 14 件）重跑采集+解析做回归对比表（价格命中率 0/14→≥12/14，材质尺寸 0/14→≥10/14），需部署后真实采集环境执行。
- AI 上新闭环已跑通：投稿 → 采集 → Qwen 多模态解析 → 管理员审核 → 版本化发布。真实案例：NCT DREAM 28 件（调优样本）、SUPER JUNIOR 83z 1 件（泛化样本，2 字段人工修订）。
- 拼车交易为前端本地模拟，无真实用户/支付/多用户后端。
- 效率对照实验样本已定（2026 aespa FAN MEETING MD 5 件），待审核简化完成后执行。

## 迭代顺序（已定）

1. 部署基线：后端上线，验证线上闭环。
2. 改动 2：审核简化（核心字段 + 低风险批量确认 + 中文翻译摘要）。
3. 效率对照实验（5 件样本双遍）。
4. 改动 1：新团体自动建主页（成员/种类筛选由发布数据派生）。
5. 改动 4：代购价三价模型（官方价/代购价/车主定价）。
6. 用户访谈 + 可用性测试 → 改动 3 车主页面深度精简。

## 已知缺陷与待清理

- `vibecoding/pindao_collector/` 为历史副本，与正式版已分叉，待删除（删除前确认无引用）。
- `vibecoding/CLAUDE.md` 内容过时（仍写「无后端」与旧 base 路径），待更新为指向根目录规则。
- 解析校验缺陷：detail_image_refs 契约不一致时 machine_check_status=failed 被放行；HTML 证据注入对 list 调用 split 的类型错误。均待修复并加回归测试。
- 投稿「已受理」自动推进与重复入口去重：已下达未验收。
- 改动 6 遗留待办：
  - 回归对比表未做：需在真实采集环境（部署后）用 2026 aespa FAN MEETING 14 件重跑采集+解析，对照纠错集 pindao-corrections-rt_f26b1a414bbb402f9e77.json 出 price_krw / material_size_spec / package_contents / shown_variants 四字段命中率（目标：价格 0/14→≥12/14，材质尺寸 0/14→≥10/14）。
  - 后端 DB 测试（test_parse 等）本地 BLOCKED：PostgreSQL 55432 未运行；需启动后复跑确认 worker e2e 与 html 注入回归不破坏。
  - product_info_extractor 的 DOM 选择器基于 SMTOWN 店常见结构（table tr / dl dt-dd / 内联 label:value）；换站点（Weverse/X 等）需按实际页面结构补充适配器方法。
- 改动 5 遗留待办：
  - 受理页 UI 未接入：后端 API 与前端 API 客户端已就绪，但 SubmissionAdminPanel 尚未展示「发现 X / 收录 Y / 过滤 Z / 待确认 W」与关键词编辑框；下一步在组件中接入。
  - 解析入队二次确认：start-parse 时商品数超过阈值（auto_parse_max_products 倍数）前端二次确认显示件数与预估成本上限，当前后端已限制超量不入队，前端确认对话框待加。
  - 真实环境验收待做：部署后用 aespa 分类页 + 关键词「2026 aespa FAN MEETING」投稿，验证「发现 96、收录 14、过滤 82」与只下载 14 件详情图。
- 部署待办（代码已完成，服务器侧待执行）：
  - GitHub 仓库变量 VITE_API_BASE 待设置（Settings → Secrets and variables → Actions → Variables），值为后端地址（验证期可用 http://<服务器IP>:8000，HTTPS 反代后改为正式域名）。
  - 服务器 .env（不进仓库）：POSTGRES_PASSWORD、PINDAO_ADMIN_TOKEN（强随机，dev 令牌不得用于生产）、PINDAO_CORS_ORIGINS=https://zephyrc-3to0.github.io、模型密钥（部署前轮换，旧密钥已暴露）。
  - 服务器安全组：22 限自身 IP、8000 仅验证期放行、443 反代后关闭 8000 公网。
  - .tmp-test 目录仅为测试临时产物，.gitignore 已覆盖。

## 关键决策（不要推翻，如需变更先记录理由）

- AI 生成草稿、人工审核发布；一车一单不拆单；下架活动禁止新开车但保留历史。
- 官方价仅作参考；价格实验只比主动耗时，读图判断与录入分开计。
- 团体归类只接受唯一证据命中，无法识别进「团体待归类」（改动 1 后改为自动建团）。

## 更新日志

- 2026-12-01：建立本文件与根目录协作规则；部署基线待启动。
- 2026-12-01：部署基线代码落地（改动 1-3 + 2 新文件）：
  - 后端 CORS 改为 PINDAO_CORS_ORIGINS 环境变量驱动，默认仅放行 localhost/127.0.0.1（`pindao_collector_v2/backend/main.py`）。
  - 前端新增共享模块 `vibecoding/src/lib/apiBase.ts`（API_BASE + apiUrl），reviewApi / publicCatalogApi / submissionApi / ReviewWorkbenchPage 统一引用；SubmissionAdminPanel 仅经 submissionApi 调用，无裸 /api 拼接。
  - Pages workflow Build site 步骤注入 VITE_API_BASE 仓库变量（未设置时为空，走相对路径，与现状一致）。
  - 新增 `pindao_collector_v2/Dockerfile`（python:3.12-slim + Playwright chromium + CJK 字体）与 `docker-compose.yml`（postgres:16-alpine + backend）。
  - 测试：npm run test:all 全绿（869 项）；npm run build 生产构建通过（tsc -b + vite build）。
  - 已知偏差：render/incremental 等 cjs 测试打包时 esbuild 对 import.meta.env 报空警告（非错误），apiBase.ts 已用可选链兜底，测试全通过。
- 2026-12-02：改动 6 落地（证据隔离 + 商品信息文字区入解析）：
  - 缺陷一（价格串扰）：`pindao_collector/image_collector.py` jsonld 写入从 `img_dir.parent/"jsonld.json"` 改为 `img_dir/"jsonld.json"`；图片清空逻辑保护 jsonld.json / product_info.json 不被删。
  - 缺陷二（材质尺寸全漏）：新增 `pindao_collector/product_info_extractor.py`（DOM 提取 상품정보 键值对）；`contract.py` DiscoveredProduct 加 `product_info_path` 字段；`parser.py` 加 `_load_product_info_text` 并把韩文原文注入 user prompt；`prompt.py` build_user_prompt 加 `product_info_text` 参数，PROMPT_VERSION→2026-12-02-v2；`schemas.py` ParsedProduct 加 `product_info_evidence` 字段。
  - 验证：单元测试通过（键归一化、证据隔离无串扰、prompt 注入、缺失兜底）；前端 test:all 全绿；后端 DB 测试 BLOCKED（PostgreSQL 未运行）。
  - 待办：真实采集环境回归对比表（价格 0/14→≥12/14，材质尺寸 0/14→≥10/14），由另一工具复核 diff 与对比表后报告 Muse。
- 2026-12-02：改动 5 落地（采集活动范围过滤）：
  - 新增 `pindao_collector/event_filter.py`：三档关键词匹配（kept/pending_confirmation/filtered），处理大小写/[PRE-ORDER]/韩文变体；无关键词时全收。
  - `discover.py`：发现后按关键词打 filter_status 标签，notes 记录 discovered/kept/pending/filtered 计数。
  - `runner.py`：stats 加三档计数；filtered/pending_confirmation 跳过图片下载但保留在 manifest。
  - `contract.py`：DiscoveredProduct 加 filter_status；Hints 加 discovery_keyword。
  - `submission_service.py`：accept 时 event_name 写入 task.hints；新增 `update_discovery_keyword` 重算 filter_status 与 stats（复用已下载图片）。
  - `submission_api.py` + `submission_schemas.py`：新增 `POST /api/admin/submissions/{id}/update-keyword` 端点与请求模型。
  - 前端 `submissionApi.ts`：SubmissionRecord 扩展 collection_stats 三档 + discovery_keyword；新增 updateKeyword API 方法。
  - 验证：单元测试通过（94 件模拟：14 目标全 kept、40 非 aespa 大部分 filtered、无关键词全收）；前端 test:all 全绿；后端 DB 测试 BLOCKED（PostgreSQL 未运行）。
  - 待办：受理页 UI 展示三档计数与关键词编辑框；解析入队二次确认对话框；真实环境验收 96→14。
