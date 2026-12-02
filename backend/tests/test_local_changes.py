"""Edits made in the portal to a synced object stand until the source has them."""
import pytest

from app.api.v1 import sync as sync_module
from app.schemas.common import NodeType
from app.schemas.node import NodeCreate
from app.services import local_changes

FLODE = "flode-lokalt"
PROFIL = {"flow_id": FLODE, "node_type": "Application", "platform_api_key": "nyckel-1234",
          "external_source_label": "SHAREPOINT"}


@pytest.fixture(autouse=True)
def _egna_profiler(tmp_path, monkeypatch):
    monkeypatch.setattr(sync_module, "SYNC_PROFILES_PATH", tmp_path / "sync_profiles.json")
    monkeypatch.setenv("INTEGRATION_PLATFORM_URL", "http://example.org")


def _fran_kallan(namn="Girot", leverantor="Bankgirot", beskrivning="Betalningar"):
    return NodeCreate(type=NodeType.APPLICATION, name=namn, description=beskrivning,
                      attributes={"leverantör": leverantor, "status": "Aktivt"})


async def _synka(repo, rad, **kw):
    node, _ = await repo.upsert_node_by_external("SHAREPOINT", f"{FLODE}:{rad}", _fran_kallan(**kw))
    return node


async def _profil(client, api_headers, **kw):
    r = await client.post("/api/v1/sync/profiles", json={**PROFIL, **kw}, headers=api_headers)
    assert r.status_code == 200, r.text


async def _andra(client, api_headers, node, **attribut):
    r = await client.patch(
        f"/api/v1/nodes/{node.id}",
        json={"attributes": {**node.attributes, **attribut}},
        headers=api_headers,
    )
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.asyncio
async def test_andringen_star_kvar_tills_kallan_har_samma_varde(client, api_headers, repo):
    await _profil(client, api_headers, keep_local_changes=True)
    node = await _synka(repo, 1)

    andrad = await _andra(client, api_headers, node, leverantör="Bankgirot AB")
    assert list(andrad["local_changes"]) == ["attr:leverantör"]

    # Källan har kvar det gamla: ändringen står sig, och resten följer källan.
    efter = await _synka(repo, 1, beskrivning="Betalningar och autogiro")
    assert efter.attributes["leverantör"] == "Bankgirot AB"
    assert efter.description == "Betalningar och autogiro"
    assert list(efter.local_changes) == ["attr:leverantör"]

    # Återskrivningen har nått källan: noteringen släpps …
    framme = await _synka(repo, 1, leverantor="Bankgirot AB")
    assert framme.local_changes == {}
    # … och sedan är det källans värde som gäller igen.
    senare = await _synka(repo, 1, leverantor="Bankgirocentralen")
    assert senare.attributes["leverantör"] == "Bankgirocentralen"


@pytest.mark.asyncio
async def test_namn_och_beskrivning_skyddas_ocksa(client, api_headers, repo):
    await _profil(client, api_headers, keep_local_changes=True)
    node = await _synka(repo, 2)
    r = await client.patch(f"/api/v1/nodes/{node.id}",
                           json={"name": "Girolänken", "description": "Ny text"}, headers=api_headers)
    assert sorted(r.json()["local_changes"]) == ["description", "name"]
    efter = await _synka(repo, 2)
    assert (efter.name, efter.description) == ("Girolänken", "Ny text")


@pytest.mark.asyncio
async def test_utan_installningen_galler_kallan_som_forut(client, api_headers, repo):
    await _profil(client, api_headers)
    node = await _synka(repo, 3)
    andrad = await _andra(client, api_headers, node, leverantör="Bankgirot AB")
    assert andrad["local_changes"] == {}
    assert (await _synka(repo, 3)).attributes["leverantör"] == "Bankgirot"


@pytest.mark.asyncio
async def test_en_sparning_utan_andring_noterar_inget(client, api_headers, repo):
    await _profil(client, api_headers, keep_local_changes=True)
    node = await _synka(repo, 4)
    assert (await _andra(client, api_headers, node))["local_changes"] == {}


@pytest.mark.asyncio
async def test_ett_tomt_falt_star_kvar_tomt(client, api_headers, repo):
    await _profil(client, api_headers, keep_local_changes=True)
    node = await _synka(repo, 5)
    r = await client.patch(f"/api/v1/nodes/{node.id}",
                           json={"attributes": {"status": "Aktivt"}}, headers=api_headers)
    assert list(r.json()["local_changes"]) == ["attr:leverantör"]
    assert "leverantör" not in (await _synka(repo, 5)).attributes


@pytest.mark.asyncio
async def test_aterstall_later_kallan_galla_igen(client, api_headers, repo):
    await _profil(client, api_headers, keep_local_changes=True)
    node = await _synka(repo, 6)
    await _andra(client, api_headers, node, leverantör="Bankgirot AB")
    r = await client.delete(f"/api/v1/nodes/{node.id}/local-changes", headers=api_headers)
    assert r.status_code == 200 and r.json()["local_changes"] == {}
    assert (await _synka(repo, 6)).attributes["leverantör"] == "Bankgirot"


def test_samma_varde_trots_olika_skrivning():
    assert local_changes.same(None, "")
    assert local_changes.same(3, "3")
    assert local_changes.same(3.0, "3")
    assert local_changes.same("Anna  Andersson ", "Anna Andersson")
    assert not local_changes.same("Ja", "Nej")


def test_egna_falt_noteras_aldrig():
    fore = {"name": "A", "attributes": {"x_egen": "1", "parent_id": "p1", "status": "Aktivt"}}
    efter = {"name": "A", "attributes": {"x_egen": "2", "parent_id": "p2", "status": "Avvecklat"}}
    assert local_changes.changed_fields(fore, efter) == ["attr:status"]


# ── Återskrivningen startas vid sparning ─────────────────────────────────────

@pytest.fixture
def anrop(monkeypatch):
    from app.services import writeback_trigger

    gjorda: list[str] = []

    async def call(url: str) -> None:
        gjorda.append(url)

    monkeypatch.setattr(writeback_trigger, "call", call)
    monkeypatch.setattr(writeback_trigger, "WAIT_SECONDS", 0.01)
    return gjorda


async def _vanta():
    import asyncio

    from app.services import writeback_trigger
    for _ in range(100):
        if not writeback_trigger._running:
            return
        await asyncio.sleep(0.01)


@pytest.mark.asyncio
async def test_en_sparad_andring_startar_aterskrivningen(client, api_headers, repo, anrop):
    await _profil(client, api_headers, keep_local_changes=True, writeback_webhook="tok_en-12345678")
    node = await _synka(repo, 7)
    await _andra(client, api_headers, node, leverantör="Bankgirot AB")
    await _vanta()
    assert anrop == ["http://example.org/webhooks/receive/tok_en-12345678"]


@pytest.mark.asyncio
async def test_flera_sparningar_i_rad_blir_ett_anrop(client, api_headers, repo, anrop):
    await _profil(client, api_headers, keep_local_changes=True, writeback_webhook="tok_en-12345678")
    node = await _synka(repo, 8)
    await _andra(client, api_headers, node, leverantör="A")
    await _andra(client, api_headers, node, leverantör="B")
    await _andra(client, api_headers, node, leverantör="C")
    await _vanta()
    assert 1 <= len(anrop) <= 2


@pytest.mark.asyncio
async def test_ingen_andring_eller_ingen_webhook_ger_inget_anrop(client, api_headers, repo, anrop):
    await _profil(client, api_headers, keep_local_changes=True)
    node = await _synka(repo, 9)
    await _andra(client, api_headers, node, leverantör="Bankgirot AB")
    await _profil(client, api_headers, keep_local_changes=True, writeback_webhook="tok_en-12345678")
    await _andra(client, api_headers, node, leverantör="Bankgirot AB")  # samma värde igen
    await _vanta()
    assert anrop == []


@pytest.mark.asyncio
async def test_webhookens_token_lamnar_aldrig_api_et_i_klartext(client, api_headers):
    await _profil(client, api_headers, writeback_webhook="tok_en-12345678")
    listad = (await client.get("/api/v1/sync/profiles", headers=api_headers)).json()[0]
    assert listad["writeback_webhook"] == "••••5678"
    # Sparas profilen som den listades står token kvar.
    await _profil(client, api_headers, writeback_webhook=listad["writeback_webhook"], keep_local_changes=True)
    assert sync_module.stored_profile(FLODE).writeback_webhook == "tok_en-12345678"
    r = await client.post("/api/v1/sync/profiles",
                          json={**PROFIL, "writeback_webhook": "http://annan.example/x"}, headers=api_headers)
    assert r.status_code == 422


# ── Ett objekt skapat i portalen får sin rad ─────────────────────────────────

async def _eget_objekt(client, api_headers, namn="Nytt system"):
    r = await client.post("/api/v1/nodes", json={"type": "Application", "name": namn}, headers=api_headers)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.mark.asyncio
async def test_ett_nytt_objekt_startar_aterskrivningen_for_sin_typ(client, api_headers, anrop):
    await _profil(client, api_headers, writeback_webhook="tok_en-12345678")
    await _eget_objekt(client, api_headers)
    await _vanta()
    assert anrop == ["http://example.org/webhooks/receive/tok_en-12345678"]


@pytest.mark.asyncio
async def test_objektet_knyts_till_sin_rad_och_kanns_igen_av_synken(client, api_headers, repo):
    await _profil(client, api_headers)
    nod = await _eget_objekt(client, api_headers, "Girot")
    r = await client.post(f"/api/v1/nodes/{nod['id']}/source",
                          json={"flow_id": FLODE, "item_id": "42"}, headers=api_headers)
    assert r.status_code == 200, r.text
    assert (r.json()["external_source"], r.json()["external_id"]) == ("SHAREPOINT", f"{FLODE}:42")
    # Samma anrop en gång till är inget fel.
    igen = await client.post(f"/api/v1/nodes/{nod['id']}/source",
                             json={"flow_id": FLODE, "item_id": "42"}, headers=api_headers)
    assert igen.status_code == 200
    # Synken hittar objektet på radens id – ingen dubblett.
    synkad = await _synka(repo, 42)
    assert str(synkad.id) == nod["id"]


@pytest.mark.asyncio
async def test_en_rad_kan_inte_fa_tva_objekt_och_ett_synkat_objekt_knyts_inte_om(client, api_headers, repo):
    await _profil(client, api_headers)
    synkad = await _synka(repo, 50)
    nod = await _eget_objekt(client, api_headers, "Dubblett")
    upptagen = await client.post(f"/api/v1/nodes/{nod['id']}/source",
                                 json={"flow_id": FLODE, "item_id": "50"}, headers=api_headers)
    assert upptagen.status_code == 409 and "hör redan till" in upptagen.json()["detail"]
    om = await client.post(f"/api/v1/nodes/{synkad.id}/source",
                           json={"flow_id": FLODE, "item_id": "51"}, headers=api_headers)
    assert om.status_code == 409
    okant = await client.post(f"/api/v1/nodes/{nod['id']}/source",
                              json={"flow_id": "finns-inte", "item_id": "1"}, headers=api_headers)
    assert okant.status_code == 404
