"""Kritisk – en flagga på objekt (processer, applikationer, informationskällor).

Sätts för hand i portalen och rörs aldrig av en synk, precis som
`is_structure`. Avbrottssimuleringen lyfter fram de kritiska objekten.
"""
from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision = "0078"
down_revision = "0077"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ea_nodes",
        sa.Column("is_critical", sa.Boolean(), nullable=False, server_default="false"),
    )


def downgrade() -> None:
    op.drop_column("ea_nodes", "is_critical")
