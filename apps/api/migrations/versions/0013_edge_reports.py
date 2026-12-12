"""Edge report (Ultimate Edge milestone 1, D-055).

`edge_reports` is append-only (same immutability function as the other append-only tables): one row per run per date,
holding additive sums so any date range combines exactly. A re-run appends; readers use the newest row per date.

Revision ID: 0013_edge_reports
Revises: 0012_page_load_indexes
"""
from alembic import op
from sqlalchemy import text

from gizer.db import EdgeReport

revision = "0013_edge_reports"
down_revision = "0012_page_load_indexes"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    EdgeReport.__table__.create(bind, checkfirst=True)
    t = "edge_reports"
    bind.execute(text(f"DROP TRIGGER IF EXISTS {t}_immutable ON {t}"))
    bind.execute(text(f"CREATE TRIGGER {t}_immutable BEFORE UPDATE OR DELETE ON {t} "
                      "FOR EACH ROW EXECUTE FUNCTION gizer_reject_mutation()"))
    bind.execute(text(f"DROP TRIGGER IF EXISTS {t}_notruncate ON {t}"))
    bind.execute(text(f"CREATE TRIGGER {t}_notruncate BEFORE TRUNCATE ON {t} "
                      "FOR EACH STATEMENT EXECUTE FUNCTION gizer_reject_mutation()"))


def downgrade():
    op.get_bind().execute(text("DROP TABLE IF EXISTS edge_reports"))
