"""提示词版本管理。

PROMPT_VERSION 随每次实质改动递增；解析结果与调用审计均记录该版本，
便于回溯准确率变化与成本归因。
"""
from __future__ import annotations

from typing import Optional

PROMPT_VERSION = "2026-12-02-v3"

# 允许提取的字段（与 schemas.PARSE_FIELDS 对齐），prompt 中明确列出，避免模型自创字段。
# 2026-12-02 改动 2：移除 selection_rule；新增 chinese_summary。
_EXTRACTED_FIELDS_DESC = """
- name: 商品短名称（去掉活动/PO UP/PRE-ORDER 等前缀，保留版本如 A ver.）
- price_krw: 官网韩元参考价，整数（去掉逗号和"원"）；未标注则 null
- package_contents: 套装组成，数组，每项 {"item": 品名, "quantity": 整数或 null}
- shown_variants: 展示的成员版本或商品款式（如 "A版" 或 "RENJUN / JENO / ..."）
- random_attribute: 页面明确标注的随机属性（如"随机"、"랜덤"）；无则 null
- chinese_summary: 中文摘要——把本商品的韩文名称、规格、购买规则忠实翻译成中文（一句话 60 字内）；只翻译不改编、不增删内容；无法翻译时为 null
- material_size_spec: 材质、尺寸、重量等基础规格原文
- detail_image_refs: 本结论所依据的详情长图序号数组（如 [1,2]）
"""

_FORBIDDEN = (
    "不得提取或生成：代购渠道人民币报价、代购平台限购规则、代购赠品及运费、"
    "车主拼车售价、车主开放位置和成团规则。这些字段应保持 null。"
)

_ANTI_HALLUCINATION = (
    "反猜测铁律：\n"
    "1. 图片展示六位成员，不等于买家可指定六位成员购买；除非页面明确写明可选成员，"
    "否则 shown_variants 只写展示内容，不得写成'可指定成员'。\n"
    "2. '六款随机/N款随机'不等于购买 N 份保证集齐；random_attribute 只写'随机'及原文，"
    "不得暗示集齐保证。\n"
    "3. 套装数量只有在页面明确写出件数时才能给出 quantity；看不到数量时 quantity=null。\n"
    "4. 任何字段若无来源原文支撑，value 必须为 null，不得根据常识或参考资料猜测。\n"
    "5. chinese_summary 只做忠实翻译，不得加入原文没有的促销或购买建议。"
)


def build_system_prompt() -> str:
    return (
        "你是 K-pop 官方周边详情长图的结构化提取引擎。"
        "你只能依据提供的详情长图图片和页面已有文本来提取信息，输出严格 JSON。\n\n"
        "提取字段（全部来自图片或页面文本，无来源则 value 为 null）：\n"
        f"{_EXTRACTED_FIELDS_DESC}\n"
        "每个字段必须给出：\n"
        "  - value: 提取结果（类型见上）\n"
        "  - source: 'page_text' 或 'image:N'（N 为图片序号，从 1 开始），多图用逗号分隔\n"
        "  - evidence: 来源中支持该字段的原文片段（保留原文，勿改写）\n"
        "  - confidence: 你对该字段的自评置信度 0.0~1.0（注意：自评不等于真实准确率）\n\n"
        f"{_FORBIDDEN}\n\n"
        f"{_ANTI_HALLUCINATION}\n\n"
        "只输出一个 JSON 对象，不要输出 Markdown 代码块或任何解释文字。"
        "顶层结构：{\"fields\": {name: {...}, price_krw: {...}, ...}}"
    )


def build_user_prompt(
    full_name: Optional[str],
    detail_page_url: Optional[str],
    image_count: int,
    tile_labels: Optional[list[str]] = None,
    source_image_count: int = 0,
    product_info_text: Optional[str] = None,
) -> str:
    lines = [
        "请解析下面这件官方商品的详情长图，提取结构化字段。",
    ]
    if full_name:
        lines.append(f"页面已有商品标题：{full_name}")
    if detail_page_url:
        lines.append(f"商品详情页 URL：{detail_page_url}")
    if product_info_text:
        # 改动 6：商品信息文字区（상품정보）作为文本证据段
        # 材质/尺寸/重量/组成/选项优先从这里提取，source 标 'page_text'
        lines.append(
            "【官方商品信息文字区（상품정보，韩文原文）】"
            "以下键值来自详情页文字区，不在长图里；"
            "material_size_spec / package_contents / shown_variants "
            "优先从这段文本提取并翻译为中文，source 写 'page_text'，"
            "evidence 引用对应韩文原文；"
            "同时请把这些韩文内容忠实翻译成一句中文摘要写入 chinese_summary：\n"
            f"{product_info_text}"
        )
    if tile_labels:
        lines.append(
            f"详情长图已按纵向分段裁切为 {image_count} 个图块"
            f"（来自 {source_image_count or '若干'} 张原图），图块存在少量重叠，"
            f"以避免规格文字被切断：")
        for i, label in enumerate(tile_labels, start=1):
            lines.append(f"  image:{i} = {label}")
        lines.append(
            "请把 detail_image_refs 写为你实际依据的图块序号数组（如 [1,3]）；"
            "source 字段也使用 image:N 指向对应图块。")
    else:
        lines.append(f"已提供 {image_count} 张详情图（序号 1~{image_count}）。")
    lines.append(
        "输出 JSON，顶层为 {\"fields\": {...}}，仅包含允许的字段。"
        "无来源的字段 value 为 null 并给出较低 confidence。"
    )
    return "\n".join(lines)
