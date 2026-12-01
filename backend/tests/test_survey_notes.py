"""Text answers marked "save as note" become a note on the object at review."""
import pytest

from app.auth import issue_local_token


def _as(user) -> dict[str, str]:
    return {"Authorization": f"Bearer {issue_local_token(user)}"}


async def _answered(client, api_headers, repo, suffix: str, *, as_note: bool = True):
    """A survey about one application, answered with a need and a comment."""
    user = await repo.create_local_user(
        name="Behov Berg", email=f"behov.{suffix}@example.org", password_hash="x", role="user"
    )
    node = await client.post(
        "/api/v1/nodes", json={"type": "Application", "name": f"Girot {suffix}"}, headers=api_headers
    )
    assert node.status_code == 201, node.text
    node_id = node.json()["id"]
    survey = await client.post(
        "/api/v1/surveys",
        json={
            "title": f"Kartläggning {suffix}",
            "questions": [
                {"id": "q_beskriv", "type": "text", "label": "Beskriv behovet för {{system_name}}",
                 "as_note": as_note},
                {"id": "q_ovrigt", "type": "text", "label": "Kommentar"},
            ],
        },
        headers=api_headers,
    )
    assert survey.status_code == 201, survey.text
    survey_id = survey.json()["id"]
    manual = await client.post(
        f"/api/v1/surveys/{survey_id}/responses/manual",
        json={"user_id": str(user.id), "node_id": node_id},
        headers=api_headers,
    )
    assert manual.status_code in (200, 201), manual.text
    response_id = manual.json()["id"]
    await client.post(f"/api/v1/surveys/{survey_id}/launch", headers=api_headers)
    sent = await client.post(
        f"/api/v1/my-surveys/{response_id}/answers",
        json={"answers": {"q_beskriv": "Filerna borde läsas in automatiskt", "q_ovrigt": "Inget mer"}},
        headers=_as(user),
    )
    assert sent.status_code == 200, sent.text
    return survey_id, response_id, node_id


async def _notes(client, api_headers, node_id) -> list[dict]:
    r = await client.get(f"/api/v1/nodes/{node_id}/notes", headers=api_headers)
    assert r.status_code == 200, r.text
    return r.json()["notes"]


@pytest.mark.asyncio
async def test_granska_sparar_det_märkta_textsvaret_som_delad_anteckning(client, api_headers, repo):
    survey_id, response_id, node_id = await _answered(client, api_headers, repo, "a")
    assert await _notes(client, api_headers, node_id) == []

    r = await client.patch(f"/api/v1/surveys/{survey_id}/responses/{response_id}/review", headers=api_headers)
    assert r.status_code == 200, r.text

    notes = await _notes(client, api_headers, node_id)
    assert len(notes) == 1
    body = notes[0]["body"]
    assert notes[0]["visibility"] == "shared"
    assert body.startswith("Ur enkäten »Kartläggning a«, svar från Behov Berg ")
    # Objektets namn står i frågan; den omärkta frågan följer inte med.
    assert "Beskriv behovet för Girot a: »Filerna borde läsas in automatiskt«" in body
    assert "Inget mer" not in body


@pytest.mark.asyncio
async def test_omärkt_fråga_ger_ingen_anteckning(client, api_headers, repo):
    survey_id, response_id, node_id = await _answered(client, api_headers, repo, "b", as_note=False)
    r = await client.patch(f"/api/v1/surveys/{survey_id}/responses/{response_id}/review", headers=api_headers)
    assert r.status_code == 200, r.text
    assert await _notes(client, api_headers, node_id) == []


@pytest.mark.asyncio
async def test_svar_som_redan_står_i_en_anteckning_läggs_inte_in_igen(client, api_headers, repo):
    survey_id, response_id, node_id = await _answered(client, api_headers, repo, "c")
    redan = await client.post(
        f"/api/v1/nodes/{node_id}/notes",
        json={"body": "Önskemål: »Filerna borde läsas in automatiskt«", "visibility": "shared"},
        headers=api_headers,
    )
    assert redan.status_code == 201, redan.text
    r = await client.patch(f"/api/v1/surveys/{survey_id}/responses/{response_id}/review", headers=api_headers)
    assert r.status_code == 200, r.text
    assert len(await _notes(client, api_headers, node_id)) == 1


@pytest.mark.asyncio
async def test_märkningen_går_att_ändra_när_svar_kommit_in(client, api_headers, repo):
    survey_id, response_id, node_id = await _answered(client, api_headers, repo, "d", as_note=False)
    survey = (await client.get(f"/api/v1/surveys/{survey_id}", headers=api_headers)).json()
    questions = survey["questions"]
    questions[1]["as_note"] = True
    r = await client.patch(f"/api/v1/surveys/{survey_id}", json={"questions": questions}, headers=api_headers)
    assert r.status_code == 200, r.text
    # … men frågans lydelse är fortfarande låst.
    questions[1]["label"] = "Annan fråga"
    r = await client.patch(f"/api/v1/surveys/{survey_id}", json={"questions": questions}, headers=api_headers)
    assert r.status_code == 400

    await client.patch(f"/api/v1/surveys/{survey_id}/responses/{response_id}/review", headers=api_headers)
    notes = await _notes(client, api_headers, node_id)
    assert len(notes) == 1 and "Kommentar: »Inget mer«" in notes[0]["body"]
