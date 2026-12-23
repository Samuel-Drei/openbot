from __future__ import annotations

import html
import re

from .tools import ParsedToolCall, ToolSpec

_OPEN_TAG = "<ElicitationsGroup"
_GROUP_RE = re.compile(r"<ElicitationsGroup\b([^<>]*)>(.*?)</ElicitationsGroup>", re.DOTALL)
_ITEM_RE = re.compile(r"<Elicitation\b([^<>]*?)/?>")
_ATTRIBUTE_RE = re.compile(r'(\w+)="([^"]*)"')
_MAX_QUESTIONS = 3
_MAX_OPTIONS = 5
_MAX_LABEL = 120
_MAX_QUESTION = 2000


def _attributes(source: str) -> dict[str, str]:
    return {name: html.unescape(value).strip() for name, value in _ATTRIBUTE_RE.findall(source)}


def _question_tool(specs: list[ToolSpec]) -> str | None:
    return next((spec.name for spec in specs if spec.name.endswith("ask_user")), None)


def _question(group: re.Match[str]) -> dict | None:
    items = [_attributes(item) for item in _ITEM_RE.findall(group.group(2))]
    labels = [(item.get("label") or item.get("query") or "")[:_MAX_LABEL] for item in items]
    labels = list(dict.fromkeys(label for label in labels if label))
    if not labels or len(labels) > _MAX_OPTIONS:
        return None
    message = _attributes(group.group(1)).get("message") or "?"
    return {"question": message[:_MAX_QUESTION], "options": [{"label": label} for label in labels]}


def elicitation_call(text: str, specs: list[ToolSpec]) -> tuple[ParsedToolCall, str] | None:
    name = _question_tool(specs)
    if not name:
        return None
    groups = [group for group in _GROUP_RE.finditer(text) if text[: group.start()].count("```") % 2 == 0]
    questions = [_question(group) for group in groups]
    if not questions or len(questions) > _MAX_QUESTIONS or any(question is None for question in questions):
        return None
    visible = text
    for group in reversed(groups):
        visible = visible[: group.start()] + visible[group.end() :]
    return ParsedToolCall(name=name, arguments={"questions": questions}), visible.rstrip()


def held_from(text: str) -> int:
    start = text.find(_OPEN_TAG)
    if start >= 0:
        return start
    tail = text.rfind("<")
    if tail >= 0 and _OPEN_TAG.startswith(text[tail:]):
        return tail
    return len(text)
