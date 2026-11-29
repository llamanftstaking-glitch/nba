"""Parlay Pro: normalised multi-provider market observations, saved research slips, scanner runs and records,
and an additive tracking category on paper tickets.

`market_observations`, `scanner_runs` and `scanner_records` are append-only (immutability triggers, same function as
the other append-only tables). `parlay_slips` is owner state (soft delete). `paper_tickets.category` is a nullable
column: adding it writes no row, so the paper-ticket immutability trigger is not involved; older tickets keep NULL and
are categorised from their structure when read.

Revision ID: 0009_parlay_pro
Revises: 0008_kalshi_snap_ticker_id
"""
from alembic import op
from sqlalchemy import text

from gizer.db import MarketObservation, ParlaySlip, ScannerRecord, ScannerRun

revision = "0009_parlay_pro"
down_revision = "0008_kalshi_snap_ticker_id"
branch_labels = None
depends_on = None

APPEND_ONLY = ("market_observations", "scanner_runs", "scanner_records")


def upgrade():
    bind = op.get_bind()
    for t in (MarketObservation, ParlaySlip, ScannerRun, ScannerRecord):
        t.__table__.create(bind, checkfirst=True)
    for t in APPEND_ONLY:
        bind.execute(text(f"DROP TRIGGER IF EXISTS {t}_immutable ON {t}"))
        bind.execute(text(f"CREATE TRIGGER {t}_immutable BEFORE UPDATE OR DELETE ON {t} "
                          "FOR EACH ROW EXECUTE FUNCTION gizer_reject_mutation()"))
        bind.execute(text(f"DROP TRIGGER IF EXISTS {t}_notruncate ON {t}"))
        bind.execute(text(f"CREATE TRIGGER {t}_notruncate BEFORE TRUNCATE ON {t} "
                          "FOR EACH STATEMENT EXECUTE FUNCTION gizer_reject_mutation()"))
    bind.execute(text("ALTER TABLE paper_tickets ADD COLUMN IF NOT EXISTS category VARCHAR(16)"))
    bind.execute(text("CREATE INDEX IF NOT EXISTS ix_paper_tickets_category ON paper_tickets (category)"))


def downgrade():
    bind = op.get_bind()
    bind.execute(text("DROP INDEX IF EXISTS ix_paper_tickets_category"))
    bind.execute(text("ALTER TABLE paper_tickets DROP COLUMN IF EXISTS category"))
    for t in ("scanner_records", "scanner_runs", "parlay_slips", "market_observations"):
        bind.execute(text(f"DROP TABLE IF EXISTS {t}"))
