"""Shared fixtures for the unit tests."""

from __future__ import annotations

import pytest


class FakeClock:
    """Stands in for the ``time`` module in ``woof.discovery``: moves only on ``advance()``."""

    def __init__(self) -> None:
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture()
def fake_clock(monkeypatch: pytest.MonkeyPatch) -> FakeClock:
    clock = FakeClock()
    monkeypatch.setattr("woof.discovery.time", clock)
    return clock
