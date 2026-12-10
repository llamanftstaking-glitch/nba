"""Indexes for the queries every Home and Parlay Builder load runs (2026-12-10: 11 to 18 s and 8 to 9 s on production).

Plain CREATE INDEX: writes to each table wait while its index is built (tens of seconds on the largest). Nothing is
changed or removed; the append-only triggers are not involved.

Revision ID: 0012_page_load_indexes
Revises: 0011_injury_game_date
"""
from alembic import op
from sqlalchemy import text

revision = "0012_page_load_indexes"
down_revision = "0011_injury_game_date"
branch_labels = None
depends_on = None

INDEXES = (
    ("ix_market_obs_provider_time", "market_observations (provider, observed_at)"),
    ("ix_market_obs_game_key", "market_observations (game_id, provider, provider_market_id, side, id)"),
    ("ix_provider_calls_provider_ok_time", "provider_calls (provider, ok, called_at)"),
    ("ix_odds_provider_game", "odds_snapshots (provider, game_id)"),
)


def upgrade():
    bind = op.get_bind()
    for name, on in INDEXES:
        bind.execute(text(f"CREATE INDEX IF NOT EXISTS {name} ON {on}"))


def downgrade():
    bind = op.get_bind()
    for name, _ in INDEXES:
        bind.execute(text(f"DROP INDEX IF EXISTS {name}"))
