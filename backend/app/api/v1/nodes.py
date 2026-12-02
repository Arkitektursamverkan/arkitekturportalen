"""Node CRUD endpoints."""
from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel

from app.access import ensure_visible, filter_nodes, get_optional_user, load_policy
from app.api.v1.sync import (
    keeps_local_changes,
    stored_profile,
    writeback_url,
    writeback_urls_for_type,
)
from app.auth import CurrentUser
from app.dal.postgres_repository import SYNC_AUDIT_USER, PostgresRepository
from app.dependencies import get_repository, require_admin, require_user
from app.domain_lists import LIST_KEY, clean_own_values
from app.domain_lists import parse as parse_lists
from app.models.node_deletion_log import NodeDeletionLogORM
from app.schemas.common import ExternalSource, NodeType
from app.schemas.node import NodeCreate, NodeRead, NodeUpdate, OwnFieldValues
from app.services import org_settings, writeback_trigger

router = APIRouter(prefix="/nodes", tags=["nodes"])


@router.get("", response_model=list[NodeRead])
async def list_nodes(
    node_type: str | None = Query(None, description="Filter by node type"),
    external_source: str | None = Query(None),
    archived: bool = Query(False),
    limit: int = Query(1000, le=10000),
    offset: int = Query(0),
    user: CurrentUser | None = Depends(get_optional_user),
) -> list[NodeRead]:
    repo = get_repository()
    nodes = await repo.list_nodes(
        node_type=node_type,
        external_source=external_source,
        archived=archived,
        limit=limit,
        offset=offset,
    )
    return await filter_nodes(user, nodes)


def _who(user: CurrentUser) -> str:
    """The name the audit log keeps for a change."""
    return user.name or user.email


def _require_active_list(data: NodeCreate) -> None:
    """An object in an own list needs a list to be in."""
    if data.type != NodeType.CUSTOM_OBJECT:
        return
    key = (data.attributes or {}).get(LIST_KEY)
    if not any(c.key == key and c.active for c in parse_lists(org_settings.domain_lists()).custom):
        raise HTTPException(status_code=422, detail="Listan finns inte eller är avstängd")


@router.post("", response_model=NodeRead, status_code=status.HTTP_201_CREATED)
async def create_node(data: NodeCreate, user: CurrentUser = Depends(require_user)) -> NodeRead:
    parent_id = (data.attributes or {}).get("parent_id")
    (await load_policy(user)).require_create(data.type, parent_id)
    _require_active_list(data)
    repo = get_repository()
    node = await repo.create_node(data, user_name=_who(user))
    _ask_for_row(node)
    return node


def _ask_for_row(node: NodeRead) -> None:
    """An object no source has: let the write-backs for its type run, so that
    one of them can give it a row (or bring its row up to date)."""
    if node.external_source == ExternalSource.NONE:
        for target in writeback_urls_for_type(node.type.value):
            writeback_trigger.request(*target)


@router.get("/attribute-values", response_model=list[str])
async def attribute_values(
    key: str = Query(..., min_length=1, max_length=100),
    limit: int = Query(300, ge=1, le=1000),
    user: CurrentUser = Depends(require_user),
) -> list[str]:
    """The values a field already has on the objects the caller may see, most
    used first — what a form offers while a value is typed, so that the same
    supplier is not spelt three ways. Across object types: a supplier of an
    application is the same supplier on a technology component."""
    repo = get_repository()
    nodes = await filter_nodes(user, await repo.list_nodes(limit=10_000))
    counts: dict[str, int] = {}
    shown: dict[str, str] = {}
    for n in nodes:
        value = (n.attributes or {}).get(key)
        if n.archived or not isinstance(value, str):
            continue
        text = " ".join(value.split())
        if not text or len(text) > 200:
            continue
        counts[text.casefold()] = counts.get(text.casefold(), 0) + 1
        shown.setdefault(text.casefold(), text)
    ordered = sorted(counts, key=lambda k: (-counts[k], k))
    return [shown[k] for k in ordered[:limit]]


@router.get("/{node_id}", response_model=NodeRead)
async def get_node(node_id: UUID, user: CurrentUser | None = Depends(get_optional_user)) -> NodeRead:
    repo = get_repository()
    node = await repo.get_node(node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    await ensure_visible(user, node)
    return node


@router.patch("/{node_id}", response_model=NodeRead)
async def update_node(node_id: UUID, data: NodeUpdate, user: CurrentUser = Depends(require_user)) -> NodeRead:
    repo = get_repository()
    existing = await repo.get_node(node_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Node not found")
    policy = await load_policy(user)
    policy.require_edit(existing)
    # Moving a process elsewhere in the tree also needs the right to create
    # it there — otherwise a förvaltare could hang processes under a branch
    # someone else manages.
    if data.attributes is not None:
        new_parent = data.attributes.get("parent_id") or None
        if new_parent != (existing.attributes.get("parent_id") or None):
            policy.require_create(existing.type, new_parent)
    note_local = existing.external_source != ExternalSource.NONE and keeps_local_changes(existing.external_id)
    if note_local and isinstance(repo, PostgresRepository):
        node = await repo.update_node(node_id, data, user_name=_who(user), note_local=True)
    else:
        node = await repo.update_node(node_id, data, user_name=_who(user))
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    # Something the source should have: ask the platform to write back now.
    if node.updated_at != existing.updated_at and existing.external_source != ExternalSource.NONE:
        target = writeback_url(existing.external_id)
        if target:
            writeback_trigger.request(*target)
    elif node.updated_at != existing.updated_at:
        _ask_for_row(node)
    return node


class NodeSource(BaseModel):
    flow_id: str
    item_id: str


@router.post("/{node_id}/source", response_model=NodeRead, dependencies=[Depends(require_admin)])
async def set_node_source(node_id: UUID, data: NodeSource) -> NodeRead:
    """Tie an object created in the portal to the row it got in a source.

    Called by the Integration Platform when its write-back has created the
    row (or found the row already there): the object then belongs to the sync
    profile of the flow that reads that source, so the next sync recognises
    the row as this object instead of bringing it in as a new one. Only an
    object no source has yet can be tied, and only to a row no object has."""
    repo = get_repository()
    if not isinstance(repo, PostgresRepository):
        raise HTTPException(status_code=501, detail="Stöds inte av den här lagringen")
    profile = stored_profile(data.flow_id)
    if profile is None:
        raise HTTPException(status_code=404, detail="Ingen synkprofil läser det flödet")
    item_id = data.item_id.strip()
    if not item_id or ":" in item_id or len(item_id) > 100:
        raise HTTPException(status_code=422, detail="Radens id saknas eller är ogiltigt")
    existing = await repo.get_node(node_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Node not found")
    if existing.type.value != profile.node_type:
        raise HTTPException(status_code=409, detail=f"Profilen synkar {profile.node_type}, inte {existing.type.value}")
    external_id = f"{data.flow_id}:{item_id}"
    if existing.external_source != ExternalSource.NONE:
        if existing.external_id == external_id:
            return existing  # already tied to that row
        raise HTTPException(status_code=409, detail="Objektet har redan en källa")
    try:
        node = await repo.set_node_source(
            node_id, external_source=profile.external_source_label, external_id=external_id,
            user_name=SYNC_AUDIT_USER,
        )
    except ValueError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    return node


@router.delete("/{node_id}/local-changes", response_model=NodeRead)
async def discard_local_changes(node_id: UUID, user: CurrentUser = Depends(require_user)) -> NodeRead:
    """Let the source's values replace what was edited here, at the next sync."""
    repo = get_repository()
    existing = await repo.get_node(node_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Node not found")
    await ensure_visible(user, existing)
    (await load_policy(user)).require_edit(existing)
    if not isinstance(repo, PostgresRepository):
        raise HTTPException(status_code=501, detail="Stöds inte av den här lagringen")
    node = await repo.clear_local_changes(node_id, user_name=_who(user))
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    return node


@router.patch("/{node_id}/fields", response_model=NodeRead)
async def update_node_fields(
    node_id: UUID, data: OwnFieldValues, user: CurrentUser = Depends(require_user),
) -> NodeRead:
    """Fill in the fields an admin added to this object type."""
    repo = get_repository()
    existing = await repo.get_node(node_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Node not found")
    await ensure_visible(user, existing)
    (await load_policy(user)).require_edit(existing)
    fields = parse_lists(org_settings.domain_lists()).extra_fields.nodes.get(existing.type, [])
    try:
        values = clean_own_values(fields, data.values)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    node = await repo.update_node_fields(node_id, values, user_name=_who(user))
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    return node


@router.delete("", dependencies=[Depends(require_admin)])
async def bulk_delete_nodes(
    node_type: str | None = Query(None, description="Filter by node type"),
    external_source: str | None = Query(None, description="Filter by external source"),
) -> dict:
    """Delete all nodes matching the given filters. Returns count of deleted nodes."""
    repo = get_repository()
    nodes = await repo.list_nodes(node_type=node_type, external_source=external_source, limit=10_000)
    count = 0
    for node in nodes:
        await repo.delete_node(node.id)
        count += 1
    return {"deleted": count}


class NodeDeleteRequest(BaseModel):
    reason: str


@router.delete("/{node_id}")
async def delete_node(
    node_id: UUID,
    data: NodeDeleteRequest,
    current_user: CurrentUser = Depends(require_user),
) -> Response:
    repo = get_repository()
    node = await repo.get_node(node_id)
    if not node:
        raise HTTPException(status_code=404, detail="Node not found")
    (await load_policy(current_user)).require_edit(node)

    if isinstance(repo, PostgresRepository):
        async with repo._session_factory() as s:
            log = NodeDeletionLogORM(
                id=uuid4(),
                node_id=str(node_id),
                node_name=node.name,
                node_type=node.type,
                reason=data.reason.strip(),
                deleted_by=current_user.email or current_user.name,
                deleted_at=datetime.now(UTC),
            )
            s.add(log)
            await s.commit()

    deleted = await repo.delete_node(node_id, user_name=_who(current_user))
    if not deleted:
        raise HTTPException(status_code=404, detail="Node not found")
    return Response(status_code=204)
