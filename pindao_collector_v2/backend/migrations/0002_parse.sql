-- 0002_parse.sql：阶段 2 AI 解析持久化（幂等，可重复执行）
-- 不破坏采集结果：解析数据独立存表，collection_tasks.result（采集结果）只读不改。

-- 1) 扩展 collection_tasks：任务级解析汇总列（追加，可空，不影响存量）
ALTER TABLE collection_tasks ADD COLUMN IF NOT EXISTS parse_stats JSONB;
ALTER TABLE collection_tasks ADD COLUMN IF NOT EXISTS parse_error TEXT;
ALTER TABLE collection_tasks ADD COLUMN IF NOT EXISTS parse_started_at TIMESTAMPTZ;
ALTER TABLE collection_tasks ADD COLUMN IF NOT EXISTS parse_finished_at TIMESTAMPTZ;

-- 2) 放宽 parse_status 取值，增加 partial（部分商品解析失败/阻塞）
ALTER TABLE collection_tasks DROP CONSTRAINT IF EXISTS parse_status_check;
ALTER TABLE collection_tasks ADD CONSTRAINT parse_status_check
    CHECK (parse_status IN ('not_started','parsing','completed','partial','failed'));

-- 3) 单商品解析状态表：一商品一行，支持单商品重试与并发认领
CREATE TABLE IF NOT EXISTS product_parses (
    id                  VARCHAR(64) PRIMARY KEY,
    task_id             VARCHAR(64) NOT NULL REFERENCES collection_tasks(id) ON DELETE CASCADE,
    product_key         TEXT NOT NULL,
    official_product_id TEXT,
    status              VARCHAR(16) NOT NULL DEFAULT 'not_started',
    model               VARCHAR(64),
    prompt_version      VARCHAR(32),
    result              JSONB,
    error               TEXT,
    input_tokens        INTEGER NOT NULL DEFAULT 0,
    output_tokens       INTEGER NOT NULL DEFAULT 0,
    cost_estimate       DOUBLE PRECISION NOT NULL DEFAULT 0,
    attempts            INTEGER NOT NULL DEFAULT 0,
    max_attempts        INTEGER NOT NULL DEFAULT 5,
    locked_by           VARCHAR(128),
    locked_at           TIMESTAMPTZ,
    heartbeat_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at          TIMESTAMPTZ,
    finished_at         TIMESTAMPTZ,
    CONSTRAINT product_parses_status_check
        CHECK (status IN ('not_started','queued','parsing','completed','failed','blocked')),
    CONSTRAINT product_parses_task_product_unique UNIQUE (task_id, product_key)
);
CREATE INDEX IF NOT EXISTS idx_product_parses_claim
    ON product_parses (status, heartbeat_at, created_at);
CREATE INDEX IF NOT EXISTS idx_product_parses_task ON product_parses (task_id);

-- 4) 模型调用审计表：每次调用一行，用于调用量与成本记录、错误追溯
CREATE TABLE IF NOT EXISTS parse_attempts (
    id                  BIGSERIAL PRIMARY KEY,
    product_parse_id    VARCHAR(64) REFERENCES product_parses(id) ON DELETE CASCADE,
    task_id             VARCHAR(64) NOT NULL,
    product_key         TEXT NOT NULL,
    model               VARCHAR(64),
    prompt_version      VARCHAR(32),
    status              VARCHAR(16) NOT NULL,
    input_tokens        INTEGER NOT NULL DEFAULT 0,
    output_tokens       INTEGER NOT NULL DEFAULT 0,
    cost_estimate       DOUBLE PRECISION NOT NULL DEFAULT 0,
    error               TEXT,
    response_excerpt    TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT parse_attempts_status_check
        CHECK (status IN ('success','failed','blocked'))
);
CREATE INDEX IF NOT EXISTS idx_parse_attempts_task ON parse_attempts (task_id);
CREATE INDEX IF NOT EXISTS idx_parse_attempts_product ON parse_attempts (product_parse_id);
