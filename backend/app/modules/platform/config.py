from pathlib import Path

from pydantic_settings import BaseSettings


_REPO_ROOT = Path(__file__).resolve().parents[4]


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://socrates:socrates@localhost:5432/socrates"
    ladder_path: str = str(_REPO_ROOT / "ladders/trolley.yaml")
    # Voice mode's key, model and voice live in the 後台's voice connection (後台 spec P43); the
    # env's VOICE_GEMINI_API_KEY is only imported at startup (ai_providers.voice_profile_config).
    # Each student's voice time per day (Asia/Taipei), in seconds.
    voice_daily_seconds: int = 15 * 60


settings = Settings()
