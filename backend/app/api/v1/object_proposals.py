"""Proposing a new object, and deciding on the proposals.

The one who types a name is first told what already goes by a similar name
(`GET /object-proposals/similar`) — advice, not a refusal. Someone who may add
objects of the type then just adds it. Anyone else sends a proposal, which an
editor (administrator or superuser) with the right to add that type approves
— the object is then created — or rejects.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import select

from app.access import filter_nodes, load_policy
from app.api.v1.nodes import _ask_for_row
from app.auth import CurrentUser
from app.dal.postgres_repository import PostgresRepository
from app.dependencies import get_repository, require_editor, require_user
from app.models.object_proposal import ObjectProposalORM
from app.schemas.common import NodeType
from app.schemas.node import NodeCreate
from app.services import similar_names

router = APIRouter(prefix="/object-proposals", tags=["object-proposals"])

# The object types that can be proposed: the ones with a list of their own.
PROPOSABLE: tuple[str, ...] = (
    "Process", "Application", "InformationObject", "InformationSource",
    "TechnologyComponent", "Server", "ServerService",
)


class ObjectProposalCreate(BaseModel):
    node_type: str
    name: str = Field(min_length=1, max_length=255)
    description: str | None = Field(default=None, max_length=5000)
    comment: str | None = Field(default=None, max_length=2000)


class ObjectProposalRead(BaseModel):
    id: UUID
    node_type: str
    name: str
    description: str | None
    comment: str | None
    proposed_by: str | None
    proposed_by_id: str | None
    status: str
    created_at: datetime
    resolved_by: str | None
    resolved_at: datetime | None
    resolution_note: str | None
    node_id: UUID | None

    model_config = {"from_attributes": True}


class ObjectProposalResolve(BaseModel):
    outcome: Literal["approved", "rejected"]
    note: str | None = Field(default=None, max_length=2000)


class SimilarEntry(BaseModel):
    kind: Literal["object", "proposal"]
    id: UUID
    name: str
    node_type: str
    score: float


def _repo() -> PostgresRepository:
    repo = get_repository()
    if not isinstance(repo, PostgresRepository):
        raise HTTPException(status_code=status.HTTP_501_NOT_IMPLEMENTED, detail="Kräver PostgreSQL")
    return repo


def _who(user: CurrentUser) -> str | None:
    return user.name or user.email or None


def _type(node_type: str) -> str:
    if node_type not in PROPOSABLE:
        raise HTTPException(status_code=422, detail=f"Objekttypen {node_type} går inte att föreslå")
    return node_type


async def _pending(repo: PostgresRepository, node_type: str | None = None) -> list[ObjectProposalORM]:
    async with repo._session_factory() as s:
        q = select(ObjectProposalORM).where(ObjectProposalORM.status == "pending")
        if node_type:
            q = q.where(ObjectProposalORM.node_type == node_type)
        return list((await s.execute(q.order_by(ObjectProposalORM.created_at.asc()))).scalars().all())


async def list_pending_object_proposals(repo: PostgresRepository, policy) -> list[ObjectProposalRead]:
    """The open proposals for the types this editor may add objects of."""
    return [
        ObjectProposalRead.model_validate(p) for p in await _pending(repo)
        if "object.edit" in policy.type_perms(p.node_type)
    ]


@router.get("/similar", response_model=list[SimilarEntry])
async def similar_objects(
    node_type: str = Query(...),
    name: str = Query(..., min_length=1, max_length=255),
    user: CurrentUser = Depends(require_user),
) -> list[SimilarEntry]:
    """What already goes by a similar name: objects of the type the caller may
    see, and proposals for the type that are waiting for a decision."""
    node_type = _type(node_type)
    repo = _repo()
    nodes = await filter_nodes(user, await repo.list_nodes(node_type=node_type, limit=10_000))
    by_id = {str(n.id): n for n in nodes if not n.archived}
    hits: list[SimilarEntry] = [
        SimilarEntry(kind="object", id=by_id[key].id, name=other, node_type=node_type, score=round(score, 2))
        for key, other, score in similar_names.similar(name, [(k, n.name) for k, n in by_id.items()])
    ]
    waiting = {str(p.id): p for p in await _pending(repo, node_type)}
    hits += [
        SimilarEntry(kind="proposal", id=waiting[key].id, name=other, node_type=node_type, score=round(score, 2))
        for key, other, score in similar_names.similar(name, [(k, p.name) for k, p in waiting.items()])
    ]
    return hits


@router.post("", response_model=ObjectProposalRead, status_code=status.HTTP_201_CREATED)
async def propose_object(data: ObjectProposalCreate, user: CurrentUser = Depends(require_user)) -> ObjectProposalRead:
    """Any signed-in user can propose a new object."""
    repo = _repo()
    name = " ".join(data.name.split())
    if not name:
        raise HTTPException(status_code=422, detail="Namnet saknas")
    async with repo._session_factory() as s:
        p = ObjectProposalORM(
            node_type=_type(data.node_type), name=name,
            description=(data.description or "").strip() or None,
            comment=(data.comment or "").strip() or None,
            proposed_by=_who(user), proposed_by_id=user.id, status="pending",
        )
        s.add(p)
        await s.flush()
        await repo._audit(
            s, "PROPOSE", "node", p.id, entity_name=name, entity_subtype=p.node_type,
            snapshot_after={"name": name, "description": p.description},
            user_name=p.proposed_by, change_note=p.comment,
        )
        await s.commit()
        await s.refresh(p)
        return ObjectProposalRead.model_validate(p)


@router.get("/mine", response_model=list[ObjectProposalRead])
async def my_proposals(user: CurrentUser = Depends(require_user)) -> list[ObjectProposalRead]:
    """The caller's own proposals, newest first — to see what became of them."""
    repo = _repo()
    async with repo._session_factory() as s:
        rows = (await s.execute(
            select(ObjectProposalORM).where(ObjectProposalORM.proposed_by_id == user.id)
            .order_by(ObjectProposalORM.created_at.desc()).limit(100)
        )).scalars().all()
        return [ObjectProposalRead.model_validate(p) for p in rows]


@router.get("", response_model=list[ObjectProposalRead])
async def list_proposals(user: CurrentUser = Depends(require_editor)) -> list[ObjectProposalRead]:
    return await list_pending_object_proposals(_repo(), await load_policy(user))


@router.post("/{proposal_id}/resolve", response_model=ObjectProposalRead)
async def resolve_proposal(
    proposal_id: UUID, data: ObjectProposalResolve, user: CurrentUser = Depends(require_editor),
) -> ObjectProposalRead:
    """Approve (the object is created) or reject. The one who decides needs
    the right to add objects of the type — the same as for adding one."""
    repo = _repo()
    async with repo._session_factory() as s:
        p = await s.get(ObjectProposalORM, proposal_id)
        if p is None:
            raise HTTPException(status_code=404, detail="Förslaget finns inte")
        if p.status != "pending":
            raise HTTPException(status_code=409, detail="Förslaget är redan avgjort")
        (await load_policy(user)).require_create(NodeType(p.node_type), None)
        node_type, name, description = p.node_type, p.name, p.description

    created = None
    if data.outcome == "approved":
        created = await repo.create_node(
            NodeCreate(type=NodeType(node_type), name=name, description=description),
            user_name=_who(user),
        )

    async with repo._session_factory() as s:
        p = await s.get(ObjectProposalORM, proposal_id)
        assert p is not None
        p.status = data.outcome
        p.resolved_by = _who(user)
        p.resolved_at = datetime.now(UTC)
        p.resolution_note = (data.note or "").strip() or None
        p.node_id = created.id if created else None
        await s.commit()
        await s.refresh(p)
        out = ObjectProposalRead.model_validate(p)
    if created:
        _ask_for_row(created)  # the source gets its row, as for any new object
    return out


@router.delete("/{proposal_id}", status_code=status.HTTP_204_NO_CONTENT)
async def withdraw_proposal(proposal_id: UUID, user: CurrentUser = Depends(require_user)) -> None:
    """The proposer takes an undecided proposal back."""
    repo = _repo()
    async with repo._session_factory() as s:
        p = await s.get(ObjectProposalORM, proposal_id)
        if p is None or p.proposed_by_id != user.id:
            raise HTTPException(status_code=404, detail="Förslaget finns inte")
        if p.status != "pending":
            raise HTTPException(status_code=409, detail="Förslaget är redan avgjort")
        p.status = "withdrawn"
        p.resolved_at = datetime.now(UTC)
        await s.commit()
