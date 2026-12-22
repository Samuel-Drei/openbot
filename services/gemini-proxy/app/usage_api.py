"""``GET /v1/usage``: the account's current Gemini usage windows.

Small, stable shape for clients that show a usage meter (for example OpenBot).
Each window is ``{"used_percent": 0-100, "window_minutes": int | None,
"resets_at": epoch seconds | None}``. ``primary`` is the short window (5 h),
``secondary`` the weekly one. Both are ``null`` when Google does not report
usage for the account (guest tier, or a degraded session).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request

from .auth import require_api_key

router = APIRouter(tags=["usage"])

_WINDOW_MINUTES = {"current_5h": 300, "weekly": 10080}


def _window(raw: Any, minutes: int | None) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    pct = raw.get("usage_percentage")
    if pct is None and isinstance(raw.get("usage_level"), (int, float)):
        pct = raw["usage_level"] * 100
    if not isinstance(pct, (int, float)):
        return None
    resets_at = None
    stamp = raw.get("reset_at")
    if isinstance(stamp, str):
        try:
            resets_at = int(datetime.fromisoformat(stamp).timestamp())
        except ValueError:
            resets_at = None
    return {
        "used_percent": max(0.0, min(100.0, float(pct))),
        "window_minutes": minutes,
        "resets_at": resets_at,
        "remaining_credits": raw.get("remaining_credits"),
    }


@router.get("/v1/usage")
async def usage(request: Request, _: None = Depends(require_api_key)) -> dict:
    service = request.app.state.gemini
    try:
        client = await service.get_client()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=503, detail=f"Gemini client unavailable: {exc}")
    info = getattr(client, "usage_info", None) or {}
    tier = info.get("tier") if isinstance(info, dict) else None
    return {
        "object": "usage",
        "tier": tier.get("label") if isinstance(tier, dict) else None,
        "primary": _window(info.get("current_5h"), _WINDOW_MINUTES["current_5h"]),
        "secondary": _window(info.get("weekly"), _WINDOW_MINUTES["weekly"]),
    }
