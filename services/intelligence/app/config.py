from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Service settings, read from environment variables prefixed with ``INTEL_``."""

    model_config = SettingsConfigDict(env_prefix="INTEL_", env_file=".env", extra="ignore")

    environment: str = "development"
    model_dir: str = "models"
    # Shared secret the NestJS worker sends in X-Service-Token (set in production).
    service_token: str | None = None


@lru_cache
def get_settings() -> Settings:
    return Settings()
