"""The installation's form fields: what the forms show beyond the standard."""
import pytest
from pydantic import ValidationError

from app.domain_lists import DomainLists, parse


def test_falt_och_val_lases():
    lists = parse({"form_fields": {
        "nodes": {"Application": [
            {"key": "status", "type": "choice", "options": ["Aktivt", " Avvecklat ", "Aktivt", ""]},
            {"key": "Riskanalys genomförd", "type": "choice", "options": ["Ja", "Nej"]},
            {"key": "Kostnad/år"},
            {"key": "systemägare", "type": "person"},
        ]},
        "hidden": {"Application": ["planerad_driftstart", " planerad_avveckling "]},
    }})
    app = lists.form_fields.nodes["Application"]
    # Valen trimmas och dubbletter tas bort, ordningen står kvar.
    assert app[0].options == ["Aktivt", "Avvecklat"]
    assert (app[2].type, app[2].options) == ("text", [])
    assert lists.form_fields.hidden["Application"] == ["planerad_driftstart", "planerad_avveckling"]
    assert parse(None).form_fields.nodes == {}


@pytest.mark.parametrize("fel", [
    {"nodes": {"Okänd": [{"key": "a"}]}},
    {"nodes": {"Application": [{"key": "x_eget"}]}},
    {"nodes": {"Application": [{"key": "status", "type": "choice", "options": []}]}},
    {"nodes": {"Application": [{"key": "a"}, {"key": "a"}]}},
    {"hidden": {"Okänd": ["a"]}},
])
def test_felaktiga_falt_avvisas(fel):
    with pytest.raises(ValidationError):
        DomainLists.model_validate({"form_fields": fel})


@pytest.mark.asyncio
async def test_sparas_och_lamnas_ut_med_listinstallningarna(client, api_headers):
    nu = (await client.get("/api/v1/org-settings/public")).json()["domain_lists"]
    nya = {**nu, "form_fields": {"nodes": {"Application": [{"key": "status", "type": "choice", "options": ["Aktivt"]}]},
                                 "hidden": {}}}
    try:
        r = await client.put("/api/v1/org-settings/domain-lists", json=nya, headers=api_headers)
        assert r.status_code == 200, r.text
        ut = (await client.get("/api/v1/org-settings/public")).json()["domain_lists"]["form_fields"]
        assert ut["nodes"]["Application"][0]["options"] == ["Aktivt"]
    finally:
        await client.put("/api/v1/org-settings/domain-lists", json=nu, headers=api_headers)


@pytest.mark.asyncio
async def test_personuppslag_i_katalogen(client, api_headers, repo):
    from app.models.directory import DirectoryPersonORM
    async with repo._session_factory() as s:
        for oid, namn, epost, avd in (("p1", "Anna Andersson", "anna.andersson@example.org", "IT"),
                                      ("p2", "Johanna Berg", "johanna.berg@example.org", "Ekonomi"),
                                      ("p3", "Bo Ek", "bo.ek@example.org", None)):
            s.add(DirectoryPersonORM(entra_oid=f"form-{oid}", name=namn, email=epost, department=avd))
        await s.commit()
    r = await client.get("/api/v1/directory/people", params={"q": "anna"}, headers=api_headers)
    assert r.status_code == 200, r.text
    # Den vars namn BÖRJAR med texten står först.
    assert [p["name"] for p in r.json()][:2] == ["Anna Andersson", "Johanna Berg"]
    assert r.json()[0]["department"] == "IT"
    assert [p["name"] for p in (await client.get("/api/v1/directory/people", params={"q": "bo.ek@"}, headers=api_headers)).json()] == ["Bo Ek"]
    # Ett tecken är för lite att söka på, och utan inloggning ges ingenting.
    assert (await client.get("/api/v1/directory/people", params={"q": "a"}, headers=api_headers)).json() == []
    assert (await client.get("/api/v1/directory/people", params={"q": "anna"})).status_code == 401


@pytest.mark.asyncio
async def test_varden_som_redan_anvands_foreslas(client, api_headers):
    for namn, lev in (("App 1", "Aareon"), ("App 2", "aareon "), ("App 3", "Microsoft"), ("App 4", "Aareon")):
        r = await client.post("/api/v1/nodes", json={"type": "Application", "name": f"Förslag {namn}",
                                                     "attributes": {"leverantör_prov": lev}}, headers=api_headers)
        assert r.status_code == 201, r.text
    await client.post("/api/v1/nodes", json={"type": "TechnologyComponent", "name": "Förslag TK",
                                             "attributes": {"leverantör_prov": "Microsoft"}}, headers=api_headers)
    r = await client.get("/api/v1/nodes/attribute-values", params={"key": "leverantör_prov"}, headers=api_headers)
    assert r.status_code == 200, r.text
    # Vanligast först; olika skrivningar av samma värde räknas som ett; över objekttyperna.
    assert r.json() == ["Aareon", "Microsoft"]
    assert (await client.get("/api/v1/nodes/attribute-values", params={"key": "finns_inte"}, headers=api_headers)).json() == []
    assert (await client.get("/api/v1/nodes/attribute-values", params={"key": "leverantör_prov"})).status_code == 401
