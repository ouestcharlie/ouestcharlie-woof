"""Tests for woof.build_info: release parsing and the content fingerprint."""

from __future__ import annotations

from pathlib import Path
from unittest.mock import Mock, patch

import pytest

from woof import build_info
from woof.build_info import BuildInfo, parse_release


@pytest.mark.parametrize(
    ("version", "expected"),
    [
        ("0.18.2", (0, 18, 2)),
        ("0.19.0.dev3", (0, 19, 0)),
        ("1.2", (1, 2)),
        ("v2.0.1", (2, 0, 1)),
        ("0+unknown", (0,)),
        ("garbage", None),
        ("", None),
        (None, None),
    ],
)
def test_parse_release(version: str | None, expected: tuple[int, ...] | None) -> None:
    assert parse_release(version) == expected


def test_parse_release_orders_versions_numerically() -> None:
    assert parse_release("0.18.10") > parse_release("0.18.9")  # type: ignore[operator]


def _make_package(root: Path, files: dict[str, str]) -> Path:
    for rel, content in files.items():
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    return root


def _fingerprint_of(package_dir: Path | None) -> str:
    with patch.object(build_info, "_package_dir", return_value=package_dir):
        return build_info._fingerprint(("pkg",))


def test_fingerprint_same_content_in_two_locations_matches(tmp_path: Path) -> None:
    files = {"__init__.py": "x = 1\n", "sub/mod.py": "y = 2\n"}
    first = _make_package(tmp_path / "env1" / "pkg", files)
    second = _make_package(tmp_path / "env2" / "pkg", files)
    assert _fingerprint_of(first) == _fingerprint_of(second)


def test_fingerprint_changes_when_a_file_changes(tmp_path: Path) -> None:
    pkg = _make_package(tmp_path / "pkg", {"__init__.py": "x = 1\n"})
    before = _fingerprint_of(pkg)
    (pkg / "__init__.py").write_text("x = 2\n", encoding="utf-8")
    assert _fingerprint_of(pkg) != before


def test_fingerprint_changes_when_a_file_is_renamed(tmp_path: Path) -> None:
    pkg = _make_package(tmp_path / "pkg", {"a.py": "x = 1\n"})
    before = _fingerprint_of(pkg)
    (pkg / "a.py").rename(pkg / "b.py")
    assert _fingerprint_of(pkg) != before


def test_fingerprint_ignores_bytecode_cache(tmp_path: Path) -> None:
    pkg = _make_package(tmp_path / "pkg", {"__init__.py": "x = 1\n"})
    before = _fingerprint_of(pkg)
    _make_package(pkg, {"__pycache__/__init__.cpython-314.pyc": "bytecode"})
    assert _fingerprint_of(pkg) == before


def test_fingerprint_of_missing_package_is_stable() -> None:
    assert _fingerprint_of(None) == _fingerprint_of(None)


def test_current_build_reports_installed_woof() -> None:
    build = build_info.current_build()
    assert build.version != "0+unknown"
    if build.editable:
        assert build.fingerprint is not None and len(build.fingerprint) == 64
    else:
        assert build.fingerprint is None


def test_packaged_install_has_no_fingerprint(monkeypatch) -> None:
    monkeypatch.setattr(build_info, "_is_editable", lambda _dist: False)
    fingerprint = Mock(return_value="f" * 64)
    monkeypatch.setattr(build_info, "_fingerprint", fingerprint)
    build_info.current_build.cache_clear()
    try:
        build = build_info.current_build()
    finally:
        build_info.current_build.cache_clear()
    assert build.fingerprint is None
    assert not build.editable
    fingerprint.assert_not_called()


def test_editable_install_has_a_fingerprint(monkeypatch) -> None:
    monkeypatch.setattr(build_info, "_is_editable", lambda _dist: True)
    monkeypatch.setattr(build_info, "_fingerprint", lambda: "f" * 64)
    build_info.current_build.cache_clear()
    try:
        build = build_info.current_build()
    finally:
        build_info.current_build.cache_clear()
    assert build.fingerprint == "f" * 64
    assert build.editable


def test_describe_packaged_install_omits_fingerprint() -> None:
    build = BuildInfo(version="1.2.3", wally_version="1.2.0", fingerprint=None, editable=False)
    assert build.describe() == "1.2.3 (wally 1.2.0)"


def test_describe_marks_editable_install() -> None:
    build = BuildInfo(
        version="1.2.3", wally_version="1.2.0", fingerprint="abcdef0123", editable=True
    )
    assert build.describe() == "1.2.3 (wally 1.2.0, abcdef01, editable)"
