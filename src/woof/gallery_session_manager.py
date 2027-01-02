"""Gallery session management for Woof.

Tracks search-result sessions keyed by URL-safe session_ids.
"""

from __future__ import annotations

import logging
import math
import secrets
from dataclasses import dataclass, field
from typing import Any

from woof.agent_client import AgentClient, AgentError
from woof.config import LibraryConfig

_log = logging.getLogger(__name__)
_MAX_SESSIONS = 100
_RECENT_PAGES_MAX = 3  # current page + one neighbor on each side


class PageOutOfRange(Exception):
    """Raised when the requested page index exceeds the session's page count."""


@dataclass
class SessionHandler:
    """Single session data"""

    library: LibraryConfig | None
    agent: AgentClient | None
    queryArgs: dict[str, Any]
    pageSize: int
    totalCount: int
    page: int = 0
    matches: list[Any] = field(default_factory=list)  # Matches of the current server page
    # Matches of the last _RECENT_PAGES_MAX fetched server pages, keyed by page number.
    # Lets the gallery prefetch a neighbor server page (for the Preview thumbnail strip)
    # while media of the current and recently-left pages stays servable.
    recentPages: dict[int, list[Any]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.recentPages[self.page] = self.matches

    def _remember_page(self, page: int, matches: list[Any]) -> None:
        """Record *matches* as page *page*'s content, evicting the page farthest from it."""
        self.recentPages[page] = matches
        while len(self.recentPages) > _RECENT_PAGES_MAX:
            farthest = max(self.recentPages, key=lambda p: abs(p - page))
            del self.recentPages[farthest]

    @property
    def recent_matches(self) -> list[Any]:
        """Union of matches from the last :data:`_RECENT_PAGES_MAX` fetched server pages."""
        return [m for page in sorted(self.recentPages) for m in self.recentPages[page]]

    @property
    def sort(self) -> dict[str, Any]:
        """This session's sort order, and whether it can be reversed in place.

        Reversing in place would also flip any other gallery card backed by the
        same session (:meth:`GallerySessionManager.merge` returns a single
        session unchanged when there is only one to merge) and would replace
        the matches other cards' thumbnails depend on
        (``http_server._media_in_session`` scopes media to the session's
        current server page). So only a plain, single-query session — one with
        a library, an agent and a ``sort_by`` — is reversible; a
        :class:`ChainedSessionHandler` or a flattened merge (no library) has no
        single order to flip.
        """
        sort_by = self.queryArgs.get("sort_by")
        reversible = (
            type(self) is SessionHandler
            and self.library is not None
            and self.agent is not None
            and sort_by is not None
        )
        if not reversible:
            return {"by": None, "order": None, "reversible": False}
        return {"by": sort_by, "order": self.queryArgs.get("sort_order"), "reversible": True}

    def transfert_object(self) -> dict[str, Any]:
        """Return a JSON-serializable dict representation of this session on the client Gallery."""
        page_count = math.ceil(self.totalCount / self.pageSize) if self.pageSize > 0 else 1
        return {
            "matches": self.matches,
            "pageMap": [
                {"pageSize": self.pageSize, "pageCount": page_count, "totalCount": self.totalCount}
            ],
            "sort": self.sort,
        }

    async def fetch_page(self, page: int) -> bool:
        """Fetch Wally server page *page* into this session via *agent*."""
        if self.page == page:
            return True  # No-op
        if page >= math.ceil(self.totalCount / self.pageSize):
            raise PageOutOfRange(
                f"page {page} out of range for totalCount="
                f"{self.totalCount}, pageSize={self.pageSize}"
            )
        if self.library is None:
            _log.error("fetch_page: session has no library")
            return False
        if self.agent is None:
            _log.error("fetch_page: session has no agentClient")
            return False
        args = {**self.queryArgs, "page": page}
        try:
            result = await self.agent.call_tool("wally", "search_photos", args, self.library)
        except AgentError as exc:
            _log.error("fetch_page(%d) Wally call failed: %s", page, exc)
            return False
        stamped = [{**m, "library": self.library.name} for m in result.get("matches", [])]
        self.matches = stamped
        self.page = page
        self._remember_page(page, stamped)
        return True


@dataclass
class ChainedSessionHandler(SessionHandler):
    """SessionHandler for merged sessions chaining several Sessions"""

    # Set of sessions in case of a merge of multi-page sessions
    chainedSessions: list[SessionHandler] = field(default_factory=list)

    def transfert_object(self) -> dict[str, Any]:
        base = super().transfert_object()
        base["pageMap"] = [
            {
                "pageSize": s.pageSize,
                "pageCount": math.ceil(s.totalCount / s.pageSize),
                "totalCount": s.totalCount,
            }
            for s in self.chainedSessions
        ]
        return base

    async def fetch_page(self, page: int) -> bool:
        # Find the right session for a session of type 'set'
        page_in_session = page
        for s in self.chainedSessions:
            num_session_pages = math.ceil(
                s.totalCount / s.pageSize
            )  # number of pages for 0-indexed
            if page_in_session < num_session_pages:
                if await s.fetch_page(page_in_session):
                    self.matches = s.matches
                    self.page = page
                    return True
                return False
            page_in_session -= num_session_pages
        raise PageOutOfRange(
            f"page {page} out of range for chained session with totalCount={self.totalCount}"
        )


class GallerySessionManager:
    """Stores and retrieves gallery sessions keyed by URL-safe session_ids.

    The ``sessions`` property exposes the underlying dict so the HTTP server
    can share it by reference without importing this class.
    """

    def __init__(self) -> None:
        self._sessions: dict[str, SessionHandler] = {}  # insertion-ordered (Python 3.7+)

    def _add_session(self, session_id: str, data: SessionHandler) -> None:
        """Evict the oldest session if at capacity, then store *data* under *session_id*."""
        while len(self._sessions) >= _MAX_SESSIONS:
            del self._sessions[next(iter(self._sessions))]
        self._sessions[session_id] = data

    @property
    def sessions(self) -> dict[str, Any]:
        """Raw session dict — shared with the HTTP server."""
        return self._sessions

    def create(
        self,
        library: LibraryConfig,
        agent: AgentClient | None,
        query_args: dict[str, Any],
        page_size: int,
        total_count: int | None = None,
        page: int = 0,
        matches: list[Any] | None = None,
    ) -> str:
        """Store a new search-result session and return its session_id.

        Args:
            library: Library the matches belong to.
            query_args: Wally search arguments (used for server-page fetching).
            page_size: Number of matches per Wally server page.
            total_count: Wally's reported total for the query (may exceed
                ``len(matches)`` when results are paginated or capped).
                Defaults to ``len(matches)`` when omitted.
            page: 0-indexed current server page.
            matches: Photo match records from a Wally search result.
        """
        session_id = secrets.token_urlsafe(16)
        if matches is None:
            matches = []
        stamped = [{**m, "library": library.name} for m in matches]
        self._add_session(
            session_id,
            SessionHandler(
                library=library,
                agent=agent,
                queryArgs=query_args,
                pageSize=page_size,
                totalCount=total_count if total_count is not None else len(stamped),
                page=page,
                matches=stamped,
            ),
        )
        return session_id

    def get(self, session_id: str) -> SessionHandler | None:
        """Return the session for *session_id*, or ``None`` if not found."""
        return self._sessions.get(session_id)

    def unknown_session_ids(self, session_ids: list[str]) -> list[str]:
        """Return the subset of *session_ids* not present in the session store."""
        return [t for t in session_ids if t not in self._sessions]

    def merge(
        self,
        session_ids: list[str],
    ) -> tuple[str, SessionHandler]:
        """Merge the sessions of *session_ids* into one session to display.

        One session:
            Returned as is, under its own id; no new session is stored. Wally
            server-page navigation keeps working through it.

        Several sessions, small (sum of ``totalCount`` <= the first session's
            ``pageSize``):
            All loaded matches are flattened into a new single-page
            :class:`SessionHandler`, deduplicated by ``contentHash`` in first-seen
            order. It has no library or query, so it cannot fetch other pages.

        Several sessions, large (sum of ``totalCount`` > the first session's
            ``pageSize``):
            A new :class:`ChainedSessionHandler` lists the source sessions in
            order. Its server pages are the source sessions' pages one after the
            other; :meth:`ChainedSessionHandler.fetch_page` loads each one from
            Wally through the source session it belongs to. ``totalCount`` is the
            sum of the sources' ``totalCount``. It starts on the first source
            session's current matches. Matches are not deduplicated across sources.

        Each match already carries its ``"library"`` field from :meth:`create`.
        Assumes all *session_ids* are valid — call :meth:`unknown_session_ids` first.

        Returns:
            ``(session_id, session)``: the id the gallery uses and the session
            stored under it.
        """
        merged_session_id = secrets.token_urlsafe(16)
        if len(session_ids) == 0:
            raise ValueError("nothing to merge")
        elif len(session_ids) == 1:
            src = self._sessions[session_ids[0]]
            return session_ids[0], src
        else:
            chained_sessions = [self._sessions[t] for t in session_ids]
            if len(chained_sessions) == 0:
                raise ValueError("no sessions found")
            total_count = sum(s.totalCount for s in chained_sessions)
            if total_count <= chained_sessions[0].pageSize:
                # Merge matches with deduplicatation
                seen_hashes: set[str] = set()
                merged_matches: list[Any] = []
                for session_id in session_ids:
                    for match in self._sessions[session_id].matches:
                        h = match.get("contentHash", "")
                        if h not in seen_hashes:
                            seen_hashes.add(h)
                            merged_matches.append(match)
                session_data = SessionHandler(
                    library=None,
                    agent=chained_sessions[0].agent,
                    queryArgs={},
                    pageSize=chained_sessions[0].pageSize,
                    totalCount=len(merged_matches),
                    matches=merged_matches,
                )
            else:
                first_src = self._sessions[session_ids[0]]
                session_data = ChainedSessionHandler(
                    library=None,
                    agent=chained_sessions[0].agent,
                    queryArgs={},
                    pageSize=first_src.pageSize,
                    totalCount=total_count,
                    chainedSessions=chained_sessions,
                    matches=first_src.matches,
                )

        self._add_session(merged_session_id, session_data)
        return merged_session_id, session_data

    async def reverse(self, session_id: str) -> tuple[str, SessionHandler] | None:
        """Build a new session from *session_id* with its sort order flipped.

        The original session is left untouched — reversing in place would flip
        any other gallery card backed by the same session and would replace
        the matches its thumbnails depend on (see :attr:`SessionHandler.sort`).
        Page 0 is fetched fresh from Wally: its reported ``totalCount`` and
        ``pageSize`` win, since the library may have changed since the original
        search.

        Returns:
            ``(session_id, session)`` for the new session, or ``None`` if
            *session_id* is unknown, not reversible, or the Wally call fails.
        """
        session = self._sessions.get(session_id)
        if session is None:
            return None
        if not session.sort["reversible"]:
            return None
        assert session.library is not None
        assert session.agent is not None
        current_order = session.queryArgs.get("sort_order", "desc")
        flipped_order = "asc" if current_order == "desc" else "desc"
        new_query_args = {**session.queryArgs, "sort_order": flipped_order}
        try:
            result = await session.agent.call_tool(
                "wally", "search_photos", {**new_query_args, "page": 0}, session.library
            )
        except AgentError as exc:
            _log.error("reverse(%s) Wally call failed: %s", session_id, exc)
            return None
        matches = result.get("matches", [])
        stamped = [{**m, "library": session.library.name} for m in matches]
        new_session = SessionHandler(
            library=session.library,
            agent=session.agent,
            queryArgs=new_query_args,
            pageSize=result.get("pageSize", session.pageSize),
            totalCount=result.get("totalCount", len(stamped)),
            page=0,
            matches=stamped,
        )
        new_session_id = secrets.token_urlsafe(16)
        self._add_session(new_session_id, new_session)
        return new_session_id, new_session
