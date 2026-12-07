# 拼到啦 · 项目状态（所有 AI 工具开工前必读，收尾必更新）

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

## 更新日志

- 2026-12-07：M1.0 基线冻结。版本核实 629ad7a 三方一致；测试存档（前端 34/34、后端导入 OK）；PROJECT_STATE 更新至 12-07 现实（后端已上线、M1 路线、D9-D12 缺陷清单）。打基线标签 `baseline-2026-12-07`。
- 2026-12-02：Cafe24 通用适配器 + 白名单扩容 + 翻译移除小修 + 审核简化 + 改动 5/6 全部落地。
- 2026-12-01：部署基线代码落地（CORS + API_BASE + Docker）。
- 2026-12-01：建立本文件与根目录协作规则。
