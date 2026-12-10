"""Check that every file carrying the Woof version agrees, before building release bundles.

`make bump` (in the ouestcharlie repo) updates them together; this catches a file it missed
or one edited by hand. With --tag vX.Y.Z, the version must also match the release tag.

The server command in manifest.json and the plugin's .mcp.json doesn't carry the full version:
it takes `ouestcharlie-woof~=X.Y.0`, any patch release of the current minor version.

Run from the repository root: python3 scripts/check_versions.py [--tag vX.Y.Z]
"""

import argparse
import json
import re
import sys
import tomllib
from pathlib import Path
from typing import Any

PACKAGE = "ouestcharlie-woof"
PLUGIN = "woof-photo-workflows"
SPEC = re.compile(rf"{PACKAGE}((?:==|~=)[0-9][0-9.]*)")


def spec(args: list[str], where: str) -> str:
    """The version specifier of the ouestcharlie-woof argument, e.g. `~=0.17.0`."""
    for arg in args:
        if m := SPEC.fullmatch(arg):
            return m.group(1)
    raise SystemExit(f"{where}: no {PACKAGE}~=X.Y.0 argument")


def expected_spec(version: str) -> str:
    major, minor = version.split(".")[:2]
    return f"~={major}.{minor}.0"


def versions(root: Path) -> tuple[dict[str, str], dict[str, str]]:
    """Versions, and the version specifiers of the server commands, by file."""

    def load(name: str) -> Any:
        return json.loads((root / name).read_text())

    found: dict[str, str] = {}
    for name in ("pyproject.toml", "pyproject_packaging.toml"):
        found[name] = tomllib.loads((root / name).read_text())["project"]["version"]

    manifest = load("manifest.json")
    found["manifest.json version"] = manifest["version"]
    specs = {
        "manifest.json command": spec(manifest["server"]["mcp_config"]["args"], "manifest.json")
    }

    server = load("server.json")
    found["server.json package"] = next(
        p["version"] for p in server["packages"] if p["identifier"] == PACKAGE
    )

    plugin_dir = f"plugins/{PLUGIN}"
    found["plugin.json"] = load(f"{plugin_dir}/.claude-plugin/plugin.json")["version"]
    mcp = load(f"{plugin_dir}/.mcp.json")
    specs[".mcp.json command"] = spec(mcp["mcpServers"][PACKAGE]["args"], ".mcp.json")
    marketplace = load(".claude-plugin/marketplace.json")
    found["marketplace.json"] = next(
        p["version"] for p in marketplace["plugins"] if p["name"] == PLUGIN
    )
    return found, specs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--tag", help="release tag, vX.Y.Z")
    args = parser.parse_args()

    found, specs = versions(Path.cwd())
    if args.tag:
        found["tag"] = args.tag.removeprefix("v")

    expected = found["pyproject.toml"]
    wrong = {where: v for where, v in found.items() if v != expected}
    wanted = expected_spec(expected)
    wrong |= {where: v for where, v in specs.items() if v != wanted}
    if wrong:
        print(
            f"Version mismatch (pyproject.toml says {expected}, commands want {PACKAGE}{wanted}):",
            file=sys.stderr,
        )
        for where, v in wrong.items():
            print(f"  {where}: {v}", file=sys.stderr)
        return 1
    print(f"All versions are {expected}, commands take {PACKAGE}{wanted}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
