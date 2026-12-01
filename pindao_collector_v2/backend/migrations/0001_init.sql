-- 0001_init.sql：采集任务表（本地 PostgreSQL）
-- 每条语句单独成行结尾分号，供 backend.migrate 顺序执行
CREATE TABLE IF NOT EXISTS collection_tasks (
    id                      VARCHAR(64) PRIMARY KEY,
    source_url              TEXT NOT NULL,
    normalized_url          TEXT NOT NULL,
    dedup_key               VARCHAR(64) NOT NULL UNIQUE,
    source_type             VARCHAR(32) NOT NULL,
    submitted_by            VARCHAR(128) NOT NULL DEFAULT 'local-dev',
    confirmed_category_url  TEXT,
    hints                   JSONB,
    options                 JSONB,
    collection_status       VARCHAR(16) NOT NULL DEFAULT 'queued',
    parse_status            VARCHAR(16) NOT NULL DEFAULT 'not_started',
    error                   TEXT,
    stats                   JSONB,
    result                  JSONB,
    output_dir              TEXT,
    attempts                INTEGER NOT NULL DEFAULT 0,
    max_attempts            INTEGER NOT NULL DEFAULT 10,
    locked_by               VARCHAR(128),
    locked_at               TIMESTAMPTZ,
    heartbeat_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at              TIMESTAMPTZ,
    finished_at             TIMESTAMPTZ,
    CONSTRAINT collection_status_check CHECK (collection_status IN ('queued','collecting','completed','partial','failed')),
    CONSTRAINT parse_status_check CHECK (parse_status IN ('not_started','parsing','completed','failed'))
);
CREATE INDEX IF NOT EXISTS idx_collection_tasks_claim ON collection_tasks (collection_status, heartbeat_at, created_at);
CREATE INDEX IF NOT EXISTS idx_collection_tasks_created ON collection_tasks (created_at);
