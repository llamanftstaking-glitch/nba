"""Owner process checks (0.10.0): the owner's real-slip log.

`owner_slips` and `owner_slip_results` are append-only (immutability triggers, same function as the other append-only
tables). A settlement correction or a new takeaway is a new `owner_slip_results` row. Nothing here touches the paper
ledger or model performance tables.

Revision ID: 0010_owner_slips
Revises: 0009_parlay_pro
"""
from alembic import op
from sqlalchemy import text

from gizer.db import OwnerSlip, OwnerSlipResult

revision = "0010_owner_slips"
down_revision = "0009_parlay_pro"
branch_labels = None
depends_on = None

APPEND_ONLY = ("owner_slips", "owner_slip_results")


def upgrade():
    bind = op.get_bind()
    for t in (OwnerSlip, OwnerSlipResult):
        t.__table__.create(bind, checkfirst=True)
    for t in APPEND_ONLY:
        bind.execute(text(f"DROP TRIGGER IF EXISTS {t}_immutable ON {t}"))
        bind.execute(text(f"CREATE TRIGGER {t}_immutable BEFORE UPDATE OR DELETE ON {t} "
                          "FOR EACH ROW EXECUTE FUNCTION gizer_reject_mutation()"))
        bind.execute(text(f"DROP TRIGGER IF EXISTS {t}_notruncate ON {t}"))
        bind.execute(text(f"CREATE TRIGGER {t}_notruncate BEFORE TRUNCATE ON {t} "
                          "FOR EACH STATEMENT EXECUTE FUNCTION gizer_reject_mutation()"))


def downgrade():
    bind = op.get_bind()
    for t in ("owner_slip_results", "owner_slips"):
        bind.execute(text(f"DROP TABLE IF EXISTS {t}"))
