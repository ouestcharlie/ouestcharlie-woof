"""Identity of the Woof build running in this process.

Two Woof builds are the same when they run the same code: the version string
alone does not tell, since a development checkout keeps its version while
its code changes.

For an editable (development) install, a fingerprint hashes the *contents*
of the Python packages that run inside or under a Woof instance (Woof itself
and the Wally / Whitebeard agents it spawns with the same interpreter, plus
the shared toolkit). Content, not mtimes: an edited checkout gets a new
fingerprint even though its version string did not change, while two
checkouts of the same code match.

A packaged (deployed) install has no fingerprint: its code cannot change
without its version changing, so the version identifies it.
"""

from __future__ import annotations

import functools
import hashlib
import importlib.util
import json
import logging
import re
from dataclasses import dataclass
from importlib import metadata
from pathlib import Path

__all__ = ["BuildInfo", "current_build", "parse_release"]

_log = logging.getLogger(__name__)

# Import packages whose code runs in (Woof) or under (agents spawned with the
# same interpreter) a Woof instance.
_FINGERPRINT_PACKAGES = ("woof", "wally", "whitebeard", "ouestcharlie_toolkit")

_WOOF_DIST = "ouestcharlie-woof"
_WALLY_DIST = "ouestcharlie-wally"

_RELEASE_RE = re.compile(r"^\s*v?(\d+(?:\.\d+)*)")


@dataclass(frozen=True)
class BuildInfo:
    """Version, Wally version, content fingerprint and install kind of a Woof build.

    ``fingerprint`` is None for a packaged install (only editable installs have one).
    """

    version: str
    wally_version: str | None
    fingerprint: str | None
    editable: bool

    def describe(self) -> str:
        """Short human-readable form, e.g. ``0.18.2 (wally 0.18.1, a1b2c3d4, editable)``."""
        parts = [f"wally {self.wally_version or '?'}"]
        if self.fingerprint is not None:
            parts.append(self.fingerprint[:8])
        if self.editable:
            parts.append("editable")
        return f"{self.version} ({', '.join(parts)})"


def parse_release(version: str | None) -> tuple[int, ...] | None:
    """Numeric release part of *version* (``"0.18.2.dev1"`` → ``(0, 18, 2)``), or None.

    Enough to order Woof's own ``X.Y.Z`` versions; pre/dev/local segments are
    ignored, which only matters between two builds of the same release, and
    those are told apart by the fingerprint (editable installs) instead.
    """
    if not version:
        return None
    match = _RELEASE_RE.match(version)
    if match is None:
        return None
    return tuple(int(part) for part in match.group(1).split("."))


def _dist_version(name: str) -> str | None:
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError as exc:
        _log.debug("Distribution %s not installed: %s", name, exc)
        return None


def _is_editable(dist_name: str) -> bool:
    """True for an editable (development) install, from PEP 610 ``direct_url.json``."""
    try:
        raw = metadata.distribution(dist_name).read_text("direct_url.json")
    except metadata.PackageNotFoundError as exc:
        _log.debug("Distribution %s not installed: %s", dist_name, exc)
        return False
    if not raw:
        return False
    try:
        return bool(json.loads(raw).get("dir_info", {}).get("editable", False))
    except (json.JSONDecodeError, AttributeError) as exc:
        _log.debug("Unreadable direct_url.json for %s: %s", dist_name, exc)
        return False


def _package_dir(package: str) -> Path | None:
    try:
        spec = importlib.util.find_spec(package)
    except (ImportError, ValueError) as exc:
        _log.debug("Package %s not importable: %s", package, exc)
        return None
    if spec is None or spec.origin is None:
        return None
    return Path(spec.origin).parent


def _fingerprint(packages: tuple[str, ...] = _FINGERPRINT_PACKAGES) -> str:
    """SHA-256 over the relative paths and contents of *packages*' files.

    ``__pycache__`` is skipped: bytecode differs between environments for the
    same source. A missing package contributes its name only, so "Wally not
    installed" still yields a stable fingerprint.
    """
    digest = hashlib.sha256()
    for package in packages:
        digest.update(f"\0pkg:{package}\0".encode())
        root = _package_dir(package)
        if root is None:
            continue
        files = sorted(p for p in root.rglob("*") if p.is_file() and "__pycache__" not in p.parts)
        for path in files:
            digest.update(path.relative_to(root).as_posix().encode())
            digest.update(b"\0")
            try:
                digest.update(path.read_bytes())
            except OSError as exc:
                _log.debug("Fingerprint: cannot read %s: %s", path, exc)
            digest.update(b"\0")
    return digest.hexdigest()


@functools.cache
def current_build() -> BuildInfo:
    """This process's `BuildInfo`, computed once (hashing takes ~15 ms, editable only)."""
    editable = _is_editable(_WOOF_DIST)
    return BuildInfo(
        version=_dist_version(_WOOF_DIST) or "0+unknown",
        wally_version=_dist_version(_WALLY_DIST),
        fingerprint=_fingerprint() if editable else None,
        editable=editable,
    )
