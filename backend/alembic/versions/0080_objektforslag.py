"""Förslag på nya objekt (ea_object_proposals).

Den som inte själv får lägga till objekt kan föreslå ett; en redaktör
godkänner (objektet skapas) eller avslår.
"""
from __future__ import annotations

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision = "0080"
down_revision = "0079"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "ea_object_proposals",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("node_type", sa.String(50), nullable=False),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("comment", sa.Text(), nullable=True),
        sa.Column("proposed_by", sa.String(255), nullable=True),
        sa.Column("proposed_by_id", sa.String(64), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("resolved_by", sa.String(255), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolution_note", sa.Text(), nullable=True),
        sa.Column("node_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.create_index("ix_ea_object_proposals_status", "ea_object_proposals", ["status"])


def downgrade() -> None:
    op.drop_index("ix_ea_object_proposals_status", table_name="ea_object_proposals")
    op.drop_table("ea_object_proposals")
