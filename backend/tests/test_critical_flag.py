"""Kritisk-flaggan: sätts för hand, syns i svaret, lämnar spår och rörs inte av synk."""
import pytest
from sqlalchemy import text

from app.schemas.node import NodeCreate, NodeUpdate


@pytest.mark.asyncio
async def test_new_objects_are_not_critical(client, api_headers):
    r = await client.post("/api/v1/nodes", json={"type": "Application", "name": "KF Ny"}, headers=api_headers)
    assert r.status_code == 201
    assert r.json()["is_critical"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize("node_type", [
    "Process", "Application", "InformationObject", "InformationSource",
    "TechnologyComponent", "Server", "ServerService",
])
async def test_an_object_can_be_created_critical(client, api_headers, node_type):
    r = await client.post(
        "/api/v1/nodes", json={"type": node_type, "name": f"KF Skapad {node_type}", "is_critical": True},
        headers=api_headers,
    )
    assert r.status_code == 201
    assert r.json()["is_critical"] is True
    assert (await client.get(f"/api/v1/nodes/{r.json()['id']}", headers=api_headers)).json()["is_critical"] is True


@pytest.mark.asyncio
async def test_flag_is_set_and_cleared_over_the_api(client, api_headers):
    node = (await client.post(
        "/api/v1/nodes", json={"type": "Process", "name": "KF Hyresavisering"}, headers=api_headers,
    )).json()

    r = await client.patch(f"/api/v1/nodes/{node['id']}", json={"is_critical": True}, headers=api_headers)
    assert r.status_code == 200 and r.json()["is_critical"] is True
    assert (await client.get(f"/api/v1/nodes/{node['id']}", headers=api_headers)).json()["is_critical"] is True

    # Another save that does not mention the flag leaves it alone.
    r = await client.patch(f"/api/v1/nodes/{node['id']}", json={"description": "x"}, headers=api_headers)
    assert r.json()["is_critical"] is True

    r = await client.patch(f"/api/v1/nodes/{node['id']}", json={"is_critical": False}, headers=api_headers)
    assert r.json()["is_critical"] is False


@pytest.mark.asyncio
async def test_marking_critical_is_audited(repo):
    node = await repo.create_node(NodeCreate(type="Application", name="KF Spårad"))
    await repo.update_node(node.id, NodeUpdate(is_critical=True), user_name="test")

    async with repo._session_factory() as s:
        rows = (await s.execute(text(
            "SELECT snapshot_before, snapshot_after FROM ea_audit_log "
            "WHERE entity_id = :id AND action = 'UPDATE'"
        ), {"id": node.id})).all()
    assert len(rows) == 1
    assert rows[0].snapshot_before["is_critical"] is False
    assert rows[0].snapshot_after["is_critical"] is True


@pytest.mark.asyncio
async def test_sync_keeps_the_flag(repo):
    data = NodeCreate(type="Application", name="KF Synkad", external_source="SHAREPOINT", external_id="kf-1")
    node, _ = await repo.upsert_node_by_external("SHAREPOINT", "kf-1", data)
    await repo.update_node(node.id, NodeUpdate(is_critical=True))

    again, created = await repo.upsert_node_by_external(
        "SHAREPOINT", "kf-1", data.model_copy(update={"name": "KF Synkad igen"}),
    )

    assert created is False and again.name == "KF Synkad igen"
    assert again.is_critical is True
