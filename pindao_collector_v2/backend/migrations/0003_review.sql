-- 0003_review.sql：阶段 3 管理员审核与 AI 纠错反馈闭环（幂等，可重复执行）
-- 原则：原始证据集合（collection_tasks.result / product_parses.result）只读；本文件只新增表。
-- 三层数据：① 原始证据（只读，复用 0001/0002）② AI 原始解析快照（ai_snapshot 不可变）
--           ③ 人工审核稿（draft，可编辑，作为发布来源）

-- 1) 活动审核任务：一个采集任务对应一个审核任务
CREATE TABLE IF NOT EXISTS review_tasks (
    id                  VARCHAR(64) PRIMARY KEY,
    collection_task_id  VARCHAR(64) NOT NULL REFERENCES collection_tasks(id) ON DELETE CASCADE,
    title               TEXT,
    status              VARCHAR(16) NOT NULL DEFAULT 'pending',
    reviewer_id         VARCHAR(128),
    reject_reason       TEXT,
    approved_at         TIMESTAMPTZ,
    rejected_at         TIMESTAMPTZ,
    published_version   INTEGER,
    published_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT review_tasks_status_check
        CHECK (status IN ('pending','in_review','approved','rejected','published'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_tasks_collection
    ON review_tasks (collection_task_id);

-- 2) 商品审核草稿：一商品一行；ai_snapshot 为首次 AI 快照（不可变），draft 为人工审核稿
CREATE TABLE IF NOT EXISTS product_review_drafts (
    id                  VARCHAR(64) PRIMARY KEY,
    review_task_id      VARCHAR(64) NOT NULL REFERENCES review_tasks(id) ON DELETE CASCADE,
    task_id             VARCHAR(64) NOT NULL,
    product_key         TEXT NOT NULL,
    official_product_id TEXT,
    status              VARCHAR(16) NOT NULL DEFAULT 'pending',
    ai_snapshot         JSONB,
    ai_model            VARCHAR(64),
    ai_prompt_version   VARCHAR(32),
    latest_ai_result    JSONB,
    latest_ai_model     VARCHAR(64),
    latest_ai_at        TIMESTAMPTZ,
    draft               JSONB NOT NULL DEFAULT '{}'::jsonb,
    field_states        JSONB NOT NULL DEFAULT '{}'::jsonb,
    conflicts           JSONB,
    html_evidence       JSONB,
    approved_at         TIMESTAMPTZ,
    approved_by         VARCHAR(128),
    rejected_at         TIMESTAMPTZ,
    reject_reason       TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT product_review_drafts_status_check
        CHECK (status IN ('pending','in_review','approved','rejected')),
    CONSTRAINT product_review_drafts_unique UNIQUE (review_task_id, product_key)
);
CREATE INDEX IF NOT EXISTS idx_product_review_drafts_task
    ON product_review_drafts (review_task_id);

-- 3) 字段修订/确认记录（追加式，永不更新或删除历史）
CREATE TABLE IF NOT EXISTS field_revisions (
    id                  BIGSERIAL PRIMARY KEY,
    review_task_id      VARCHAR(64) NOT NULL,
    product_key         TEXT NOT NULL,
    field_name          VARCHAR(64) NOT NULL,
    action              VARCHAR(16) NOT NULL,
    ai_original_value   JSONB,
    previous_value      JSONB,
    revised_value       JSONB,
    correction_reason   TEXT,
    correction_category VARCHAR(32),
    evidence_reference  TEXT,
    reviewer_id         VARCHAR(128) NOT NULL,
    model               VARCHAR(64),
    prompt_version      VARCHAR(32),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT field_revisions_action_check
        CHECK (action IN ('confirm','revise','unverifiable'))
);
CREATE INDEX IF NOT EXISTS idx_field_revisions_task_product
    ON field_revisions (review_task_id, product_key);
CREATE INDEX IF NOT EXISTS idx_field_revisions_created
    ON field_revisions (created_at);

-- 4) 管理员操作审计（追加式）
CREATE TABLE IF NOT EXISTS review_audit_logs (
    id              BIGSERIAL PRIMARY KEY,
    review_task_id  VARCHAR(64),
    product_key     TEXT,
    actor           VARCHAR(128) NOT NULL,
    action          VARCHAR(48) NOT NULL,
    detail          JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_review_audit_logs_task
    ON review_audit_logs (review_task_id);

-- 5) 已发布商品版本（发布稿快照，版本只增不改）
CREATE TABLE IF NOT EXISTS published_products (
    id              BIGSERIAL PRIMARY KEY,
    review_task_id  VARCHAR(64) NOT NULL,
    product_key     TEXT NOT NULL,
    version         INTEGER NOT NULL,
    status          VARCHAR(16) NOT NULL DEFAULT 'published',
    payload         JSONB NOT NULL,
    published_by    VARCHAR(128) NOT NULL,
    published_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    unpublished_at  TIMESTAMPTZ,
    CONSTRAINT published_products_status_check
        CHECK (status IN ('published','unpublished')),
    CONSTRAINT published_products_version_unique UNIQUE (product_key, version)
);
CREATE INDEX IF NOT EXISTS idx_published_products_task
    ON published_products (review_task_id);
