# 拼到啦 · 采集器与后端（阶段 1A + 1B）

`pindao_collector` 是一个**可被 FastAPI 服务层直接调用的独立 Python 采集模块**，从单活动脚本改造而来。
阶段 1B 在其上新增了**最小 FastAPI 后端 + 本地 PostgreSQL 任务持久化 + 独立 worker**（见第 12 节起）。
本阶段只做「采集器通用化 + 标准接口 + 本地后端」，**不修改 React 前端、不开发管理员页面、不连接生产数据库、不部署公网、不接入付费 AI 模型**。

> 历史脚本 `collect.py`、`catalog.json`、`README.txt`、已有 28 件商品资料（`downloaded_images_v2/` 等）**保持原样未删除**，仅不再作为正式运行的唯一数据源。

## 1. 安装

```bash
pip install playwright pillow "pydantic>=2"
playwright install chromium
```

本仓库已在 Python 3.14 / Playwright 1.65 / Pillow 13 / pydantic 2.14 下验证通过。

## 2. 目录结构

```
pindao_collector_v2/
├── run_task.py                 # CLI 入口：读 JSON 任务，调 run_collection，输出摘要 + result.json
├── pindao_collector/           # 可导入包（FastAPI 直接 import）
│   ├── __init__.py             # 导出 run_collection / CollectionRequest / CollectionResult ...
│   ├── contract.py             # 输入输出 Pydantic 模型（也是 JSON Schema 来源）
│   ├── security.py             # HTTPS / SSRF / 跳转 / 域名白名单 / 限速 / 体积限制
│   ├── task_store.py           # 本地 JSON manifest 持久化与中断恢复
│   ├── discover.py             # BFS 发现编排（贴文 → 中间跳转 → 商城 → 商品详情页）
│   ├── image_collector.py      # 详情长图下载 + 元数据（sha256/尺寸/格式/字节）+ 重试
│   ├── parser.py               # AI 解析边界 stub（1A 不接模型，显式标记 parse_not_run）
│   ├── runner.py               # 主入口 run_collection()
│   └── adapters/               # 站点适配器（可扩展）
│       ├── base.py             # BaseAdapter / DiscoveryItem / DiscoverContext / 懒加载滚动
│       ├── __init__.py         # 注册表 get_adapter(url)
│       ├── smtown.py           # SMTOWN &STORE：分类页发现（더보기 动态加载）+ #prdDetail 长图
│       ├── x_post.py           # X/Twitter 贴文：尽力提取 + 受阻时明确报告需人工补充
│       └── linktree.py         # Linktree：提取出站中间跳转链接
├── tasks/                      # 任务输入 JSON 示例（测试 A / B / X-post）
├── schemas/                    # 由 run_task.py --schema 生成的 JSON Schema
├── tests/run_tests.py          # 验收测试 A/B/X-post/C
└── output/<task_id>/           # 运行产物：manifest.json + result.json + images/<product_key>/
```

## 3. 命令行运行

```bash
# 运行一个采集任务
python run_task.py tasks/test_a_regression.json

# （重新）生成输入/输出 JSON Schema 到 schemas/
python run_task.py --schema
```

运行结束后：
- 控制台打印摘要（状态、统计、每个商品的 pid/状态/图片数/解析状态）。
- `output/<task_id>/result.json`：完整 `CollectionResult`。
- `output/<task_id>/manifest.json`：可恢复的任务状态（每采完一件商品即落盘）。
- `output/<task_id>/images/<product_key>/`：下载的图片，文件名 `01.jpg`、`02.jpg`…

> 运行需要向项目目录写 `output/`。若在受限沙箱中执行，请为 `pindao_collector_v2/` 开放文件写权限（或关闭文件沙箱）。

## 4. 作为模块被 FastAPI 调用

标准 Python 函数接口，无 HTTP、无数据库依赖：

```python
from pindao_collector import run_collection, CollectionRequest

req = CollectionRequest(
    task_id="job-20261126-001",
    source_url="https://m.smtownandstore.com/product/list_thumb.html?cate_no=3150",
    source_type="official_store_category",
    submitted_by="backend_worker",
    hints={"event_name": "WELCOME, DREAMERS"},
    options={"request_interval_ms": 400},
)
result = run_collection(req)   # -> CollectionResult
print(result.status, result.stats, len(result.products))
```

FastAPI 侧可将其放入后台任务（`BackgroundTasks` 或独立 worker），`output_root` 可注入以指向对象存储挂载点：

```python
result = run_collection(req, output_root="/mnt/collector-output")
```

## 5. 输入 / 输出 Schema

由 Pydantic 模型生成，见 `schemas/`：

- `schemas/collection_request.schema.json` — `CollectionRequest`
- `schemas/collection_result.schema.json` — `CollectionResult`
- `schemas/collection_options.schema.json` — `CollectionOptions`
- `schemas/hints.schema.json` — `Hints`

关键字段：

**输入 `CollectionRequest`**：`task_id`、`source_url`、`source_type`（official_post / official_store_category / official_product / official_notice）、`submitted_by`，可选 `confirmed_category_url`、`hints`（event_name / expected_product_names / known_detail_urls / locale）、`options`（限速、超时、体积、重试、并发等，均有默认值）。

**输出 `CollectionResult`**：`status`（collecting / completed / partial / failed）、`products[]`、`stats`、`errors[]`、`discovery_notes[]`、`output_dir`。
每件商品 `DiscoveredProduct`：`product_key`（稳定键 `source_domain|official_product_id`）、`official_product_id`、`name`、`detail_page_url`、`discovered_from`、`status`、`parse_status`、`images[]`（每张含 sha256/尺寸/格式/字节/source_url/suspected_shared）、`errors[]`。

## 6. 任务状态与中断恢复

- 任务状态：`collecting → completed / partial / failed`；商品粒度状态：`discovered → images_ok / images_missing / images_failed`。
- 每采完一件商品即写入 `manifest.json`；进程中断后**用相同 `task_id` 重跑**，已验证成功的商品（`status=images_ok` 且图片存在）会被**复用，不重新下载、不清空**，只补采失败/缺失的商品。
- 跨商品重复的图片（相同 SHA-256）被标记 `suspected_shared=True`，**保留不删除**（疑似公共素材，不做激进清理）。

## 7. 安全与资源限制（`security.py`）

- 仅允许 HTTPS；非白名单域名拒绝。
- SSRF 防护：解析目标域名，若解析到私有/保留/环回/链路本地地址则拒绝。
- 跳转深度受限（`max_redirects` / `max_depth`），跳转目标同样过安全校验。
- 下载限制：单图体积上下限、最小宽高、最小高宽比（过滤图标与横版 banner）。
- 请求限速（`request_interval_ms`）、页面/图片超时、有限重试（`max_retries`）。
- 并发上限 `concurrency`（1A 默认串行）。
- **不绕过登录、验证码或网站访问限制**；无法访问时明确写入 `discovery_notes`，不伪造结果。

## 8. AI 解析边界（阶段 1A）

采集与解析是**两个独立步骤**。本阶段：
- `parser.py` 提供可调用的 `parse_product()` 接口与数据 Schema（`parse_fields` / `fields_unable_to_confirm` / `parse_status`）。
- 当前实现为 **stub**：所有字段标记 `unable_to_confirm=True`、`parse_status="parse_not_run"`，**不加载既有人工整理的 JSON、不调用任何模型**，绝不假装实时解析。
- 后续阶段接入付费模型 API 时，只需替换 `parse_product()` 内部实现，契约不变。

## 9. 测试

```bash
python tests/run_tests.py        # 全量：A 回归 + B 无预设 + X-post 优雅降级 + C 恢复
python tests/run_tests.py C      # 只跑某一项（A / B / X / C）
```

- **测试 A（旧案例回归）**：输入 SMTOWN 官方分类页，自动发现 28 件商品，对照既有 28 件 JSON 核查 pid 集合、名称、来源链接、详情图。
- **测试 B（无预设清单）**：任务输入不含 `expected_product_names` / `known_detail_urls`，仅靠 `event_name` 线索 + 真实页面，仍发现相同 28 件。
- **测试 X-post**：贴文不可达（本环境 x.com 被 DNS 映射到 127.0.0.1，被 SSRF 正确拦截）时不崩溃、不伪造，明确报告需人工补充。
- **测试 C（异常恢复）**：模拟一件商品图片丢失并回退状态，重跑后只补采该件，其余 27 件复用（sha256 不变）。

测试日志写入 `output/test_run_log.txt`。

## 10. 当前覆盖与未覆盖的官方来源

已实现适配器（可扩展结构）：
- **SMTOWN &STORE**（`smtownandstore.com`）：真实可用——分类页商品发现 + 详情长图提取。
- **X / Twitter**（`x.com` / `twitter.com`）：仅链接发现，受阻时优雅报告；不绕过登录/验证码。
- **Linktree**（`linktr.ee`）：提取出站中间跳转链接。

**未覆盖**（发现到这些站点时会在 `discovery_notes` 报告「无站点适配器，需人工补充」，不伪造）：
- Weverse Shop / 其他 HYBE 系商城
- 其他 K-pop 官方商城（如 YG SELECT、JYP SHOP、SMTOWN 国际站 en.smtownandstore.com 的非 m 版可由现有适配器经 product_id 归一化处理，但未单独验证）
- 官方公告页（Weverse / fan café）正文解析为商品链接的能力

## 11. 后续接入 Cloudflare 的接口说明

1A 模块是纯 Python + 本地磁盘，运行在 Cloudflare Pages Functions 之外（Pages Functions 不支持 Playwright）。接入建议：
- 把 `run_collection` 放在一个独立的 Python worker（Cloudflare 之外的计算节点，或自研后端），由 FastAPI 层调度。
- 当前图片字节写入本地 `output/<task_id>/images/`；接入 CF 时，在 `image_collector.py` 下载完成处、`task_store.py` 持久化处增加一个**对象存储接口**（如 R2）：把 `ProductImage.local_path` 替换/补充为 `public_url`，manifest 只存元数据。
- 任务状态（manifest）可从本地 JSON 平滑迁移到 KV / D1：`task_store.py` 的 `load_manifest / save_manifest / product_index / product_has_verified_images` 是唯一读写边界，替换实现即可，`runner.py` 无需改动。
- 并发与限速在 `CollectionOptions` 中已参数化，多 worker 部署时按任务粒度加分布式锁即可。

---

# 阶段 1B：FastAPI 接口与采集任务持久化

## 12. 架构

```
POST/GET (127.0.0.1:8000)                独立进程
┌──────────────┐   读写   ┌────────────────────┐   轮询认领   ┌──────────────────┐
│  FastAPI API │ ───────► │ PostgreSQL         │ ◄──────────  │  worker          │
│  backend.main│          │  collection_tasks  │              │  backend.worker  │
└──────────────┘          └────────────────────┘              └────────┬─────────┘
       ▲                                                          run_collection()
       │                                                          + 心跳续租/状态回写
       └────────── 结果索引 result(JSONB) / 磁盘 manifest ◄────────┘
                                   图片仍写本地 output/<task_id>/images/
```

- API 进程只做 DB 读写，**立即返回任务 ID**，长耗时采集由独立 worker 执行（不使用 BackgroundTasks）。
- worker 通过 `SELECT … FOR UPDATE SKIP LOCKED` 原子认领，**同一任务不会被多个 worker 重复执行**。
- 采集期间心跳续租；worker/API 崩溃或重启后，心跳过期的 `collecting` 任务会被自动回收重跑，
  `run_collection` 基于 manifest 断点续采，**已下载图片不重下、不清空**。

## 13. API 路由（OpenAPI：`/docs`、`/openapi.json`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查（含 DB 连通） |
| POST | `/api/collection-tasks` | 提交采集任务，201 + 任务 ID；同一官方链接（规范化后）重复提交返回 200 + `deduplicated:true` 并复用原任务 |
| GET | `/api/collection-tasks/{taskId}` | 查询任务状态（collection_status / parse_status / stats / error / attempts） |
| GET | `/api/collection-tasks/{taskId}/result` | 获取 `CollectionResult`（商品清单、图片 sha256/尺寸/字节/来源 URL、discovery_notes）；未就绪返回 409 |
| POST | `/api/collection-tasks/{taskId}/retry` | 失败/部分完成任务重新入队；可在 body 中补充 `confirmed_category_url` 与 `hints`；**保留磁盘文件与旧结果** |

请求/响应复用 1A 契约：`CreateTaskRequest` 与 `CollectionRequest` 同构（task_id 由服务端生成），
结果直接返回 `CollectionResult`，无重复定义。

**状态机**：`collection_status = queued → collecting → completed / partial / failed`；
`parse_status = not_started / parsing / completed / failed`，**采集完成绝不会改写解析状态**。

## 14. PostgreSQL 数据模型与迁移

表 `collection_tasks`（[backend/migrations/0001_init.sql](backend/migrations/0001_init.sql)）：

- 请求：`source_url`（原始）、`normalized_url`（规范化）、`dedup_key`（唯一，sha256(source_type|normalized_url)）、`source_type`、`submitted_by`、`confirmed_category_url`、`hints/options`(JSONB)
- 状态：`collection_status`、`parse_status`（DB CHECK 约束）
- 结果：`result`(JSONB)、`stats`(JSONB)、`error`、`output_dir`
- 执行：`attempts`、`max_attempts`、`locked_by/locked_at/heartbeat_at`（租约）、`created_at/updated_at/started_at/finished_at`

URL 规范化（[backend/urlnorm.py](backend/urlnorm.py)）：剥离 fragment 与 utm/fbclid 等追踪参数、查询参数排序，
**保留 cate_no 等业务参数**（cate_no 不同 → 不同任务）。

迁移执行：`python -m backend.migrate`（按版本顺序应用 `backend/migrations/*.sql`，记录 `schema_migrations`，幂等；API 启动时也会自动执行）。

## 15. worker 入口

```bash
python -m backend.supervisor   # 推荐：采集 + AI 解析自动衔接（单进程轮询）
python -m backend.worker       # 仅采集（独立进程）
python -m backend.parse_worker # 仅解析（独立进程）
```

`backend.supervisor` 复用既有 worker 的认领/租约/幂等机制：采集成功后自动为
`not_started` 的任务入队解析，不自动创建审核任务、不自动批准、不自动发布。
商品数超过 `PINDAO_AUTO_PARSE_MAX_PRODUCTS`（默认 3）时跳过并写明原因，由管理员手动触发；
`PINDAO_AUTO_PARSE=0` 可整体暂停自动解析。已完成/进行中的商品不会被重复入队或重复消耗模型额度。

本机若没有 Playwright 的 `chrome-headless-shell`，用 `PINDAO_COLLECTION_HEADLESS=0` 改为有头 Chromium；
若 Playwright 报缺少 Node.js，设置 `PLAYWRIGHT_NODEJS_PATH` 指向本机 node.exe。

编程式单次执行（测试/调试）：`backend.worker.run_once(engine, settings, worker_id)`。

## 16. 本地启动步骤

```bash
pip install -r requirements.txt
playwright install chromium

# 1) 本地 PostgreSQL（无密码 trust，仅 127.0.0.1:55432）
#    可用任意本机 PG；本仓库提供 conda-forge 便携方案：
conda create -y -n pindao-pg -c conda-forge --no-default-packages postgresql=16
python -m backend.localdb start     # 自动 initdb + 启动 + 建 pindao 库（PINDAO_PG_BIN 可指定二进制目录）

# 2) 迁移 + 启动 API（仅本地）
python -m backend.migrate
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000

# 3) 另开终端启动自动流水线（采集完成自动衔接 AI 解析）
python -m backend.supervisor
```

投稿状态由真实任务推导（`accepted → collecting → parsing → ready_for_review → published`，
异常为 `failed`）；前端只轮询真实接口，不用计时器模拟。管理员仍可在「活动收录管理」中
暂停/重试单个任务。

主要环境变量（**不写死任何密码/密钥**）：
`PINDAO_DATABASE_URL`（默认本机 trust 库）、`PINDAO_OUTPUT_ROOT`、`PINDAO_WORKER_ID`、
`PINDAO_POLL_INTERVAL`、`PINDAO_LEASE_SECONDS`（崩溃回收阈值，默认 120s）、
`PINDAO_HEARTBEAT_INTERVAL`、`PINDAO_MAX_ATTEMPTS`、`PINDAO_MAX_ACTIVE_TASKS`（限流 429）、
`PINDAO_BIND_HOST`（默认 127.0.0.1）。

## 17. 阶段 1B 测试

```bash
python tests/test_backend.py     # 45 项断言，含真实采集与独立模拟异常
```

- 真实：worker 采集 SMTOWN 28 件并入库；失败续采（27 件复用）；X 受阻记录 SSRF 原因、补充确认链接后回退成功。
- 模拟异常：崩溃租约回收、采集器抛错记录原因、双 worker 并发只执行一次。
- 持久化：新应用实例与独立 OS 进程均可读取历史任务。
- 日志：`output/backend_test/test_backend_log.txt`（测试使用独立 `pindao_test` 库，不影响开发数据）。

## 18. 安全（1B）

- 仅绑定 127.0.0.1，不开放匿名公网采集。
- 提交期：HTTPS + 域名白名单 + 字面量私有地址校验（免 DNS）；worker 采集前再执行完整 DNS 级 SSRF 与跳转校验。
- 限流：`PINDAO_MAX_ACTIVE_TASKS`（超出 429）、`max_attempts`（超出禁止重试）、采集选项限制超时/体积/并发。
- 认证边界：`backend.main.get_principal` 依赖占位，未来替换为真实用户认证与服务端权限校验，路由无需改动。
- 数据库连接串全部来自环境变量，源码无密码/密钥。

## 19. 下一阶段接口说明（AI 解析 / Cloudflare）

- **AI 解析**：以 `parse_status` 状态机接入独立解析 worker（`not_started → parsing → completed/failed`），
  读取 `collection_tasks.result` 中的商品与图片证据，调用 `pindao_collector.parser.parse_product` 的真实实现替换 stub；
  采集 worker 与该状态完全解耦，解析结果可写回 `result.products[].parse_fields` 或新增 parse 结果表。
- **Cloudflare**：图片上 R2——在 `image_collector.py` 下载完成处与 `task_store.py` 持久化处增加对象存储接口，
  `ProductImage.public_url` 替代本地路径；任务状态可自 PostgreSQL 平滑承载到 D1/KV（`task_store`/`models` 为边界）；
  采集与解析 worker 必须运行在 Pages Functions 之外（Playwright 限制），由 FastAPI 层调度。

---

# 阶段 2：AI 商品信息结构化解析

在阶段 1A/1B 之上新增**独立 AI 解析模块** `pindao_parser/`，从已采集的商品标题 + 详情长图中调用可配置的多模态模型，提取结构化字段，并为每个字段保留可追溯证据。**不修改 React 前端、不开发管理员页面、不连接生产、不重新开发采集/图片下载逻辑、不把 28 件人工整理 JSON 当作运行时解析结果。**

## 20. 架构

```
已完成采集任务 (collection_status=completed)
        │  POST /api/collection-tasks/{id}/parse
        ▼
  product_parses 表（单商品粒度：queued/parsing/completed/failed/blocked）
        │  SELECT … FOR UPDATE SKIP LOCKED         独立进程
        ▼                                        ┌──────────────────────────┐
  backend.parse_worker ──调用──► pindao_parser   │ prepare_tiles → model   │
        │                          │             │ → validate              │
        │                          ▼             └──────────────────────────┘
        │                   ModelClient (OpenAI 兼容 / Stub 测试替身)
        ▼
  回写 product_parses.result + parse_attempts（模型版本/提示词版本/token/成本/错误）
  + collection_tasks.parse_* 汇总列（绝不触碰 collection_tasks.result）
```

- 采集与解析状态完全独立：`collection_status` 与 `parse_status` 分离；**解析失败/阻塞不清空采集结果**。
- 模型调用在服务端，密钥仅来自环境变量；未配置时 worker 把商品标记 `blocked`，**绝不伪造解析成功**。
- 单商品粒度重试：`POST .../parse/products/{product_key}/retry` 把对应行重置为 queued；`{"force": true}` 全量重解析。
- 防并发：`SKIP LOCKED` 认领 + 心跳租约；崩溃后心跳过期的 parsing 行可被回收重跑。
- 成本控制：`PINDAO_PARSE_MAX_COST`（美元，0=不限），累计估算成本超阈值后剩余商品 `blocked`。

## 21. 解析输入 / 输出 Schema（[pindao_parser/schemas.py](pindao_parser/schemas.py)）

**输入**（来自阶段 1B 采集结果，确定性带入，不依赖模型）：
`official_product_id`、`product_key`、`name`、`detail_page_url`、`detail_note`、`images[]`（每张含 `local_path` / `sha256` / `source_url` / `status`）。

**输出** `ParsedProduct`：每件商品 8 个字段，每个字段都是 `ParseField`：
```jsonc
{
  "value": "PHOTO SET",        // 提取结果；未知为 null，不猜测
  "source": "image:1",          // 来源：page_text / image:N / image:N,image:M
  "evidence": "PHOTO SET",      // 支持该字段的原始证据片段
  "confidence": 0.95,           // 模型自报（不代表真实准确率，不能作免审依据）
  "verification_status": "confirmed",  // pending_review / confirmed / conflict
  "field_errors": []            // 确定性校验发现的字段级错误
}
```
8 字段白名单 `PARSE_FIELDS`：`name`、`price_krw`、`package_contents`（`[{item, quantity}]`）、`shown_variants`、`random_attribute`、`selection_rule`、`material_size_spec`、`detail_image_refs`（关联到真实采集图片的图块序号）。元数据：`model`、`prompt_version`、`input_tokens/output_tokens`、`cost_estimate`、`raw_response_excerpt`、`validation_errors`、`overall_status`。

**三种互相独立的状态（不得互相冒充）**：
- 字段级 `machine_check_status`（确定性校验：`passed`/`failed`/`not_applicable`）与 `human_review_status`（人工审核：`pending`/`approved`/`rejected`，解析阶段恒为 `pending`）。
- 商品级 `model_status`（`parsed`/`empty`/`invalid`/`blocked`）、`machine_check_status`（`passed`/`partial`/`failed` 聚合）、`human_review_status`。
- 模型自报 `confidence` 再高、Schema 校验通过，**都不会**把 `human_review_status` 变为 `approved`。
- HTML 结构化证据注入后若追加了字段错误，会同步把字段与商品级 `machine_check_status` 置为 `failed`，不会停留在 `passed`；审核工作台通过 `/api/review/...` 返回的 `ai_quality` 展示这些错误。

**图片追溯元数据**：`tile_manifest`（每个图块 → 原图 ID `source_image_index` + 裁切位置 `crop`{x,y,w,h,original_width,original_height} + sha256）、`image_coverage`（`complete`/`sent_tiles`/`planned_tiles`/`uncovered`）、`image_warnings`。

**明确不提取**：代购人民币报价、代购平台限购、代购赠品及运费、车主拼车售价、车主开放位置与成团规则。

## 22. 确定性校验（[pindao_parser/validator.py](pindao_parser/validator.py)）

AI 输出后必经程序校验，失败不丢弃结果而是标记 `conflict` + `field_errors` 交人工审核：
- 顶层 JSON / Pydantic 校验；未知字段忽略不采用。
- `price_krw` 必须为合法整数或 null（`"6,000원"` → `6000`，`"abc"` → null + conflict）。
- `detail_image_refs` 序号必须对应有 sha256 的真实已下载图片，否则丢弃并 conflict。
  - 该字段是追溯元数据：模型直接返回裸数组（`[1,2]`）或 JSON 字符串数组时自动包装为字段对象；
  - 字段缺失/类型不可用时，若采集清单存在真实图块，则确定性恢复为已送入模型的图块序号（`source=collection_manifest`，并写入 `image_warnings` 说明），不伪装成模型声明；
  - 无图块清单可恢复时保留 `field is not an object` 明确错误。
- 套装 `quantity` 非空但字段无 evidence → conflict（不允许无来源猜测数量）。
- 不允许把「展示六位成员」解释为「可指定成员购买」；不允许把「六款随机」解释为「购买保证集齐」。
- 任务级：同一 `official_product_id` 不得重复。

校验失败只设置字段/商品级 `machine_check_status`，**不会**自动置 `human_review_status=approved`。

## 22b. 图片预处理：分段裁切（[pindao_parser/image_prep.py](pindao_parser/image_prep.py)）

阶段 1B 采集的详情长图为 720 宽、最高 4000+ 像素（长宽比可达 5.7）。整体按「最长边 1024」缩放会把宽度压到约 178px，规格文字不可读。因此改为 **纵向分段裁切**：

- **保留原始图片**：不修改、不覆盖采集到的原图，仅在内存中切片。
- **不整体压扁**：保持原始宽度（必要时仅做上限 1600 宽 / 下限 720 宽的内存缩放），保证规格文字可读。
- **每块可追溯**：记录 `source_image_index`（原图 ID）与 `crop`（原图像素坐标裁切位置），随结果持久化到 `tile_manifest`。
- **重叠切片**：默认块高 1100px、重叠 120px，避免规格行被切断；末尾过短碎片并入上一块。
- **预算与不静默丢弃**：全局 `max_tiles`（默认 10）预算；超预算时先增大块高合并，若仍超出则**显式登记未送入的裁切区域**（`image_coverage.uncovered`）+ 告警 + `image_coverage.complete=false`，并把结果升级为需人工复核——绝不静默丢弃关键规格。
- 相关环境变量：`PINDAO_PARSE_MAX_SOURCE_IMAGES`(4)、`PINDAO_PARSE_MAX_TILES`(10)、`PINDAO_PARSE_TILE_HEIGHT`(1100)、`PINDAO_PARSE_TILE_OVERLAP`(120)、`PINDAO_PARSE_TILE_MAX_WIDTH`(1600)、`PINDAO_PARSE_TILE_MIN_WIDTH`(720)、`PINDAO_PARSE_TILE_MAX_HEIGHT`(1800)。`PINDAO_PARSE_IMAGE_LONG_SIDE`/`PINDAO_PARSE_MAX_IMAGES` 仅为旧路径兼容保留。

## 23. 模型调用与配置（[pindao_parser/model_client.py](pindao_parser/model_client.py)）

`ModelClient` 抽象：
- `OpenAIClient`：任意 OpenAI 兼容 Chat Completions（`response_format=json_object`，图片以 `image_url` 传入），支持 `OPENAI_BASE_URL` 指向 DeepSeek / 本地 vLLM / Together 等。
- `StubClient`：测试替身，返回预设响应或抛预设异常，绝不访问网络；`PINDAO_LLM_USE_STUB=1` 或 `force_stub=True` 启用。
- `get_model_client()`：未配置密钥 → 抛 `ModelNotConfigured`（worker 标记 blocked，不伪造成功）。

环境变量（**不写死密钥**）：
`OPENAI_API_KEY` / `PINDAO_LLM_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL`/`PINDAO_LLM_MODEL`（默认 gpt-4o）、
`PINDAO_LLM_TIMEOUT`、`PINDAO_LLM_MAX_TOKENS`、`PINDAO_LLM_TEMPERATURE`、`PINDAO_LLM_MAX_RETRIES`、`PINDAO_LLM_IMAGE_DETAIL`、
`PINDAO_LLM_PRICE_IN` / `PINDAO_LLM_PRICE_OUT`（美元/百万 token，仅本地成本估算）。

解析相关：`PINDAO_PARSE_TIMEOUT`、`PINDAO_PARSE_MIN_INTERVAL`、`PINDAO_PARSE_MAX_ATTEMPTS`、`PINDAO_PARSE_MAX_COST`（0=不限）、`PINDAO_PARSE_LEASE_SECONDS`、`PINDAO_PARSE_HEARTBEAT_INTERVAL`、`PINDAO_PARSE_POLL_INTERVAL`；图片分段裁切参数见 §22b。

## 24. API 与解析 worker 接入

新增 4 条路由（OpenAPI 见 `/docs`）：
| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/collection-tasks/{taskId}/parse` | 采集完成后触发解析；body `{"force": true}` 全量重解析；幂等（已完成不重复入队） |
| POST | `/api/collection-tasks/{taskId}/parse/products/{productKey}/retry` | 单商品重试（重置为 queued，attempts 自增） |
| GET | `/api/collection-tasks/{taskId}/parse` | 任务解析汇总（各状态计数、token、成本、每件 product 摘要） |
| GET | `/api/collection-tasks/{taskId}/parse/products/{productKey}` | 单商品解析结果 + `attempt_log`（每次调用的模型/状态/token/成本/错误/响应片段） |

启动解析 worker（独立进程，与采集 worker 分开）：
```bash
python -m backend.parse_worker
```

数据模型（[backend/migrations/0002_parse.sql](backend/migrations/0002_parse.sql)）：
- `collection_tasks` 增 `parse_stats` / `parse_error` / `parse_started_at` / `parse_finished_at`（ORM 见 [backend/models.py](backend/models.py)）；`parse_status` 取值扩展含 `partial`。
- `product_parses`：单商品解析行（status / attempts / result JSONB / token / cost / error / 租约字段）。
- `parse_attempts`：每次模型调用审计（status / model / prompt_version / token / cost_estimate / error / response_excerpt）。

## 25. 阶段 2 测试

```bash
python tests/test_parse.py             # 主套件：验证器 + tiling + 严格准确率 + Test B/C + Test A(条件)，共 113 项断言
python tests/test_parse_real_sample.py # 补充验收：3 件商品真实模型小样本 + 图片预处理检查（无密钥 BLOCKED）
```

- **Section T（图片分段裁切 + 三态分离）**：对 3 件真实商品断言长图被切成多块、覆盖率完整、每块记录原图 ID + 裁切位置、宽度不被压扁；`max_tiles` 预算触发时 `coverage.complete=false` + uncovered 非空 + 显式告警（证明不静默丢弃）；并断言 confidence=0.99 时 `human_review_status` 仍为 `pending`。
- **Section S（严格准确率）**：套装组成按「组件名称 + 数量」逐项匹配；数量差 1 或多出组件都**不再判为完全正确**；四分类（完全正确/部分正确/错误/无法判断）；准确率与覆盖率分开统计；未人工核实的参考字段不计入分母。
- **Test A（固定案例，条件执行）**：当且仅当设置了 `OPENAI_API_KEY`/`PINDAO_LLM_API_KEY` 时，对 NCT DREAM 28 件商品执行**真实模型解析**（复用已采集 manifest，不重新采集），按人工核实分母计算四分类准确率与覆盖率，结果写入 `output/parse_test/`。**未配置密钥时清晰标记 BLOCKED，不伪造准确率**；仍会用 StubClient 在真实 28 件采集数据上跑通管线（结果标注 STUB，仅作管线与图片加载验证）。
- **Test B（新商品）**：对不在 28 件参考中的商品（`official_product_id` 全新）独立解析，证明没有把参考数据硬编码进运行时。
- **Test C（异常）**：图片不可读（跳过 + 告警，不中断）、文本缺失、模型超时（`ModelCallError` → failed + 可重试恢复）、非法 JSON（`InvalidModelOutput` → failed）、字段冲突（仍 completed，标记 conflict 交人工审核）、重复触发幂等、单商品重试（attempts 自增）、模型未配置 → blocked（不伪造成功）、成本上限 → 后续 blocked、`SKIP LOCKED` 并发认领、解析失败不清空采集结果、未完成采集触发 → 409。

**补充验收（真实模型小样本，`tests/test_parse_real_sample.py`）**：只解析 `PHOTO SET(29726)`、`RANDOM TRADING CARD A ver.(29727)`、`RANDOM TIN CASE KEYRING(29749)` 三件真实商品。
- 无论有无密钥都先执行**图片预处理检查**，输出 `output/parse_test/real_sample/preprocess_report.json`（图块清单：原图 ID + 裁切位置）。
- 有密钥：真实模型解析 → `raw_results_real.json`（含模型/提示词版本）、`accuracy_report.md/json`（对照人工核实字段）、`error_table.md`（字段级错误 + 归因：图片预处理/提示词/模型能力）、`cost_record.json`（真实 token 与成本估算）。**参考 JSON 仅用于评估，不作为模型输入**。
- 无密钥：**BLOCKED**，3 件商品在库内均为 `blocked`，**绝不注入 Stub 冒充**；写出 `BLOCKED.md`。

## 26. 已知限制与风险

- 真实模型 Test A 与小样本验收当前因**未配置真实模型 API 密钥**处于 BLOCKED；配置 `OPENAI_API_KEY` 后重跑 `python tests/test_parse_real_sample.py`（3 件）或 `python tests/test_parse.py`（28 件）即可生成真实结果与准确率。
- `cost_estimate` 为本地按 token 单价估算，**不代表真实账单**；真实成本以模型供应商账单为准。图块数量会显著影响 token（当前 3 件商品约 4/4/6 块）。
- 提示词与反幻觉规则可能需要基于真实模型输出调优；`accuracy.diagnose_error` 的归因是启发式排查辅助，最终归因仍需人工查看图块与原始输出。
- 字段级 `confidence` 为模型自报，**不得直接作为免人工审核依据**；`human_review_status` 恒从 `pending` 开始，需人工确认。
- 图块超出 `max_tiles` 预算时结果为「覆盖不完整」，会显式标记并要求人工复核，而非静默丢弃。

---

# 阶段 3：管理员审核与 AI 纠错反馈闭环

在阶段 2.5 的真实 AI 解析结果之上，建立**人工审核 → 发布版本 → 纠错数据集**闭环。
本阶段只做本地数据状态与工作台，**不接入活动广场、不部署公网、不训练/微调模型**。

## 27. 三层数据模型

| 层 | 存储 | 可写性 |
|---|---|---|
| ① 原始证据 | `collection_tasks.result`（图片、页面 URL、sha256）、`result.html_evidence`（JSON-LD） | 只读，由采集流程写入 |
| ② AI 原始解析 | `product_parses.result`；审核侧 `product_review_drafts.ai_snapshot`（首次快照） | 不可被审核覆盖；重新解析只更新 `latest_ai_*` |
| ③ 人工审核稿 | `product_review_drafts.draft / field_states` | 可编辑，是唯一发布来源 |

迁移：[backend/migrations/0003_review.sql](backend/migrations/0003_review.sql)（幂等，仅新增表，不改历史数据）。

新增表：
- `review_tasks`：活动审核任务（`pending → in_review → approved / rejected`，`published` 为发布后状态）。
- `product_review_drafts`：单商品审核草稿（`pending → in_review → approved / rejected`）；含 `ai_snapshot`（不变）、`latest_ai_result`（随重新解析更新，仅参考）、`draft`、`field_states`、`conflicts`、`html_evidence`。
- `field_revisions`：追加式字段修订/确认/无法核实记录（`action ∈ confirm|revise|unverifiable`），含 `ai_original_value`、`previous_value`、`revised_value`、`correction_reason`、`correction_category`、`evidence_reference`、`reviewer_id`、`model`、`prompt_version`。
- `review_audit_logs`：管理员操作审计（追加式）。
- `published_products`：发布版本快照（`(product_key, version)` 唯一，版本只增；取消发布只改 `status`，历史保留）。

## 28. 审核状态机与发布门禁

```
review_task:  pending → in_review → approved → published
                    └────────────→ rejected        └─(unpublish)→ approved

product_draft: pending → in_review → approved / rejected
```

门禁规则（服务端强制，前端不参与判定）：
1. 商品批准前，**高风险字段**（`random_attribute` / `selection_rule` / `shown_variants`）必须已有 `confirm` / `revise` / `unverifiable` 记录，否则 409 并列出未处理字段。
2. 活动批准前，该活动下**全部商品**必须 `approved`。
3. 发布前活动必须是 `approved`，且再次校验高风险字段无 `pending`。
4. 发布只读取人工审核稿（`draft`），`source=human_reviewed_draft`；`unknown_fields` 显式记录无法核实的字段，不暗示已确认。
5. 取消发布只把发布记录置 `unpublished`，不删除版本行。

## 29. 审核 API（全部需要 `X-Admin-Token` 服务端鉴权）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/review/meta` | 审核字段白名单、高风险字段、纠错分类、`dev_mode` |
| GET | `/api/review/tasks` | 待审核活动列表（含待审/已审计数、发布版本） |
| POST | `/api/review/tasks` | 由已完成采集任务创建审核任务（幂等，重复返回同一 ID） |
| GET | `/api/review/tasks/{rid}` | 活动详情 + 商品列表 + 审核状态 |
| GET | `/api/review/tasks/{rid}/products/{pk}` | 原始证据 + AI 快照 + 最新 AI + 人工稿 + 冲突 + 修订历史 |
| POST | `/api/review/tasks/{rid}/products/{pk}/fields` | 保存字段确认 / 修订 / 无法核实（追加写入 `field_revisions`） |
| POST | `/api/review/tasks/{rid}/products/{pk}/approve\|reject` | 单商品通过 / 驳回 |
| POST | `/api/review/tasks/{rid}/approve\|reject` | 活动通过 / 驳回 |
| POST | `/api/review/tasks/{rid}/publish\|unpublish` | 发布 / 取消发布 |
| GET | `/api/review/tasks/{rid}/history` | 审计日志 |
| GET | `/api/review/tasks/{rid}/published` | 该活动发布版本 |
| GET | `/api/review/published` | 全部发布版本 |
| GET | `/api/review/corrections/export` | 导出纠错数据集（JSON，可带 `review_task_id` 过滤） |
| GET | `/api/review/tasks/{rid}/products/{pk}/images/{index}` | 只读返回官方详情原图（限制在 `output_root` 内） |

鉴权：[backend/auth.py](backend/auth.py)。未设置 `PINDAO_ADMIN_TOKEN` 时使用本地开发令牌
`dev-admin-token-local-only`，并在 `/api/review/meta` 标记 `dev_mode=true`；生产必须设置环境变量覆盖，
**不得把开发态鉴权用于公网**。前端 `adminMode`、`switchUser`、隐藏按钮均不构成权限。

## 30. 管理员审核工作台（React）

路由 `/admin/review`（[src/pages/ReviewWorkbenchPage.tsx](../vibecoding/src/pages/ReviewWorkbenchPage.tsx)，API 客户端 [src/lib/reviewApi.ts](../vibecoding/src/lib/reviewApi.ts)）。

- 左侧：官方商品页链接、官方详情原图（可点击放大滚动查看）、JSON-LD 原始证据、AI 证据片段。
- 右侧：AI 原值、当前人工审核稿、字段审核状态、冲突与风险提示、字段编辑（值 + 纠错分类 + 原因 + 证据引用）、商品/活动批准与驳回、发布/取消发布、修订与审计历史、纠错数据集导出。
- 机器校验结论（`machine_check_status`）**不会**自动变成人工审核通过；所有 AI 草稿初始 `pending`。
- 本地开发通过 Vite 代理 `/api → http://127.0.0.1:8000`；后端同时仅对 `localhost/127.0.0.1` 开放 CORS。

## 31. 纠错数据集

`GET /api/review/corrections/export` 输出所有 `revise` / `unverifiable` 记录，字段：
`review_task_id`、`product_key`、`field_name`、`action`、`ai_original_value`、`previous_value`、
`revised_value`、`correction_reason`、`correction_category`（`name_error` / `price_error` / `package_error` /
`variant_error` / `random_misjudge` / `selection_rule_unsupported` / `evidence_missing` / `other`）、
`evidence_reference`、`reviewer_id`、`model`、`prompt_version`、`created_at`。
仅积累数据，**不自动训练、不自动改 Prompt、不入向量库**。

## 32. 阶段 3 测试

服务层（真实 PostgreSQL 与真实 PHOTO SET 解析结果）覆盖 14 组断言：迁移建表、草稿来自真实 DB、
字段修订、二次修订保留完整历史、高风险未处理禁止批准、活动未批准禁止发布、发布生成独立版本、
AI 快照不被覆盖、取消发布保留历史、纠错导出、重新解析不覆盖人工稿。

HTTP 层覆盖：无令牌/错误令牌 401、正确令牌 200、幂等创建、商品详情与证据、官方图片 FileResponse、
审计历史、纠错导出、服务重启后记录仍在、真实 ModelScope 重新解析不覆盖人工稿。

回归：`python tests/test_parse.py`（阶段 2，113 断言）、`python tests/test_backend.py`（阶段 1B）、
`python tests/run_tests.py`（阶段 1A）、前端 `npm run test:ia` / `npm run test:render`。

## 33. 阶段 3 已知限制与风险

- 审核工作台尚未接入活动广场（阶段 4）：`published_products` 是后台数据状态，**不代表已面向真实用户发布**。
- 本地开发令牌仅用于本机；公网部署前必须设置 `PINDAO_ADMIN_TOKEN` 并接入真实管理员身份体系。
- 图片访问依赖本地 `output_root`，未上对象存储；跨机部署需替换为 R2/OSS 预签名 URL。
- `latest_ai_result` 仅反映最近一次解析，未做差异可视化版本对比（当前以 `ai_changed_since_snapshot` 提示）。
- 纠错数据尚未提供模型训练管线（本阶段明确不做）。

---

# 阶段 4：AI 审核活动接入拼车广场

将管理员审核通过并发布的活动、商品，动态接入现有拼到啦拼车广场。

## 34. 公开只读目录 API

新增 `/api/public/*`（**不需要管理员令牌**，但只读已发布版本）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/public/events` | 已发布活动列表 |
| GET | `/api/public/events/{event_id}` | 活动详情（含商品列表） |
| GET | `/api/public/events/{event_id}/products/{product_key}` | 单商品详情 |
| GET | `/api/public/events/{event_id}/products/{product_key}/images/{index}` | 官方详情图 |

**安全边界**：
- 只返回 `published_products.status='published'` 的最新版本。
- 不暴露：管理员审计、AI 原始草稿、本地文件路径、内部 ID 之外的隐私信息。
- 图片通过 URL 访问，服务端内部从 `collection_tasks.result` 读取 `local_path`。
- 取消发布后，公开 API 立即不再返回该活动。

## 35. 前端数据合并

**原则**：不修改现有种子数据，只追加新团体/活动/商品。

- 新增 `src/lib/publicCatalogApi.ts`：公开目录 API 客户端。
- 新增 `src/lib/publishedCatalog.ts`：把已发布目录转换为 AppData 的 groups/events/eventProducts。
- 修改 `src/store.tsx`：mount 时拉取已发布目录并合并（去重：同 ID 替换）。
- AI 审核活动使用固定团体 ID `ai-reviewed`，与种子团体区分。

**价格分离**：
- `EventProduct.price`：车主拼车售价（元），演示默认按汇率换算（15000 KRW ≈ 75 元）。
- `EventProduct.officialPriceKrw`：官方韩元参考价（严格分离，UI 分开显示）。
- 创建拼车时，AI 审核商品显示"车主拼车售价"输入框，车主可自行修改。

## 36. 商品详情弹窗

新增 `src/components/ProductDetailModal.tsx`，两个标签：
- **商品信息**：官方名称、官方 KRW 参考价、套装组成、展示款式、随机属性、选择规则、未核实字段。
- **官方详情图**：真实采集的官方长图，支持滚动和放大。

挂载在 `EventSquarePage`，仅对 `source='ai-reviewed'` 的商品启用。

## 37. 车主发起拼车

- AI 审核商品在创建拼车页显示"车主拼车售价（元/件）"输入框。
- 官方参考价（KRW）与车主售价（元）分开显示。
- 车主可自行修改拼车价格，不影响官方参考价。
- 保留现有普通拼邮、凑套等模式。

## 38. 取消发布与历史兼容

- 管理员取消发布后，公开 API 立即不再返回该活动（新用户无法创建新拼车）。
- 已创建的拼车、订单、规则快照保留（本地 localStorage）。
- 重新发布时使用递增版本号。

## 39. 数据源边界

- **共享官方活动商品目录**：来自 PostgreSQL（已发布版本）。
- **本地演示拼车交易数据**：localStorage（已有业务数据）。
- UI 明确标注"AI 审核发布"与"演示数据"，不混淆两者。

## 40. 阶段 4 测试

- 公开 API：活动列表、活动详情、商品详情、图片访问（无需令牌）。
- 前端：活动显示、商品详情弹窗（两标签）、车主自定义价格、创建拼车。
- 取消发布后公开 API 返回 0。
- 鉴权边界：公开 API 无需令牌，审核 API 需要令牌。
- 回归：阶段 3 test_review.py（36/36）、前端 test:ia（120/120）、test:render（24/24）、build 成功。

## 41. 阶段 4 已知限制与风险

- 公开 API 无速率限制，生产环境需加 CDN / 限流。
- 图片仍依赖本地 `output_root`，跨机部署需对象存储。
- 前端 store 只在 mount 时拉取一次目录，取消发布后需刷新页面才能看到活动消失。
- 车主自定义价格仅对 AI 审核商品开放，种子商品价格仍来自目录。
- 未接入真实支付、物流、跨用户交易（本阶段仅演示）。



