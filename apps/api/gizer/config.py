"""Runtime configuration. All secrets come from the environment; nothing here is a secret."""
from functools import lru_cache
from zoneinfo import ZoneInfo

from pydantic_settings import BaseSettings, SettingsConfigDict

ET = ZoneInfo("America/New_York")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="GIZER_", env_file=".env", extra="ignore")

    env: str = "development"  # development | test | production
    database_url: str = "postgresql+psycopg://gizer:gizer_dev@localhost:5432/gizer_nba"
    public_origin: str = "http://localhost:3000"

    # auth
    owner_email: str = ""
    owner_password: str = ""  # only used by `gizer bootstrap-owner`; never stored in plaintext
    session_hours: int = 12
    cookie_secure: bool = True
    login_max_attempts: int = 8  # per 15 minutes per client

    # providers
    odds_api_key: str = ""  # The Odds API; empty => player-prop quotes are reported unavailable
    odds_api_monthly_quota: int = 500  # free tier; hard cap enforced in code
    odds_api_monthly_cost_usd: float = 0.0
    # D-051: one scheduled fetch a day, shortly before the afternoon edition, of these Odds API markets for every game
    # not yet started. Two markets x about 215 games a month fits the 500 free credits. Empty disables the job.
    odds_api_daily_markets: str = "player_points,player_rebounds"
    espn_enabled: bool = True
    # ESPN's public site API (schedule, scores, summaries, injuries). D-049, owner decision 2026-12-08: the web host
    # is used because ESPN's CDN refuses Server M on site.api.espn.com; the request volume was cut at the same time.
    espn_site_base_url: str = "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba"
    nba_injury_report_enabled: bool = True   # the league's official injury report PDF, tried first (D-048)
    kalshi_enabled: bool = True          # public read-only market data; no key, no trading
    kalshi_poll_minutes: int = 5         # observation cadence while games are upcoming (polling; not real-time)
    availability_poll_minutes: int = 20  # injury + lineup refresh cadence between editions
    watch_hours_before_tipoff: int = 14
    # DraftKings player props via ESPN's public core API (free, no key, unofficial). Fetched with the market watch,
    # at most once per game per interval.
    espn_dk_enabled: bool = True
    espn_dk_min_interval_minutes: int = 10
    espn_dk_max_pages: int = 5
    pbpstats_enabled: bool = True
    provider_min_interval_s: float = 0.8
    http_timeout_s: float = 30.0
    user_agent: str = "gizer-nba-research/0.1"

    # GIZER LIVE (server-side polling of the public ESPN feed; observations are delayed, never "real time")
    live_enabled: bool = True
    # Cadences were 15 / 45 / 180 s until 2026-12-08. At that rate the server made 5,000 to 6,000 requests a day and
    # ESPN's CDN began refusing its address (D-049). Do not shorten these without an owner decision.
    live_poll_seconds: int = 60            # while a game is in progress
    live_pregame_poll_seconds: int = 120   # within 20 minutes of tipoff, or everything at halftime
    live_idle_poll_seconds: int = 600      # games later today
    live_stale_seconds: int = 240          # a live game not observed for this long is labelled stale (four polls)

    # LLM (optional; platform is fully functional without it)
    llm_provider: str = ""
    llm_monthly_budget_usd: float = 0.0

    # JARVIS. The API key is read from ANTHROPIC_API_KEY by the SDK itself and never stored or logged here.
    jarvis_enabled: bool = True
    jarvis_lifetime_cap_usd: float = 100.0      # owner-authorised cumulative budget (D-024); not a monthly figure
    jarvis_suspend_at_usd: float = 95.0
    jarvis_daily_cap_usd: float = 2.0
    jarvis_model_sonnet: str = "claude-sonnet-5-5"
    jarvis_model_haiku: str = "claude-haiku-5-5"
    jarvis_model_opus: str = "claude-opus-5-5"
    jarvis_max_tool_rounds: int = 6
    jarvis_request_timeout_s: float = 120.0
    jarvis_briefings_use_llm: bool = True

    # research
    paper_unit: float = 1.0
    sim_draws: int = 20000
    seasons: str = "2025-26,2026-27"

    @property
    def season_list(self) -> list[str]:
        return [s.strip() for s in self.seasons.split(",") if s.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
