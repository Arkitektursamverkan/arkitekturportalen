"""Lokala ändringar – fält som ändrats i portalen på ett synkat objekt.

En synk ersätter objektets uppgifter med källans. När en synkprofil är satt
att behålla ändringar gjorda i portalen skrivs de ändrade fälten upp här, och
synken låter dem stå tills källan bär samma värde (se app/services/local_changes.py).
"""
from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0079"
down_revision = "0078"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "ea_nodes",
        sa.Column("local_changes", postgresql.JSONB(), nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_column("ea_nodes", "local_changes")
