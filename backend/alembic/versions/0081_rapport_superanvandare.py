"""Egna rapporter: en rapport för administratörer kan även visas för superanvändare.
"""
from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0081"
down_revision = "0080"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ea_custom_reports",
        sa.Column("superusers", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column("ea_custom_reports", "superusers")
