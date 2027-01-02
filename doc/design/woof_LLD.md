# Woof Low-Level Design

This document details the internal design of Woof. For requirements, see [woof_LLR.md](woof_LLR.md); for the reasons behind the design, see [woof_LLD_rationale.md](woof_LLD_rationale.md). For the gallery frontend's build, architecture, and testing conventions, see [gallery/README.md](../../gallery/README.md). For how Woof gets the agents (PyPI packages, or path sources to an `ouestcharlie` checkout for development), see [HLD.md § Code Organization](https://github.com/ouestcharlie/ouestcharlie/blob/master/design/HLD.md#code-organization).

The tools, their arguments, and the HTTP routes are documented in the code (tool docstrings in `mcp_server.py`, the URL scheme at the top of `http_server.py`). This document covers how the parts fit together and the implementation details that are not obvious from the code.

## 1. Overview

### 1.1 Structure of Woof

Woof runs on the user's device as a single persistent background daemon. The MCP host is the conversational UI shell; Woof is the security and operational boundary between it and the OuEstCharlie ecosystem. This document is organized around one foundational domain and three runtime domains:

- **§2 Process Lifecycle & Bootstrap** — how Woof comes into existence: the host launches a thin `woof-bridge` proxy, which discovers or lazily spawns the one long-lived daemon that everything else runs inside.
- **§3 Domain A — MCP Tools (Claude-facing)** — an MCP server exposing OuEstCharlie operations as tools the assistant invokes.
- **§4 Domain B — MCP App (gallery + its own server)** — an interactive gallery served as an MCP App resource (a sandboxed iframe), backed by local HTTP routes that serve media and session data.
- **§5 Domain C — Agent Controller (agent-facing)** — an MCP *client* that launches and supervises agent child processes.

```
MCP host (Claude Desktop, CoWork, Goose, …)
  │  spawns one stdio subprocess per connection
  ▼
woof-bridge  (stdio↔HTTP pump, one per host connection)     ── §2
  │  relays MCP JSON-RPC over HTTP; lazily starts the daemon
  ▼
Woof daemon  (single persistent uvicorn instance, 127.0.0.1:<ephemeral>)
  ├── Domain A: MCP tools at /mcp ── search, browse, index, configure …   ── §3
  ├── Domain B: MCP App (gallery iframe) + local HTTP routes (session + media)  ── §4
  ├── Configuration (~/.ouestcharlie/), discovery file + startup lock
  └── Domain C: Agent controller (MCP client to agents)                    ── §5
        ├── Whitebeard — indexing agent (ephemeral stdio child)
        └── Wally — consumption agent (persistent HTTP sidecar) → serves media
```

### 1.2 How the runtime domains connect

Domains A and B are deliberately decoupled — their only coupling is two pieces of shared state, both created in one domain and consumed in another:

- **Session ids.** Domain A's search tools store match data in memory and return an opaque session id; Domain B's HTTP routes serve that data when the iframe requests it. Large match payloads never travel back through the MCP channel.
- **MCP App resource references.** Domain A's `browse_gallery` and `index_library` tools are registered with an `AppConfig` pointing at the gallery resource, which is what causes the host to open the iframe and push the tool result into it.

The two session managers (§4.2) are where these seams live: Domain A writes gallery sessions and Domain C's callbacks write indexing sessions, both served by Domain B. All three domains run inside the single daemon established in §2.

## 2. Process Lifecycle & Bootstrap (woof-bridge + daemon)

Woof is never launched directly by the host. The host is configured to run **`woof-bridge`**, a thin stdio↔HTTP proxy. This decouples the many short-lived per-connection stdio processes a host spawns from the single long-lived daemon that holds all state and does the work. The reasons for the split are in [woof_LLD_rationale.md § One daemon behind a stdio bridge](woof_LLD_rationale.md#decision-one-daemon-behind-a-stdio-bridge).

### 2.1 Bridge / daemon split

- The host spawns one `woof-bridge` stdio subprocess **per MCP connection** (a GUI host such as CoWork may open several concurrently).
- Each bridge relays MCP JSON-RPC **unmodified** between its stdio and the daemon's `/mcp/` endpoint — a transport-level pump between two `SessionMessage` stream pairs, with no protocol re-implementation and no Node/`mcp-remote` dependency (pure Python on the MCP SDK primitives Woof already uses). Malformed transport-layer messages are logged and dropped, since raw pumping has no protocol-level party to report them to.
- Exactly one Woof **daemon** runs: a single persistent uvicorn instance serving MCP (`/mcp`), the gallery, and media routes on one ephemeral loopback port. It outlives individual host connections. The bridge is the only stdio party.

### 2.2 Discovery & single-instance startup

Coordination state lives in two files under `platformdirs.user_config_dir("ouestcharlie")`:

- `woof-discovery.json` — `{pid, port, token}` plus the daemon's build (`version`, `wallyVersion`, `fingerprint` — null for a packaged install —, `editable`), mode 0600, written atomically by the daemon once it is ready to serve. A file without the build fields was written by an older Woof and reads as "unknown build".
- `woof-discovery.lock` — an advisory `filelock` guarding the check-then-spawn sequence.

`ensure_woof_running()` (bridge side) acquires the startup lock (bounded, 10 s), reads the discovery file, and probes it; if live, it returns immediately. Otherwise it removes any stale file and spawns a **detached** `python -m woof` (`start_new_session` on POSIX / `DETACHED_PROCESS` on Windows), capturing early stdout/stderr to `woof-spawn.log` — so an import-time crash before the daemon's own logging takes over is not lost to `DEVNULL` — then waits up to 15 s for a fresh discovery file. The lock serializes concurrent bridges so they never spawn competing daemons; a bridge that times out acquiring the lock falls back to waiting for the other's instance rather than failing.

**Build check.** One daemon serves every bridge on the device, whichever environment started it (a packaged install, a plugin, a development checkout), and its Wally and Whitebeard sidecars run from that same environment. A bridge finding a live daemon therefore compares builds before reusing it. A packaged (deployed) install is identified by its version alone: its code cannot change without the version changing. An editable (development) install also carries a *fingerprint*, a SHA-256 of the contents of the Woof, Wally, Whitebeard and toolkit packages (bytecode excluded), computed only there: an edited checkout differs although its version string does not change. `decide_build_action()` holds the rules:

| Running daemon vs this bridge | Action |
|---|---|
| Both editable, same fingerprint | Reuse |
| No build info (older Woof) | Restart |
| Older version | Restart |
| Newer version | Reuse, with a warning |
| Same version, bridge is an editable install with other code | Restart |
| Same version, bridge and daemon packaged | Reuse |
| Same version, bridge packaged, daemon editable | Reuse, with a warning |

A restart is skipped (reuse, with a warning) while the daemon reports `busy` in its `/healthz` body, which it does while an indexing run is running or being cancelled: a later connection restarts it once idle. To restart, the bridge posts `/shutdown`, waits for the old process to exit (20 s by default, `WOOF_RESTART_WAIT_SECONDS`, then proceeds anyway), and spawns a daemon from its own environment, all under the startup lock. Restarting closes the old daemon's MCP sessions, so other hosts connected to it lose their connection. `woof-bridge --diagnose` prints both builds and what a bridge would do.

`probe_alive()` is two-layered: a cheap pid-liveness check (`is_pid_alive`, platform-specific — a Windows process-handle query rather than `os.kill(pid, 0)`, which is unsafe there; a non-blocking zombie reap first on POSIX) **plus** an authenticated `GET /healthz`. The HTTP check catches the case where the recorded pid/port has been reused by an unrelated process.

### 2.3 Transport & authentication

The daemon binds `127.0.0.1` on an OS-assigned port and generates a 32-byte master token at startup (`generate_token`), recorded in the 0600 discovery file. Every request passes through one middleware stack (`asgi_server.build_http_asgi_app`), outermost first:

1. **CORS** (permissive). It is outermost so that a request rejected further in still carries CORS headers; otherwise the browser reports a misleading "blocked by CORS policy" error instead of the real 401/403.
2. **`HostOriginGuard`** — rejects (403) any request whose `Host` header is not `127.0.0.1:<port>` or `localhost:<port>`. This mitigates DNS rebinding: a remote page cannot reach Woof through a hostname that resolves to 127.0.0.1.
3. **`BearerGuard`** — accepts two kinds of credential:
   - The **master token**, as `Authorization: Bearer <token>` or a `?token=` query parameter. The bridge uses it; it grants every route, including the control plane (`/mcp`, `/healthz`, `/keepalive`, `/shutdown`).
   - A **session id** as the second path segment of a session-scoped route (`/gallery/{session_id}/…`, `/indexing/{session_id}/…`). It is accepted only while that session exists in its manager (§4.2), and grants only that session's routes, never the control plane. The gallery iframe uses it: it never sees the master token.

   `/gallery-static/` (the compiled JS/CSS bundle) is exempt: `<script src>` and `<link href>` tags cannot attach a credential, and the bundle holds no user data (it is the same for every install).
4. **`ActivityMiddleware`** — records activity for idle shutdown (§2.4). It sits inside the guards, so only authenticated, correctly addressed traffic counts.

The bridge reads the master token from the discovery file and attaches it to every relayed request and to the streamable-HTTP client it opens against `/mcp/` (requested with the canonical trailing slash to avoid a 307 redirect off Starlette's mount).

Media requests have one more check, in the proxy itself (§4.1): the requested file must be one of the session's matches.

### 2.4 Idle shutdown & termination

The daemon self-terminates when quiet. `ActivityTracker.touch()` is called on every authenticated request and bridge keepalive; `watch_idle()` polls `idle_seconds()` and, once past the idle timeout (15 min by default, `WOOF_IDLE_TIMEOUT_SECONDS`), requests shutdown once. Each bridge posts `/keepalive` every 60 s for as long as the host keeps it open, so an active connection keeps the daemon alive even without traffic. The daemon also stops on an authenticated `POST /shutdown` (what `woof-bridge --stop` sends) or on a signal, and removes the discovery file on exit, but only if the file still names its own pid: a replacement started during its shutdown (build check, §2.2) may already have written its own. `watch_idle` is dependency-injected (the idle *decision* is separated from the uvicorn server) so it is unit-testable without a real server or wall-clock timeouts.

### 2.5 Logs

Each process writes its own log file in the platform log directory: `woof.log` for the daemon, `woof-bridge.log` for the bridges. Both log their build at startup. Because one daemon serves every host, the daemon logs each MCP request at INFO (`woof.requests` logger): once per MCP session its client name and version and protocol version, then for each request the method, the client name, and the tool name for `tools/call` or the URI for `resources/read`. Tool arguments and results are never logged, as they carry library names and paths. The session id comes from the `mcp-session-id` header; stateless protocol versions have none and log `session=-`.

### 2.6 Startup configuration (`config.py`)

`WoofConfig` is loaded at daemon startup and holds the library definitions used by every domain. It is serialized once, by `to_dict()` on `LibraryConfig`, for both `WOOF_BACKEND_CONFIG` (agent env) and MCP tool responses; the `status` key is added by the MCP server, not `LibraryConfig`, so the config stays unaware of MCP concerns.

**LanceDB index location on Windows UNC paths.** `object_store` (the Rust storage layer under Lance) is unreliable on UNC paths and mapped network drives. When a library root resolves to a UNC share on Windows, the LanceDB index is redirected to `%LOCALAPPDATA%\ouestcharlie\indexes\<library_name>` so it stays on local NTFS. `_resolve_to_unc` uses `Path.resolve()` first (as `LocalBackend._resolve()` does), then falls back to `WNetGetUniversalNameW` for mapped drives whose resolved anchor is not already `\\`. The ctypes import is lazy and gated on `sys.platform == "win32"`. `_migrate()` backfills `lancedb_index_path` for existing UNC libraries on the first daemon start after upgrade.

**Excluded tag prefixes.** `LibraryConfig.excluded_tag_prefixes` (default `["darktable"]`) lists the tag paths kept out of the index: a `|`-separated tag equal to or below a prefix, by whole levels and ignoring case (darktable's automatic `darktable|format|jpg` tags by default). It travels to the agents in `WOOF_BACKEND_CONFIG`; the sidecars are never changed by it. It is set through `register_library`'s `excluded_tag_prefixes` parameter rather than by editing `config.json`: omitted, a new library gets the default and a re-registered one keeps its value; `[]` disables the filter. Prefixes are normalized like tags (levels trimmed, empty levels and entries dropped) in `LibraryConfig.__post_init__`, so a value read from an older or hand-edited `config.json` is normalized too, and a `config.json` without the key gets the default. Woof imports nothing from the toolkit but its field model (through `wally.tool_docs`, §3.5), so `normalize_tag_prefixes` mirrors `ouestcharlie_toolkit.model.tags.normalize_path`. Indexed tags only change at the next full reindex, so when a re-registration changes the value, the tool result adds `reindexRequired: true` and a message.

## 3. Domain A — MCP Tools (Claude-facing)

Woof exposes OuEstCharlie capabilities as MCP tools. The assistant calls them in response to user requests. Most tools forward to an agent (§5); the ones below have behavior that is not visible from their signatures.

### 3.1 Non-blocking `index_library`

`index_library` is non-blocking: it starts an indexing session (§4.2), launches Whitebeard as a background `asyncio.Task` (via Domain C, §5.3), and returns immediately with `type: "indexing"` and the session id. It opens the gallery MCP App in indexing mode (progress bar + final summary pushed back to model context, §4.3).

### 3.2 Search → gallery handoff

The gallery display uses a two-step flow to avoid passing large match payloads back through the assistant as tool arguments (which would produce excessive `tool-input-partial` MCP notifications):

1. **`search_photos`** calls Wally for the first page of matches (≤ 500), stores it in a new gallery session (§4.2), and returns only the session id and counts. The MCP client never paginates: page navigation is a gallery/HTTP concern. The session keeps the Wally query arguments (without a page number), so the gallery can load further pages later (§4.3).
2. **`browse_gallery`** receives one or more session ids and returns the id of the session to display:
   - **One id:** the same session is reused.
   - **Several ids, few matches** (total ≤ one Wally page): their loaded matches are flattened into a new session, deduplicated by `contentHash` in first-seen order. It has a single page.
   - **Several ids, more matches:** a new *chained* session lists the source sessions in order. Its pages are the source sessions' pages one after the other, each loaded from Wally through its own source session. Matches are not deduplicated across sources in this case.

### 3.3 Opening the MCP App

`browse_gallery` and `index_library` are registered with `app=AppConfig(resource_uri=_GALLERY_URI)`. This causes the host to open the gallery MCP App resource and push the tool result into it via postMessage. The result's `type` field selects gallery vs. indexing mode in the frontend.

The gallery resource is static and shared by every session, so everything session-specific travels in the tool result: the session id and `serverUrls`, the daemon's origins. There are two origins for one port, `http://localhost:<port>` and `http://127.0.0.1:<port>`, because hosts disagree on which one their iframe CSP allows (Claude Desktop Chat requires `localhost`, CoWork requires `127.0.0.1`). The resource declares both in its CSP (`resource_domains`, `connect_domains`), and the frontend uses the first one that answers.

### 3.4 Surfacing errors to Claude

Agent errors in the indexing and search paths are logged at `ERROR` level via the `woof.mcp_server` logger before being returned to the assistant as `{"error": "..."}` dicts, so failures are visible in the Woof process log even when the assistant summarizes them briefly.

### 3.5 Tool descriptions

The host sends the tool list with every request, so descriptions are kept lean and self-contained: there is no field-discovery tool.

- **Shared texts from Wally.** The `search_photos` argument descriptions (`filters`, `full_text_filter`, `sort_by`, `sort_order`) are imported from `wally.tool_docs`, where the field list is generated from `PHOTO_FIELDS` (see the Wally LLD, "Tool descriptions"). Woof keeps no copy, so the two layers cannot drift apart. `get_summary` refers to `search_photos` for the filter syntax instead of repeating it: the model sees both descriptions.
- **Only the description and `Args:` reach the model.** FastMCP parses Google-style docstrings: the text before the first section becomes the description, `Args:` entries become parameter descriptions in the input schema, and `Returns:` is dropped. What the model needs to know about a result (`session_id` to pass on, `totalCount`, the per-library list of `get_summary`) is therefore written in the description itself. Multi-line shared texts are indented to the `Args:` level (`_arg_doc`) so the parser attaches them to their parameter.
- **Import cost.** `wally.tool_docs` imports only the toolkit's field model, which the toolkit's lazy top-level shortcuts keep free of LanceDB and PyArrow, so the daemon's startup time and memory are unchanged.

## 4. Domain B — MCP App (gallery + its server)

The gallery is a Svelte application (compiled to vanilla JS, bundled with Vite) served by Woof as an MCP App resource and rendered inside the host's conversation as a sandboxed iframe. This domain has three parts: the HTTP routes that back it (§4.1), the session state those routes expose (§4.2), and the frontend behavior (§4.3).

### 4.1 Local HTTP routes (the App backend)

The gallery routes are served by the daemon (§2), on the same loopback port as `/mcp`. Photo data never passes through the MCP channel.

**URL scheme.** Every session-scoped route carries its session id as the second path segment: `/gallery/{session_id}/…` (HTML, results, result pages, media) and `/indexing/{session_id}/…` (HTML, status, cancel, notified, report). The session id is both the credential (§2.3) and the key of the data served. Media routes continue with `{kind}/{library}/{partition}/{file}`, where `{partition}` may contain slashes (e.g. `2024/2024-07`).

**Runtime model.** There is one ASGI app and one uvicorn server. `asgi_server.build_http_asgi_app` mounts the FastMCP app at `/mcp` and the gallery app at `/`, under one Starlette app that carries FastMCP's lifespan (so the MCP server's startup and shutdown still run), then wraps it in the middleware of §2.3. The FastMCP app is built with `http_app(path="/")`, not `path="/mcp"`: the `/mcp` mount strips that prefix, so an inner route at `/mcp` would never match. uvicorn serves a socket bound before the app starts, so the server's URLs are known when the MCP server is built and can go into tool results.

MCP tool calls and HTTP requests share one event loop on one OS thread. **Any synchronous work in a request handler or tool that runs longer than ~1 ms must be offloaded via `loop.run_in_executor`**: blocking the loop stalls HTTP responses and MCP messages together. Calls to Wally are async and awaited directly.

**End-of-run notification.** Before telling the host that a run has ended, the indexing view posts to `POST /indexing/{session_id}/notified`. The first request for a completed or failed run gets 200 and moves the session to `notified` (§4.2); any other gets 409, and the view then makes no host call. The host is thus told at most once per run, however many times it recreates the view ([rationale](woof_LLD_rationale.md#decision-woof-decides-who-announces-the-end-of-an-indexing-run)).

**Indexing view reports.** The indexing view's `updateModelContext` / `sendMessage` calls run inside the host, which may reject them or silently drop them. A failure never breaks the view, but the view posts it to `POST /indexing/{session_id}/report` and the daemon logs it at WARNING. Only the call names `updateModelContext` / `sendMessage` and the outcomes `threw` / `isError` are accepted; the detail text is truncated to 200 characters and stripped of control characters, so a view cannot write arbitrary text into the log.

**Reversing a sort order.** `POST /gallery/{session_id}/results/reverse` builds and stores a *new* session with the same library, agent and query but `sort_order` flipped, fetching page 0 fresh from Wally (its `totalCount`/`pageSize` win, since the library may have changed), and returns its id and data. The original session is untouched — 404 for an unknown id, 409 `{"error": "not_reversible"}` when the session's `sort.reversible` is false (§4.2). Reversing is a new session rather than an in-place flip because a session can back two gallery cards at once (`merge` returns a single session unchanged, §4.2) and media access is scoped to a session's current server page (`_media_in_session` below): flipping in place would also flip any other card showing the same session and would drop the matches its thumbnails depend on.

**Media proxy.** All media (thumbnails, previews, video) is forwarded to Wally's HTTP server. Woof has no direct access to backend storage: it is a pure proxy, which keeps the storage abstraction inside Wally. Before forwarding, the proxy checks that the session exists (404 otherwise) and that the requested file is one of its matches, including those of chained sessions (403 otherwise): a valid session id alone does not open other files. The `{library}` segment selects the Wally sidecar; `AgentClient.get_wally_connection(library_name)` returns its `(http_port, token)` on every request, so a restarted sidecar is picked up. If the sidecar is not running, Woof returns `503`. The proxy streams bodies with no read timeout and forwards `Range`/`Content-Range`, so `<video>` seeking works without buffering large files.

### 4.2 Session state layer (the seam)

Two in-memory managers hold the state the HTTP routes serve. Neither is persisted across daemon restarts, and both evict their oldest session when full. Session ids are random URL-safe strings (`secrets.token_urlsafe(16)`); since they are credentials (§2.3), they are never derived from the query. Access needs no locking: the HTTP routes share FastMCP's event loop, so the managers — shared by reference between MCP tool callbacks and HTTP handlers — are only ever touched on one OS thread.

**`GallerySessionManager`** — written by Domain A's search tools (§3.2), read by the `/gallery/{session_id}/…` routes. Capacity 100 sessions. Each session holds one Wally page of matches at a time (stored in arrival order: Wally applies the sort before results reach Woof), plus what it needs to fetch other pages: the library, the Wally query arguments and the page size. Each match is stamped with its library name, which the media proxy uses. The JSON sent to the gallery has the current matches, a `pageMap` (one `{pageSize, pageCount, totalCount}` entry per source query — a single entry, except for chained sessions, from which the gallery computes its page count, §4.3) and a `sort` — `{by, order, reversible}`, read from the query arguments. `reversible` is true only for a plain single-query session (a library, an agent and a `sort_by`); a chained session or a flattened merge (no library, no single order) reports `{by: null, order: null, reversible: false}`. It drives the gallery's reverse-order toolbar button and the `POST .../results/reverse` route above.

**Media scope over recent pages (thumbnail strip).** Preview's navigation strip (§4.3) shows thumbnails of items adjacent to the selection, which can live on the server page next to the current one — the gallery client prefetches that neighbor into its own cache (below) before the user reaches it. For that neighbor's thumbnails and preview to load, `SessionHandler` keeps the matches of the **last 3 fetched server pages** (current and its two neighbors) in a small dict keyed by page number (`recentPages`), evicting whichever cached page is farthest (by page number) from the one just fetched whenever the window grows past 3; `matches` still holds just the current page, unchanged. `_media_in_session` (`http_server.py`) checks the union of that window (`SessionHandler.recent_matches`) rather than `matches` alone, so a request for a page just left (or about to be reached) still succeeds, while one more than 2 pages away 403s. For a chained session, the union is taken across each sub-session's own window, since each sub-session fetches and tracks its own pages independently. Because the window is a plain attribute of `SessionHandler`, a session derived by §4.1's reverse-order route starts with a fresh, empty window — never inheriting the original session's recently-fetched pages — so stepping through the reversed result cannot accidentally serve a file that only the original order had loaded. Memory stays bounded regardless of how far a session has been browsed: 3 pages × ≤ 500 matches each.

**`IndexingSessionManager`** — written by Domain C's background-task callbacks (§5.3), read by the `/indexing/{session_id}/…` routes. Capacity 100 sessions, so that a view displayed again days later still finds its run. Each session tracks one Whitebeard run: library, partition scope, progress, message, final summary or error, and a status:

```
running ──► completed | failed ── notified ──► notified
   │
   └─ cancel ──► cancelling ──► cancelled
```

The session keeps the run's `asyncio.Task`, so a cancel request can cancel it; `cancelled` is set when the task's `CancelledError` is observed. `notified` means that a view has claimed the end-of-run notification (§4.1). It keeps the summary and error, so the run's result is still known: it failed if `error` is not null (an empty string counts as an error).

### 4.3 Gallery frontend (Svelte app)

The gallery is built with Vite (Svelte compiled to vanilla JS). Practical how-to — dev/build/test commands, running coverage, adding a locale — lives in [gallery/README.md](../../gallery/README.md); the architecture, conventions, and behavior are below.

**Architecture — smart root, dumb children.** `App.svelte` owns view and app-level state (layout and heights, safe area, host height reporting, full screen, which view is shown, indexing mode, MCP wiring) and passes data + callback props down to the components (`MediaGrid`, `PreviewPanel`, `IndexingProgress`); the result, its server pages and the selection are owned by one `ResultBrowser` instance instead (below), which `App.svelte` creates and the views read from. There is no store tree and no `createEventDispatcher` — idiomatic Svelte 5 runes. The guiding rule (from an audit that found logic buried in components): **pure or cross-cutting logic lives in `lib/`, not inside a component** — a component renders and wires; anything testable in isolation (URL builders, MCP-session bootstrap, pagination math, formatters, host-size reporting) belongs one level down as its own module, documented at the source. When adding a view, reach for the module that already owns a concern rather than inlining a testable helper or a second host-communication strategy.

**Testing conventions.** Tests are colocated (`Foo.svelte` → `Foo.test.js`). Each concern is tested **once, at its own altitude**: `lib/` modules carry the exhaustive cases (pure, no DOM); component tests prove only *wiring* — that a module's output reaches the DOM and callbacks fire — not the arithmetic the lib test already covers, so an algorithm change breaks one place, not two. Coverage (`npm run test:coverage`, V8 provider) is a spotlight for untested branches, not a gate — there is no enforced threshold.

**Layout.** The gallery is one frame in every view (Grid, Preview) and container (chat card, full screen):
- *Toolbar* (64 px, no border or background of its own): the query summary on the left, the segmented **Grid | Preview** switcher (`role="group"`, `aria-pressed` segments) as the rightmost control. When the session's `sort.reversible` is true, a reverse-order button sits left of the switcher in Grid (not in Preview, which shows one item) (same capsule style, 40 px; icon-only 44 × 44 px below 600 px wide), labeled from the current field and order (`lib/format.js` maps the field to a label kind — date/numeric/text/unknown). Pressing it fetches (or reuses, for a second press) the other order's session as a new session (§4.1), shows its first page, and shows errors in the existing footer mechanism. Woof draws no full-screen button: the host shows its own expand trigger above the view, and in full screen its own way back. Escape still leaves full screen (`requestDisplayMode({mode: 'inline'})`).
- *Grid*: a fluid CSS grid, `repeat(cols, minmax(0, 1fr))`, square tiles (`aspect-ratio: 1`), 2 px gaps, edge to edge (no side padding). The tile size comes from the width in both containers: `cols = max(3, floor((width + 2) / 114))` (6 in a 720 px card), which keeps tiles between 112 px and about 150 px from a 340 px width up, below `MAX_TILE` (160 px), so the 256 px thumbnails are not scaled up into visible artifacts. The rows fill the stage height (`gridRows`): `max(3, floor((stageHeight + 2) / (unit + 2)))`, where `unit` is the tile size, plus the day-heading band height when headings are on (see below); with the spare pixels (less than a row) below them. In the chat card that is always 3 rows (see Inline height); in full screen, as many as fit the screen. The rows area sits on `--color-background-secondary`, the same surface as Preview's photo area, with the tiles on `--color-background-primary`. The rows box gets an explicit px height, so a partial last page keeps the frame height. This math is a pure module (`lib/layout.js`).
- *Day headings*: when the result is sorted by date taken (`sort.by === 'dateTaken'`), every row counts a 30 px band above it (`BAND_HEIGHT`, `lib/layout.js`) in the row math, so the page size and the card height never depend on the days on a page; only rows where a day starts show their band, the others collapse and leave their room below the rows (the footer does not move), and no band shows while a page loads. The label sits at the bottom of its band, just above the photos it heads. Tiles never break onto a new row for a day change: a band shows a label only at the column where a new day starts within that row, with a thin divider at the label's left edge, plus a repeated label for the page's first day at row 0 (so a day spanning several pages shows its heading again at the top of each one). A label is clipped (ellipsis) to the room until the next label on the row, long format ("Saturday, June 14") with 3+ columns of room, short format ("Sat, Jun 14") otherwise — the minimum one-tile width always fits the short format — with the year added only when the page spans more than one calendar year. The day is the calendar date of `dateTaken` as stored (no time-zone conversion); a missing date shows "Unknown date". This grouping is a pure module, `lib/grouping.js` (`dayBands(pageMatches, cols)`), which only ever looks at the page handed to it — it has no notion of adjacent pages, which is what makes a continuing day repeat its label at the top of the next page for free. Headings are on or off for the whole result — decided by `sort.by` alone, so reversing the order (§4.1) does not toggle them — which is why the row math below folds the band into each row's footprint rather than treating it as a one-off addition: the card's height is stable while paging within a result and only ever differs between a headings-on and a headings-off result.
- *Footer* (64 px): one pager, centered — a 44 px round Previous button, the position label (`aria-live="polite"`) and a 44 px round Next button (`Pager.svelte`). Grid pages ("1–18 of 260"); Preview steps one item ("3 of 260"). For a single display page the pager keeps its space but is hidden. A load error (`role="status"`) takes the pager's place until the next successful load; there is no status bar.
- *Safe area*: the host's `safeAreaInsets` (read on `connect()` and from any context change that carries them; missing insets count as 0) are set as `--safe-*` variables and padding on the root, so the toolbar, grid and footer all sit inside them and the grid's width is measured inside the left/right insets.

**Inline height.** The chat-card height is `top inset + toolbar + stage + footer + bottom inset` (`lib/layout.js` `inlineGalleryHeight`). The stage, the area between toolbar and footer, is always the height of 3 grid rows (`inlineGridHeight`: `ROWS × unit + (ROWS - 1) × gap`, the tile from the chat-card column count, `unit` the tile plus the heading band when headings are on), in Grid and in Preview, whatever the items shown: a portrait is shown smaller in Preview rather than growing the card. So neither paging nor stepping resizes the card, the page size never changes under the pager, and the footer pager stays under the pointer. Headings are on or off for a whole result, from its `sort.by`, so the height is constant across the pages of one result and only differs between a headings-on and a headings-off result. The height is reported with `notifyHostHeight`, rounded, and only when the value changes. It depends on the width and on headings being on, never on item dimensions or the iframe height: the host sets the width, so there is no feedback loop, and `vh`/`dvh` or a measured content height are never used (both feed back into the iframe height the host sets from it). Preview gets the stage size as explicit px (in full screen, what the viewport leaves) and shows the item in the largest box of its aspect ratio that fits (`fitBox`).

**Preview layout and the details panel.** The stage is a row, `[photo area | separator | details panel]`: the details panel narrows the photo area without changing the stage height, which never depends on the panel's width or presence — only `fitBox`'s width argument does (`lib/layout.js` `photoAreaWidth`). At 600 px and above (`NARROW_BREAKPOINT`, the gallery's one breakpoint, measured in `App.svelte` and passed down as `narrow`, no CSS media query duplicates it) the panel is docked: visible by default, default 230 px, clamped to 200…min(560, view width ÷ 2) (`clampDetailsWidth`), resizable by dragging a `role="separator"` handle (pointer capture, so the drag survives leaving it) or by its Left/Right arrow keys (16 px steps). Dragging the separator past the 200 px minimum holds the panel there until the pointer passes half of that further (100 px past the minimum), at which point the panel collapses to 0 — and symmetrically reopens at 200 px when dragged back past that point (`snapDetailsWidth`); no width between 0 and 200 px is ever shown, the same snap as the macOS Finder sidebar. Collapsed, the panel itself is not rendered (out of the tab order and accessibility tree) while the separator stays, at the stage's right edge, to reopen it: Enter or a double-click toggles collapsed/open, restoring the width it had before collapsing; ArrowRight at 200 px collapses it, ArrowLeft while collapsed reopens it at 200 px. The separator's `aria-valuemin` is 0, `aria-valuenow` 0 when collapsed, with `aria-controls` pointing at the panel and `aria-expanded` reflecting it. Its width (0 when collapsed) is remembered in `sessionStorage` under `woof.detailsWidth.<sessionId>` — the id `browse_gallery` returned for the current search — read and written in `try/catch` so a host that refuses storage (as the MCP iframe may) keeps the width in memory only for that session; a new search (a new session id) starts again at the default width, open. Below 600 px the panel becomes a 44 px glass Details button over the photo plus a full-stage overlay (unaffected by the docked panel's collapsed state — widening back past 600 px shows the panel collapsed or open as it was), closed by its own close button or by Escape — which stops there (`stopPropagation` in a capture-phase listener, ahead of `App.svelte`'s own Escape-exits-full-screen handler) so a first Escape only closes the overlay. A glass caption chip at the photo area's top-left corner, inset equally on the left, top and right, shows only the title — the description, truncated, or the date when there is none; a cut-short title is a button that expands it in place; the full metadata (rating, tags, date, file, folder, dimensions as displayed, location) lives in the panel instead, scrolling inside itself, with a scrollbar only when it is taller than the stage. The Camera section shows a photo's ISO/aperture/shutter speed/focal length, and a video's codec and audio, alike: pills with the value over its label, centered, on a translucent fill, wrapping as the panel narrows or widens. A video's codec pill shows a short form (`H.264`, `HEVC`), the full name (`H.265 / HEVC`) in its `title`; its audio pill shows a tick or a cross icon (muted text color either way — no sound is a fact, not an error) with "Yes"/"No" read by a screen reader. A codec the current browser cannot decode gets a small warning mark on its pill, with the warning sentence spelled out below the pills.

**Preview zoom.** Photos can be zoomed on the preview already loaded; videos keep the browser's own controls. The zoom is relative to Fit (`fitBox`): the minimum is 1, the maximum is one image pixel per CSS pixel, `max(1, naturalWidth / box.width)`, with `naturalWidth` the decoded size of the image on screen (never the stored dimensions, which can be stale). When the maximum is 1 (a small image), or until the photo has loaded, zoom is off and its buttons are hidden. The math is pure (`lib/layout.js`: `maxZoom`, `zoomAround`, `panBy`, `clampView`). A view is a scale plus the photo point at the center of the photo area, as a fraction of the photo's size: `PreviewPanel` keeps the view the user asked for and derives the one shown by clamping it to the current limits, so resizing the area (details panel, full screen) keeps the center point. Zoom is only a CSS transform on the photo box, clipped by the photo area: it never changes the stage or the reported height.

| Input | Action |
|---|---|
| Trackpad pinch (sent by browsers as Ctrl + wheel), Ctrl/Cmd + wheel, touch pinch | Zoom around the pointer, or the fingers' midpoint |
| Double-click, double-tap | Switch between Fit and maximum, around the pointer |
| `+` (or `=`), `-`, `0`; the buttons at the bottom right of the photo area | Zoom in, zoom out, back to Fit, around the center |
| Drag, plain wheel, Shift + arrow keys, while zoomed | Pan, up to the photo's edges; a side smaller than the photo area stays centered |

A plain wheel or a one-finger drag at Fit is not captured: it scrolls the conversation. Ctrl/Cmd with `+`, `-` or `0` is left to the browser or host, whose own zoom is an accessibility feature. Left/Right still step between photos while zoomed. Moving to another photo or leaving Preview goes back to Fit. Escape goes through, in order: the details overlay, the expanded caption title (when focused), the zoom, then full screen. Steps are animated, except under `prefers-reduced-motion`.

**Rendering & progressive media loading.** The grid (`MediaGrid`) shows AVIF thumbnail tiles clipped from Wally's tile grid: tiles are `<button>`s with a date-based `aria-label` (filename fallback). The whole tile-grid image is laid out at `cols × 100 %` of the tile width and shifted into view with percentage margins (`−col × 100 %`, `−row × 100 %`) inside an `overflow: hidden` tile; percent margins are relative to the tile width, which equals its height, so the vertical offset is right too. Some MCP App hosts (e.g. VS Code) inject a default `img, video { max-width: 100% }` stylesheet that overrides that explicit width and breaks the clip; the tile `<img>` sets `max-width`/`max-height: none` to stay immune to such host defaults. Video tiles carry a badge with a play icon and the duration on a flat dark fill. Opening an item shows the `PreviewPanel`: the container is pre-sized from the item's displayed aspect ratio (stored `width`/`height`, swapped for EXIF `orientation` 5–8) inside the fixed stage (no layout shift), then resized to the decoded picture once it loads (`naturalWidth`/`naturalHeight`, `videoWidth`/`videoHeight`), because metadata can be stale (EXIF size tags not updated after a crop or a 16:9 capture); while the next photo loads, the previous one keeps its box, and both switch when the new one fades in. The decoded ratio also feeds the inline stage growth (`onShownRatio`), the previously-shown full image stays visible while the next JPEG loads, a spinner appears only if loading exceeds ~300 ms, and the incoming image crossfades in on `load`. Videos render a `<video>` (user-initiated playback, no autoplay) using the cover-frame JPEG as poster and streaming from the video route; the detail panel shows the codec and audio as pills (duration stays in the Information section), with a warning when the browser cannot decode the source codec. Thumbnails and previews are fetched from the daemon's HTTP routes (§4.1); the iframe CSP restricts `img-src` to its loopback origins.

**Communication.**
- Host → gallery: the tool result (`ontoolresult`: mode, session id, `serverUrls`, §3.3) and the host context (theme, locale, display mode, safe-area insets).
- Gallery → Woof: plain HTTP to the session routes (§4.1) — results, further pages, media, indexing status and cancel. The tool result can arrive from a restarted daemon, so each one refreshes the origins and session id.
- Gallery → host: `updateModelContext` and `sendMessage` at the end of an indexing run, `requestDisplayMode` to leave full screen on Escape, and `sendSizeChanged` for the inline height.
- Future: the gallery calling Woof tools through the host (for example, to refine a search from the gallery). Today it makes no tool calls.

**Two entry paths.** Inside an MCP host, the gallery is bootstrapped by the MCP App channel above (`lib/mcpSession.svelte.js`). Opened directly in a browser at `/gallery/{session_id}/html` or `/indexing/{session_id}/html` (development, or any non-MCP host), it reads the session id from the path and uses `location.origin` as the server. Both paths are set up at mount, because `connect()` may never resolve outside a real host.

**Pagination (double-layer).** Two coordinated layers:
- *Display pages* — `MediaGrid` renders `gridRows` rows (3 in the chat card, at least 3 in full screen, and fewer for the same height once headings reserve a band per row — see Day headings above) × the column count of the layout above; the display page size is `cols × rows` (18 in a 720 px chat card with no headings).
- *Server pages* — each session holds one Wally page (≤ 500 items). The total display-page count is **the sum of per-server-page ceilings** across the session's `pageMap`, not `ceil(totalCount / displayPageSize)`, because a display page never spans a server-page boundary (partial last pages round up independently). The pager shows the absolute item range ("1–18 of 260"): first = items in the server pages before (`itemOffset`) + `localPage × displayPageSize` + 1, last clipped to the loaded items. This math is a pure module (`lib/pagination.js`).
- Navigating past the last display page of the current server page requests the next server page (the session replaces its matches) before advancing; the reverse works for Previous. For a chained session, the server page is loaded through the source session it belongs to. Preview crosses server pages the same way: Next at the last item of a loaded page fetches the next one and selects its first item, Previous at the first item fetches the previous one and selects its last. A failed fetch leaves the selection where it was.

**Client result browser: pages, cache and selection (`lib/resultBrowser.svelte.js`).** `App.svelte` creates one `ResultBrowser` (a plain class whose fields are Svelte 5 runes, the same pattern as `lib/api.svelte.js` and `lib/mcpSession.svelte.js`) that owns the result, its server pages, the page cache and the selection — the views (`MediaGrid`, `PreviewPanel`, `NavStrip`) read its fields and call its methods instead of `App.svelte` holding this state itself. The selection, `selected`, is one absolute index into the whole result (or `null`); `indexInPage` is derived from it with the module-level `pageOf(pageMap, absIndex)` (`lib/pagination.js`, built on `itemOffset`). `serverPage` is kept in sync with `selected` by every method that moves either, rather than derived outright, so a view can switch the current page (`viewPage(page)`) before it has picked an item on it — the two-step pattern `MediaGrid` and `PreviewPanel` use for paging past the loaded page's first/last item; `select(absIndex)` uses the same primitive internally when the target item is on another page. `matches` always holds the current server page; `current` (derived) is the selected match. `ResultBrowser` also owns a `PageCache` (`lib/pageCache.js`) backed by a reactive `SvelteMap` (`svelte/reactivity`) instead of a plain `Map`, so every reader of the cache re-runs on a mutation without a manual version counter — a `Map` of at most 3 server pages (page number → matches) mirroring the server's own recent-pages window (above), evicting whichever cached page is farthest from the one just set. `itemAt(absIndex)` returns `null` while that page has not been fetched — used by the thumbnail strip to read across a server-page boundary. The cache belongs to one session id: `load(sessionId, mapError)` clears it and reseeds it with just the current page on every new search result, and `reverse()` does the same for §4.1's reverse-sort (a derived session id) — matching the server's own fresh, empty window for a reversed session, so the client never even tries to request a file that belongs to a different session. `prefetchAround(k)` — called by `App.svelte`'s own `$effect`, which keeps owning `view` and the thumbnail strip's measured `thumbsPerSide` — prefetches the neighbor page into the cache when the selection is within `k` items of either end of its server page, without touching the current page or the selection; a failed prefetch just leaves that neighbor's thumbnails as skeletons, and stepping there normally (`select`/`viewPage`) retries it. A cache hit is safe for media: the server's window has the same size and eviction rule and changes at the same moments (fetches only), so a cached page's thumbnails and previews are still served. **Race safety:** `load()` and `reverse()` each start a new internal "generation"; a page fetch or prefetch in flight when a later `load()`/`reverse()` starts — a new search, or a sort reversal, while the user is near a server-page boundary — is dropped on arrival instead of writing its result into the new session's state or cache, which would otherwise serve files the new session's server-side window does not hold (403).

**Navigation strip.** In Preview, `Pager.svelte` (also used by `MediaGrid`, which passes neither) takes two optional snippets, `before` and `after`, rendered on either side of its Previous/label/Next controls — hidden together with the controls, and omitted entirely when an `error` replaces them. `PreviewPanel` fills both with `NavStrip.svelte`, one instance per side: each shows up to `thumbsPerSide(sideWidth)` (`lib/layout.js`, `floor((sideWidth + 2) / (44 + 2))`, from that side's own measured width) square 44 px thumbnails — `0` is valid (narrow view) — of the items adjacent to the selection on that side, ordered nearest-to-the-pager outward, using the same percentage sprite-placement technique as the grid tiles (valid because the thumbnails are square) and the cache's `itemAt`/`pageOf` to read across a server-page boundary; a side runs out before `thumbsPerSide` items at either end of the whole result. Because `Pager` sits as a sibling of the stage (photo area + separator + details panel), not nested inside the photo area, the footer — and the strip within it — spans the full Preview width and is unaffected by the details panel's width; `FOOTER_HEIGHT` (64 px) never changes between Grid and Preview or by display mode. Clicking a thumbnail selects its absolute index (`ResultBrowser.select`, using the cache when the target page is already loaded, else falling back to a normal fetch) — which may land on a different server page — and moves focus to whichever thumbnail now occupies the same slot (same distance from the pager) on that side, or to `Pager`'s own button on that side when the slot is now empty (`Pager` exposes `focusPrevious`/`focusNext` for this). Arrow-key stepping and Enter/Space activation on a focused thumbnail follow from `PreviewPanel`'s existing window-level keydown handling and native `<button>` behavior; Escape's order (see Preview zoom) is untouched.

**Indexing mode.** When the tool result has `type === 'indexing'`, the frontend renders `IndexingProgress` instead of the grid. It:
1. Polls the indexing status route every 250 ms, updating the progress bar and message.
2. Stops polling once `status` leaves `running`/`cancelling`.
3. On `completed` or `failed`: posts to the notified route (§4.1), and makes the host calls below only if it is granted. There is no retry if a host call then fails.
   - `completed`: formats the summary from in-component state, calls `mcpApp.updateModelContext({content:[{type:'text', text: summaryMarkdown}]})` so the model has the result next turn, then `mcpApp.sendMessage` to trigger a new turn.
   - `failed`: displays the error and makes the same two calls with an error message.
4. On `notified` (the view is displayed again after the end): shows the summary or error card, and makes no post and no host call.
5. Offers a Stop control that posts to the cancel route; the resulting `cancelling`/`cancelled` status is user-initiated and produces no model turn.

When `mcpApp` is null (direct browser access), the MCP callbacks are skipped and the summary is shown inline only.

**Loading.** A shimmer skeleton grid shows while `loading` is true (between MCP App connection and the first tool result, and while another server page loads); the shimmer stops under `prefers-reduced-motion: reduce`.

**Theming.** The gallery uses the host's MCP App design tokens (`--color-text-*`, `--color-background-*`, `--color-border-*`, …) exclusively — no hardcoded colors. Two layers ensure correct colors everywhere:
1. **Inside the AI host**: on `connect()` and every `onhostcontextchanged`, the gallery calls `applyDocumentTheme(ctx.theme)` and `applyHostStyleVariables(ctx.styles.variables)` from the `@modelcontextprotocol/ext-apps` SDK, writing host token values as inline styles on `<html>` (which beat any stylesheet).
2. **Standalone (direct browser access or the Vite dev server)**: `src/global.css` defines the same token names on `:root` with canonical hex values and a `prefers-color-scheme: dark` block. These are no-ops once the host has applied its own inline values.

**Localization (design view).** The active locale is host-driven and in-memory: it is resolved from `HostContext.locale` (via the same `getHostContext()`/`onhostcontextchanged` channel as theme), falling back to `navigator.language` then the base locale, and applied without any reload. The `globalVariable` compile strategy is required **because the gallery is a sandboxed iframe** — the default cookie/URL strategies would navigate or reload the frame to switch language, which is not possible here. Only static UI chrome is localized (including the navigation strip's `role="group"` label, "Photo navigation"); photo metadata, Wally's `querySummary`, and model-facing text (indexing summary markdown, `sendMessage` triggers) are assistant/data content and stay in English. Catalogue format, supported locales, and how to add one live in [gallery/README.md](../../gallery/README.md).

## 5. Domain C — Agent Controller (agent-facing MCP client)

Woof acts as an MCP client to agents. Each agent is an MCP server exposing its capabilities as tools. Agents always run on the same device, as child processes of the daemon.

### 5.1 Transport and lifecycle

| Agent | Transport | Lifecycle | Reason |
|---|---|---|---|
| Whitebeard | stdio | Ephemeral — spawned per tool call, exits on completion | Indexing is infrequent; no persistent server needed |
| Wally | Streamable HTTP on loopback | Persistent sidecar, one per library — started on the first call for that library, kept alive until the daemon stops | Wally's HTTP server must stay up to serve media between tool calls (§4.1) |

Both are started with Woof's own interpreter (`sys.executable -m whitebeard` / `-m wally`), so the agents must be installed in Woof's environment: they are Woof dependencies, not separate installs.

stdio needs no port management, network exposure, or auth layer; the OS process boundary provides isolation. Wally uses HTTP because one process serves two kinds of client: Woof's MCP calls and the media requests proxied for the gallery (§4.1).

`AgentClient` runs each Wally sidecar in a dedicated `asyncio` task that owns all its context managers (the `httpx2` client, `streamable_http_client`, `ClientSession`) and serves calls from an `asyncio.Queue`, one at a time. Entering and exiting these contexts in a single task avoids anyio's "exit cancel scope in a different task" errors. A lock ensures concurrent first calls start only one sidecar per library.

### 5.2 Agent launch and Wally connection

Woof passes the library configuration to every agent as the `WOOF_BACKEND_CONFIG` environment variable (JSON, §2.6).

Wally is started with a fresh random `WOOF_AGENT_TOKEN`. Its stdin is closed and its stderr merged into stdout. Once its HTTP server is bound to an OS-assigned port, Wally prints `WALLY_READY port=<n>`; Woof reads stdout until that line (30 s timeout; other lines are logged as warnings) and so needs no pre-assigned port. Woof then opens the MCP session at `http://127.0.0.1:<n>/mcp` with `Authorization: Bearer <token>`, and uses the same port and token for the media proxy (§4.1). If Wally exits before the line, or the MCP `initialize` handshake fails, the start fails and the error reaches the caller (it is not wrapped as an `AgentError`, see [AGENTS.md](../../AGENTS.md)). On Windows the child gets `CREATE_NO_WINDOW`, so a daemon with no console does not open a visible one.

Whitebeard is started through the MCP SDK's `stdio_client` and performs the `initialize` handshake over stdio, for each call.

### 5.3 Background agent tasks

`AgentClient.call_tool_background()` wraps the ephemeral call in an `asyncio.Task` and returns immediately, without blocking the event loop. It dispatches to three callbacks:
- `on_progress(progress, total, message)` — per MCP progress notification from the agent
- `on_complete(result)` — once, when the tool returns successfully
- `on_error(exc)` — if the tool raises `AgentError` or any unexpected exception; the exception is logged before the callback runs

All callbacks are plain synchronous functions invoked on the event loop (no thread-pool dispatch). `index_library` (§3.1) wires them directly to the indexing session manager (§4.2) — this is the write path for the indexing state Domain B serves.
