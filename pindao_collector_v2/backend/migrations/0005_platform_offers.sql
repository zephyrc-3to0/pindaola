-- 0005_platform_offers.sql：M1.2 平台报价与规则数据底座（幂等，可重复执行）
-- 设计原则（D-M1-01~07）：
-- ① 分清官方商品（已发布目录）与平台活动/平台商品/车主方案（独立层）。
-- ② 正价与团购价分字段保存；每笔价格携带币种/基数/单位/费用范围/适用条件；缺项留未知。
-- ③ 改价或规则修改创建新版本，保留旧版；公开读取仅返回已发布版本；发布时原子切换可见版本。
-- ④ 平台商品关联活动内已发布官方商品与版本；未关联进待审核。
-- ⑤ 平台客观规则与车主售价/补贴分开。
-- ⑥ 四态：verified / not_mentioned / pending_review / not_applicable。
-- ⑦ 历史公告与当前可购状态分别表达；未知库存不展示为在售。

-- 1) 平台活动（代购平台在某活动下的整体规则：截单、通用运费、满赠门槛、总量）
CREATE TABLE IF NOT EXISTS platform_events (
    id                  VARCHAR(64) PRIMARY KEY,
    review_task_id      VARCHAR(64) NOT NULL REFERENCES review_tasks(id) ON DELETE CASCADE,
    platform_code       VARCHAR(32) NOT NULL,          -- YETI / AIKEN / PINKYPOP / K4 / IDOL_STORE
    platform_name       TEXT NOT NULL,
    status              VARCHAR(16) NOT NULL DEFAULT 'pending_review',
    -- 通用运费（费用范围：每订单/每包裹/每收货人）
    shipping_base_amount NUMERIC(12,2),                -- 基础运费（如 ¥26），NULL=未知
    shipping_per_unit    NUMERIC(12,2),                -- 续件运费（如 +¥3），NULL=未知
    shipping_unit         VARCHAR(16),                  -- per_order / per_parcel / per_recipient
    -- 满赠/满减规则
    gift_threshold_amount NUMERIC(12,2),               -- 满赠门槛金额
    gift_threshold_currency VARCHAR(8),              -- CNY / KRW
    gift_basis             VARCHAR(32),                 -- 计入金额基数：order_rmb_price / product_krw_list / cart_total
    gift_item_description TEXT,                        -- 赠品描述（如「随机卡一张」「一套」）
    gift_per_order_limit  INTEGER,                      -- 每单赠品上限
    gift_stackable        BOOLEAN,                      -- 是否可累计
    -- 规则状态四态
    rule_status          VARCHAR(24) NOT NULL DEFAULT 'pending_review',
    evidence_ref         TEXT,                         -- 原帖链接
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT platform_events_status_check
        CHECK (status IN ('pending_review','approved','published')),
    CONSTRAINT platform_events_rule_status_check
        CHECK (rule_status IN ('verified','not_mentioned','pending_review','not_applicable')),
    CONSTRAINT uq_platform_event UNIQUE (review_task_id, platform_code)
);

-- 2) 平台商品（某平台在某活动下的具体报价 + 限购 + 物流例外）
CREATE TABLE IF NOT EXISTS platform_products (
    id                  VARCHAR(64) PRIMARY KEY,
    platform_event_id   VARCHAR(64) NOT NULL REFERENCES platform_events(id) ON DELETE CASCADE,
    product_key         TEXT NOT NULL,                 -- 关联活动内已发布官方商品
    version             INTEGER,                       -- 关联的已发布商品版本（NULL=未关联）
    platform_product_name TEXT,                        -- 平台侧商品名（原文保留）
    -- 报价（正价与团购价分字段）
    list_price_amount   NUMERIC(12,2),                 -- 正价（官网参考价）
    list_price_currency  VARCHAR(8),                   -- CNY / KRW
    group_price_amount  NUMERIC(12,2),                 -- 团购价
    group_price_currency VARCHAR(8),
    -- 计价单位：per_piece / per_set / per_pack
    price_unit          VARCHAR(16),
    -- 适用条件（JSONB，原文）
    price_conditions    JSONB,
    -- 限购（口径：per_order / per_parcel / per_recipient）
    per_order_limit     INTEGER,                       -- 每单上限（NULL=未知/无限购）
    per_parcel_limit    INTEGER,                       -- 每包上限
    limit_scope         VARCHAR(16),                   -- 限购口径
    -- 物流例外（包邮/部分包邮）
    shipping_exception  JSONB,                         -- 如 {"free_shipping": true, "scope": "this_product"}
    -- 关联状态与四态
    link_status         VARCHAR(24) NOT NULL DEFAULT 'unlinked',
    evidence_refs       JSONB,                         -- 证据列表 [{type:"post"|"image", url, location, verified_at}]
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT platform_products_link_check
        CHECK (link_status IN ('unlinked','pending_review','linked','conflict')),
    CONSTRAINT uq_platform_product UNIQUE (platform_event_id, product_key)
);
CREATE INDEX IF NOT EXISTS idx_platform_products_event
    ON platform_products (platform_event_id);

-- 3) 平台报价规则版本（改价/规则修改时新建版本，旧版可追溯）
CREATE TABLE IF NOT EXISTS platform_offer_versions (
    id                  BIGSERIAL PRIMARY KEY,
    platform_event_id  VARCHAR(64) NOT NULL REFERENCES platform_events(id) ON DELETE CASCADE,
    version             INTEGER NOT NULL,
    status              VARCHAR(16) NOT NULL DEFAULT 'draft',   -- draft / published / superseded
    snapshot           JSONB NOT NULL,                          -- 整份报价+规则快照
    published_at        TIMESTAMPTZ,
    superseded_at       TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_platform_offer_version UNIQUE (platform_event_id, version),
    CONSTRAINT platform_offer_version_status_check
        CHECK (status IN ('draft','published','superseded'))
);
CREATE INDEX IF NOT EXISTS idx_platform_offer_versions_event
    ON platform_offer_versions (platform_event_id, status);

-- 4) 证据引用（追加式）
CREATE TABLE IF NOT EXISTS platform_evidence (
    id                  BIGSERIAL PRIMARY KEY,
    platform_product_id VARCHAR(64) REFERENCES platform_products(id) ON DELETE SET NULL,
    platform_event_id   VARCHAR(64) REFERENCES platform_events(id) ON DELETE SET NULL,
    evidence_type       VARCHAR(16) NOT NULL,           -- post / image / comment
    source_url          TEXT NOT NULL,
    location            TEXT,                             -- 正文段落 / 图片位置 / 适用条件
    content_excerpt     TEXT,
    verified_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_platform_evidence_product
    ON platform_evidence (platform_product_id);
CREATE INDEX IF NOT EXISTS idx_platform_evidence_event
    ON platform_evidence (platform_event_id);
