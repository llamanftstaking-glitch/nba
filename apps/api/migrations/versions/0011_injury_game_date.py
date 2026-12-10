"""Injury lines carry the game they are for (audit 2026-12-09, B2).

The official report lists today's and tomorrow's games in one release. `game_date` is null for sources that do not
tie a line to a game (ESPN) and for rows stored before this revision. Adding a nullable column does not touch the
append-only trigger (it fires on UPDATE and DELETE of rows).

Revision ID: 0011_injury_game_date
Revises: 0010_owner_slips
"""
from alembic import op
from sqlalchemy import text

revision = "0011_injury_game_date"
down_revision = "0010_owner_slips"
branch_labels = None
depends_on = None


def upgrade():
    op.get_bind().execute(text("ALTER TABLE injury_snapshots ADD COLUMN IF NOT EXISTS game_date DATE"))


def downgrade():
    op.get_bind().execute(text("ALTER TABLE injury_snapshots DROP COLUMN IF EXISTS game_date"))
