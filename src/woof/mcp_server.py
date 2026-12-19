"""MCP server exposing OuEstCharlie tools to the host."""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import textwrap
from collections.abc import Callable
from importlib.resources import files
from typing import Annotated, Any, TypedDict

from fastmcp import Context, FastMCP
from fastmcp.apps import AppConfig, ResourceCSP
from mcp.types import Icon, ToolAnnotations
from pydantic import BeforeValidator
from wally.tool_docs import FILTERS_DOC, FULL_TEXT_FILTER_DOC, SORT_BY_DOC, SORT_ORDER_DOC

from .agent_client import AgentClient, AgentError
from .config import LibraryConfig, WoofConfig
from .gallery_session_manager import GallerySessionManager
from .http_server import get_gallery_html
from .indexing_session_manager import IndexingSessionManager
from .request_logging import RequestLoggingMiddleware

_log = logging.getLogger(__name__)


def _arg_doc(text: str) -> str:
    """Indent a multi-line argument description shared with Wally for embedding in an
    ``Args:`` section, so the docstring parser attaches it to its parameter."""
    first, _, rest = text.partition("\n")
    return first + ("\n" + textwrap.indent(rest, " " * 20) if rest else "")


# FastMCP keeps only the docstring text before its first section: ``Args:`` become
# parameter descriptions and ``Returns:`` is dropped. What the model needs to know
# about a result is therefore written in the description itself.
_FILTERS_ARG = _arg_doc(FILTERS_DOC)
_FULL_TEXT_FILTER_ARG = _arg_doc(FULL_TEXT_FILTER_DOC)

_GALLERY_URI = "ui://gallery/ouestcharlie"

# Server icon sent in the ``initialize`` result's serverInfo. Embedded as a data
# URI (not an https URL) so clients render it offline, without any outside request.
_ICON_PNG = (files("woof") / "icon-96.png").read_bytes()
_SERVER_ICONS = [
    Icon(
        src="data:image/png;base64," + base64.b64encode(_ICON_PNG).decode("ascii"),
        mime_type="image/png",
        sizes=["96x96"],
    )
]


def _json_coercer(expected_type: type, param_name: str) -> Callable[[Any], Any]:
    """Build a pydantic ``BeforeValidator`` that tolerates JSON-stringified arguments.

    Some MCP clients (observed with Claude Desktop's CoWork mode) serialize
    object/array-typed tool arguments to JSON strings instead of sending them
    as native objects/arrays. Running as a ``BeforeValidator`` (i.e. before
    pydantic's own type check) lets the argument keep a clean ``array``/``object``
    JSON schema — so well-behaved clients render the correct input widget — while
    a stringified value is still parsed rather than rejected.
    """

    def _coerce(value: Any) -> Any:
        if not isinstance(value, str):
            # Native value or None: let pydantic validate against expected_type.
            return value
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError as exc:
            raise ValueError(
                f"{param_name} must be a {expected_type.__name__} or JSON string"
            ) from exc
        return parsed

    return _coerce


# Reusable argument annotations: clean array/object schema + JSON-string tolerance.
# Callers supply a matching literal default (``= []`` / ``= {}``); a mutable default is
# safe here because the tool bodies only read these arguments, never mutate them.
JsonStrList = Annotated[list[str], BeforeValidator(_json_coercer(list, "argument"))]
JsonDict = Annotated[dict[str, Any], BeforeValidator(_json_coercer(dict, "argument"))]


# One entry of ``get_summary``'s result: a library and its summary (or ``{"error": ...}``).
# Typed so the output schema declares its items: ``list[Any]`` gives ``"items": {}``, which the
# MCP Inspector flags and some clients mishandle. No docstring: it would be sent as the schema's
# description in tools/list.
class LibrarySummary(TypedDict):
    name: str
    summary: dict[str, Any]


class McpServer:
    """Woof MCP server.

    Exposes tools to the host and registers the gallery
    as an MCP App resource.

    Roles:
    - MCP server  → host/harness (tool registration via FastMCP)
    - MCP client  → agents (Whitebeard, Wally) via AgentClient
    """

    def __init__(
        self,
        config: WoofConfig,
        server_urls: list[str],
        agent_client: AgentClient,
        session_manager: GallerySessionManager,
        indexing_session_manager: IndexingSessionManager,
        token: str | None = None,
    ) -> None:
        """
        Args:
            server_urls: Candidate URLs (e.g. ``http://localhost:<port>``,
                ``http://127.0.0.1:<port>``) this MCP server is reachable at
                over HTTP — embedded in tool results and the gallery CSP.
            token: The master bearer token that guards the HTTP server. Not
                embedded in tool results or the gallery HTML — the frontend
                authenticates with per-session tokens instead (the merged
                ``token`` from ``browse_gallery``, the ``session_id`` from
                ``index_library``). ``None`` is only meaningful for tests that
                construct a ``McpServer`` without ever serving it over HTTP.
        """
        self.config = config
        self._agent = agent_client
        self._sessions = session_manager
        self._indexing_sessions = indexing_session_manager
        self._token = token
        self.server_urls = server_urls
        self.server_url = server_urls[0]

        self.mcp = FastMCP("ouestcharlie-woof", icons=_SERVER_ICONS)
        self.mcp.add_middleware(RequestLoggingMiddleware())
        self._register_tools()
        self._register_gallery_resource()

    # ------------------------------------------------------------------
    # Tool registration
    # ------------------------------------------------------------------

    def _register_tools(self) -> None:
        mcp = self.mcp

        @mcp.tool(annotations=ToolAnnotations(destructive_hint=True))
        async def register_library(
            name: str,
            path: str,
            library_type: str = "filesystem",
            excluded_tag_prefixes: list[str] | None = None,
        ) -> dict[str, Any]:
            """Register a photo library, or update a registered one.

            Registering again under an existing ``name`` replaces its configuration.
            Run ``index_library`` before searching a new library. Returns the
            configuration; ``reindexRequired: true`` when the excluded prefixes of a
            registered library change (run ``index_library`` with
            ``force_full_index=True``).

            Args:
                name: Unique label for this library (e.g. "kDrive Photos").
                path: Absolute path to the photo root directory.
                library_type: ``"filesystem"`` (default) or ``"cloud_mount"`` for a
                    cloud-sync folder (kDrive, OneDrive, Google Drive, Dropbox).
                excluded_tag_prefixes: Tags kept out of the index (sidecars are left
                    untouched): a ``|``-separated tag equal to or below a prefix, by
                    whole levels, ignoring case. ``[]`` disables it. Omitted: the
                    current value, or ``["darktable"]`` for a new library.
            """
            existing = self.config.get_library(name)
            if excluded_tag_prefixes is None and existing is not None:
                excluded_tag_prefixes = existing.excluded_tag_prefixes
            library = LibraryConfig.create(
                name=name,
                path=path,
                library_type=library_type,
                excluded_tag_prefixes=excluded_tag_prefixes,
            )
            self.config.add_library(library)
            _log.info("Library %r added at %s (type=%s)", name, path, library_type)
            result: dict[str, Any] = {**library.to_dict(), "status": "added"}
            if (
                existing is not None
                and existing.excluded_tag_prefixes != library.excluded_tag_prefixes
            ):
                result["reindexRequired"] = True
                result["message"] = (
                    "Excluded tag prefixes changed. Run index_library with "
                    "force_full_index=True for the indexed tags to reflect it."
                )
            return result

        @mcp.tool(annotations=ToolAnnotations(destructive_hint=True))
        async def unregister_library(
            library_name: str,
            purge_metadata: bool = False,
        ) -> dict[str, Any]:
            """Unregister a photo library. Photos and XMP sidecars are never touched.

            Args:
                library_name: Name of the library to unregister.
                purge_metadata: Also delete the library's ``.ouestcharlie/`` folder
                    (index, thumbnails, previews). Defaults to False.
            """
            library = self._require_library(library_name)
            if purge_metadata:
                # Delegate the destructive delete to Whitebeard (the write
                # agent that owns .ouestcharlie/); only forget on success so a
                # failed purge leaves the library registered for a retry.
                await self._agent.call_tool("whitebeard", "purge_metadata", {}, library)
            self.config.remove_library(library_name)
            _log.info("Library %r removed (purge_metadata=%s)", library_name, purge_metadata)
            return {"name": library_name, "status": "removed", "metadataPurged": purge_metadata}

        @mcp.tool(annotations=ToolAnnotations(read_only_hint=True))
        async def list_libraries() -> dict[str, Any]:
            """List the registered photo libraries: ``name``, ``path`` and ``type``
            of each. Pass ``name`` as ``library_name`` to the other tools."""
            return {"libraries": [b.to_dict() for b in self.config.libraries]}

        async def _get_summary_tool(
            library_name: str = "",
            filters: JsonDict = {},  # noqa: B006 — pydantic Field(default_factory) supplies the real default
            full_text_filter: JsonDict = {},  # noqa: B006
        ) -> list[LibrarySummary]:
            args: dict[str, Any] = {}
            if filters:
                args["filters"] = filters
            if full_text_filter:
                args["full_text_filter"] = full_text_filter

            libraries = (
                [self._require_library(library_name)] if library_name else self.config.libraries
            )
            result: list[LibrarySummary] = []
            for b in libraries:
                summary: dict[str, Any]
                try:
                    summary = await self._agent.call_tool("wally", "get_summary", args, b)
                except AgentError as exc:
                    _log.error("get_summary(%r) failed: %s", b.name, exc)
                    summary = {"error": str(exc)}
                result.append(LibrarySummary(name=b.name, summary=summary))
            return result

        # Docstring assigned before registration — the decorator below reads
        # __doc__ immediately to build the tool description.
        _get_summary_tool.__doc__ = """Compute aggregate statistics for photos matching a filter.

            An empty ``filters`` summarizes the whole library: use it when tags or
            the date range must match the library's own spelling. Returns a list of
            ``{"name", "summary"}``, one per library (one entry when ``library_name``
            is given); a library that fails has ``{"error": ...}`` as its summary.
            Each summary has ``mediaCount``, per-field ranges, facets (``mediaType``,
            ``videoCodec``, ``tags``) and ``hasAudio`` counts, each only when matching
            items have a value. ``tags`` counts are per hierarchy node, ancestors
            included (``"Places"``, ``"Places|Europe"``, …). Reflects the index, not
            the files on disk.

            Args:
                library_name: Library to query. Omitted: every library.
                filters: Same syntax and fields as ``search_photos``.
                full_text_filter: Same as ``search_photos``.
            """
        mcp.tool(name="get_summary", annotations=ToolAnnotations(read_only_hint=True))(
            _get_summary_tool
        )

        @mcp.tool(
            annotations=ToolAnnotations(destructive_hint=True),
            app=AppConfig(resource_uri=_GALLERY_URI),
        )
        async def index_library(
            library_name: str,
            partition_scope: JsonStrList = [],  # noqa: B006 — read-only, tolerant of stringified arrays
            force_full_index: bool = False,
            force_extract_exif: bool = False,
            generate_thumbnails: bool = True,
        ) -> dict[str, Any]:
            """Index the photos of a library, in the background.

            Incremental by default: only new media are indexed, and media deleted
            from disk are removed. Sidecar edits on unchanged media need
            ``force_full_index=True``. Returns at once; progress shows in the
            gallery, and the summary is sent back when indexing completes.

            Args:
                library_name: Library to index.
                partition_scope: Library-relative folders to index (e.g.
                    ``["2024/2024-07"]``), each without its subfolders. Empty: the
                    whole library.
                force_full_index: Re-process every media file. Defaults to False.
                force_extract_exif: Re-read EXIF and regenerate every XMP sidecar.
                    DESTRUCTIVE: loses descriptions and tags written by other tools.
                    Not needed for a normal refresh. Defaults to False.
                generate_thumbnails: Build gallery thumbnails. Defaults to True.
            """
            library = self._require_library(library_name)
            base_args: dict[str, Any] = {
                "force_extract_exif": force_extract_exif,
                "generate_thumbnails": generate_thumbnails,
                "force_full_index": force_full_index,
            }

            session_id = self._indexing_sessions.start(library_name, partition_scope)

            def _on_progress(progress: float, total: float, message: str) -> None:
                self._indexing_sessions.update(session_id, progress, total, message)

            def _on_complete(result: Any) -> None:
                self._indexing_sessions.complete(session_id, result)

            def _on_error(exc: BaseException) -> None:
                if isinstance(exc, asyncio.CancelledError):
                    self._indexing_sessions.cancelled(session_id)
                else:
                    self._indexing_sessions.fail(session_id, str(exc))

            if partition_scope:
                tool_name = "index_partition_scope"
                args = {**base_args, "partition_scope": partition_scope}
            else:
                tool_name = "index_library"
                args = base_args

            task = self._agent.call_tool_background(
                "whitebeard",
                tool_name,
                args,
                library,
                on_progress=_on_progress,
                on_complete=_on_complete,
                on_error=_on_error,
            )
            self._indexing_sessions.register_task(session_id, task)

            return {
                "type": "indexing",
                "session_id": session_id,
                "library_name": library_name,
                "partition_scope": partition_scope,
                "serverUrl": self.server_url,
                "serverUrls": self.server_urls,
            }

        async def _search_photos_tool(
            ctx: Context,
            library_name: str,
            filters: JsonDict = {},  # noqa: B006 — read-only, tolerant of stringified objects
            full_text_filter: JsonDict = {},  # noqa: B006
            sort_by: str = "dateTaken",
            sort_order: str = "desc",
        ) -> dict[str, Any]:
            library = self._require_library(library_name)
            # The MCP client never paginates — it only hands the session_id to
            # browse_gallery. Page navigation happens entirely in the gallery's HTTP
            # backend (GallerySession.fetch_page), which re-issues the query per page.
            # So query_args carry no "page" key; fetch_page supplies it, and this
            # initial call requests page 0 explicitly.
            args: dict[str, Any] = {
                "sort_by": sort_by,
                "sort_order": sort_order,
            }
            if filters:
                args["filters"] = filters
            if full_text_filter:
                args["full_text_filter"] = full_text_filter

            try:
                result = await self._agent.call_tool(
                    "wally", "search_photos", {**args, "page": 0}, library, progress_ctx=ctx
                )
            except AgentError as exc:
                _log.error("search_photos(%r) failed: %s", library_name, exc)
                return {"error": str(exc)}
            # Store matches server-side; return only a session id so Claude never
            # echoes the full payload back as browse_gallery arguments.
            matches: list[Any] = result.get("matches", [])
            session_id = self._sessions.create(
                library=library,
                agent=self._agent,
                query_args=args,
                total_count=result.get("totalCount"),
                page=0,
                page_size=result.get("pageSize", 500),
                matches=matches,
            )
            return {
                "session_id": session_id,
                "totalCount": result.get("totalCount", len(matches)),
                "errors": result.get("errors", 0),
                "errorDetails": result.get("errorDetails", []),
            }

        # Docstring assigned before registration — the decorator below reads
        # __doc__ immediately to build the tool description.
        _search_photos_tool.__doc__ = f"""\
            Search a library's photos and videos. Returns a ``session_id``,
            ``totalCount`` and ``errors``/``errorDetails`` (read failures). Nothing is
            shown until the ``session_id`` is passed to ``browse_gallery``.

            Args:
                library_name: Library to search.
                filters: {_FILTERS_ARG}
                full_text_filter: {_FULL_TEXT_FILTER_ARG}
                sort_by: {SORT_BY_DOC}
                sort_order: {SORT_ORDER_DOC}
            """
        mcp.tool(name="search_photos", annotations=ToolAnnotations(read_only_hint=True))(
            _search_photos_tool
        )

        @mcp.tool(
            annotations=ToolAnnotations(read_only_hint=True),
            app=AppConfig(resource_uri=_GALLERY_URI),
        )
        async def browse_gallery(
            session_ids: JsonStrList,
            query_summary: str = "",
        ) -> dict[str, Any]:
            """Show the results of one or more ``search_photos`` calls in the gallery.

            Matches are merged, and a photo found by several searches appears once.
            Returns ``totalCount`` after merging; the gallery opens in the host.

            Args:
                session_ids: Every ``session_id`` returned by ``search_photos``.
                query_summary: Short title for the gallery header, in the user's
                    words (e.g. "Nikon photos, July 2024").
            """
            unknown = self._sessions.unknown_session_ids(session_ids)
            if unknown:
                return {
                    "error": (
                        f"Unknown session_id(s): {', '.join(repr(t) for t in unknown)}. "
                        "Call search_photos first."
                    )
                }

            merged_session_id, data = self._sessions.merge(session_ids)
            # `session_id` is the frontend's credential for its /gallery/{session_id}/…
            # routes; the full URL is derivable from serverUrl + session_id.
            return {
                "session_id": merged_session_id,
                "querySummary": query_summary,
                "serverUrl": self.server_url,
                "serverUrls": self.server_urls,
                "totalCount": data.totalCount,
            }

    # ------------------------------------------------------------------
    # Gallery resource
    # ------------------------------------------------------------------

    def _register_gallery_resource(self) -> None:
        @self.mcp.resource(
            _GALLERY_URI,
            mime_type="text/html;profile=mcp-app",
            app=AppConfig(
                csp=ResourceCSP(
                    resource_domains=self.server_urls,
                    connect_domains=self.server_urls,
                )
            ),
        )
        async def gallery_resource() -> str:
            # This static MCP resource is shared across sessions; the frontend
            # receives its per-session id from the tool result (browse_gallery /
            # index_library) instead.
            return get_gallery_html(self.server_url)

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    def _require_library(self, name: str) -> LibraryConfig:
        library = self.config.get_library(name)
        if library is None:
            raise ValueError(f"""\
                Library {name!r} not found. Use list_libraries to get existing libraries
                or register_library to register a new one.""")
        return library
