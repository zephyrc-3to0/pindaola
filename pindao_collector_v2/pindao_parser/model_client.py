"""多模态模型客户端抽象。

- OpenAIClient：调用任意 OpenAI 兼容 Chat Completions 接口（base_url 可指向
  OpenAI / DeepSeek / 本地 vLLM / Together 等），密钥与模型均来自环境变量。
- StubClient：测试替身，返回预设响应或抛预设异常，绝不访问网络。
- get_model_client()：未配置密钥时抛 ModelNotConfigured，由 worker 标记 blocked，
  绝不伪造解析成功。仅当 PINDAO_LLM_USE_STUB=1 或 force_stub=True 时返回替身。
"""
from __future__ import annotations

import base64
import os
import time
from abc import ABC, abstractmethod
from typing import Optional

import httpx
from pydantic import BaseModel, Field

from .schemas import AttemptStatus


class ModelNotConfigured(Exception):
    """未配置真实模型 API：worker 应标记 blocked，不得伪造成功。"""


class ModelCallError(Exception):
    """模型调用失败（网络/超时/HTTP 错误/解析失败）。"""


class ImageInput(BaseModel):
    index: int
    data_url: str = Field(..., description="data:image/...;base64,...")
    source_url: Optional[str] = None
    sha256: Optional[str] = None
    # 图块追溯信息（分段裁切时填充；整图时为 None）
    source_image_index: Optional[int] = Field(
        None, description="该图块所属原图的采集序号（1-based），用于追溯真实采集文件")
    crop: Optional[dict] = Field(
        None, description="原图像素坐标裁切位置 {x,y,w,h,original_width,original_height}")
    label: Optional[str] = Field(None, description="图块的人类可读标签，如 原图1 图块1/2 (y=0-1100)")


class ModelResponse(BaseModel):
    text: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    cost_estimate: float = 0.0
    attempt_status: AttemptStatus = "success"
    raw: Optional[dict] = None


# 粗略成本表（美元/百万 token），仅用于本地成本估算，不代表真实账单
_DEFAULT_PRICING = {
    "gpt-4o": (2.50, 10.00),
    "gpt-4o-mini": (0.15, 0.60),
    "gpt-4-turbo": (10.00, 30.00),
}


def _estimate_cost(model: str, in_tok: int, out_tok: int) -> float:
    in_price, out_price = _DEFAULT_PRICING.get(model, (2.50, 10.00))
    # 支持 env 覆盖：PINDAO_LLM_PRICE_IN / OUT（美元/百万 token）
    try:
        in_price = float(os.environ.get("PINDAO_LLM_PRICE_IN", in_price))
        out_price = float(os.environ.get("PINDAO_LLM_PRICE_OUT", out_price))
    except ValueError:
        pass
    return round(in_tok / 1_000_000 * in_price + out_tok / 1_000_000 * out_price, 6)


class ModelClient(ABC):
    name: str = "base"

    @abstractmethod
    def complete(
        self,
        *,
        system: str,
        user_text: str,
        images: list[ImageInput],
        json_mode: bool = True,
        **kwargs,
    ) -> ModelResponse:
        """json_mode=True 带 response_format=json_object（解析通道用）；False 纯文本（解释通道用）。"""
        ...


class OpenAIClient(ModelClient):
    name = "openai-compatible"

    def __init__(
        self,
        api_key: str,
        base_url: str = "https://api.openai.com/v1",
        model: str = "gpt-4o",
        timeout: float = 60.0,
        max_tokens: int = 2000,
        temperature: float = 0.0,
        max_retries: int = 2,
        image_detail: str = "auto",
    ):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.timeout = timeout
        self.max_tokens = max_tokens
        self.temperature = temperature
        self.max_retries = max_retries
        self.image_detail = image_detail

    def complete(
        self,
        *,
        system: str,
        user_text: str,
        images: list[ImageInput],
        json_mode: bool = True,
        **kwargs,
    ) -> ModelResponse:
        content: list[dict] = [{"type": "text", "text": user_text}]
        for img in images:
            part: dict = {"type": "image_url", "image_url": {"url": img.data_url}}
            if self.image_detail != "auto":
                part["image_url"]["detail"] = self.image_detail
            content.append(part)
        payload = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": content},
            ],
            "temperature": self.temperature,
            "max_tokens": self.max_tokens,
        }
        # json_mode=True（默认）才带 response_format=json_object；
        # 解释通道要纯文本且 prompt 无 json 字样，带 response_format 会被 API 400。
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        url = f"{self.base_url}/chat/completions"
        last_err: Optional[Exception] = None
        for attempt in range(self.max_retries + 1):
            try:
                with httpx.Client(timeout=self.timeout) as cli:
                    r = cli.post(url, json=payload, headers=headers)
                if r.status_code >= 500 or r.status_code == 429:
                    raise ModelCallError(
                        f"HTTP {r.status_code}: {r.text[:200]}")
                if r.status_code >= 400:
                    raise ModelCallError(
                        f"HTTP {r.status_code}: {r.text[:300]}")
                data = r.json()
                text = (
                    data.get("choices", [{}])[0]
                    .get("message", {})
                    .get("content", "")
                )
                usage = data.get("usage") or {}
                in_tok = int(usage.get("prompt_tokens", 0) or 0)
                out_tok = int(usage.get("completion_tokens", 0) or 0)
                return ModelResponse(
                    text=text or "",
                    model=data.get("model") or self.model,
                    input_tokens=in_tok,
                    output_tokens=out_tok,
                    cost_estimate=_estimate_cost(self.model, in_tok, out_tok),
                    raw=data,
                )
            except (httpx.HTTPError, ModelCallError) as e:
                last_err = e
                if attempt < self.max_retries:
                    time.sleep(1.0 * (attempt + 1))
                    continue
                raise ModelCallError(str(e)) from e
        raise ModelCallError(str(last_err) if last_err else "unknown model error")


class StubClient(ModelClient):
    """测试替身：返回预设文本或抛预设异常，绝不访问网络。

    response_text 可为字符串或可调用对象 (images) -> str，便于按输入动态返回。
    """

    name = "stub"

    def __init__(
        self,
        response_text: Optional[object] = None,
        error: Optional[Exception] = None,
        delay: float = 0.0,
        token_counts: Optional[tuple[int, int]] = None,
        model: str = "stub-model-v1",
    ):
        self._response_text = response_text
        self._error = error
        self._delay = delay
        self._token_counts = token_counts or (100, 150)
        self.model = model
        self.calls: list[dict] = []

    def complete(
        self,
        *,
        system: str,
        user_text: str,
        images: list[ImageInput],
        json_mode: bool = True,
        **kwargs,
    ) -> ModelResponse:
        self.calls.append({"system": system, "user_text": user_text,
                           "images": len(images), "json_mode": json_mode})
        if self._delay:
            time.sleep(self._delay)
        if self._error is not None:
            raise self._error
        text = self._response_text
        if callable(text):
            text = text(images)
        text = text if isinstance(text, str) else "{}"
        in_tok, out_tok = self._token_counts
        return ModelResponse(
            text=text,
            model=self.model,
            input_tokens=in_tok,
            output_tokens=out_tok,
            cost_estimate=_estimate_cost(self.model, in_tok, out_tok),
        )


def get_model_client(force_stub: bool = False) -> ModelClient:
    """根据环境变量构造模型客户端。

    未配置密钥 -> 抛 ModelNotConfigured（worker 标记 blocked，不伪造成功）。
    force_stub=True 或 PINDAO_LLM_USE_STUB=1 -> 返回 StubClient（仅测试用）。

    ModelScope 自动路由（阶段 2.5 新增）：
      MODELSCOPE_API_KEY  → 自动走 api-inference.modelscope.cn/v1
      DASHSCOPE_API_KEY   → 自动走 dashscope.aliyuncs.com/compatible-mode/v1
    两者都兼容 OpenAI Chat Completions 协议。
    """
    if force_stub or os.environ.get("PINDAO_LLM_USE_STUB") == "1":
        return StubClient()

    # --- ModelScope / DashScope 自动路由 ---
    api_key = None
    base_url = None
    model = None
    if os.environ.get("MODELSCOPE_API_KEY"):
        api_key = os.environ["MODELSCOPE_API_KEY"]
        base_url = os.environ.get(
            "MODELSCOPE_BASE_URL", "https://api-inference.modelscope.cn/v1")
        model = os.environ.get("MODELSCOPE_MODEL", "Qwen/Qwen3.5-35B-A3B")
    elif os.environ.get("DASHSCOPE_API_KEY"):
        api_key = os.environ["DASHSCOPE_API_KEY"]
        base_url = os.environ.get(
            "DASHSCOPE_BASE_URL", "https://dashscope.aliyuncs.com/compatible-mode/v1")
        model = os.environ.get("DASHSCOPE_MODEL", "qwen-vl-plus")
    else:
        api_key = os.environ.get("OPENAI_API_KEY") or os.environ.get("PINDAO_LLM_API_KEY")
        base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
        model = os.environ.get("OPENAI_MODEL") or os.environ.get("PINDAO_LLM_MODEL", "gpt-4o")

    if not api_key:
        raise ModelNotConfigured(
            "no model api key configured (set MODELSCOPE_API_KEY / DASHSCOPE_API_KEY / OPENAI_API_KEY)")

    return OpenAIClient(
        api_key=api_key,
        base_url=base_url,
        model=model,
        timeout=float(os.environ.get("PINDAO_LLM_TIMEOUT", "60")),
        max_tokens=int(os.environ.get("PINDAO_LLM_MAX_TOKENS", "2000")),
        temperature=float(os.environ.get("PINDAO_LLM_TEMPERATURE", "0")),
        max_retries=int(os.environ.get("PINDAO_LLM_MAX_RETRIES", "2")),
        image_detail=os.environ.get("PINDAO_LLM_IMAGE_DETAIL", "auto"),
    )


def encode_image_file(path: str, max_long_side: int = 1024) -> str:
    """读取图片文件并按需等比缩小后返回 base64 data URL（控制 token 成本）。"""
    from PIL import Image
    import io

    img = Image.open(path)
    img = img.convert("RGB") if img.mode != "RGB" else img
    w, h = img.size
    long_side = max(w, h)
    if long_side > max_long_side:
        scale = max_long_side / long_side
        img = img.resize((max(1, int(w * scale)), max(1, int(h * scale))),
                         Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=85)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"
