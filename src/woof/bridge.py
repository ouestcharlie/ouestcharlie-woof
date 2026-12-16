"""Thin stdio↔HTTP bridge for Woof's HTTP-mode transport.

MCP hosts (Claude Desktop, Goose, etc.) still spawn one stdio subprocess per
connection. Rather than each of those being a full Woof instance each spawned
process is now this small bridge:

1. Discover (or lazily start) the one persistent Woof HTTP instance. If the
   running instance is a different Woof build, restart it or warn (see
   ``decide_build_action``).
2. Relay MCP JSON-RPC messages between this process's stdio and Woof's
   ``/mcp`` endpoint, unmodified — no protocol re-implementation, just a
   transport-level pump between two ``SessionMessage`` stream pairs.
3. Send periodic ``/keepalive`` pings for as long as the host keeps this
   bridge connection open, so Woof knows this connection is still active.

No Node.js / ``mcp-remote`` dependency — pure Python using the same MCP SDK
primitives Woof already depend on.
"""

from __future__ import annotations

import asyncio
import logging
import os
import subprocess
import sys
import time
from collections.abc import AsyncIterable
from dataclasses import dataclass
from typing import Any, Literal, Protocol

import anyio
from httpx2 import AsyncClient, HTTPError, Timeout
from mcp.client.streamable_http import streamable_http_client
from mcp.server.stdio import stdio_server
from mcp.shared.message import SessionMessage

from . import discovery
from .build_info import BuildInfo, current_build, parse_release
from .discovery import (
    DiscoveryInfo,
    LockTimeout,
    fetch_health,
    is_pid_alive,
    probe_alive,
    read_discovery,
    remove_discovery,
    spawn_log_path,
)
from .logging_setup import setup_logging

_log = logging.getLogger(__name__)

# How long to wait for a lazily-spawned Woof to finish booting (heavy module
# imports, DB/index setup) before giving up. Overridable for slow machines —
# see WOOF_SPAWN_WAIT_SECONDS.
_SPAWN_WAIT_SECONDS = float(os.environ.get("WOOF_SPAWN_WAIT_SECONDS", "45.0"))

# How long to wait for a running instance asked to stop (build mismatch) to
# exit before starting the replacement anyway. Its shutdown also stops its
# Wally / Whitebeard sidecars, which can take a few seconds.
_RESTART_WAIT_SECONDS = float(os.environ.get("WOOF_RESTART_WAIT_SECONDS", "20.0"))

# The startup lock is held for the *entire* check-spawn-wait sequence below,
# not just the check — only the lock holder is allowed to call _spawn_woof(),
# so a bridge that can't get the lock must never spawn on its own, only poll
# for the holder's discovery file. That means a waiting bridge has to be
# willing to sit through another bridge's full spawn wait, plus a little
# slack so it isn't kicked out right as the holder is about to finish.
_LOCK_TIMEOUT_SECONDS = _RESTART_WAIT_SECONDS + _SPAWN_WAIT_SECONDS + 5.0

_KEEPALIVE_INTERVAL_SECONDS = 60.0


async def _wait_for_discovery(timeout: float) -> DiscoveryInfo:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        info = read_discovery()
        if info is not None and await probe_alive(info):
            return info
        await asyncio.sleep(0.2)
    raise TimeoutError("Timed out waiting for Woof to become ready")


def _spawn_woof() -> None:
    """Launch Woof as a detached background process in HTTP mode.

    stdout/stderr are captured to ``spawn_log_path()`` rather than discarded —
    a crash before Woof's own ``setup_logging()`` takes over ``sys.stderr``
    (e.g. an early import error) would otherwise be completely invisible.
    """
    env = {**os.environ, "WOOF_TRANSPORT": "http"}
    kwargs: dict[str, Any] = {}
    if sys.platform == "win32":
        # CREATE_NO_WINDOW, not DETACHED_PROCESS: DETACHED_PROCESS only
        # *skips* console allocation, and that "skip" marker isn't reliably
        # carried through every layer between here and the console-subsystem
        # python.exe actually running, so Windows can still flash a visible
        # console (cpython issue #85785 / bpo-41619). CREATE_NO_WINDOW
        # allocates a console up front but hidden, which is inherited
        # consistently instead.
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    log_path = spawn_log_path()
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with open(log_path, "a", encoding="utf-8") as log_file:
        subprocess.Popen(
            [sys.executable, "-m", "woof"],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=log_file,
            **kwargs,
        )


BuildAction = Literal["reuse", "restart", "keep_mismatch"]


@dataclass(frozen=True)
class BuildDecision:
    action: BuildAction
    reason: str


def decide_build_action(own: BuildInfo, running: DiscoveryInfo) -> BuildDecision:
    """Decide what to do with a live Woof instance, given this bridge's own build.

    One instance is shared by every bridge on the machine, whichever
    environment started it, so it can run other Woof / Wally code than this
    bridge's (for example an older packaged install, unable to read a newer
    library index). Reusing it silently hides that.

    - Same fingerprint (both editable installs): same code, reuse.
    - Running instance without build info: started by a Woof from before
      build info existed, so older than this bridge: restart.
    - Different versions: the newer build wins. A newer bridge restarts the
      instance; an older bridge reuses the newer instance (with a warning),
      since a newer Woof serves an older bridge's host fine.
    - Same version, this bridge editable with other code: restart, so editing
      Woof and opening a new chat runs the new code.
    - Same version, this bridge packaged: reuse a packaged instance (a
      packaged install has no fingerprint: its version identifies its code);
      keep an editable instance with a warning, otherwise a development
      checkout and a released plugin of the same version would keep
      restarting each other.

    Whether the instance is busy is checked separately (`_instance_busy`): a
    "restart" decision is downgraded to keeping the instance while indexing.
    """
    if own.fingerprint is not None and running.fingerprint == own.fingerprint:
        return BuildDecision("reuse", "same build")
    if running.version is None:
        return BuildDecision("restart", "running instance predates build info (older Woof)")
    own_release = parse_release(own.version)
    running_release = parse_release(running.version)
    if own_release is not None and running_release is not None and own_release != running_release:
        if own_release > running_release:
            return BuildDecision("restart", "running instance is an older version")
        return BuildDecision("keep_mismatch", "running instance is a newer version")
    if own.editable:
        return BuildDecision("restart", "development install with different code")
    if running.editable:
        return BuildDecision(
            "keep_mismatch",
            "running instance is a development install; only a development install restarts it",
        )
    if running.version == own.version:
        return BuildDecision("reuse", "same packaged version")
    return BuildDecision("keep_mismatch", "packaged versions that cannot be ordered")


async def _instance_busy(info: DiscoveryInfo) -> bool:
    """True if the instance reports an indexing run in progress (``/healthz`` ``busy``).

    An instance whose ``/healthz`` has no ``busy`` flag (an older Woof) counts as idle.
    """
    health = await fetch_health(info)
    return bool(health and health.get("busy") is True)


async def _stop_for_restart(info: DiscoveryInfo) -> None:
    """Ask *info*'s instance to shut down and wait (bounded) for its process to exit.

    Returns either way: an instance that is slow to exit is harmless once it
    is stopping, because it only removes the discovery file if the file still
    names its own pid (`remove_discovery(only_if_pid=...)`).
    """
    try:
        async with AsyncClient(timeout=5.0) as client:
            await client.post(
                f"{info.server_url}/shutdown",
                headers={"Authorization": f"Bearer {info.token}"},
            )
    except HTTPError as exc:
        _log.warning("Shutdown request to Woof pid %d failed: %s", info.pid, exc)
    deadline = time.monotonic() + _RESTART_WAIT_SECONDS
    while time.monotonic() < deadline:
        if not is_pid_alive(info.pid):
            break
        await asyncio.sleep(0.2)
    else:
        _log.warning(
            "Woof pid %d still running %.0fs after the shutdown request; "
            "starting the new instance anyway",
            info.pid,
            _RESTART_WAIT_SECONDS,
        )
    remove_discovery(only_if_pid=info.pid)


async def _check_running_build(info: DiscoveryInfo) -> bool:
    """Compare the live instance's build with ours; return True to reuse it.

    Returns False after asking the instance to stop, so the caller starts a
    new one. Never silently reuses a different build: every non-"reuse"
    outcome is logged.
    """
    own = current_build()
    decision = decide_build_action(own, info)
    if decision.action == "reuse":
        return True
    running = info.describe_build()
    if decision.action == "keep_mismatch":
        _log.warning(
            "Reusing Woof pid %d running build %s, while this bridge is %s: %s",
            info.pid,
            running,
            own.describe(),
            decision.reason,
        )
        return True
    if await _instance_busy(info):
        _log.warning(
            "Woof pid %d runs build %s, this bridge is %s (%s), but it is indexing: "
            "reusing it; a later connection restarts it once idle",
            info.pid,
            running,
            own.describe(),
            decision.reason,
        )
        return True
    _log.info(
        "Restarting Woof pid %d: running build %s, this bridge is %s (%s)",
        info.pid,
        running,
        own.describe(),
        decision.reason,
    )
    await _stop_for_restart(info)
    return False


async def ensure_woof_running() -> DiscoveryInfo:
    """Return a live Woof instance's discovery info, lazily starting one if needed.

    Serialized by an advisory file lock so concurrent bridges (e.g. CoWork
    opening more than one connection at once) never spawn competing
    instances — the second bridge blocks until the first has either
    confirmed an existing instance or finished spawning + writing a fresh
    discovery file. The lock must be held for the *whole* wait, not just the
    initial check: only the lock holder is allowed to call _spawn_woof(), so
    a bridge that loses the lock race has to sit and poll rather than assume
    no one else is spawning and start its own competing instance.

    A live instance of a different Woof build is restarted or reused with a
    warning, see `decide_build_action`. The restart happens under the same
    lock, so concurrent bridges see either the old or the new instance.
    """
    try:
        with discovery.acquire_startup_lock(_LOCK_TIMEOUT_SECONDS):
            info = read_discovery()
            if info is not None and await probe_alive(info):
                if await _check_running_build(info):
                    return info
                _log.info(
                    "Starting a Woof instance of this build (spawn log: %s)", spawn_log_path()
                )
            else:
                if info is not None:
                    _log.info("Stale discovery file (pid=%s); removing", info.pid)
                    remove_discovery()
                _log.info(
                    "No live Woof instance found; starting one (spawn log: %s)", spawn_log_path()
                )
            _spawn_woof()
            return await _wait_for_discovery(_SPAWN_WAIT_SECONDS)
    except LockTimeout:
        # Another bridge is mid-startup; give it a chance to finish rather
        # than failing outright. Never spawns here — only the lock holder
        # spawns, to avoid a competing second Woof instance.
        return await _wait_for_discovery(_SPAWN_WAIT_SECONDS)


class _MessageSink(Protocol):
    async def send(self, item: SessionMessage, /) -> None: ...


async def _pump(src: AsyncIterable[SessionMessage | Exception], dst: _MessageSink) -> None:
    async for message in src:
        if isinstance(message, Exception):
            # A malformed/unparseable message at the transport layer — not a
            # valid SessionMessage to relay. A full ClientSession/ServerSession
            # would normally surface this to its caller; here we just log and
            # drop it, since raw pumping has no protocol-level party to report to.
            _log.warning("Dropping malformed message during relay: %s", message)
            continue
        await dst.send(message)


async def _keepalive_loop(client: AsyncClient) -> None:
    while True:
        await asyncio.sleep(_KEEPALIVE_INTERVAL_SECONDS)
        try:
            await client.post("/keepalive")
        except HTTPError as exc:
            _log.debug("Keepalive ping failed (Woof may be restarting): %s", exc)


async def run_bridge() -> None:
    info = await ensure_woof_running()
    headers = {"Authorization": f"Bearer {info.token}"}

    async with (
        AsyncClient(
            base_url=info.server_url,
            headers=headers,
            follow_redirects=True,
            # streamable_http_client() would normally build its own client with
            # generous MCP-appropriate timeouts (30s connect, 5min read) — but
            # passing our own httpx_client (below, so /keepalive can share it)
            # opts out of that and falls back to httpx2's bare 5s-everything
            # default, which cuts off any tool call slower than 5s (e.g. a
            # lazily-spawned Wally sidecar taking ~20s to come up). Match the
            # SDK's own recommended defaults instead of inheriting httpx2's.
            timeout=Timeout(30.0, read=300.0),
        ) as http_client,
        stdio_server() as (host_read, host_write),
        # Trailing slash: Woof mounts its MCP app at "/mcp" via Starlette's
        # Mount, which 307-redirects the bare "/mcp" to "/mcp/" — request the
        # canonical form directly rather than relying on redirect-following
        # (follow_redirects=True above is still set as a defensive backstop).
        streamable_http_client(f"{info.server_url}/mcp/", http_client=http_client) as (
            woof_read,
            woof_write,
        ),
        anyio.create_task_group() as tg,
    ):
        tg.start_soon(_pump, host_read, woof_write)
        tg.start_soon(_pump, woof_read, host_write)
        tg.start_soon(_keepalive_loop, http_client)


async def stop_running_instance() -> bool:
    """Best-effort ``woof --stop``: authenticated shutdown request + cleanup.

    Returns True if a running instance was found and asked to stop.
    """
    info = read_discovery()
    if info is None:
        _log.info("No discovery file found; nothing to stop")
        return False
    if not is_pid_alive(info.pid):
        _log.info("Discovery file is stale (pid %d not running); cleaning up", info.pid)
        remove_discovery()
        return False
    try:
        async with AsyncClient(timeout=5.0) as client:
            await client.post(
                f"{info.server_url}/shutdown",
                headers={"Authorization": f"Bearer {info.token}"},
            )
    except HTTPError as exc:
        _log.warning("Shutdown request failed (%s); removing discovery file anyway", exc)
    remove_discovery()
    return True


def _print_lock_diagnosis() -> None:
    """Human-readable dump of `discovery.describe_lock_state`, for ``--diagnose``."""
    state = discovery.describe_lock_state()

    print(f"startup lock: {'HELD' if state.lock_held else 'free'}")
    if state.holder_pid is not None:
        liveness = "alive" if state.holder_alive else "NOT running — stale owner file"
        print(f"  owner pid: {state.holder_pid} ({liveness})")
    elif state.lock_held:
        print("  owner pid: unknown (lock held, but no owner file found)")

    if state.discovery_pid is not None:
        liveness = "alive" if state.discovery_alive else "NOT running — stale discovery file"
        print(f"discovery file: pid={state.discovery_pid} ({liveness})")
    else:
        print("discovery file: none")


def _print_server_diagnosis() -> None:
    """Woof's HTTP server URL, health and build vs this bridge's build (``--diagnose``).

    The probe counts as activity on the server, so it resets Woof's idle-shutdown timer.
    """
    own = current_build()
    print(f"this bridge: {own.describe()}")
    info = read_discovery()
    if info is None or not is_pid_alive(info.pid):
        print("woof http server: not running")
        return
    health = "healthy" if asyncio.run(probe_alive(info)) else "NOT responding to /healthz"
    print(f"woof http server: {info.server_url} ({health})")
    decision = decide_build_action(own, info)
    print(f"  build: {info.describe_build()}")
    if decision.action != "reuse":
        verdict = (
            "would restart it" if decision.action == "restart" else "would reuse it with a warning"
        )
        print(f"  build mismatch: {decision.reason}; this bridge {verdict}")


def main() -> None:
    setup_logging("woof-bridge", log_file_env_var="WOOF_BRIDGE_LOG_FILE", level=logging.INFO)
    # filelock logs every ~0.05s poll retry at DEBUG while contended, which
    # drowns out the rest of a bridge's log during a slow/contended startup.
    logging.getLogger("filelock").setLevel(logging.WARNING)

    argv = sys.argv[1:]
    if "--stop" in argv:
        asyncio.run(stop_running_instance())
        return
    if "--diagnose" in argv:
        _print_lock_diagnosis()
        _print_server_diagnosis()
        return
    _log.info("woof-bridge build: %s", current_build().describe())
    try:
        asyncio.run(run_bridge())
    except TimeoutError as exc:
        _log.error("Woof did not become ready in time: %s", exc)
        sys.exit(1)


if __name__ == "__main__":
    main()
