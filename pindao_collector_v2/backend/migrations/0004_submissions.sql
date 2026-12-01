-- 0004_submissions.sql：官方活动链接投稿闭环（幂等，可重复执行）
-- 投稿状态独立于采集/解析状态保存；采集任务与审核任务仅通过关联 ID 引用。

CREATE TABLE IF NOT EXISTS event_submissions (
    id                      VARCHAR(64) PRIMARY KEY,
    source_url              TEXT NOT NULL,
    normalized_url          TEXT NOT NULL,
    dedup_key               VARCHAR(64) NOT NULL UNIQUE,
    source_type             VARCHAR(32) NOT NULL DEFAULT 'official_post',
    event_name              TEXT,
    group_name              TEXT,
    note                    TEXT,
    submitter_kind          VARCHAR(16) NOT NULL DEFAULT 'user',
    submitter_id            VARCHAR(128) NOT NULL,
    client_fingerprint      VARCHAR(64),
    status                  VARCHAR(24) NOT NULL DEFAULT 'submitted',
    collection_task_id      VARCHAR(64) REFERENCES collection_tasks(id) ON DELETE SET NULL,
    review_task_id          VARCHAR(64),
    reject_reason           TEXT,
    admin_note              TEXT,
    confirmed_category_url  TEXT,
    last_error              TEXT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    accepted_at             TIMESTAMPTZ,
    collected_at            TIMESTAMPTZ,
    parsed_at               TIMESTAMPTZ,
    published_at            TIMESTAMPTZ,
    CONSTRAINT event_submissions_status_check CHECK (
        status IN ('submitted','accepted','collecting','parsing',
                   'ready_for_review','published','rejected','failed')),
    CONSTRAINT event_submissions_kind_check CHECK (submitter_kind IN ('user','admin'))
);

CREATE INDEX IF NOT EXISTS idx_event_submissions_created
    ON event_submissions (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_event_submissions_status
    ON event_submissions (status);
CREATE INDEX IF NOT EXISTS idx_event_submissions_client
    ON event_submissions (client_fingerprint, created_at DESC);
