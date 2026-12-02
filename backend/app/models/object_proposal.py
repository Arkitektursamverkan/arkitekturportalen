"""ORM model for proposed new objects (ea_object_proposals).

Any signed-in user can propose that an object should be added – an
application, a process. The proposal is not an object: nothing is created
until an editor (administrator or superuser) with the right to add that kind
of object approves it. Then the object is created as if the editor had added
it, and the proposal remembers which object it became.
"""
from __future__ import annotations

from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, Index, String, Text, func
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class ObjectProposalORM(Base):
    __tablename__ = "ea_object_proposals"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True, default=uuid4)
    node_type: Mapped[str] = mapped_column(String(50), nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Why it should be added – the proposer's words to whoever decides.
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    proposed_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # CurrentUser.id – lets the proposer see and withdraw their own proposal.
    proposed_by_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # pending | approved | rejected | withdrawn
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    resolved_by: Mapped[str | None] = mapped_column(String(255), nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    resolution_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    # The object an approved proposal became.
    node_id: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True), nullable=True)

    __table_args__ = (Index("ix_ea_object_proposals_status", "status"),)
