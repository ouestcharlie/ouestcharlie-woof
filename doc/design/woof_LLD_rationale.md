# Woof LLD Rationale

This document captures the reasoning behind design decisions in [woof_LLD.md](woof_LLD.md).

## Woof Implementation Approach


### Decision: Claude Desktop + MCP Apps (selected for V1)

**Context**: Woof needs a multi-platform UI capable of displaying photo grids, spawning child processes (MCP stdio transport), and running as a long-lived controller process.

**Chosen approach**: Woof runs as a local MCP server. Claude Desktop provides the UI shell and connects to Woof as its MCP client. The gallery is served as an MCP App (interactive iframe inside Claude Desktop's conversation). See [woof_LLD.md](woof_LLD.md) for the resulting architecture.

**Why Claude Desktop wins over a standalone app**:

1. **No desktop app to build**: eliminating the Tauri/Electron layer removes a substantial development and packaging burden for V1. Woof becomes a server process; the desktop shell is provided by Anthropic.

2. **Natural language replaces a query UI**: conversational search ("show me photos from last July in Brittany") is Claude's native strength and a better user experience than filter forms for a personal photo library. No query UI to design or build.

3. **MCP alignment is already there**: agents are MCP servers. Claude Desktop is an MCP client. Woof as an MCP server is the natural bridge — the protocol is consistent end-to-end, and the architecture avoids any protocol translation layer.

4. **MCP Apps resolve the gallery problem**: since January 2026, MCP servers can render interactive HTML interfaces (iframes) inside Claude Desktop's conversation. This covers: thumbnail grid, click-to-preview, search filters, and indexing status — the full gallery surface without a standalone app. The host can push fresh data to the iframe (real-time updates). Rich media viewing is an explicitly supported use case.

5. **Thumbnail privacy is preserved**: thumbnails are served from Woof's local HTTP server (loopback only) and fetched directly by the gallery iframe. Photo pixel data never passes through Claude's API — only metadata and tool call parameters do.

6. **Multimodal bonus**: Claude can reason over images natively, describe photos, suggest album groupings, and answer natural language queries about the library — without a separate enrichment agent for descriptions.

**Known constraints accepted**:

- The gallery renders inline in the conversation, not as a persistent side panel. Opening a gallery is a chat action, not a pinned panel. This is a UX difference from a dedicated photo browser.
- User text and metadata (tool call parameters, search queries, manifest data) pass through Anthropic's infrastructure. Users subject to strict privacy requirements should be aware of this.
- Woof's UI layer depends on Anthropic's Claude Desktop product roadmap. Breaking changes in MCP Apps would require adaptation.
- Claude Desktop requires connectivity for LLM reasoning. Woof itself runs offline (indexing, change detection), but user-facing interaction requires Claude.

---

### Alternative: Standalone Desktop App (kept for reference)

If the constraints above prove unacceptable, Woof reverts to a standalone desktop application where it acts as MCP client (to agents) and UI backend simultaneously.

**Alternatives evaluated**:

| Framework | Language | Binary size | AVIF support | Process spawning | Verdict |
|---|---|---|---|---|---|
| **Tauri** | Rust + Web (JS/TS) | ~5-10 MB | System WebKit (Safari 16+, macOS Ventura+) | Rust `std::process` | Best fit if standalone app needed |
| **Electron** | JS/TS | ~150-200 MB | Chromium built-in | Node.js `child_process` | Too heavy; ecosystem advantage not worth the cost |
| **Flutter** | Dart | ~20-30 MB | Plugin (`flutter_avif`) | `dart:io Process` | Desktop still maturing |
| **Qt 6** | C++ or PySide6 | ~30-50 MB | `libavif` plugin | `QProcess` | Viable but adds a language not present elsewhere |
| **Web app (localhost)** | Any + HTML/JS | N/A | Browser-native | Backend spawns | Simplest; no system tray or native file associations |

**Tauri** would be the choice: lightweight, uses system WebKit (AVIF supported on macOS Ventura+), Rust backend handles MCP stdio naturally, web frontend (React/Svelte) for fast UI iteration, multi-platform. The web app and Tauri paths are compatible — V1 could start as a localhost web app, then wrap in Tauri (Tauri's frontend IS a web app). Zero throwaway work.

**When to reconsider**:
- Privacy requirements preclude metadata flowing through Anthropic's API
- Gallery-in-conversation UX proves insufficient for power users who need a persistent browsing surface
- Claude Desktop MCP Apps introduces breaking changes incompatible with the gallery
- Full offline operation is required including the user interaction layer

---

### Decision: One daemon behind a stdio bridge

**Context**: A local MCP server is normally started by the host as a stdio subprocess, one per connection. Woof first worked that way. Then Claude CoWork turned out to open more than one connection in a single session (for example one for the gallery iframe and one for tool calls). Each connection started its own Woof, with its own HTTP port. The gallery iframe's CSP named the port of the instance that was running when the iframe opened, so when a tool result came from another instance, the iframe's requests were blocked. No CSP setting can fix this: it needs one Woof process for the whole device.

**Chosen approach**: one persistent Woof daemon serving MCP over Streamable HTTP on loopback, and a thin stdio `woof-bridge` that the host starts for each connection. The bridge finds the running daemon through a discovery file, or starts it, and relays MCP messages to it. See [woof_LLD.md §2](woof_LLD.md#2-process-lifecycle--bootstrap-woof-bridge--daemon) for the mechanics.

**Why**:

1. **One port and one set of sessions for every connection**: gallery sessions, indexing runs and Wally sidecars live in memory in the daemon. A gallery opened from one connection can be served whatever connection made the tool call.
2. **One Wally per library, one indexer at a time**: separate Woof processes would each start their own Wally sidecars on the same library and could index it concurrently.
3. **Work outlives a connection**: an indexing run keeps going when the host closes the connection that started it.
4. **Hosts still get stdio**: hosts can start a local server only as a stdio command. The bridge keeps that interface, so the host configuration does not change.

**Consequences accepted**:

- The daemon must protect itself as a local network service: loopback only, a bearer token in a 0600 discovery file, Host header check against DNS rebinding (see [woof_LLD.md §2.3](woof_LLD.md#23-transport--authentication)).
- Two processes can race to start the daemon, which needs a startup lock.
- No bridge knows whether it is the last one, so the daemon shuts itself down after an idle period instead of being stopped by the bridges.

**Alternatives not chosen**:

- **One stdio server per connection** (the original design): breaks the gallery in hosts that open several connections, as described above.
- **`mcp-remote` as the bridge**: an existing stdio↔HTTP bridge, but it needs Node.js on every user's device. Woof's bridge is a few hundred lines of Python on the MCP SDK it already uses.
- **An OS service started at login** (launchd, systemd, Windows service): needs an install step for each OS and runs even when no host is open. The bridge starts the daemon when it is first needed instead.

### Decision: The newer build wins the shared daemon

**Context**: Whichever bridge starts the daemon decides which Woof, Wally and Whitebeard code it runs. A bridge from an older environment (for example an old packaged install next to a newer plugin) can start a daemon whose Wally cannot read a library indexed by a newer Whitebeard, and every later bridge reused it without noticing: searches failed and the gallery showed nothing. During development, editing Woof did not take effect until the daemon was stopped by hand.

**Chosen approach**: the bridge compares the daemon's build (version, plus a content fingerprint for an editable install, recorded in the discovery file) with its own. The newer version wins: a newer bridge restarts the daemon from its own environment, an older bridge reuses the newer daemon with a warning. At the same version, only an editable (development) install restarts a daemon running other code. No restart while an indexing run is in progress. Rules and mechanics in [woof_LLD.md §2.2](woof_LLD.md#22-discovery--single-instance-startup).

**Why**:

1. **A newer daemon serves an older bridge**: the bridge relays MCP messages unmodified, so any Woof version works behind it. The reverse is the failure seen in practice.
2. **No restart loop**: a development checkout and a released plugin of the same version, both connected, would restart each other forever if any difference triggered a restart. Only the development side, where code changes are expected, restarts.
3. **Content, not mtimes**: two environments installed from the same release have different file times but the same code. Hashing the content avoids needless restarts, and still catches an edited checkout whose version string has not changed.
4. **Indexing is never interrupted**: an indexing run can last hours, and a later connection restarts the daemon once it is idle.

**Consequences accepted**:

- A restart closes the old daemon's MCP sessions, so another host connected to it loses its connection until it reconnects.
- An older bridge keeps using a newer daemon: it gets newer behavior, logged as a warning.
- Hashing the packages costs about 15 ms in each bridge and daemon start.

**Alternatives not chosen**:

- **Refuse with an error on tool calls**: the bridge would have to parse and answer JSON-RPC instead of relaying it unmodified, and the user would still have to stop the daemon by hand.
- **One daemon per build**: brings back several Wally sidecars and indexers on the same library, which the single daemon exists to prevent.
- **Compare versions only**: misses an edited development checkout, and an environment rebuilt from the same version.

---

## Technology Stack

### Decision: Python for the Woof daemon

**Context**: Woof needs to run as an MCP server (Claude-facing) and MCP client (agent-facing) simultaneously, serve a local HTTP server for thumbnails, and manage agent child processes.

**Chosen approach**: Python, using the official MCP Python SDK for both server and client roles.

**Rationale**:

1. **Same language and MCP SDK as the agents**: Whitebeard and Wally are Python + FastMCP. Woof uses the same SDK on both sides of the protocol, and runs the agents with its own interpreter (they are installed as Woof's dependencies), so there is one Python environment to install.

2. **MCP SDK parity**: The MCP Python SDK supports both server and client roles in the same process. No language boundary between Woof's Claude-facing and agent-facing roles.

3. **Limited stack width**: A single language across the entire backend (Woof + agents) minimises the number of runtimes, dependency managers, and build systems to maintain. The only exception is the Rust CLI for AVIF grid assembly, which remains justified by performance requirements and has no runtime coupling with Woof.

4. **Sufficient performance for the controller role**: Woof is a controller process — it coordinates I/O-bound operations (manifest reads, HTTP requests, child process management). Python's async I/O (`asyncio`, `httpx2`) handles this comfortably. There is no CPU-intensive work in Woof itself.

**Alternatives not chosen**:
- **TypeScript/Node.js**: MCP TypeScript SDK is mature but introduces a second language and runtime. The sharing benefit with agents (Python) would be lost.
- **Rust**: Strongest for performance and packaging, but adds a third language given that agents are Python. Premature for a controller process with no heavy CPU work.

---

### Decision: Svelte for the gallery UI

**Context**: The gallery is served by Woof as a self-contained MCP App (iframe inside Claude Desktop). It must be fully bundled — no CDN access is possible due to the sandbox CSP. The V1 gallery surface is: search form, thumbnail grid, preview panel.

**Chosen approach**: Svelte (compiled to vanilla JS, bundled with Vite).

**Decision criteria and outcome**:

| Criterion | React | Svelte | Weight |
|---|---|---|---|
| Bundle size (no CDN, iframe cold start) | ~100–150 KB gzip | ~15–30 KB gzip | High |
| Runtime dependency | react + react-dom (~45 KB) | None (compiled away) | High |
| UI complexity fit | Suited for large component trees | Sufficient for simple grid + form | Medium |
| Stack width | Adds JS + React ecosystem | Adds JS only; no runtime | High |
| Team familiarity | Broader ecosystem | Simpler for bounded UIs | Low |

**Why Svelte wins**:
- The gallery is a bounded, simple UI. React's ecosystem overhead (context, reducers, DevTools) brings no benefit at V1 scope.
- Svelte's zero-runtime model is a direct fit: the MCP App is a self-contained HTML file served from localhost, and smaller bundles mean faster iframe initialization.
- Consistent with the project's "minimum needed for the current task" principle.
- Vite build toolchain is identical for both; no tooling advantage to React.

**Known constraint**: Svelte's ecosystem is smaller than React's. If the gallery grows significantly in complexity (multi-panel layout, drag-and-drop, virtual scrolling), React's component library ecosystem would be easier to leverage. This can be revisited at V2.

---

### Explicit px height for the gallery stage

**Context**: the gallery is an MCP App iframe. Inside it, the host sets the iframe's *width*; the gallery reports back the height it wants (`notifyHostHeight`), and the host resizes the iframe to match. That makes the height chain **indefinite** from the gallery's own point of view: nothing above the gallery's root has a height the gallery can read or rely on, because the gallery itself is what produces that number. Two earlier changes broke preview sizing by treating the chain as if it were definite: one gave the stage `height: 100%` (collapses to 0 when every ancestor is also auto-sized), the other used `dvh` (resolves against the *outer browser viewport*, not the iframe — on Windows and in CoWork that is a different, usually much taller, box; and the computed height would feed back into the very value the gallery reports to the host, so the iframe hunts for a size instead of settling).

**Chosen approach**: every box whose size the layout depends on gets it from one of two definite sources, never from `height: 100%` or `dvh`/`vh`: either `width` + `aspect-ratio` (the tiles, the fitted photo box, all derived from the explicit stage width), or an explicit pixel height computed in JavaScript from the width and from state the gallery already owns (`lib/layout.js`: `inlineGridHeight`, 3 grid rows, from the grid tile size and whether day headings are on; `fullscreenGridHeight` in `App.svelte` from the measured viewport height, which *is* definite in full screen because the host fixes it there). The computed height is then set as an inline `style="height: …px"` on the stage and panel, not left to CSS percentages.

**Consequence for the details panel** (preview, docked/overlay panel): the panel's width is free to change — the panel is deliberately the one thing in the row that *is* sized relatively, because only the photo area's width, not the stage's height, is supposed to react to it. The panel's own height is still taken verbatim from the stage's explicit px height, for the same reason the photo box is: so resizing or dragging the panel, or crossing the narrow/docked breakpoint, never triggers a new height report to the host and never reintroduces the feedback loop above.

---

### Decision: Woof decides who announces the end of an indexing run

**Context**: when an indexing run ends, the indexing view tells the host, which posts a message in the conversation and starts a new assistant turn. This must happen once per run. But the host can destroy the view's iframe and recreate it later with the same tool result, for example when a conversation is reopened. The new view finds a finished run and cannot tell "just ended" from "ended earlier".

**Chosen approach**: the guard is in Woof, as a `notified` status of the indexing session. The view claims the notification from Woof first, and calls the host only if the claim is granted. Mechanics in [woof_LLD.md §4.1](woof_LLD.md#41-local-http-routes-the-app-backend).

**Why**:

1. **Woof outlives the view** and already holds the run's state. All views of a run share it, including two displayed at once.
2. **A run that ends with no view displayed is still announced**, by the next view to open.
3. **Claim before calling the host**: in the other order, two views, or an iframe destroyed in between, could announce the run twice.

**Consequences accepted**:

- If a host call fails after the claim, it is not retried: the failure is logged, and the user can tell the assistant that indexing is done. A retry could announce the run twice when the host posted the message and then returned an error.
- `notified` hides whether the run succeeded, so the view reads that from `error`.
- Sessions are in memory only: after a daemon restart, a view displayed again no longer finds its run.

**Alternatives not chosen**:

- **A separate flag next to the status**: same behavior, with one more field to keep consistent.
- **Announce only if this view saw the run in progress**: no announcement for a run that ends before the first poll or while no view is displayed, and two for two views displayed at once.
- **Remember it in the browser (`localStorage`)**: depends on each host's iframe sandbox, which may block storage or not keep it between iframes.

---

## References

### MCP Apps and Claude Desktop

- [MCP Apps official documentation](https://modelcontextprotocol.io/docs/extensions/apps) — iframe rendering, bidirectional communication, security model, use cases including rich media viewer and real-time monitoring
- [MCP Apps launch blog post — modelcontextprotocol.io (January 2026)](http://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)
- [Claude supports MCP Apps — The Register (January 2026)](https://www.theregister.com/2026/01/26/claude_mcp_apps_arrives/)
- [MCP Apps guide — Bytebot](https://bytebot.io/articles/mcp-apps)
- [ext-apps repository — examples and SDK](https://github.com/modelcontextprotocol/ext-apps) — system-monitor-server (real-time updates), pdf-server and video-resource-server (media viewing), React/Vue/Svelte starter templates
- [Desktop Extensions (`.mcpb`) — Anthropic Engineering](https://www.anthropic.com/engineering/desktop-extensions)
- [MCP specification (2025-11-25)](https://modelcontextprotocol.io/specification/2025-11-25)

### Standalone Desktop App References

- [Tauri v2](https://v2.tauri.app/)
- [Electron](https://www.electronjs.org/)
- [Flutter Desktop](https://docs.flutter.dev/platform-integration/desktop)
- [Qt 6](https://www.qt.io/product/qt6)
