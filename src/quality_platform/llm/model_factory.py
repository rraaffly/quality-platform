from langchain_anthropic import ChatAnthropic
from langchain_core.language_models import BaseChatModel
from langchain_google_genai import ChatGoogleGenerativeAI
from langchain_openai import ChatOpenAI
from langchain_openrouter import ChatOpenRouter
from pydantic import SecretStr, ValidationError

from quality_platform.config.models import ModelSpec
from quality_platform.llm.credentials import MissingCredentialError, resolve_credential

__all__ = ["MissingCredentialError", "ModelConfigurationError", "create_chat_model"]


class ModelConfigurationError(ValueError):
    """The configured provider/model could not be initialized."""


def create_chat_model(spec: ModelSpec) -> BaseChatModel:
    provider = spec.provider
    secret = SecretStr(resolve_credential(provider))
    try:
        if provider == "openai":
            return ChatOpenAI(model=spec.model_id, api_key=secret)
        if provider == "anthropic":
            return ChatAnthropic.model_validate(
                {"model": spec.model_id, "anthropic_api_key": secret}
            )
        if provider == "openrouter":
            return ChatOpenRouter(
                model=spec.model_id,
                api_key=secret,
                openrouter_provider={"allow_fallbacks": False, "require_parameters": True},
            )
        return ChatGoogleGenerativeAI(model=spec.model_id, api_key=secret)
    except (ValidationError, ValueError) as error:
        raise ModelConfigurationError(
            f"unable to initialize {provider} model {spec.model_id}"
        ) from error
