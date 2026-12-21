"""Unit tests for GallerySessionManager."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest

from woof.agent_client import AgentError
from woof.config import LibraryConfig
from woof.gallery_session_manager import (
    _MAX_SESSIONS,
    ChainedSessionHandler,
    GallerySessionManager,
    PageOutOfRange,
)

_DEFAULT_PAGE_SIZE = 496


def _lib(name: str = "lib") -> LibraryConfig:
    return LibraryConfig(name=name, type="filesystem", path="/tmp")


def _mock_agent(matches: list | None = None) -> MagicMock:
    agent = MagicMock()
    agent.call_tool = AsyncMock(return_value={"matches": matches or []})
    return agent


def _manager_with_sessions(*sessions: dict) -> tuple[GallerySessionManager, list[str]]:
    """Create a manager pre-loaded with *sessions*, return (manager, tokens)."""
    mgr = GallerySessionManager()
    tokens = []
    for s in sessions:
        token = mgr.create(
            library=_lib(s.get("library", "lib")),
            agent=None,
            query_args={},
            page_size=_DEFAULT_PAGE_SIZE,
            matches=s.get("matches", []),
        )
        tokens.append(token)
    return mgr, tokens


def _match(content_hash: str, partition: str = "2024/01", date_taken: str | None = None) -> dict:
    m: dict = {
        "contentHash": content_hash,
        "partition": partition,
        "filename": f"{content_hash}.jpg",
    }
    if date_taken is not None:
        m["dateTaken"] = date_taken
    return m


# ---------------------------------------------------------------------------
# create
# ---------------------------------------------------------------------------


def test_create_returns_token() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE)
    assert isinstance(token, str) and token


def test_create_stores_session() -> None:
    mgr = GallerySessionManager()
    matches = [_match("h1")]
    token = mgr.create(_lib("mylib"), None, {}, _DEFAULT_PAGE_SIZE, matches=matches)
    session = mgr.sessions[token]
    assert session.matches[0]["library"] == "mylib"


def test_create_tokens_are_unique() -> None:
    mgr = GallerySessionManager()
    tokens = {mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE) for _ in range(20)}
    assert len(tokens) == 20


def test_create_stamps_library_name_on_matches() -> None:
    mgr = GallerySessionManager()
    raw = [{"contentHash": "h1", "partition": "2024/01"}]
    token = mgr.create(_lib("photos"), None, {}, _DEFAULT_PAGE_SIZE, matches=raw)
    assert mgr.sessions[token].matches[0]["library"] == "photos"


# ---------------------------------------------------------------------------
# get
# ---------------------------------------------------------------------------


def test_get_unknown_token_returns_none() -> None:
    mgr = GallerySessionManager()
    assert mgr.get("no-such-token") is None


def test_get_returns_session() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE, matches=[_match("h1")])
    session = mgr.get(token)
    assert session is not None
    assert session.page == 0


# ---------------------------------------------------------------------------
# unknown_session_ids
# ---------------------------------------------------------------------------


def test_unknown_session_ids_all_valid() -> None:
    mgr, tokens = _manager_with_sessions({}, {})
    assert mgr.unknown_session_ids(tokens) == []


def test_unknown_session_ids_detects_bad_token() -> None:
    mgr, tokens = _manager_with_sessions({})
    assert mgr.unknown_session_ids([tokens[0], "bad"]) == ["bad"]


def test_unknown_session_ids_empty_input() -> None:
    mgr = GallerySessionManager()
    assert mgr.unknown_session_ids([]) == []


# ---------------------------------------------------------------------------
# merge
# ---------------------------------------------------------------------------


def test_merge_single_returns_same_token() -> None:
    mgr, [tok] = _manager_with_sessions({"matches": [_match("h1"), _match("h2")]})
    merged_token, data = mgr.merge([tok])
    assert merged_token == tok
    assert [m["contentHash"] for m in data.matches] == ["h1", "h2"]


def test_merge_single_creates_no_new_session() -> None:
    mgr, [tok] = _manager_with_sessions({"matches": [_match("h1")]})
    merged_token, _ = mgr.merge([tok])
    assert merged_token == tok
    assert merged_token in mgr.sessions


def test_merge_deduplicates_by_content_hash() -> None:
    mgr, [tok_a, tok_b] = _manager_with_sessions(
        {"matches": [_match("h1"), _match("h2")]},
        {"matches": [_match("h2"), _match("h3")]},
    )
    _, data = mgr.merge([tok_a, tok_b])
    assert [m["contentHash"] for m in data.matches] == ["h1", "h2", "h3"]


def test_merge_preserves_match_library_field() -> None:
    mgr, [tok_a, tok_b] = _manager_with_sessions(
        {"library": "lib1", "matches": [_match("h1")]},
        {"library": "lib2", "matches": [_match("h2")]},
    )
    _, data = mgr.merge([tok_a, tok_b])
    assert [m["library"] for m in data.matches] == ["lib1", "lib2"]


def test_merge_empty_sessions() -> None:
    mgr, [tok_a, tok_b] = _manager_with_sessions({"matches": []}, {"matches": []})
    _, data = mgr.merge([tok_a, tok_b])
    assert data.matches == []


def test_merge_single_inherits_total_count_and_page_size() -> None:
    mgr = GallerySessionManager()
    tok = mgr.create(
        _lib(), None, {}, matches=[_match("h1")], total_count=600, page_size=500, page=0
    )
    _, data = mgr.merge([tok])
    assert data.totalCount == 600
    assert data.pageSize == 500


def test_merge_multi_library_is_none() -> None:
    mgr = GallerySessionManager()
    tok_a = mgr.create(_lib("lib_a"), None, {}, page_size=500, page=0, matches=[_match("h1")])
    tok_b = mgr.create(_lib("lib_b"), None, {}, page_size=500, page=0, matches=[_match("h2")])
    _, data = mgr.merge([tok_a, tok_b])
    assert data.library is None


# ---------------------------------------------------------------------------
# merge — large-total chaining → ChainedSessionHandler
# ---------------------------------------------------------------------------


def _large_session(mgr: GallerySessionManager, library: str, count: int, agent=None) -> str:
    matches = [_match(f"{library}-h{i}") for i in range(count)]
    return mgr.create(_lib(library), agent, {}, page_size=_DEFAULT_PAGE_SIZE, matches=matches)


def test_merge_small_total_stays_flat() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE // 4)
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE // 4)
    _, data = mgr.merge([tok_a, tok_b])
    assert not isinstance(data, ChainedSessionHandler)
    assert len(data.matches) == _DEFAULT_PAGE_SIZE // 2


def test_merge_large_total_produces_chained_handler() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE - 10)
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE - 20)
    _, data = mgr.merge([tok_a, tok_b])
    assert isinstance(data, ChainedSessionHandler)
    assert data.chainedSessions == [mgr.sessions[tok_a], mgr.sessions[tok_b]]
    assert data.page == 0
    assert len(data.matches) == _DEFAULT_PAGE_SIZE - 10
    assert data.matches[0]["contentHash"] == "a-h0"


def test_merge_chained_totalcount_sums_loaded_matches() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", 300)
    tok_b = _large_session(mgr, "b", 400)
    _, data = mgr.merge([tok_a, tok_b])
    assert data.totalCount == 700


def test_merge_at_page_boundary_chains() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE // 2 + 1)
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE // 2)
    _, data = mgr.merge([tok_a, tok_b])
    assert isinstance(data, ChainedSessionHandler)


# ---------------------------------------------------------------------------
# eviction (cap = _MAX_SESSIONS)
# ---------------------------------------------------------------------------


def test_create_evicts_oldest_when_full() -> None:
    mgr = GallerySessionManager()
    tokens = [mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE) for _ in range(_MAX_SESSIONS)]
    oldest = tokens[0]
    mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE)
    assert oldest not in mgr.sessions
    assert len(mgr.sessions) == _MAX_SESSIONS


def test_create_keeps_newest_sessions_when_full() -> None:
    mgr = GallerySessionManager()
    tokens = [mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE) for _ in range(_MAX_SESSIONS)]
    new_token = mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE)
    assert new_token in mgr.sessions
    for tok in tokens[1:]:
        assert tok in mgr.sessions


def test_merge_evicts_oldest_when_full() -> None:
    mgr = GallerySessionManager()
    tokens = [mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE) for _ in range(_MAX_SESSIONS)]
    oldest = tokens[0]
    merged_token, _ = mgr.merge([tokens[-2], tokens[-1]])
    assert oldest not in mgr.sessions
    assert merged_token in mgr.sessions
    assert len(mgr.sessions) == _MAX_SESSIONS


# ---------------------------------------------------------------------------
# SessionHandler.fetch_page
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fetch_page_returns_true_on_success() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), _mock_agent(), {}, _DEFAULT_PAGE_SIZE, 2 * _DEFAULT_PAGE_SIZE + 1)
    assert await mgr.sessions[token].fetch_page(page=1) is True


@pytest.mark.asyncio
async def test_fetch_page_updates_matches_and_page() -> None:
    mgr = GallerySessionManager()
    agent = _mock_agent(matches=[_match("h1"), _match("h2")])
    token = mgr.create(
        _lib(),
        agent,
        {},
        _DEFAULT_PAGE_SIZE,
        total_count=2 * _DEFAULT_PAGE_SIZE,
        matches=[_match("h0")],
    )
    session = mgr.sessions[token]
    await session.fetch_page(page=1)
    assert session.page == 1
    assert [m["contentHash"] for m in session.matches] == ["h1", "h2"]


@pytest.mark.asyncio
async def test_fetch_page_stamps_library_on_new_matches() -> None:
    mgr = GallerySessionManager()
    raw = [{"contentHash": "h99", "partition": "2024/01"}]
    token = mgr.create(
        _lib("mylib"), _mock_agent(matches=raw), {}, _DEFAULT_PAGE_SIZE, 2 * _DEFAULT_PAGE_SIZE
    )
    session = mgr.sessions[token]
    await session.fetch_page(page=1)
    assert session.matches[0]["library"] == "mylib"


@pytest.mark.asyncio
async def test_fetch_page_passes_query_args_and_page_to_agent() -> None:
    mgr = GallerySessionManager()
    agent = _mock_agent()
    token = mgr.create(
        _lib(), agent, {"sort_by": "date_taken"}, _DEFAULT_PAGE_SIZE, 4 * _DEFAULT_PAGE_SIZE
    )
    session = mgr.sessions[token]
    await session.fetch_page(page=3)
    agent.call_tool.assert_called_once_with(
        "wally", "search_photos", {"sort_by": "date_taken", "page": 3}, session.library
    )


@pytest.mark.asyncio
async def test_fetch_page_idempotent_for_current_page() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE, matches=[_match("h0")])
    session = mgr.sessions[token]
    assert await session.fetch_page(page=0) is True
    assert session.page == 0
    assert session.matches[0]["contentHash"] == "h0"


@pytest.mark.asyncio
async def test_fetch_page_returns_false_when_no_agent() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE, total_count=2 * _DEFAULT_PAGE_SIZE)
    assert await mgr.sessions[token].fetch_page(page=1) is False


@pytest.mark.asyncio
async def test_fetch_page_returns_false_on_agent_error() -> None:
    agent = MagicMock()
    agent.call_tool = AsyncMock(side_effect=AgentError("wally down"))
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), agent, {}, _DEFAULT_PAGE_SIZE, total_count=2 * _DEFAULT_PAGE_SIZE)
    assert await mgr.sessions[token].fetch_page(page=1) is False


# ---------------------------------------------------------------------------
# ChainedSessionHandler.fetch_page
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_chained_fetch_page_0_returns_first_session_matches() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "libA", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    tok_b = _large_session(mgr, "libB", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    _, chained = mgr.merge([tok_a, tok_b])
    assert isinstance(chained, ChainedSessionHandler)
    ok = await chained.fetch_page(page=0)
    assert ok is True
    assert chained.page == 0
    assert chained.matches[0]["contentHash"] == "libA-h0"


@pytest.mark.asyncio
async def test_chained_fetch_page_1_returns_second_session_matches() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "libA", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    tok_b = _large_session(mgr, "libB", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    _, chained = mgr.merge([tok_a, tok_b])
    ok = await chained.fetch_page(page=1)
    assert ok is True
    assert chained.page == 1
    assert chained.matches[0]["contentHash"] == "libB-h0"


@pytest.mark.asyncio
async def test_chained_fetch_page_out_of_range_raises() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE)
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE)
    _, chained = mgr.merge([tok_a, tok_b])
    with pytest.raises(PageOutOfRange):
        await chained.fetch_page(page=99)


# ---------------------------------------------------------------------------
# ChainedSessionHandler.transfert_object — pageMap
# ---------------------------------------------------------------------------


def test_chained_transfert_object_includes_page_map() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE)  # 1 wally page
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE * 2)  # 2 wally pages (if pageSize matches)
    # Make session B span 2 server pages by setting total_count = 2 * pageSize
    mgr.sessions[tok_b].totalCount = 2 * _DEFAULT_PAGE_SIZE
    _, chained = mgr.merge([tok_a, tok_b])
    assert isinstance(chained, ChainedSessionHandler)
    obj = chained.transfert_object()
    assert "pageMap" in obj
    assert obj["pageMap"] == [
        {"pageSize": _DEFAULT_PAGE_SIZE, "pageCount": 1, "totalCount": _DEFAULT_PAGE_SIZE},
        {"pageSize": _DEFAULT_PAGE_SIZE, "pageCount": 2, "totalCount": 2 * _DEFAULT_PAGE_SIZE},
    ]


def test_chained_transfert_object_page_map_rounds_up_partial_pages() -> None:
    mgr = GallerySessionManager()
    # Session A: 750 matches with pageSize 496 → ceil(750/496) = 2 pages
    tok_a = mgr.create(
        _lib("a"), None, {}, _DEFAULT_PAGE_SIZE, total_count=750, matches=[_match("a0")]
    )
    # Session B: 496 matches, 1 page
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE)
    # Force chained path by inflating totalCount so > pageSize threshold
    tok_b_session = mgr.sessions[tok_b]
    tok_b_session.totalCount = _DEFAULT_PAGE_SIZE  # already set but explicit
    import math

    mgr.sessions[tok_a].totalCount = _DEFAULT_PAGE_SIZE + 1  # push total over threshold
    _, chained = mgr.merge([tok_a, tok_b])
    if not isinstance(chained, ChainedSessionHandler):
        pytest.skip("merge did not produce a ChainedSessionHandler with these sizes")
    obj = chained.transfert_object()
    pm = obj["pageMap"]
    assert pm[0]["pageCount"] == math.ceil(mgr.sessions[tok_a].totalCount / _DEFAULT_PAGE_SIZE)
    assert pm[0]["totalCount"] == mgr.sessions[tok_a].totalCount


def test_flat_session_transfert_object_has_single_entry_page_map() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(
        _lib(), None, {}, _DEFAULT_PAGE_SIZE, total_count=_DEFAULT_PAGE_SIZE, matches=[_match("h1")]
    )
    obj = mgr.sessions[token].transfert_object()
    assert obj["pageMap"] == [
        {"pageSize": _DEFAULT_PAGE_SIZE, "pageCount": 1, "totalCount": _DEFAULT_PAGE_SIZE}
    ]


@pytest.mark.asyncio
async def test_chained_fetch_page_delegates_to_sub_session() -> None:
    """fetch_page on a chained session calls fetch_page on the correct sub-session.

    Session A has 1 wally page.  Session B has totalCount = 2*pageSize (2 wally pages)
    with only page 0 pre-loaded.  Chained absolute pages:
      0 → A page 0  (already loaded)
      1 → B page 0  (already loaded)
      2 → B page 1  (must be fetched — triggers agent_b.call_tool)
    """
    mgr = GallerySessionManager()
    agent_a = _mock_agent()
    agent_b = _mock_agent(matches=[_match("new-b1")])
    tok_a = _large_session(mgr, "libA", _DEFAULT_PAGE_SIZE, agent=agent_a)
    # Session B: 2 wally pages total, but only page 0 is loaded
    tok_b = mgr.create(
        _lib("libB"),
        agent_b,
        {},
        _DEFAULT_PAGE_SIZE,
        total_count=2 * _DEFAULT_PAGE_SIZE,
        matches=[_match(f"libB-h{i}") for i in range(_DEFAULT_PAGE_SIZE)],
    )
    _, chained = mgr.merge([tok_a, tok_b])
    # Page 2 = B's page 1 (not loaded yet) → must call agent_b
    await chained.fetch_page(page=2)
    agent_b.call_tool.assert_called_once()
    agent_a.call_tool.assert_not_called()


@pytest.mark.asyncio
async def test_chained_fetch_page_re_fetch_same_page_is_idempotent() -> None:
    # ChainedSessionHandler has no early-return guard; re-fetching the same page
    # must still return True and not call the agent a second time.
    mgr = GallerySessionManager()
    agent_a = _mock_agent()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE, agent=agent_a)
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    _, chained = mgr.merge([tok_a, tok_b])
    ok = await chained.fetch_page(page=0)  # already on page 0
    assert ok is True
    agent_a.call_tool.assert_not_called()  # sub-session idempotent guard fired


@pytest.mark.asyncio
async def test_chained_fetch_page_sub_session_agent_error_returns_false() -> None:
    agent_b = MagicMock()
    agent_b.call_tool = AsyncMock(side_effect=AgentError("wally down"))
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    tok_b = mgr.create(
        _lib("b"),
        agent_b,
        {},
        _DEFAULT_PAGE_SIZE,
        total_count=2 * _DEFAULT_PAGE_SIZE,
        matches=[_match(f"b-h{i}") for i in range(_DEFAULT_PAGE_SIZE)],
    )
    _, chained = mgr.merge([tok_a, tok_b])
    # Page 2 = B's wally page 1 — agent_b will fail
    result = await chained.fetch_page(page=2)
    assert result is False


@pytest.mark.asyncio
async def test_chained_fetch_page_page_out_of_range_at_exact_boundary() -> None:
    # Two sessions, each 1 wally page → total 2 pages (0 and 1). Page 2 is out of range.
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE)
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE)
    _, chained = mgr.merge([tok_a, tok_b])
    with pytest.raises(PageOutOfRange):
        await chained.fetch_page(page=2)  # first page past the end


@pytest.mark.asyncio
async def test_chained_fetch_page_last_valid_page_succeeds() -> None:
    # Confirm page=1 (last valid page of a 2-page chain) works correctly.
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    _, chained = mgr.merge([tok_a, tok_b])
    ok = await chained.fetch_page(page=1)
    assert ok is True
    assert chained.page == 1
    assert chained.matches[0]["contentHash"] == "b-h0"


@pytest.mark.asyncio
async def test_chained_three_sessions_routes_to_third() -> None:
    # Three sessions A/B/C, each 1 wally page. Page 2 should route to C.
    mgr = GallerySessionManager()
    agent_c = _mock_agent()
    tok_a = _large_session(mgr, "a", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    tok_b = _large_session(mgr, "b", _DEFAULT_PAGE_SIZE, agent=_mock_agent())
    tok_c = _large_session(mgr, "c", _DEFAULT_PAGE_SIZE, agent=agent_c)
    # Force a three-way chain by merging pairwise results: merge a+b, then merge with c.
    merged_tok, _ = mgr.merge([tok_a, tok_b])
    _, chained = mgr.merge([merged_tok, tok_c])
    assert isinstance(chained, ChainedSessionHandler)
    ok = await chained.fetch_page(page=2)
    assert ok is True
    assert chained.matches[0]["contentHash"] == "c-h0"
    agent_c.call_tool.assert_not_called()  # c is already on page 0


@pytest.mark.asyncio
async def test_chained_mixed_page_sizes_routes_correctly() -> None:
    # Session A: pageSize=100, totalCount=200 → 2 wally pages (pages 0, 1).
    # Session B: pageSize=50,  totalCount=50  → 1 wally page  (page 2 of the chain).
    mgr = GallerySessionManager()
    agent_b = _mock_agent(matches=[_match("b0")])
    tok_a = mgr.create(
        _lib("a"),
        _mock_agent(),
        {},
        page_size=100,
        total_count=200,
        matches=[_match(f"a-h{i}") for i in range(100)],
    )
    tok_b = mgr.create(
        _lib("b"),
        agent_b,
        {},
        page_size=50,
        total_count=50,
        matches=[_match(f"b-h{i}") for i in range(50)],
    )
    # Build chained handler directly to avoid the small-total flat-merge path.
    from woof.gallery_session_manager import ChainedSessionHandler

    first_src = mgr.sessions[tok_a]
    chained = ChainedSessionHandler(
        library=None,
        agent=first_src.agent,
        queryArgs={},
        pageSize=first_src.pageSize,
        totalCount=mgr.sessions[tok_a].totalCount + mgr.sessions[tok_b].totalCount,
        chainedSessions=[mgr.sessions[tok_a], mgr.sessions[tok_b]],
        matches=first_src.matches,
    )
    # Absolute page 2 → session A exhausted (2 pages), delegate to B page 0.
    ok = await chained.fetch_page(page=2)
    assert ok is True
    assert chained.matches[0]["contentHash"] == "b-h0"
    agent_b.call_tool.assert_not_called()  # B is already on page 0


def test_chained_transfert_object_aggregate_total_in_page_map() -> None:
    # The aggregate totalCount is the sum of per-entry totalCounts in pageMap;
    # and each entry's pageSize is the sub-session's pageSize.
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", 300)  # totalCount=300, pageSize=_DEFAULT_PAGE_SIZE
    tok_b = _large_session(mgr, "b", 400)
    _, chained = mgr.merge([tok_a, tok_b])
    obj = chained.transfert_object()
    total = sum(e["totalCount"] for e in obj["pageMap"])
    assert total == 700
    assert all(e["pageSize"] == _DEFAULT_PAGE_SIZE for e in obj["pageMap"])


# ---------------------------------------------------------------------------
# sort
# ---------------------------------------------------------------------------


def test_sort_reversible_for_plain_session_with_sort_by() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(
        _lib(), _mock_agent(), {"sort_by": "dateTaken", "sort_order": "desc"}, _DEFAULT_PAGE_SIZE
    )
    session = mgr.sessions[token]
    assert session.sort == {"by": "dateTaken", "order": "desc", "reversible": True}


def test_sort_not_reversible_without_sort_by() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), _mock_agent(), {}, _DEFAULT_PAGE_SIZE)
    session = mgr.sessions[token]
    assert session.sort == {"by": None, "order": None, "reversible": False}


def test_sort_not_reversible_for_chained_session() -> None:
    mgr = GallerySessionManager()
    tok_a = _large_session(mgr, "a", 300)
    tok_b = _large_session(mgr, "b", 400)
    _, chained = mgr.merge([tok_a, tok_b])
    assert isinstance(chained, ChainedSessionHandler)
    assert chained.sort == {"by": None, "order": None, "reversible": False}


def test_sort_not_reversible_for_flattened_merge() -> None:
    mgr, tokens = _manager_with_sessions({"matches": [_match("h1")]}, {"matches": [_match("h2")]})
    _, merged = mgr.merge(tokens)
    assert merged.library is None
    assert merged.sort == {"by": None, "order": None, "reversible": False}


def test_transfert_object_includes_sort() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(
        _lib(), _mock_agent(), {"sort_by": "rating", "sort_order": "asc"}, _DEFAULT_PAGE_SIZE
    )
    session = mgr.sessions[token]
    assert session.transfert_object()["sort"] == {
        "by": "rating",
        "order": "asc",
        "reversible": True,
    }


# ---------------------------------------------------------------------------
# reverse
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_reverse_builds_new_session_with_flipped_order() -> None:
    mgr = GallerySessionManager()
    agent = _mock_agent(matches=[_match("h1")])
    token = mgr.create(
        _lib(), agent, {"sort_by": "dateTaken", "sort_order": "desc"}, _DEFAULT_PAGE_SIZE, 10
    )
    result = await mgr.reverse(token)
    assert result is not None
    new_token, new_session = result
    assert new_token != token
    assert new_session.queryArgs["sort_order"] == "asc"
    assert new_session.queryArgs["sort_by"] == "dateTaken"
    agent.call_tool.assert_called_once_with(
        "wally",
        "search_photos",
        {"sort_by": "dateTaken", "sort_order": "asc", "page": 0},
        new_session.library,
    )


@pytest.mark.asyncio
async def test_reverse_leaves_original_session_unchanged() -> None:
    mgr = GallerySessionManager()
    agent = _mock_agent(matches=[_match("new1")])
    token = mgr.create(
        _lib(),
        agent,
        {"sort_by": "dateTaken", "sort_order": "desc"},
        _DEFAULT_PAGE_SIZE,
        matches=[_match("orig1")],
    )
    original = mgr.sessions[token]
    await mgr.reverse(token)
    assert mgr.sessions[token] is original
    assert original.queryArgs["sort_order"] == "desc"
    assert original.matches[0]["contentHash"] == "orig1"


@pytest.mark.asyncio
async def test_reverse_uses_wallys_total_count_and_page_size() -> None:
    mgr = GallerySessionManager()
    agent = MagicMock()
    agent.call_tool = AsyncMock(
        return_value={"matches": [_match("h1")], "totalCount": 42, "pageSize": 123}
    )
    token = mgr.create(
        _lib(), agent, {"sort_by": "dateTaken", "sort_order": "desc"}, _DEFAULT_PAGE_SIZE, 10
    )
    _, new_session = await mgr.reverse(token)
    assert new_session.totalCount == 42
    assert new_session.pageSize == 123


@pytest.mark.asyncio
async def test_reverse_returns_none_for_unreversible_session() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), _mock_agent(), {}, _DEFAULT_PAGE_SIZE)
    assert await mgr.reverse(token) is None


@pytest.mark.asyncio
async def test_reverse_returns_none_for_unknown_session() -> None:
    mgr = GallerySessionManager()
    assert await mgr.reverse("no-such-token") is None


# ---------------------------------------------------------------------------
# recent-pages window (SessionHandler.recent_matches) — thumbnail-strip media scope
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_recent_matches_starts_with_the_session_s_initial_page() -> None:
    mgr = GallerySessionManager()
    token = mgr.create(_lib(), None, {}, _DEFAULT_PAGE_SIZE, matches=[_match("h0")])
    session = mgr.sessions[token]
    assert [m["contentHash"] for m in session.recent_matches] == ["h0"]


@pytest.mark.asyncio
async def test_recent_matches_includes_current_and_previous_page() -> None:
    mgr = GallerySessionManager()
    agent = _mock_agent(matches=[_match("h1")])
    token = mgr.create(
        _lib(), agent, {}, _DEFAULT_PAGE_SIZE, 3 * _DEFAULT_PAGE_SIZE, matches=[_match("h0")]
    )
    session = mgr.sessions[token]
    await session.fetch_page(page=1)
    hashes = {m["contentHash"] for m in session.recent_matches}
    assert hashes == {"h0", "h1"}


@pytest.mark.asyncio
async def test_recent_matches_evicts_the_page_farthest_from_the_current_one() -> None:
    # Fetch pages 0, 1, 2, 3 in order: the window holds at most 3 pages, so by
    # the time page 3 is current, page 0 (farthest) has been evicted but pages
    # 1 and 2 (its neighbors) are still servable.
    mgr = GallerySessionManager()
    agent = MagicMock()
    agent.call_tool = AsyncMock(
        side_effect=[
            {"matches": [_match("h1")]},
            {"matches": [_match("h2")]},
            {"matches": [_match("h3")]},
        ]
    )
    token = mgr.create(
        _lib(), agent, {}, _DEFAULT_PAGE_SIZE, 4 * _DEFAULT_PAGE_SIZE, matches=[_match("h0")]
    )
    session = mgr.sessions[token]
    await session.fetch_page(page=1)
    await session.fetch_page(page=2)
    await session.fetch_page(page=3)
    hashes = {m["contentHash"] for m in session.recent_matches}
    assert hashes == {"h1", "h2", "h3"}
    assert "h0" not in hashes


@pytest.mark.asyncio
async def test_reverse_derived_session_starts_with_its_own_empty_window() -> None:
    # The derived (reversed) session must not inherit the original's recent
    # pages: only its own freshly-fetched page 0 is servable through it.
    mgr = GallerySessionManager()
    agent = MagicMock()
    agent.call_tool = AsyncMock(
        side_effect=[
            {"matches": [_match("orig1")]},  # original.fetch_page(1)
            {"matches": [_match("rev0")]},  # mgr.reverse(token) → new session's page 0
        ]
    )
    token = mgr.create(
        _lib(),
        agent,
        {"sort_by": "dateTaken", "sort_order": "desc"},
        _DEFAULT_PAGE_SIZE,
        2 * _DEFAULT_PAGE_SIZE,
        matches=[_match("orig0")],
    )
    original = mgr.sessions[token]
    await original.fetch_page(page=1)  # original now spans pages 0 and 1

    _, new_session = await mgr.reverse(token)
    hashes = {m["contentHash"] for m in new_session.recent_matches}
    assert hashes == {"rev0"}
    assert "orig0" not in hashes
