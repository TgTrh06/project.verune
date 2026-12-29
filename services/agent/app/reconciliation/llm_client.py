from __future__ import annotations

import json
import os
import threading
import time
from dataclasses import dataclass
from typing import Any, Literal

import httpx


@dataclass(frozen=True)
class ProviderTarget:
    name: str
    base_url: str
    api_key: str
    model: str


@dataclass(frozen=True)
class LlmCallResult:
    parsed: dict[str, Any] | None
    provider: str
    model: str
    prompt_tokens: int = 0
    completion_tokens: int = 0


def _parse_json_object(text: str | None) -> dict[str, Any] | None:
    if not text:
        return None
    cleaned = text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            try:
                parsed = json.loads(cleaned[start : end + 1])
                if isinstance(parsed, dict):
                    return parsed
            except Exception:
                pass
    return None


class ReconciliationLlmClient:
    """OpenAI-compatible failover client with Beeknoee-only 2-tier routing, Circuit Breaker & HTTP pooling."""

    def __init__(
        self,
        timeout_seconds: float = 6.0,
        total_budget_seconds: float = 9.0,
        circuit_failure_threshold: int = 2,
        circuit_cooldown_seconds: float = 120.0,
    ) -> None:
        self.timeout_seconds = timeout_seconds
        self.total_budget_seconds = total_budget_seconds
        self.circuit_failure_threshold = circuit_failure_threshold
        self.circuit_cooldown_seconds = circuit_cooldown_seconds
        self._lock = threading.Lock()
        self._client: httpx.Client | None = None
        self._failure_counts: dict[str, int] = {}
        self._circuit_open_until: dict[str, float] = {}

    def _get_client(self) -> httpx.Client:
        with self._lock:
            if self._client is None or self._client.is_closed:
                self._client = httpx.Client(
                    limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
                    timeout=self.timeout_seconds,
                )
            return self._client

    def close(self) -> None:
        with self._lock:
            if self._client is not None and not self._client.is_closed:
                self._client.close()
            self._client = None

    def mode(self) -> str:
        raw = os.getenv("AGENT_LLM_MODE", "auto").strip().lower()
        return raw if raw in ("auto", "deterministic") else "auto"

    def provider_lock(self) -> str:
        return os.getenv("AGENT_LLM_PROVIDER", "").strip().lower()

    def active_models_info(self) -> dict[str, str]:
        locked = self.provider_lock()
        primary = os.getenv("BEEKNOEE_MODEL", "bee-tok/gemini-3.5-flash").strip() or "bee-tok/gemini-3.5-flash"
        repair = os.getenv("BEEKNOEE_REPAIR_MODEL", "bee/gemini-4-hydrogen").strip() or "bee/gemini-4-hydrogen"
        if locked == "beeknoee" or os.getenv("BEEKNOEE_API_KEY", "").strip():
            return {"provider": "beeknoee", "primary": primary, "repair": repair}
        if locked == "openrouter" or os.getenv("OPENROUTER_API_KEY", "").strip():
            m = os.getenv("OPENROUTER_MODEL", "deepseek/deepseek-v4-flash-0731").strip()
            return {"provider": "openrouter", "primary": m, "repair": m}
        if os.getenv("OPENAI_API_KEY", "").strip():
            m = os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip()
            return {"provider": "openai", "primary": m, "repair": m}
        return {"provider": locked or "deterministic", "primary": primary, "repair": repair}

    def _providers(self, tier: Literal["primary", "repair"] = "primary") -> list[ProviderTarget]:
        if self.mode() == "deterministic":
            return []

        locked = self.provider_lock()
        providers: list[ProviderTarget] = []

        def _allow(name: str) -> bool:
            return not locked or locked == name

        beeknoee_key = os.getenv("BEEKNOEE_API_KEY", "").strip()
        if _allow("beeknoee") and beeknoee_key:
            beeknoee_url = (
                os.getenv("BEEKNOEE_BASE_URL", "https://platform.beeknoee.com/v1").strip().rstrip("/")
            )
            primary_model = os.getenv("BEEKNOEE_MODEL", "bee-tok/gemini-3.5-flash").strip() or "bee-tok/gemini-3.5-flash"
            repair_model = os.getenv("BEEKNOEE_REPAIR_MODEL", "bee/gemini-4-hydrogen").strip() or "bee/gemini-4-hydrogen"
            chosen_model = repair_model if tier == "repair" else primary_model
            providers.append(
                ProviderTarget(
                    name="beeknoee",
                    base_url=beeknoee_url,
                    api_key=beeknoee_key,
                    model=chosen_model,
                )
            )
            # If repair model differs from primary, keep primary as secondary fallback on same provider
            if tier == "repair" and primary_model != repair_model:
                providers.append(
                    ProviderTarget(
                        name="beeknoee",
                        base_url=beeknoee_url,
                        api_key=beeknoee_key,
                        model=primary_model,
                    )
                )

        openrouter_key = os.getenv("OPENROUTER_API_KEY", "").strip()
        if _allow("openrouter") and openrouter_key:
            openrouter_url = (
                os.getenv("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1").strip().rstrip("/")
            )
            openrouter_model = (
                os.getenv("OPENROUTER_MODEL", "deepseek/deepseek-v4-flash-0731").strip()
                or "deepseek/deepseek-v4-flash-0731"
            )
            providers.append(
                ProviderTarget(
                    name="openrouter",
                    base_url=openrouter_url,
                    api_key=openrouter_key,
                    model=openrouter_model,
                )
            )

        openai_key = os.getenv("OPENAI_API_KEY", "").strip()
        if _allow("openai") and openai_key:
            openai_url = (
                os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1").strip().rstrip("/")
            )
            openai_model = os.getenv("OPENAI_MODEL", "gpt-4o-mini").strip() or "gpt-4o-mini"
            providers.append(
                ProviderTarget(
                    name="openai",
                    base_url=openai_url,
                    api_key=openai_key,
                    model=openai_model,
                )
            )

        return providers

    def is_live_configured(self) -> bool:
        return len(self._providers()) > 0

    def _is_circuit_open(self, provider_name: str, now: float | None = None) -> bool:
        ts = time.monotonic() if now is None else now
        with self._lock:
            open_until = self._circuit_open_until.get(provider_name, 0.0)
            return ts < open_until

    def record_failure(self, provider_name: str) -> None:
        now = time.monotonic()
        with self._lock:
            count = self._failure_counts.get(provider_name, 0) + 1
            self._failure_counts[provider_name] = count
            if count >= self.circuit_failure_threshold:
                self._circuit_open_until[provider_name] = now + self.circuit_cooldown_seconds

    def record_success(self, provider_name: str) -> None:
        with self._lock:
            self._failure_counts[provider_name] = 0
            self._circuit_open_until.pop(provider_name, None)

    def reset_circuit_breakers(self) -> None:
        with self._lock:
            self._failure_counts.clear()
            self._circuit_open_until.clear()

    def circuit_breaker_states(self) -> dict[str, dict[str, Any]]:
        now = time.monotonic()
        configured = [p.name for p in self._providers()]
        base_names = ["beeknoee"] if self.provider_lock() == "beeknoee" else ["beeknoee", "openrouter", "openai"]
        all_names = list(dict.fromkeys([*base_names, *configured, *self._failure_counts.keys()]))
        states: dict[str, dict[str, Any]] = {}
        with self._lock:
            for name in all_names:
                open_until = self._circuit_open_until.get(name, 0.0)
                retry_after = max(0.0, open_until - now)
                states[name] = {
                    "status": "open" if retry_after > 0 else "closed",
                    "consecutiveFailures": self._failure_counts.get(name, 0),
                    "retryAfterSec": round(retry_after, 1),
                }
        return states

    def _execute_chat(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        image_base64: str | None = None,
        image_mime: str = "image/png",
        extra_images: list[tuple[str, str, str]] | None = None,
        image_detail: Literal["auto", "high", "low"] = "high",
        tier: Literal["primary", "repair"] = "primary",
        reasoning_effort: Literal["low", "medium", "high"] | None = None,
        temperature: float = 0.05,
        max_tokens: int = 1200,
        json_mode: bool = False,
        allow_live: bool = True,
        timeout_seconds: float | None = None,
        budget_seconds: float | None = None,
    ) -> tuple[str | None, str, str, int, int]:
        """Returns (text_or_None, provider_name, model_name, prompt_tokens, completion_tokens)."""
        if not allow_live:
            return None, "deterministic", "", 0, 0

        providers = self._providers(tier=tier)
        if not providers:
            return None, "deterministic", "", 0, 0

        has_images = bool(image_base64) or bool(extra_images)
        if has_images:
            user_content: Any = [{"type": "text", "text": user_prompt}]
            if image_base64:
                user_content.append(
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": f"data:{image_mime};base64,{image_base64}",
                            "detail": image_detail,
                        },
                    }
                )
            for label, crop_b64, crop_mime in extra_images or []:
                user_content.append({"type": "text", "text": f"[Ảnh phóng to vùng: {label}]"})
                user_content.append(
                    {
                        "type": "image_url",
                        "image_url": {
                            "url": f"data:{crop_mime};base64,{crop_b64}",
                            "detail": image_detail,
                        },
                    }
                )
        else:
            user_content = user_prompt

        messages: list[dict[str, Any]] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ]

        default_budget = 30.0 if has_images else self.total_budget_seconds
        default_timeout = 24.0 if has_images else self.timeout_seconds
        total_budget = default_budget if budget_seconds is None else max(2.0, budget_seconds)
        per_req_timeout = default_timeout if timeout_seconds is None else max(2.0, timeout_seconds)
        deadline = time.monotonic() + total_budget
        client = self._get_client()

        for target in providers:
            if self._is_circuit_open(target.name):
                continue
            remaining = deadline - time.monotonic()
            if remaining <= 0.75:
                break
            req_timeout = min(per_req_timeout, remaining)
            try:
                payload: dict[str, Any] = {
                    "model": target.model,
                    "messages": messages,
                    "temperature": temperature,
                    "max_tokens": max_tokens,
                }
                if json_mode:
                    payload["response_format"] = {"type": "json_object"}
                if reasoning_effort and target.name == "beeknoee":
                    payload["reasoning_effort"] = reasoning_effort

                headers = {
                    "Authorization": f"Bearer {target.api_key}",
                    "Content-Type": "application/json",
                }
                if target.name == "openrouter":
                    headers["HTTP-Referer"] = "https://pyneath.vercel.app"
                    headers["X-Title"] = "Verune B2B Invoice Reconciliation"

                resp = client.post(
                    f"{target.base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                    timeout=req_timeout,
                )
                if resp.status_code == 429 or resp.status_code >= 500:
                    self.record_failure(target.name)
                    continue
                if resp.status_code >= 400:
                    continue
                data = resp.json()
                usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
                p_tok = int(usage.get("prompt_tokens") or 0)
                c_tok = int(usage.get("completion_tokens") or 0)
                choices = data.get("choices") or []
                if not choices:
                    continue
                content = choices[0].get("message", {}).get("content", "")
                if isinstance(content, str) and content.strip():
                    self.record_success(target.name)
                    return content.strip(), target.name, target.model, max(0, p_tok), max(0, c_tok)
            except Exception:
                self.record_failure(target.name)
                continue

        return None, "deterministic", "", 0, 0

    def chat_completion(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        image_base64: str | None = None,
        image_mime: str = "image/png",
        extra_images: list[tuple[str, str, str]] | None = None,
        image_detail: Literal["auto", "high", "low"] = "high",
        tier: Literal["primary", "repair"] = "primary",
        reasoning_effort: Literal["low", "medium", "high"] | None = None,
        temperature: float = 0.05,
        max_tokens: int = 1200,
        json_mode: bool = False,
        allow_live: bool = True,
        timeout_seconds: float | None = None,
        budget_seconds: float | None = None,
    ) -> tuple[str | None, str]:
        """Backward-compatible wrapper returning (response_text_or_None, provider_used_name)."""
        text, provider, _model, _pt, _ct = self._execute_chat(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            image_base64=image_base64,
            image_mime=image_mime,
            extra_images=extra_images,
            image_detail=image_detail,
            tier=tier,
            reasoning_effort=reasoning_effort,
            temperature=temperature,
            max_tokens=max_tokens,
            json_mode=json_mode,
            allow_live=allow_live,
            timeout_seconds=timeout_seconds,
            budget_seconds=budget_seconds,
        )
        return text, provider

    def chat_json_with_meta(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        image_base64: str | None = None,
        image_mime: str = "image/png",
        extra_images: list[tuple[str, str, str]] | None = None,
        image_detail: Literal["auto", "high", "low"] = "high",
        tier: Literal["primary", "repair"] = "primary",
        reasoning_effort: Literal["low", "medium", "high"] | None = None,
        temperature: float = 0.05,
        max_tokens: int = 1400,
        allow_live: bool = True,
        timeout_seconds: float | None = None,
        budget_seconds: float | None = None,
    ) -> LlmCallResult:
        text, provider, model, p_tok, c_tok = self._execute_chat(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            image_base64=image_base64,
            image_mime=image_mime,
            extra_images=extra_images,
            image_detail=image_detail,
            tier=tier,
            reasoning_effort=reasoning_effort,
            temperature=temperature,
            max_tokens=max_tokens,
            json_mode=True,
            allow_live=allow_live,
            timeout_seconds=timeout_seconds,
            budget_seconds=budget_seconds,
        )
        parsed = _parse_json_object(text)
        return LlmCallResult(
            parsed=parsed,
            provider=provider,
            model=model,
            prompt_tokens=p_tok,
            completion_tokens=c_tok,
        )

    def chat_json(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        image_base64: str | None = None,
        image_mime: str = "image/png",
        temperature: float = 0.05,
        max_tokens: int = 1200,
        allow_live: bool = True,
        timeout_seconds: float | None = None,
        budget_seconds: float | None = None,
    ) -> tuple[dict[str, Any] | None, str]:
        res = self.chat_json_with_meta(
            system_prompt=system_prompt,
            user_prompt=user_prompt,
            image_base64=image_base64,
            image_mime=image_mime,
            temperature=temperature,
            max_tokens=max_tokens,
            allow_live=allow_live,
            timeout_seconds=timeout_seconds,
            budget_seconds=budget_seconds,
        )
        return res.parsed, res.provider


default_llm_client = ReconciliationLlmClient()
