# 拼到啦 · 项目状态（所有 AI 工具开工前必读，收尾必更新）

## 当前状态（2026-12-01）

- 前端已上线 GitHub Pages：https://zephyrc-3to0.github.io/pindaola/（push 自动部署）。
- 部署基线代码已落地（2026-12-01）：后端 CORS 环境变量驱动、前端 API_BASE 可注入、Pages workflow 注入 VITE_API_BASE、新增 Dockerfile + docker-compose.yml。npm run test:all 全绿（869 项），生产构建通过。
- 后端线上部署待执行：服务器 docker compose up -d → 验证 /api/public/events → 前端审核台连后端 → 公网闭环截图。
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
