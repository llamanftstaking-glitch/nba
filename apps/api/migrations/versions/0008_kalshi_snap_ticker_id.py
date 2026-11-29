"""Composite index for per-contract observation lookups (Kalshi page load and poll time).

`kalshi_snapshots (ticker, id)` serves the latest-observation-per-contract lookup in `kalshi.observe()` and the
per-contract aggregates of `kalshi.movement_many()` without sorting each contract's history.
The table is append-only; creating an index does not change any row.

Revision ID: 0008_kalshi_snap_ticker_id
Revises: 0007_sel_game_edition
"""
from alembic import op
from sqlalchemy import text

revision = "0008_kalshi_snap_ticker_id"
down_revision = "0007_sel_game_edition"
branch_labels = None
depends_on = None


def upgrade():
    op.get_bind().execute(text("CREATE INDEX IF NOT EXISTS ix_kalshi_snapshots_ticker_id ON kalshi_snapshots (ticker, id)"))


def downgrade():
    op.get_bind().execute(text("DROP INDEX IF EXISTS ix_kalshi_snapshots_ticker_id"))
