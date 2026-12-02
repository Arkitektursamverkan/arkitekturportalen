"""Proposing a new object: the duplicate check, the proposal, the decision."""
import pytest

from app.auth import issue_local_token
from app.services import similar_names


def _as(user) -> dict[str, str]:
    return {"Authorization": f"Bearer {issue_local_token(user)}"}


async def _user(repo, suffix, role="user"):
    return await repo.create_local_user(
        name=f"Vera {suffix}", email=f"vera.{suffix}@example.org", password_hash="x", role=role,
    )


async def _app(client, api_headers, name):
    r = await client.post("/api/v1/nodes", json={"type": "Application", "name": name}, headers=api_headers)
    assert r.status_code == 201, r.text
    return r.json()


def test_liknande_namn():
    assert similar_names.similarity("Momentum Fastighet", "momentum  fastighet") == 1.0
    assert similar_names.similarity("Agresso", "Unit4 Agresso") >= similar_names.THRESHOLD
    assert similar_names.similarity("Bank-ID", "BankID") >= similar_names.THRESHOLD
    assert similar_names.similarity("Momentum", "Momentun") >= similar_names.THRESHOLD
    assert similar_names.similarity("Hubben", "Styrning") < similar_names.THRESHOLD
    # En kort bit av ett annat ord är inte samma sak.
    assert similar_names.similarity("AD", "Adobe Reader") < similar_names.THRESHOLD


@pytest.mark.asyncio
async def test_kollen_visar_det_som_redan_finns_och_det_som_vantar(client, api_headers, repo):
    vera = await _user(repo, "a")
    await _app(client, api_headers, "Girolink Företag")
    await _app(client, api_headers, "Helt annat")
    v = await client.post("/api/v1/object-proposals",
                          json={"node_type": "Application", "name": "Giro-link"}, headers=_as(vera))
    assert v.status_code == 201, v.text
    r = await client.get("/api/v1/object-proposals/similar",
                         params={"node_type": "Application", "name": "girolink"}, headers=_as(vera))
    assert r.status_code == 200, r.text
    assert {(h["kind"], h["name"]) for h in r.json()} == {("object", "Girolink Företag"), ("proposal", "Giro-link")}
    # En annan objekttyp är en annan lista.
    r = await client.get("/api/v1/object-proposals/similar",
                         params={"node_type": "Process", "name": "girolink"}, headers=_as(vera))
    assert r.json() == []


@pytest.mark.asyncio
async def test_en_vanlig_anvandare_foreslar_och_en_redaktor_godkanner(client, api_headers, repo):
    vera = await _user(repo, "b")
    # Själv får hon inte lägga till …
    nej = await client.post("/api/v1/nodes", json={"type": "Application", "name": "Nytt"}, headers=_as(vera))
    assert nej.status_code == 403
    # … men föreslå.
    p = (await client.post(
        "/api/v1/object-proposals",
        json={"node_type": "Application", "name": "  Nya  ekonomisystemet ", "description": "Ersätter det gamla",
              "comment": "Upphandlas i vår"},
        headers=_as(vera),
    )).json()
    assert p["status"] == "pending" and p["name"] == "Nya ekonomisystemet" and p["proposed_by"] == "Vera b"
    # Hon får inte avgöra det själv.
    assert (await client.post(f"/api/v1/object-proposals/{p['id']}/resolve",
                              json={"outcome": "approved"}, headers=_as(vera))).status_code == 403

    väntar = (await client.get("/api/v1/admin/notifications", headers=api_headers)).json()["object_proposals"]
    assert p["id"] in [x["id"] for x in väntar]

    klar = await client.post(f"/api/v1/object-proposals/{p['id']}/resolve",
                             json={"outcome": "approved", "note": "Bra"}, headers=api_headers)
    assert klar.status_code == 200, klar.text
    assert klar.json()["status"] == "approved" and klar.json()["node_id"]
    nod = (await client.get(f"/api/v1/nodes/{klar.json()['node_id']}", headers=api_headers)).json()
    assert (nod["name"], nod["description"], nod["type"]) == ("Nya ekonomisystemet", "Ersätter det gamla", "Application")
    # Avgjort är avgjort.
    igen = await client.post(f"/api/v1/object-proposals/{p['id']}/resolve",
                             json={"outcome": "rejected"}, headers=api_headers)
    assert igen.status_code == 409
    mina = (await client.get("/api/v1/object-proposals/mine", headers=_as(vera))).json()
    assert mina[0]["status"] == "approved"


@pytest.mark.asyncio
async def test_avslag_skapar_inget_och_forslagsstallaren_kan_ta_tillbaka(client, api_headers, repo):
    vera, ola = await _user(repo, "c"), await _user(repo, "d")
    p = (await client.post("/api/v1/object-proposals",
                           json={"node_type": "Application", "name": "Onödigt"}, headers=_as(vera))).json()
    r = await client.post(f"/api/v1/object-proposals/{p['id']}/resolve",
                          json={"outcome": "rejected", "note": "Finns redan som X"}, headers=api_headers)
    assert r.json()["status"] == "rejected" and r.json()["node_id"] is None
    appar = (await client.get("/api/v1/nodes", params={"node_type": "Application"}, headers=api_headers)).json()
    assert "Onödigt" not in [a["name"] for a in appar]

    q = (await client.post("/api/v1/object-proposals",
                           json={"node_type": "Application", "name": "Ångrat"}, headers=_as(vera))).json()
    assert (await client.delete(f"/api/v1/object-proposals/{q['id']}", headers=_as(ola))).status_code == 404
    assert (await client.delete(f"/api/v1/object-proposals/{q['id']}", headers=_as(vera))).status_code == 204
    kvar = (await client.get("/api/v1/admin/notifications", headers=api_headers)).json()["object_proposals"]
    assert q["id"] not in [x["id"] for x in kvar] and p["id"] not in [x["id"] for x in kvar]


@pytest.mark.asyncio
async def test_okand_typ_avvisas(client, api_headers):
    r = await client.post("/api/v1/object-proposals",
                          json={"node_type": "ArchitecturePrinciple", "name": "X"}, headers=api_headers)
    assert r.status_code == 422
