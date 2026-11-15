"""Offline tests must never read or mutate the developer's OS credential store."""

import pytest


@pytest.fixture(autouse=True)
def isolated_credentials(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("QUALITY_PLATFORM_DISABLE_STORED_CREDENTIALS", "1")
