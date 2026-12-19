# OuEstCharlie — Woof

Woof is the central controller for OuEstCharlie. It bridges Claude Desktop with the indexing and search agents (Whitebeard, Wally) via the Model Context Protocol.

## Roles

1. **MCP server** → Claude Desktop: exposes `register_library`, `unregister_library`, `list_libraries`, `get_summary`, `index_library`, `search_photos`, `browse_gallery`
2. **MCP client** → agents: launches Whitebeard and Wally as stdio child processes and calls their tools
3. **HTTP server**: serves thumbnail/preview AVIF containers on `127.0.0.1:<random port>` for the gallery iframe

## Design Documents

| Document | Purpose |
|----------|---------|
| [woof_LLR.md](doc/design/woof_LLR.md) | Low-level requirements |
| [woof_LLD.md](doc/design/woof_LLD.md) | Low-level design |
| [woof_LLD_rationale.md](doc/design/woof_LLD_rationale.md) | Design rationale and alternatives |

## Repository Structure

Server Python sources:

```
src/woof/

```

Gallery in Svelte (Javascript) sources & tests:

```
gallery/              # Svelte source (npm run build → dist/)
```

Python tests:
```
tests/
tests_integration
```

## Installation

### From PyPI (recommended)

```bash
pip install ouestcharlie-woof
```

### From source (development)

Requires the [ouestcharlie](https://github.com/ouestcharlie/ouestcharlie) repository as a
sibling: it holds the toolkit, Whitebeard and Wally packages, which `uv sync` installs as
editable path sources:

```
../ouestcharlie/packages/py-toolkit/
../ouestcharlie/packages/whitebeard/
../ouestcharlie/packages/wally/
```

```bash
cd ouestcharlie-woof
uv venv
uv sync
```

#### Enable pre-commit hooks (recommended)

```bash
pip install pre-commit
pre-commit install
```

Runs `ruff` (Python linter/formatter) and `eslint` (gallery JS/Svelte) automatically before each commit.

#### Rebuild the gallery (only needed when editing Svelte source)

```bash
cd gallery
npm install
npm run build
# Produces src/woof/gallery/dist/index.html (self-contained Svelte bundle)
```

## Running Tests

**Always use `.venv/bin/python -m pytest`:**

```bash
.venv/bin/python -m pytest tests/ -v
```

## Running the application

### Woof and woof-bridge

The Woof server runs in Streamable HTTP. It is launched and kept alive by `woof-bridge`. 


`woof-bridge` is a thin stdio↔HTTP proxy: it lazily starts (or reuses) one persistent Woof HTTP instance and relays MCP traffic to it, so multiple simultaneous connections from the same host (e.g. Claude CoWork) all reach the same running instance. Run `woof-bridge --stop` to stop it manually — it otherwise shuts itself down automatically after being idle for a while. 

Woof only ever runs in HTTP mode — there is no stdio mode for Woof itself. For debugging with the MCP Inspector, see [MCP Inspector (development)](#mcp-inspector-development) below.


### With uvx (recommended — no manual install)

See [README.md](README.md) for the standard startup using `woof-bridge`.

### In Claude Config with a local venv (development)

```json
{
  "mcpServers": {
    "ouestcharlie": {
      "command": "/path/to/ouestcharlie-woof/.venv/bin/woof-bridge",
      "args": []
    }
  }
}
```

Restart Claude Desktop after editing the config. Woof is launched on demand when Claude Desktop starts.


### As a plugin, from the working copy

The plugin in [`plugins/woof-photo-workflows`](plugins/woof-photo-workflows) holds the server
(`.mcp.json`) and the skills. The server command, like the one in `manifest.json`, takes
`ouestcharlie-woof~=X.Y.0`: the latest patch release of the current minor version on PyPI.

- VS Code (preferred: it renders the gallery): add the folder to `chat.pluginLocations` (with
  `chat.plugins.enabled` on).
- Claude Desktop: `make plugin`, then Plugins › Add › Upload plugin with
  `bundles/woof-photo-workflows-X.Y.Z.plugin`.

To run the local venv instead of the PyPI release, change the command in `.mcp.json` to
`/path/to/ouestcharlie-woof/.venv/bin/woof-bridge` (don't commit it). Remove any other Woof
install (`.mcpb`, config file) first, or Woof is connected twice.

## Releasing

1. In the ouestcharlie repo: `make bump REPOS=010 VERSION=X.Y.Z`. Updates `pyproject.toml`,
   `pyproject_packaging.toml`, `manifest.json`, `server.json`, and the plugin's `plugin.json` and
   marketplace entry. The `ouestcharlie-woof~=X.Y.0` in `manifest.json` and `.mcp.json` changes
   only with the minor version.
2. Commit, tag `vX.Y.Z`, push the tag.
3. CI ([publish.yml](.github/workflows/publish.yml)) checks that all versions match the tag,
   publishes the wheel to PyPI, then attaches `ouestcharlie-woof-X.Y.Z.mcpb` and
   `woof-photo-workflows-X.Y.Z.plugin` to the GitHub release (created if it doesn't exist).

`make pack plugin` builds the same two files into `bundles/` for local tests;
`.venv/bin/python scripts/check_versions.py` runs the version check.

### Check started woof



```
 cat "$HOME/Library/Application Support/ouestcharlie/woof-discovery.json"
 ```

## MCP Inspector (development)

Woof runs as a single persistent HTTP instance, discovered via a discovery file (see
`woof.discovery`/`woof.bridge`) — there's no stdio mode for Woof itself to point a Python-file-based
inspector at. `fastmcp dev inspector`/`mcp dev` don't work here: they drive a target file's `mcp`
object directly over stdio, bypassing our own ASGI composition (`asgi_server.build_http_asgi_app`)
entirely — the gallery/media HTTP routes would never get served that way.

Instead, point the standalone `@modelcontextprotocol/inspector` at `woof-bridge` — since the bridge
*is* a stdio↔HTTP proxy to a real, persistent HTTP-mode Woof instance (lazily starting one if
needed), this exercises the actual production path, gallery routes included:

```bash
npx @modelcontextprotocol/inspector .venv/bin/woof-bridge
```

Or `make inspect`: it prints which Woof instance the bridge will use (`--diagnose`), then
opens the Inspector on the bridge. `make inspect STOP=1` stops the running instance first.

Trade-off versus `fastmcp dev inspector`: no `--reload` auto-restart on file edits. During
iteration, stop the persistent instance (`.venv/bin/woof-bridge --stop`) so the next Inspector
connection lazily starts a fresh one with your changes.

## Context

| Repository | Purpose |
|------------|---------|
| [ouestcharlie](https://github.com/ouestcharlie/ouestcharlie/) | Architecture docs, HLR/HLD, MCP interface, and the agent packages: [py-toolkit](https://github.com/ouestcharlie/ouestcharlie/tree/master/packages/py-toolkit) (Python toolkit for agents), [whitebeard](https://github.com/ouestcharlie/ouestcharlie/tree/master/packages/whitebeard) (indexing agent), [wally](https://github.com/ouestcharlie/ouestcharlie/tree/master/packages/wally) (search/consumption agent) |
| [**ouestcharlie-woof** *(this repo)*](https://github.com/ouestcharlie/ouestcharlie-woof/) | Woof controller |

See [ouestcharlie/HLD.md](https://github.com/ouestcharlie/ouestcharlie/blob/master/design/HLD.md) for the overall system architecture.

## License

MIT license
