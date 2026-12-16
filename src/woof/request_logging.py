"""Request-level MCP logging.

One Woof instance serves every MCP host on the machine at once. To attribute
a failure, the log must tell which host (MCP client) made each request and
which tool or resource it asked for.

Logged at INFO:

- once per MCP session, the first time it is seen: the client name and
  version and the negotiated protocol version;
- once per request: the method, plus the tool name for ``tools/call`` and
  the URI for ``resources/read``, with the client name.

Never logged: tool arguments, results, or anything else from the request
body, since those carry library names and file paths.

The session id comes from the ``mcp-session-id`` HTTP header, sent with
protocol versions up to 2025-11-25. Stateless protocol versions send no
session header; their requests are logged with ``session=-`` and no session
line.
"""

from __future__ import annotations

import logging
from collections import OrderedDict
from typing import Any

from fastmcp.server.dependencies import get_http_headers
from fastmcp.server.middleware import CallNext, Middleware, MiddlewareContext

__all__ = ["RequestLoggingMiddleware"]

_log = logging.getLogger("woof.requests")

# Bounded memory of sessions already announced; a long-lived instance sees
# many short sessions (each host reconnect opens one).
_MAX_REMEMBERED_SESSIONS = 512

# Characters of the session id shown in logs: enough to correlate lines.
_SESSION_ID_CHARS = 8


def _session_id() -> str | None:
    session_id = get_http_headers(include={"mcp-session-id"}).get("mcp-session-id")
    return session_id or None


def _client_details(context: MiddlewareContext[Any]) -> tuple[str, str, str]:
    """``(client name, client version, protocol version)``, ``"?"`` when unknown."""
    ctx = context.fastmcp_context
    try:
        params = ctx.session.client_params if ctx is not None else None
    except (AttributeError, RuntimeError, ValueError) as exc:
        _log.debug("No MCP client parameters for this request: %s", exc)
        params = None
    if params is None:
        return "?", "?", "?"
    info = getattr(params, "client_info", None)
    name = getattr(info, "name", None) or "?"
    version = getattr(info, "version", None) or "?"
    protocol = getattr(params, "protocol_version", None) or "?"
    return str(name), str(version), str(protocol)


def _request_detail(method: str | None, message: Any) -> str:
    """Tool name or resource URI for the methods where it identifies the request."""
    if method == "tools/call":
        name = getattr(message, "name", None)
        return f" tool={name}" if name else ""
    if method == "resources/read":
        uri = getattr(message, "uri", None)
        return f" uri={uri}" if uri else ""
    return ""


class RequestLoggingMiddleware(Middleware):
    """FastMCP middleware writing one INFO line per MCP request (see module docstring)."""

    def __init__(self, logger: logging.Logger | None = None) -> None:
        self._log = logger or _log
        self._seen_sessions: OrderedDict[str, None] = OrderedDict()

    def _announce_session(self, session_id: str, client: tuple[str, str, str]) -> None:
        if session_id in self._seen_sessions:
            self._seen_sessions.move_to_end(session_id)
            return
        self._seen_sessions[session_id] = None
        if len(self._seen_sessions) > _MAX_REMEMBERED_SESSIONS:
            self._seen_sessions.popitem(last=False)
        name, version, protocol = client
        self._log.info(
            "MCP session %s: client=%s %s protocol=%s",
            session_id[:_SESSION_ID_CHARS],
            name,
            version,
            protocol,
        )

    async def on_request(
        self,
        context: MiddlewareContext[Any],
        call_next: CallNext[Any, Any],
    ) -> Any:
        try:
            session_id = _session_id()
            client = _client_details(context)
            if session_id is not None:
                self._announce_session(session_id, client)
            self._log.info(
                "MCP request session=%s client=%s method=%s%s",
                session_id[:_SESSION_ID_CHARS] if session_id else "-",
                client[0],
                context.method or "?",
                _request_detail(context.method, context.message),
            )
        except Exception as exc:  # noqa: BLE001 — logging must never break a request
            self._log.debug("Request logging failed: %s", exc, exc_info=True)
        return await call_next(context)
