# 三商品小样本准确率报告

- 模型: Qwen/Qwen3.5-35B-A3B
- 测试商品: PHOTO_SET, RANDOM_TRADING_CARD_A_ver, RANDOM_TIN_CASE_KEYRING
- 参考字段数(准确率分母): 9

## 总体统计

| 分类 | 数量 | 占比 |
|------|------|------|
| ✓ exact | 0 | 0.0% |
| ~ partial | 2 | 66.7% |
| ✗ wrong | 1 | 33.3% |
| ? unknown | 0 | 0.0% |
| **合计** | **3** | **100%** |

## 指标

| 指标 | 值 | 分子/分母 |
|------|-----|-----------|
| 准确率 | **22.2%** | 2/9 |
| 覆盖率 | **100.0%** | 15/15 |

> 准确率分母 = verified 字段数（人工核实过的字段，exact 才算对）。
> 覆盖率分母 = 所有 ref 有值且 parsed 有尝试的字段数（不管对错都算覆盖）。
> 两者分开统计。

## [1] PHOTO SET (oid=29726)

- **总体**: PARTIAL
- **归因**: prompt
- **机器校验**: passed
- **图块覆盖**: 3 tiles / complete=True

| 字段 | 参考值 | 解析值 | 判定 | 详情 |
|------|--------|--------|------|------|
| name | PHOTO SET | 'PHOTO SET' | ✓ |  |
| price_krw | 15000 | None | ~ | ref has, parsed missing |
| components | 明信片×8, 折叠海报×1, 拍立得卡×1 | Postcard×8, Folded Poster×1, Polaroid×1 | ~ | 0/3 exact; 0 qty mismatch |

## [2] RANDOM TRADING CARD A ver. (oid=29727)

- **总体**: WRONG
- **归因**: prompt
- **机器校验**: passed
- **图块覆盖**: 3 tiles / complete=True

| 字段 | 参考值 | 解析值 | 判定 | 详情 |
|------|--------|--------|------|------|
| name | RANDOM TRADING CARD A ver. | 'RANDOM TRADING CARD_A ver.' | ✗ | ref=RANDOM TRADING CARD A ver. parsed=RANDOM TRADING CARD_A ver. |
| price_krw | 6000 | None | ~ | ref has, parsed missing |
| components | 概念小卡×1, 自拍小卡×1 | Concept Photo Card×1, Photo Card×1 | ~ | 0/2 exact; 0 qty mismatch |

## [3] RANDOM TIN CASE KEYRING (oid=29749)

- **总体**: PARTIAL
- **归因**: prompt
- **机器校验**: passed
- **图块覆盖**: 5 tiles / complete=True

| 字段 | 参考值 | 解析值 | 判定 | 详情 |
|------|--------|--------|------|------|
| name | RANDOM TIN CASE KEYRING | 'RANDOM TIN CASE KEYRING' | ✓ |  |
| price_krw | 5000 | None | ~ | ref has, parsed missing |
| components | 铁盒钥匙扣×1 | TIN CASE KEYRING×1 | ~ | 0/1 exact; 0 qty mismatch |