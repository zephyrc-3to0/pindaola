"""Ollama Cloud 多模态客户端。

同时支持两种端点：
1. 原生 API:      https://ollama.com/api/chat       — images: [base64 strings]
2. OpenAI 兼容:   https://ollama.com/v1/chat/completions — content 数组

优先原生 API，请求体更简洁、vision 更稳定。
Base URL、API Key、Model 全部从环境变量读，**绝不打印或记录密钥**。
"""
from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass
from typing import Optional

import httpx

from .schemas import ParsedProduct


# ---------------------------------------------------------------------------
# 配置：全部从环境变量取
# ---------------------------------------------------------------------------

def _env(name: str, default: Optional[str] = None) -> Optional[str]:
    return os.environ.get(name, default)


def get_config() -> dict:
    """返回**不含密钥**的配置字典（密钥用于认证，不记录）。"""
    # base_url 优先级：显式 MODELSCOPE_ > OpenAI 兼容风格 > 默认 Ollama Cloud
    base_url = (
        _env("MODELSCOPE_BASE_URL")
        or _env("OLLAMA_BASE_URL")
        or _env("OPENAI_BASE_URL")
        or "https://ollama.com"
    )
    model = (
        _env("MODELSCOPE_MODEL")
        or _env("OLLAMA_MODEL")
        or _env("PINDAO_OLLAMA_MODEL")
        or _env("OPENAI_MODEL")
        or _env("GOOGLE_MODEL")
        or None
    )
    # 如果显式设了 GOOGLE_API_KEY 但没设 model，用 gemini-2.0-flash
    if model is None and _env("GOOGLE_API_KEY"):
        model = "gemini-2.0-flash"
    # 如果显式设了 OLLAMA_LOCAL=1，默认 base_url 切 localhost
    if _env("OLLAMA_LOCAL") and _env("OLLAMA_LOCAL").strip().lower() in ("1", "true", "yes"):
        base_url = _env("OLLAMA_LOCAL_URL", "http://localhost:11434")
        if model is None:
            model = _env("OLLAMA_LOCAL_MODEL", "llava:latest")

    return {
        "base_url": base_url,
        "model": model,
        "timeout_sec": int(_env("OLLAMA_TIMEOUT", "180")),
        "max_retries": int(_env("OLLAMA_MAX_RETRIES", "2")),
        "temperature": float(_env("OLLAMA_TEMPERATURE", "0.1")),
    }


def _api_key() -> Optional[str]:
    """只读密钥，函数内不记录、不返回字符串到日志。"""
    return (
        os.environ.get("MODELSCOPE_API_KEY")  # 魔搭 ModelScope（本次任务优先）
        or os.environ.get("DASHSCOPE_API_KEY")
        or os.environ.get("GOOGLE_API_KEY")
        or os.environ.get("OLLAMA_API_KEY")
        or os.environ.get("PINDAO_OLLAMA_KEY")
        or os.environ.get("OPENAI_API_KEY")
    )


def _google_api_key() -> Optional[str]:
    return os.environ.get("GOOGLE_API_KEY")


def _ollama_local_running() -> bool:
    """快速探测本地 Ollama 是否在 localhost:11434 响应。"""
    try:
        with httpx.Client(timeout=2) as client:
            r = client.get("http://localhost:11434/api/tags")
        return r.status_code == 200
    except Exception:
        return False


def _looks_like_openai_compat(base_url: str) -> bool:
    """判断 base_url 是否是 OpenAI 兼容风格。

    规则：host 包含 openai/modelscope/deepseek/dashscope/moonshot/zhipu 等，
    或 path 带 /v1（用户显式指定兼容端点）。
    """
    url = (base_url or "").lower()
    openai_like_hosts = (
        "openai.com", "openai.azure.com", "api-inference.modelscope.cn",
        "dashscope.aliyuncs.com", "api.deepseek.com", "api.moonshot.cn",
        "open.bigmodel.cn", "api.zhipuai.cn", "api.minimax.chat",
        "api.groq.com", "api.anyscale.com", "api.together.xyz",
    )
    if any(h in url for h in openai_like_hosts):
        return True
    if url.rstrip("/").endswith("/v1"):
        return True
    return False


# ---------------------------------------------------------------------------
# 数据结构
# ---------------------------------------------------------------------------

@dataclass
class ModelCallResult:
    ok: bool
    raw_text: str = ""                     # 原始模型输出文本
    parsed_json: Optional[dict] = None     # 尝试 JSON 解析后的 dict
    error: Optional[str] = None
    model: str = ""
    usage: dict = None                     # {prompt_tokens, completion_tokens, total_tokens}
    cost_usd: Optional[float] = None
    latency_ms: int = 0
    # 路由信息
    endpoint_used: str = ""                # "native_chat" / "openai_compat"
    json_mode: str = ""                    # "response_format_json_object" / "prompt_instruct" / "fallback"


# ---------------------------------------------------------------------------
# 端点 1：原生 Ollama /api/chat
# ---------------------------------------------------------------------------

def _call_native_chat(
    base_url: str,
    api_key: str,
    model: str,
    system: str,
    user_text: str,
    images: list[str],
    *,
    temperature: float = 0.1,
    timeout_sec: int = 120,
) -> ModelCallResult:
    """原生 /api/chat，非流式。images 为 data URL 数组。"""
    payload = {
        "model": model,
        "stream": False,
        "options": {"temperature": temperature},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_text, "images": images},
        ],
        # Ollama Cloud 也支持 format 字段请求 JSON
        "format": "json",
    }
    # 原生端点是 https://ollama.com/api/chat，不是 /v1/api/chat
    base = base_url.rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3]
    url = f"{base}/api/chat"
    start = time.time()
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            resp = client.post(
                url,
                json=payload,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
            )
    except httpx.HTTPError as e:
        return ModelCallResult(
            ok=False,
            error=f"network_error: {type(e).__name__}: {str(e)[:200]}",
            endpoint_used="native_chat",
            latency_ms=int((time.time() - start) * 1000),
        )

    latency = int((time.time() - start) * 1000)
    if resp.status_code != 200:
        msg = ""
        try:
            msg = resp.json().get("error") or resp.text[:400]
        except Exception:
            msg = resp.text[:400]
        return ModelCallResult(
            ok=False,
            error=f"http_{resp.status_code}: {msg}",
            endpoint_used="native_chat",
            latency_ms=latency,
        )

    body = resp.json()
    content = ""
    msg = body.get("message", {})
    if isinstance(msg, dict):
        content = msg.get("content", "")
    usage = body.get("usage", {})
    prompt_tok = usage.get("prompt_token_count") or usage.get("prompt_tokens")
    comp_tok = usage.get("completion_token_count") or usage.get("completion_tokens")
    total_tok = usage.get("total_token_count") or usage.get("total_tokens")

    parsed, json_mode = _try_parse_json(content, requested_format="json")
    return ModelCallResult(
        ok=True,
        raw_text=content,
        parsed_json=parsed,
        model=body.get("model", model),
        usage={
            "prompt_tokens": prompt_tok,
            "completion_tokens": comp_tok,
            "total_tokens": total_tok,
        },
        endpoint_used="native_chat",
        json_mode=json_mode,
        latency_ms=latency,
    )


# ---------------------------------------------------------------------------
# 端点 2：OpenAI 兼容 /v1/chat/completions（备选）
# ---------------------------------------------------------------------------

def _call_openai_compat(
    base_url: str,
    api_key: str,
    model: str,
    system: str,
    user_text: str,
    images: list[str],
    *,
    temperature: float = 0.1,
    timeout_sec: int = 120,
    json_object_mode: bool = True,
) -> ModelCallResult:
    """OpenAI 兼容端点，content 数组方式放图片。"""
    user_content: list[dict] = [{"type": "text", "text": user_text}]
    for img in images:
        user_content.append({
            "type": "image_url",
            "image_url": {"url": img, "detail": "high"},
        })

    payload = {
        "model": model,
        "temperature": temperature,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_content},
        ],
    }
    if json_object_mode:
        payload["response_format"] = {"type": "json_object"}

    # base_url 已经带 /v1 就不要再拼一次
    base = base_url.rstrip("/")
    if not base.endswith("/v1"):
        base = base + "/v1"
    url = f"{base}/chat/completions"
    start = time.time()
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            resp = client.post(
                url,
                json=payload,
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
            )
    except httpx.HTTPError as e:
        return ModelCallResult(
            ok=False,
            error=f"network_error: {type(e).__name__}: {str(e)[:200]}",
            endpoint_used="openai_compat",
            latency_ms=int((time.time() - start) * 1000),
        )

    latency = int((time.time() - start) * 1000)

    # 如果第一次因为 response_format 不兼容失败，降级
    if resp.status_code == 400:
        try:
            err_msg = resp.json().get("error", {}).get("message", "")
        except Exception:
            err_msg = resp.text[:400]
        if "response_format" in err_msg.lower() or "json_object" in err_msg.lower() or "does not support" in err_msg.lower():
            # 降级：去掉 response_format，改用提示词约束
            fallback = _call_openai_compat(
                base_url, api_key, model, system + "\n\n请严格只输出纯 JSON，不要 markdown，不要额外文字。",
                user_text, images, temperature=temperature, timeout_sec=timeout_sec, json_object_mode=False,
            )
            fallback.json_mode = "prompt_instruct_fallback"
            return fallback
        return ModelCallResult(
            ok=False,
            error=f"http_400: {err_msg[:400]}",
            endpoint_used="openai_compat",
            latency_ms=latency,
        )

    if resp.status_code != 200:
        msg = ""
        try:
            msg = resp.json().get("error", {}).get("message") or resp.text[:400]
        except Exception:
            msg = resp.text[:400]
        return ModelCallResult(
            ok=False,
            error=f"http_{resp.status_code}: {msg[:400]}",
            endpoint_used="openai_compat",
            latency_ms=latency,
        )

    body = resp.json()
    content = body["choices"][0]["message"]["content"]
    usage = body.get("usage", {})
    parsed, json_mode = _try_parse_json(content, requested_format="response_format_json_object" if json_object_mode else "prompt_instruct")

    # 检查 finish_reason=length 或 content_filter
    finish_reason = body["choices"][0].get("finish_reason")
    extra_err = None
    if finish_reason == "length":
        extra_err = "finish_reason=length: output truncated"

    return ModelCallResult(
        ok=True,
        raw_text=content,
        parsed_json=parsed,
        error=extra_err,
        model=body.get("model", model),
        usage={
            "prompt_tokens": usage.get("prompt_tokens"),
            "completion_tokens": usage.get("completion_tokens"),
            "total_tokens": usage.get("total_tokens"),
        },
        endpoint_used="openai_compat",
        json_mode=json_mode,
        latency_ms=latency,
    )


# ---------------------------------------------------------------------------
# 端点 3：Google Gemini 免费层（零成本）
# ---------------------------------------------------------------------------
# 申请：https://aistudio.google.com/apikey（免费，1500 req/day）
# 文档：https://ai.google.dev/gemini-api/docs
# 模型：gemini-2.0-flash / gemini-1.5-flash — 都支持 vision + JSON
#
# env: GOOGLE_API_KEY（必需）；GOOGLE_MODEL（可选，默认 gemini-2.0-flash）

def _call_google_gemini(
    google_api_key: str,
    model: str,
    system: str,
    user_text: str,
    images: list[str],   # data URL 数组
    *,
    temperature: float = 0.1,
    timeout_sec: int = 120,
) -> ModelCallResult:
    """Google Gemini REST API，vision + 原生 JSON 输出。

    不依赖 base_url（固定是 generativelanguage.googleapis.com）。
    images 可以是 data URL ("data:image/png;base64,xxx") 或纯 base64。
    """
    import os as _os
    actual_model = model or _os.environ.get("GOOGLE_MODEL", "gemini-2.0-flash")

    # 把 images 转成 Gemini 的 inline_data 格式
    def _to_inline(img_ref: str) -> dict:
        mime = "image/png"
        data = img_ref
        if img_ref.startswith("data:"):
            # data:image/png;base64,XXXX
            head, payload = img_ref.split(",", 1)
            mime = head[5:].split(";")[0]
            data = payload
        return {"inline_data": {"mime_type": mime, "data": data}}

    parts: list[dict] = [{"text": user_text}]
    for img in images:
        parts.append(_to_inline(img))

    # systemInstruction 是 Gemini 推荐放系统提示词的字段
    system_instruction = None
    if system:
        system_instruction = {
            "parts": [{"text": system}],
        }

    generation_config = {
        "temperature": temperature,
        # 原生 JSON 输出——Gemini Free + Pro 都支持
        "response_mime_type": "application/json",
    }

    payload = {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": generation_config,
    }
    if system_instruction is not None:
        payload["systemInstruction"] = system_instruction

    url = f"https://generativelanguage.googleapis.com/v1beta/models/{actual_model}:generateContent"
    start = time.time()
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            resp = client.post(
                url,
                params={"key": google_api_key},
                json=payload,
                headers={"Content-Type": "application/json"},
            )
    except httpx.HTTPError as e:
        return ModelCallResult(
            ok=False,
            error=f"google_cloud_network: {type(e).__name__}: {str(e)[:200]}",
            endpoint_used="google_gemini",
            latency_ms=int((time.time() - start) * 1000),
        )

    latency = int((time.time() - start) * 1000)

    if resp.status_code != 200:
        msg = ""
        try:
            j = resp.json()
            err_obj = j.get("error", {}) if isinstance(j, dict) else {}
            msg = (err_obj.get("message") if isinstance(err_obj, dict) else "") or resp.text[:400]
        except Exception:
            msg = resp.text[:400]
        return ModelCallResult(
            ok=False,
            error=f"http_{resp.status_code}: {msg}",
            endpoint_used="google_gemini",
            latency_ms=latency,
        )

    body = resp.json()
    # Gemini 原生 JSON 输出：直接就是 parseable 的 JSON 字符串
    content = ""
    try:
        candidates = body.get("candidates") or []
        if candidates:
            content_parts = candidates[0].get("content", {}).get("parts", [])
            content = "".join(p.get("text", "") for p in content_parts)
    except Exception:
        pass

    # usageMetadata 是 Google 的字段
    um = body.get("usageMetadata", {})
    prompt_tok = um.get("promptTokenCount")
    comp_tok = um.get("candidatesTokenCount")
    total_tok = um.get("totalTokenCount")

    parsed, json_mode = _try_parse_json(content, requested_format="response_mime_type_application_json")
    return ModelCallResult(
        ok=True,
        raw_text=content,
        parsed_json=parsed,
        model=actual_model,
        usage={
            "prompt_tokens": prompt_tok,
            "completion_tokens": comp_tok,
            "total_tokens": total_tok,
        },
        endpoint_used="google_gemini",
        json_mode=json_mode,
        latency_ms=latency,
    )


# ---------------------------------------------------------------------------
# 端点 4：本地 Ollama（完全零成本，离线）
# ---------------------------------------------------------------------------
# 安装：https://ollama.com/download (Windows Desktop ~2GB)
# 启动：ollama serve
# 拉 vision 模型：ollama pull llava:latest (~4GB) 或 gemma3:4b
#
# env: OLLAMA_LOCAL=1  +  OLLAMA_LOCAL_URL (默认 http://localhost:11434)
#      OLLAMA_LOCAL_MODEL (默认 llava:latest)

def _call_ollama_local(
    local_url: str,
    model: str,
    system: str,
    user_text: str,
    images: list[str],
    *,
    temperature: float = 0.1,
    timeout_sec: int = 300,  # 本地模型可能较慢，给足时间
) -> ModelCallResult:
    """本地 Ollama /api/chat。images 可以是 base64 或 data URL。"""
    import base64 as _b64

    # 把 data URL 转纯 base64（Ollama 原生 API 接受纯 base64）
    clean_images = []
    for img in images:
        if img.startswith("data:"):
            _, payload = img.split(",", 1)
            clean_images.append(payload)
        else:
            clean_images.append(img)

    payload = {
        "model": model,
        "stream": False,
        "format": "json",
        "options": {"temperature": temperature},
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_text, "images": clean_images},
        ],
    }
    url = local_url.rstrip("/") + "/api/chat"
    start = time.time()
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            resp = client.post(url, json=payload, headers={"Content-Type": "application/json"})
    except httpx.HTTPError as e:
        return ModelCallResult(
            ok=False,
            error=f"ollama_local_network: {type(e).__name__}: {str(e)[:200]} (is ollama serve running?)",
            endpoint_used="ollama_local",
            latency_ms=int((time.time() - start) * 1000),
        )

    latency = int((time.time() - start) * 1000)
    if resp.status_code != 200:
        msg = ""
        try:
            msg = resp.json().get("error") or resp.text[:400]
        except Exception:
            msg = resp.text[:400]
        return ModelCallResult(
            ok=False,
            error=f"http_{resp.status_code}: {msg[:400]}",
            endpoint_used="ollama_local",
            latency_ms=latency,
        )

    body = resp.json()
    msg_obj = body.get("message", {})
    content = msg_obj.get("content", "") if isinstance(msg_obj, dict) else ""
    usage = body.get("usage", {})

    parsed, json_mode = _try_parse_json(content, requested_format="ollama_local_format_json")
    return ModelCallResult(
        ok=True,
        raw_text=content,
        parsed_json=parsed,
        model=body.get("model", model),
        usage={
            "prompt_tokens": usage.get("prompt_token_count") or usage.get("prompt_tokens"),
            "completion_tokens": usage.get("completion_token_count") or usage.get("completion_tokens"),
            "total_tokens": usage.get("total_token_count") or usage.get("total_tokens"),
        },
        endpoint_used="ollama_local",
        json_mode=json_mode,
        latency_ms=latency,
    )


# ---------------------------------------------------------------------------
# JSON 提取（双重保险）
# ---------------------------------------------------------------------------

def _try_parse_json(text: str, requested_format: str) -> tuple[Optional[dict], str]:
    """尝试从模型输出中提取 JSON。

    返回 (dict_or_None, json_mode_used)。
    """
    if not text or not text.strip():
        return None, "empty"
    t = text.strip()
    # 1. 直接 parse
    try:
        return json.loads(t), requested_format
    except Exception:
        pass
    # 2. 抠 ```json ... ``` 或 ``` ... ```
    for m in re.finditer(r"```(?:json)?\s*([\s\S]+?)```", t, re.IGNORECASE):
        try:
            return json.loads(m.group(1).strip()), f"markdown_extract({requested_format})"
        except Exception:
            continue
    # 3. 找第一个 { 和最后一个 }
    first = t.find("{")
    last = t.rfind("}")
    if first != -1 and last != -1 and last > first:
        snippet = t[first:last + 1]
        try:
            return json.loads(snippet), f"brace_extract({requested_format})"
        except Exception:
            pass
    return None, "json_parse_failed"


# ---------------------------------------------------------------------------
# 公共入口：自动路由 + 重试
# ---------------------------------------------------------------------------

def call_vision_parse(
    *,
    system_prompt: str,
    user_prompt: str,
    images: list[str],
    preferred_endpoint: str = "auto",
) -> ModelCallResult:
    """公共入口。端点按 preferred_endpoint 路由；auto 自动选最优。

    路由优先级（auto 模式）：
    1. google_gemini   — GOOGLE_API_KEY 存在时首选（免费层 1500 req/day）
    2. ollama_local    — localhost:11434 响应时次选（完全零成本离线）
    3. native          — Ollama Cloud 原生 /api/chat（需付费）
    4. openai          — Ollama Cloud OpenAI 兼容（需付费，备选）
    """
    cfg = get_config()
    base_url = cfg["base_url"]
    model = cfg["model"] or ""
    api_key = _api_key()
    google_key = _google_api_key()

    # 按 preferred_endpoint 构建路由链
    if preferred_endpoint == "auto":
        chain: list[str] = []
        if google_key:
            chain.append("google_gemini")
        if _ollama_local_running() or _env("OLLAMA_LOCAL"):
            chain.append("ollama_local")
        if api_key and not google_key:
            if _looks_like_openai_compat(base_url):
                # 明显 OpenAI 兼容端点（ModelScope / DeepSeek / OpenAI.com 等）→ 跳过 native 直接走 openai
                chain.append("openai")
            else:
                chain.extend(["native", "openai"])
        if not chain:
            # 什么都没配 → 返回清晰错误
            missing = []
            if not google_key:
                missing.append("MODELSCOPE_API_KEY / GOOGLE_API_KEY (免费申请)")
            if not _ollama_local_running():
                missing.append("本地 Ollama (ollama.com/download)")
            if not api_key:
                missing.append("任意云端 API Key")
            return ModelCallResult(
                ok=False,
                error="no model service configured. 需要至少一个:\n  - " + "\n  - ".join(missing),
            )
    elif preferred_endpoint in ("google", "google_gemini"):
        chain = ["google_gemini"]
    elif preferred_endpoint in ("local", "ollama_local"):
        chain = ["ollama_local"]
    elif preferred_endpoint == "native":
        chain = ["native", "openai"]
    elif preferred_endpoint == "openai":
        chain = ["openai", "native"]
    else:
        chain = ["google_gemini", "ollama_local", "native", "openai"]

    # 模型名检查（google / ollama_local 各自有默认）
    if not model and chain and chain[0] == "google_gemini":
        model = "gemini-2.0-flash"
    if not model and chain and chain[0] == "ollama_local":
        model = _env("OLLAMA_LOCAL_MODEL", "llava:latest")
    if not model and chain[0] in ("native", "openai"):
        return ModelCallResult(ok=False, error="Model not configured (OLLAMA_MODEL / GOOGLE_MODEL 等)")

    last_result: Optional[ModelCallResult] = None
    for ep in chain:
        # Google 端点不要走 api_key（Google 的 key 是 query param）
        key_to_pass = google_key if ep == "google_gemini" else api_key
        if key_to_pass is None and ep not in ("ollama_local",):
            # ollama_local 不需要 key
            continue

        result = _call_one(
            endpoint=ep,
            base_url=base_url,
            api_key=key_to_pass or "",
            model=model,
            system=system_prompt,
            user=user_prompt,
            images=images,
            temperature=cfg["temperature"],
            timeout=cfg["timeout_sec"],
        )
        last_result = result
        if result.ok and result.parsed_json is not None:
            return result
        # 4xx 客户端错误不要重试另一个端点（同样的鉴权/额度/路径问题）
        if result.error and any(
            tag in result.error
            for tag in ["http_401", "http_403", "http_404", "http_402"]
        ):
            return result
        # network_error 也不重试（Google Cloud / Ollama Local 各自独立）
        if result.error and any(
            tag in result.error
            for tag in ["google_cloud_network", "ollama_local_network"]
        ):
            return result
        continue

    return last_result or ModelCallResult(ok=False, error="no endpoint attempted")


def _call_one(endpoint: str, **kw) -> ModelCallResult:
    base_url = kw["base_url"]
    api_key = kw["api_key"]
    model = kw["model"]
    sys_p = kw["system"]
    user = kw["user"]
    imgs = kw["images"]
    temp = kw["temperature"]
    to = kw["timeout"]

    if endpoint == "native":
        return _call_native_chat(base_url, api_key, model, sys_p, user, imgs,
                                 temperature=temp, timeout_sec=to)
    elif endpoint == "openai":
        return _call_openai_compat(base_url, api_key, model, sys_p, user, imgs,
                                   temperature=temp, timeout_sec=to, json_object_mode=True)
    elif endpoint == "google_gemini":
        return _call_google_gemini(api_key, model, sys_p, user, imgs,
                                  temperature=temp, timeout_sec=to)
    elif endpoint == "ollama_local":
        local_url = _env("OLLAMA_LOCAL_URL", "http://localhost:11434")
        return _call_ollama_local(local_url, model, sys_p, user, imgs,
                                  temperature=temp, timeout_sec=max(to, 300))
    else:
        return ModelCallResult(ok=False, error=f"unknown endpoint {endpoint}")


# ---------------------------------------------------------------------------
# 列出账号可用模型（用于排查）
# ---------------------------------------------------------------------------

def list_cloud_models() -> tuple[bool, list[dict] | None, str]:
    """GET /api/tags。返回 (ok, models_list_or_None, error_msg)。"""
    cfg = get_config()
    api_key = _api_key()
    if not api_key:
        return False, None, "API key not set"
    # 原生端点是 https://ollama.com/api/tags，不是 /v1/api/tags
    base = cfg["base_url"].rstrip("/")
    if base.endswith("/v1"):
        base = base[:-3]
    url = f"{base}/api/tags"
    try:
        with httpx.Client(timeout=30) as client:
            resp = client.get(url, headers={"Authorization": f"Bearer {api_key}"})
    except httpx.HTTPError as e:
        return False, None, f"network: {type(e).__name__}: {str(e)[:200]}"
    if resp.status_code != 200:
        return False, None, f"http_{resp.status_code}: {resp.text[:300]}"
    data = resp.json()
    return True, data.get("models", []), ""
