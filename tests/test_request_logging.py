"""Tests for woof.request_logging: one log line per MCP request, never the arguments."""

from __future__ import annotations

import logging
from unittest.mock import patch

import pytest
from fastmcp import Client, FastMCP

from woof.request_logging import RequestLoggingMiddleware

_SECRET_ARGUMENT = "/private/path/to/library"


def _server() -> FastMCP:
    mcp = FastMCP("test")
    mcp.add_middleware(RequestLoggingMiddleware())

    @mcp.tool
    def echo(text: str) -> str:
        return text

    @mcp.resource("ui://test/page")
    def page() -> str:
        return "<html></html>"

    return mcp


def _request_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [r.getMessage() for r in caplog.records if r.name == "woof.requests"]


@pytest.mark.asyncio
async def test_logs_tool_name_and_resource_uri_without_arguments(caplog) -> None:
    with caplog.at_level(logging.INFO, logger="woof.requests"):
        async with Client(_server()) as client:
            await client.call_tool("echo", {"text": _SECRET_ARGUMENT})
            await client.read_resource("ui://test/page")

    lines = _request_lines(caplog)
    assert any("method=tools/call tool=echo" in line for line in lines)
    assert any("method=resources/read uri=ui://test/page" in line for line in lines)
    assert all(_SECRET_ARGUMENT not in line for line in lines)
    assert all("client=" in line for line in lines if "method=" in line)


@pytest.mark.asyncio
async def test_announces_each_session_once(caplog) -> None:
    with (
        caplog.at_level(logging.INFO, logger="woof.requests"),
        patch("woof.request_logging._session_id", return_value="0123456789abcdef"),
    ):
        async with Client(_server()) as client:
            await client.list_tools()
            await client.call_tool("echo", {"text": "hi"})

    lines = _request_lines(caplog)
    session_lines = [line for line in lines if line.startswith("MCP session")]
    assert len(session_lines) == 1
    assert session_lines[0].startswith("MCP session 01234567: client=")
    assert any("session=01234567" in line and "tool=echo" in line for line in lines)


@pytest.mark.asyncio
async def test_logging_failure_never_breaks_the_request() -> None:
    with patch("woof.request_logging._session_id", side_effect=RuntimeError("boom")):
        async with Client(_server()) as client:
            result = await client.call_tool("echo", {"text": "still works"})
    assert result.data == "still works"


def test_remembered_sessions_are_bounded() -> None:
    middleware = RequestLoggingMiddleware(logger=logging.getLogger("test.requests"))
    with patch("woof.request_logging._MAX_REMEMBERED_SESSIONS", 3):
        for i in range(10):
            middleware._announce_session(f"session-{i}", ("c", "1", "p"))
    assert len(middleware._seen_sessions) == 3
