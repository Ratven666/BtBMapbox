import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path


def _read_dotenv(path: str = ".env") -> dict[str, str]:
    values: dict[str, str] = {}
    p = Path(path)
    if p.exists():
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip('"').strip("'")
    return values


@dataclass(frozen=True)
class Settings:
    database_url: str
    cors_origins: list[str]
    web_dir: Path


@lru_cache
def get_settings() -> Settings:
    env = {**_read_dotenv(), **os.environ}
    url = env.get("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL не задан (ни в окружении, ни в .env)")
    if url.startswith("postgresql://"):
        url = url.replace("postgresql://", "postgresql+psycopg://", 1)
    origins = [o.strip() for o in env.get("CORS_ORIGINS", "*").split(",") if o.strip()]
    return Settings(
        database_url=url,
        cors_origins=origins,
        web_dir=Path(env.get("WEB_DIR", "web")),
    )
