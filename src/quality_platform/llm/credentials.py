"""Provider credentials stay outside configuration, jobs, and model snapshots."""

import os
import sys
from typing import Literal, TypedDict

from keyring.backend import KeyringBackend

PROVIDER_KEYS = {
    "openai": "OPENAI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "google": "GOOGLE_API_KEY",
    "openrouter": "OPENROUTER_API_KEY",
}
SERVICE = "quality-platform.providers"
DISABLE_STORED_CREDENTIALS = "QUALITY_PLATFORM_DISABLE_STORED_CREDENTIALS"


class MissingCredentialError(ValueError):
    """The selected provider has no configured API credential."""


class CredentialStoreError(RuntimeError):
    """Native secure storage could not be accessed; never fall back to plaintext."""


class CredentialStatus(TypedDict):
    configured: bool
    source: Literal["stored", "environment", "missing", "unavailable"]
    error: str | None


def _backend() -> KeyringBackend:
    # Instantiate only native stores, never plugin-selected or plaintext backends.
    if sys.platform == "darwin":
        from keyring.backends.macOS import Keyring

        return Keyring()
    if sys.platform == "win32":
        from keyring.backends.Windows import WinVaultKeyring

        return WinVaultKeyring()
    if sys.platform.startswith("linux"):
        from keyring.backends.SecretService import Keyring as SecretServiceKeyring

        return SecretServiceKeyring()
    raise CredentialStoreError("Native credential storage is not supported on this OS.")


def _stored(provider: str) -> str | None:
    if os.getenv(DISABLE_STORED_CREDENTIALS) == "1":
        return None
    try:
        return _backend().get_password(SERVICE, provider) or None
    except Exception:  # noqa: BLE001 - native backend errors may contain secrets.
        raise CredentialStoreError(
            "Secure credential storage is unavailable or locked. Unlock your OS credential "
            "store and try again. No environment fallback was used."
        ) from None


def credential_status(provider: str) -> CredentialStatus:
    key = PROVIDER_KEYS[provider]
    try:
        stored = _stored(provider)
    except CredentialStoreError as error:
        return {"configured": False, "source": "unavailable", "error": str(error)}
    source: Literal["stored", "environment", "missing"] = (
        "stored" if stored else "environment" if os.getenv(key) else "missing"
    )
    return {"configured": source != "missing", "source": source, "error": None}


def resolve_credential(provider: str) -> str:
    key = PROVIDER_KEYS[provider]
    credential = _stored(provider) or os.getenv(key)
    if not credential:
        raise MissingCredentialError(f"missing {key} for {provider}; configure it in Web Settings")
    return credential


def save_credential(provider: str, credential: str | None) -> None:
    """None deletes a stored key, without changing the process environment."""
    if provider not in PROVIDER_KEYS:
        raise ValueError("Unsupported provider")
    if os.getenv(DISABLE_STORED_CREDENTIALS) == "1":
        raise CredentialStoreError("Stored credentials are disabled in this process.")
    try:
        backend = _backend()
        if credential is not None:
            backend.set_password(SERVICE, provider, credential)
        elif backend.get_password(SERVICE, provider) is not None:
            backend.delete_password(SERVICE, provider)
    except Exception:  # noqa: BLE001 - native backend errors may contain secrets.
        raise CredentialStoreError(
            "Could not update secure credential storage. Unlock your OS credential store "
            "and try again. No plaintext copy was written."
        ) from None
