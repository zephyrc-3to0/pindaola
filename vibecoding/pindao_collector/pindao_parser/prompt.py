"""提示词模板：商品详情图多字段结构化解析。

原则：
- 明确告诉模型输出哪些字段、字段的中文含义、格式
- 告知 tiles 清单时，要求 evidence 里标注 `图N 块M` 来源
- 强制输出纯 JSON schema
- 反幻觉：找不到的字段返回 null，不要瞎编；组件数量仔细数
"""
from __future__ import annotations

from typing import Optional


SYSTEM_PROMPT = """你是一位韩国官方周边商品详情图的结构化抽取专家。

任务：从用户提供的一张或多张商品详情图片中，提取商品的核心元数据，
并严格按照下方 JSON schema 输出。

严格要求：
1. 只输出 JSON，不要 markdown，不要额外解释文字，不要代码块标记。
2. 找不到的字段返回 null，不要猜测或编造。
3. 套装组成(package_contents 和 components)必须从图中**仔细数出**每个组件的数量。
   例如图片里显示"明信片8张"就必须写 8，不能写"若干""多"等模糊词。
4. 价格(price_krw)只取韩元标价数字，不要"원""KRW""￦"等货币符号。
5. 如果图块有重叠区域，可能在多个 tile 中看到同一段文字——只记录一次。
6. evidence 字段请标注你看到该字段的图块位置，如 "图1 块2"、"原图1"。
7. confidence 是你对自己提取结果的置信度，0~1 实数，越高越确定。"""


# 输出 schema 作为 JSON 模板注入 user prompt，让模型知道形状
JSON_SCHEMA_HINT = """输出必须符合以下结构（字段解释在注释中）：
{
  "name": "商品英文名，如 PHOTO SET；图中写的是什么就是什么",
  "price_krw": 15000,                            // 或 null
  "package_contents": "明信片8张＋折叠海报1张",   // 人类可读的套装组成
  "components": [                                // 结构化组件，每项 {name, qty, unit?}
    {"name": "明信片", "qty": 8, "unit": "张"},
    {"name": "折叠海报", "qty": 1, "unit": "张"},
    {"name": "拍立得卡", "qty": 1, "unit": "张"}
  ],
  "shown_variants": "RENJUN / JENO / HAECHAN",   // 图中展示的成员/版本
  "selection_rule": "成员版展示；实际可选项待结算页核实",
  "material_size_weight": "PAPER；127×178mm；50g",
  "business_type_suggestion": "member_variant",  // member_variant / random_set / fixed_set / single
  "detail_note": "套装固定3类共10件",
  "_evidence_notes": {                           // 内部追溯用
    "price_krw": "图1 块1",
    "components": ["图1 块2", "图2 块1"]
  }
}"""


def build_user_prompt(
    *,
    product_name_hint: Optional[str] = None,
    source_image_count: int = 0,
    tile_labels: Optional[list[str]] = None,
) -> str:
    """构建 user prompt。

    参数：
        product_name_hint: 已知商品名（来自采集目录），供参考但不完全信任
        source_image_count: 原图总数
        tile_labels: Tile.label 列表，如 ["图1 块1 (y=0-1100)", "图1 块2 (y=980-2080)"]
    """
    lines = []
    if product_name_hint:
        lines.append(f"目标商品采集目录名：{product_name_hint}（仅供参考，以图中实际文字为准）。")
    if source_image_count and tile_labels:
        lines.append("")
        lines.append("本次共提供 {} 张原始图片，切成 {} 个图块。图块清单：".format(
            source_image_count, len(tile_labels)))
        for i, label in enumerate(tile_labels, start=1):
            lines.append(f"  [{i}] {label}")
        lines.append("注意：相邻图块有 120px 重叠，同一段文字可能出现在两块中。")
        lines.append("在 _evidence_notes 中标注每个字段是从哪块图中提取的（用 [n] 或 label 里的 '图N 块M'）。")
    elif source_image_count:
        lines.append(f"本次共提供 {source_image_count} 张图片。")

    lines.append("")
    lines.append(JSON_SCHEMA_HINT)
    lines.append("")
    lines.append("请仔细看图，逐项提取。组件数量务必数清。")
    return "\n".join(lines)
