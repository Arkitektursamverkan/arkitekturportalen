"""Webhook-triggered sync — receives notifications from the Integration Platform
and automatically pulls + upserts data.

Sync profiles are stored in a JSON file so they persist across restarts.
Each profile maps an Integration Platform flow to EA node type + field mappings.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
import structlog
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.config import settings
from app.dal.graph_repository import GraphRepository
from app.dal.postgres_repository import SYNC_AUDIT_USER
from app.dependencies import get_repository, require_admin
from app.domain_lists import LIST_KEY, sync_target
from app.domain_lists import parse as parse_lists
from app.platform_access import PlatformAddressError, key_for, resolve
from app.schemas.common import ExternalSource, NodeType
from app.schemas.node import NodeCreate, NodeUpdate
from app.services import calendar_sync, org_settings, writeback_trigger

log = structlog.get_logger(__name__)

router = APIRouter(prefix="/sync", tags=["sync"])

SYNC_PROFILES_PATH = Path(os.environ.get("SYNC_PROFILES_PATH", "/app/sync_data/sync_profiles.json"))

# Where a profile may point and which key goes there: app.platform_access.

# How far a signed webhook's timestamp may be from the portal's clock, either
# way – a captured call cannot be replayed later than this.
WEBHOOK_MAX_SKEW_SECONDS = 300


# ── Sync profile persistence ────────────────────────────────────────────────

class SyncError(Exception):
    """A sync that could not run; the message is safe to show the caller."""


class SyncProfile(BaseModel):
    flow_id: str
    flow_name: str = ""
    node_type: str  # Process, Application, etc.
    external_source_label: str = "PLATFORM"
    platform_url: str = ""
    platform_api_key: str = ""
    mappings: list[dict] = Field(default_factory=list)  # [{source_field, target}]
    enabled: bool = True
    # A field edited in the portal stands until the source has the same value
    # (app.services.local_changes) — for a source the portal writes back to.
    # Off: the source's value replaces the edit at the next sync, as before.
    keep_local_changes: bool = False
    # The path token of a webhook on the platform that runs the flow writing
    # this source back. Set: an edit in the portal is written back at once
    # (app.services.writeback_trigger) instead of at the flow's next schedule.
    writeback_webhook: str = ""


def _load_profiles() -> dict[str, SyncProfile]:
    if SYNC_PROFILES_PATH.exists():
        try:
            data = json.loads(SYNC_PROFILES_PATH.read_text())
            return {k: SyncProfile(**v) for k, v in data.items()}
        except Exception:
            pass
    return {}


# The stored platform key never leaves the API in clear: responses carry only
# its last four characters, and a save that sends that back (or nothing)
# keeps the stored key.
KEY_MASK = "••••"


def mask_key(key: str) -> str:
    return f"{KEY_MASK}{key[-4:]}" if key else ""


def is_masked(key: str) -> bool:
    return key.startswith(KEY_MASK)


def stored_profile(flow_id: str) -> SyncProfile | None:
    return _load_profiles().get(flow_id)


def keeps_local_changes(external_id: str | None) -> bool:
    """Whether the profile that syncs this object keeps edits made in the portal."""
    flow_id = (external_id or "").split(":", 1)[0]
    profile = stored_profile(flow_id) if flow_id else None
    return bool(profile and profile.keep_local_changes)


def writeback_url(external_id: str | None) -> tuple[str, str] | None:
    """(profile key, webhook address) to call when this object was edited, or
    None when its profile has no write-back webhook. The address is built on
    the profile's own platform, which is one the portal may call."""
    flow_id = (external_id or "").split(":", 1)[0]
    profile = stored_profile(flow_id) if flow_id else None
    if not profile or not writeback_trigger.TOKEN_RE.fullmatch(profile.writeback_webhook or ""):
        return None
    try:
        base = resolve(profile.platform_url)
    except PlatformAddressError:
        return None
    return flow_id, f"{base}/webhooks/receive/{profile.writeback_webhook}"


def writeback_urls_for_type(node_type: str) -> list[tuple[str, str]]:
    """The write-back webhooks of the profiles that sync this object type —
    for an object created in the portal, which no profile owns yet but whose
    row one of their write-backs can create."""
    out = []
    for flow_id, profile in _load_profiles().items():
        if profile.node_type != node_type or not profile.enabled:
            continue
        target = writeback_url(f"{flow_id}:")
        if target:
            out.append(target)
    return out


def _save_profiles(profiles: dict[str, SyncProfile]) -> None:
    SYNC_PROFILES_PATH.parent.mkdir(parents=True, exist_ok=True)
    SYNC_PROFILES_PATH.write_text(
        json.dumps({k: v.model_dump() for k, v in profiles.items()}, indent=2)
    )


# ── Sync logic ───────────────────────────────────────────────────────────────

def _resolve_parent(
    attributes: dict[str, Any],
    prefix_to_id: dict[str, str],
    name_to_id: dict[str, str],
) -> str | None:
    """Parent process id for parent_prefix (canonical) or parent_name (fallback)."""
    parent_prefix = attributes.get("parent_prefix", "")
    if isinstance(parent_prefix, str) and parent_prefix and parent_prefix in prefix_to_id:
        return prefix_to_id[parent_prefix]
    parent_name = attributes.get("parent_name", "")
    if isinstance(parent_name, str) and parent_name:
        return name_to_id.get(parent_name)
    return None


def _with_parent(attributes: dict[str, Any], parent_id: str) -> dict[str, Any]:
    # Drop the now-redundant pointer fields so they don't leak into the UI as
    # visible attributes.
    out = {**attributes, "parent_id": parent_id}
    out.pop("parent_name", None)
    out.pop("parent_prefix", None)
    return out


async def _run_sync(profile: SyncProfile, repo: GraphRepository) -> dict[str, Any]:
    """Pull data from Integration Platform and upsert into EA."""
    # A profile saved before the address check (or an allow-list that has
    # since shrunk) must not reach anywhere else either.
    try:
        url = resolve(profile.platform_url)
    except PlatformAddressError as exc:
        raise SyncError(str(exc)) from exc
    api_key = key_for(url, profile.platform_api_key)
    if not api_key:
        raise SyncError("Ingen API-nyckel för Integrationsplattformen")

    # Fetch all records
    all_records: list[dict] = []
    page = 1
    async with httpx.AsyncClient(timeout=30.0) as client:
        while True:
            resp = await client.get(
                f"{url}/data/{quote(profile.flow_id, safe='')}/records",
                headers={"X-Api-Key": api_key},
                params={"page": page, "page_size": 500},
            )
            if resp.status_code != 200:
                # The platform's own error text stays in the log: it may
                # describe the platform's inside.
                log.warning("sync.platform_error", flow_id=profile.flow_id,
                            status=resp.status_code, body=resp.text[:500])
                raise SyncError(f"Integrationsplattformen svarade med fel ({resp.status_code})")
            data = resp.json()
            all_records.extend(data.get("records", []))
            if page * data.get("page_size", 500) >= data.get("total", 0):
                break
            page += 1

    if profile.node_type == calendar_sync.TARGET:
        result = await calendar_sync.sync_events(
            repo, flow_id=profile.flow_id, external_source=profile.external_source_label.upper(),
            mappings=profile.mappings, records=all_records, prune=True,
        )
        log.info("sync.done", flow_id=profile.flow_id, node_type=profile.node_type,
                 created=result["created"], updated=result["updated"],
                 archived=result["removed"], errors=len(result["errors"]))
        return {
            "flow_id": profile.flow_id,
            "node_type": profile.node_type,
            "total": len(all_records),
            "created": result["created"],
            "updated": result["updated"],
            "archived": result["removed"],
            "errors": result["errors"][:10],
        }

    # Validate node type
    node_type, list_key = sync_target(profile.node_type)
    if list_key and not any(c.key == list_key for c in parse_lists(org_settings.domain_lists()).custom):
        raise ValueError(f"Listan {list_key} finns inte längre")
    source_map = {"sharepoint": ExternalSource.SHAREPOINT, "2c8": ExternalSource.TWO_C8}
    external_source = source_map.get(profile.external_source_label.lower(), ExternalSource.NONE)
    external_source_str = profile.external_source_label.upper()

    # Processes point at their parent by prefix or name, which the post-import
    # step turns into parent_id. Resolve against what is already stored before
    # upserting too, so an unchanged process is stored exactly as it was —
    # otherwise every sync wipes parent_id and puts it back, two audit rows each.
    prefix_to_id: dict[str, str] = {}
    name_to_id: dict[str, str] = {}
    container_id: str | None = None
    if node_type == NodeType.PROCESS:
        existing_processes = await repo.list_nodes(node_type="Process", limit=10000)
        prefix_to_id = {
            p.attributes["prefix"]: str(p.id)
            for p in existing_processes
            if isinstance(p.attributes.get("prefix"), str) and p.attributes["prefix"]
        }
        name_to_id = {p.name: str(p.id) for p in existing_processes}
        # Prefix-less 2C8 processes end up under this flow's container node.
        container_id = next(
            (str(p.id) for p in existing_processes
             if p.external_id == f"{profile.flow_id}:__no_prefix__"),
            None,
        )

    # Import
    created = updated = 0
    errors: list[str] = []

    for rec in all_records:
        record_data = rec.get("data", {})
        external_id = rec.get("external_id", record_data.get("external_id", ""))
        # See platform_import.execute for why we namespace by flow_id.
        namespaced_id = f"{profile.flow_id}:{external_id}"

        try:
            # Apply mappings
            name = ""
            description = None
            attributes: dict[str, Any] = {}
            for m in profile.mappings:
                value = record_data.get(m["source_field"])
                if value is None:
                    continue
                target = m["target"]
                if target == "name":
                    name = str(value)
                elif target == "description":
                    description = str(value)
                elif target.startswith("attr:"):
                    attributes[target[5:]] = value

            if not name:
                continue

            if node_type == NodeType.PROCESS:
                parent_id = _resolve_parent(attributes, prefix_to_id, name_to_id)
                if (not parent_id and container_id and external_source == ExternalSource.TWO_C8
                        and attributes.get("prefix") == ""):
                    parent_id = container_id
                if parent_id:
                    attributes = _with_parent(attributes, parent_id)

            if list_key:
                attributes[LIST_KEY] = list_key

            node_data = NodeCreate(
                type=node_type,
                name=name,
                description=description,
                external_source=external_source,
                external_id=namespaced_id,
                attributes=attributes,
            )

            _, was_created = await repo.upsert_node_by_external(
                external_source_str, namespaced_id, node_data,
            )
            if was_created:
                created += 1
            else:
                updated += 1

        except Exception as exc:
            errors.append(f"{external_id}: {exc}")

    # Post-import: resolve parent_id for Process nodes by linking to other nodes.
    # Prefer prefix-based linking (canonical, unaffected by name transformations)
    # and fall back to name-based linking for legacy / CSV-style sources.
    # This runs BEFORE pruning so the no-prefix container can be added to the
    # synced set and not get immediately archived.
    container_ext_id: str | None = None
    # What the source holds this run, under the ids the objects are stored by.
    sent_ids: set[str] = set()
    for rec in all_records:
        ext_id = rec.get("external_id", rec.get("data", {}).get("external_id", ""))
        if ext_id:
            sent_ids.add(f"{profile.flow_id}:{ext_id}")
    if node_type == NodeType.PROCESS:
        try:
            all_processes = await repo.list_nodes(node_type="Process", limit=10000)
            prefix_to_id = {
                p.attributes["prefix"]: str(p.id)
                for p in all_processes
                if isinstance(p.attributes.get("prefix"), str) and p.attributes["prefix"]
            }
            name_to_id = {p.name: str(p.id) for p in all_processes}
            for proc in all_processes:
                if "parent_id" in proc.attributes:
                    continue
                parent_id = _resolve_parent(proc.attributes, prefix_to_id, name_to_id)
                if parent_id:
                    await repo.update_node(proc.id, NodeUpdate(attributes=_with_parent(proc.attributes, parent_id)), user_name=SYNC_AUDIT_USER)

            # Group prefix-less processes from this flow under a container node so
            # they appear in the process tree rather than being invisible orphans.
            if external_source == ExternalSource.TWO_C8:
                no_prefix_container = f"{profile.flow_id}:__no_prefix__"
                orphaned = [
                    p for p in all_processes
                    if "parent_id" not in p.attributes
                    and p.attributes.get("prefix") == ""
                    and p.external_id
                    and p.external_id.startswith(f"{profile.flow_id}:")
                    and p.external_id != no_prefix_container
                ]
                container = next((p for p in all_processes if p.external_id == no_prefix_container), None)
                if orphaned:
                    container_ext_id = no_prefix_container
                    container_node, _ = await repo.upsert_node_by_external(
                        external_source_str,
                        container_ext_id,
                        NodeCreate(
                            type=NodeType.PROCESS,
                            name="Processer utan prefix",
                            external_source=external_source,
                            external_id=container_ext_id,
                            attributes={},
                        ),
                    )
                    cid = str(container_node.id)
                    for proc in orphaned:
                        await repo.update_node(proc.id, NodeUpdate(attributes=_with_parent(proc.attributes, cid)), user_name=SYNC_AUDIT_USER)
                    log.info("sync.no_prefix_container", flow_id=profile.flow_id, count=len(orphaned))
                elif container and any(
                    p.attributes.get("parent_id") == str(container.id) and p.external_id in sent_ids
                    for p in all_processes
                ):
                    # Nothing new to put in it, but processes of this run still
                    # sit in it. Without this the container was archived every
                    # run that found no orphan and restored by the next one.
                    container_ext_id = no_prefix_container
        except Exception as exc:
            log.warning("sync.parent_resolve_error", error=str(exc))

    # Prune: archive nodes that we upserted in previous syncs but are no longer in the source.
    # We track which external_ids we touched in this run. For nodes NOT in the current batch,
    # we only archive if their external_id is in the set of IDs the platform has ever sent
    # (approximated by: the node was last_synced, meaning it was created/updated by upsert).
    synced_external_ids = set(sent_ids)
    # Keep the container alive as long as it was needed this run.
    if container_ext_id:
        synced_external_ids.add(container_ext_id)

    archived_count = 0
    if synced_external_ids:
        existing_nodes = await repo.list_nodes(
            node_type=node_type.value,
            external_source=external_source_str,
            limit=10000,
        )
        for node in existing_nodes:
            # Own lists share a type: another list's objects aren't this flow's to prune.
            if list_key and (node.attributes or {}).get(LIST_KEY) != list_key:
                continue
            # Only prune nodes that have last_synced_at set (meaning they were created via
            # upsert_node_by_external, not via seed or manual creation)
            if (node.external_id
                    and node.external_id not in synced_external_ids
                    and not node.archived
                    and node.last_synced_at is not None):
                await repo.update_node(node.id, NodeUpdate(archived=True), user_name=SYNC_AUDIT_USER)
                archived_count += 1
        if archived_count:
            log.info("sync.archived", flow_id=profile.flow_id, count=archived_count)

    log.info("sync.done", flow_id=profile.flow_id, node_type=profile.node_type,
             created=created, updated=updated, archived=archived_count, errors=len(errors))

    return {
        "flow_id": profile.flow_id,
        "node_type": profile.node_type,
        "total": len(all_records),
        "created": created,
        "updated": updated,
        "archived": archived_count,
        "errors": errors[:10],
    }


# ── Endpoints ────────────────────────────────────────────────────────────────

@router.post("/webhook")
async def receive_sync_webhook(
    request: Request,
    repo: GraphRepository = Depends(get_repository),
):
    """Receive a post-execution webhook from the Integration Platform and trigger sync."""
    secret = settings.SYNC_WEBHOOK_SECRET
    if not secret:
        raise HTTPException(status_code=503, detail="Webhooken är avstängd: SYNC_WEBHOOK_SECRET är inte satt")
    body = await request.body()
    _verify_webhook(request, body, secret)

    try:
        payload = json.loads(body)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON payload")
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="Invalid JSON payload")

    flow_id = payload.get("flow_id")
    if not flow_id:
        raise HTTPException(status_code=400, detail="Missing flow_id in payload")

    event = payload.get("event", "")
    if event != "flow.execution.success":
        return {"status": "ignored", "reason": f"Event type '{event}' is not a success event"}

    profiles = _load_profiles()
    profile = profiles.get(flow_id)
    if not profile:
        return {"status": "ignored", "reason": f"No sync profile for flow {flow_id}"}

    if not profile.enabled:
        return {"status": "ignored", "reason": "Sync profile is disabled"}

    log.info("sync.webhook_received", flow_id=flow_id, flow_name=payload.get("flow_name", ""))

    try:
        result = await _run_sync(profile, repo)
        return {"status": "synced", **result}
    except SyncError as exc:
        log.error("sync.error", flow_id=flow_id, error=str(exc))
        raise HTTPException(status_code=502, detail=f"Synkningen misslyckades: {exc}")
    except Exception as exc:
        log.error("sync.error", flow_id=flow_id, error=str(exc))
        raise HTTPException(status_code=500, detail="Synkningen misslyckades")


def _verify_webhook(request: Request, body: bytes, secret: str) -> None:
    """The platform signs each call: X-Webhook-Signature is
    sha256=HMAC-SHA256(secret, f"{timestamp}." + body) and X-Webhook-Timestamp
    the unix time it was signed at. The secret itself never travels, and a
    captured call goes stale within WEBHOOK_MAX_SKEW_SECONDS.

    A platform from before signing sends the secret in X-Webhook-Secret. That
    is still let in, so the two can be upgraded in either order, but logged: a
    current platform never sends the secret, so seeing it means an old one."""
    signature = request.headers.get("X-Webhook-Signature")
    if signature is not None:
        timestamp = request.headers.get("X-Webhook-Timestamp", "")
        try:
            signed_at = int(timestamp)
        except ValueError:
            raise HTTPException(status_code=401, detail="Fel eller saknad webhook-signatur")
        if abs(time.time() - signed_at) > WEBHOOK_MAX_SKEW_SECONDS:
            raise HTTPException(status_code=401, detail="Webhook-anropet är för gammalt")
        expected = "sha256=" + hmac.new(
            secret.encode(), f"{signed_at}.".encode() + body, hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(signature.encode(), expected.encode()):
            raise HTTPException(status_code=401, detail="Fel eller saknad webhook-signatur")
        return

    sent = request.headers.get("X-Webhook-Secret")
    if sent is None or not hmac.compare_digest(sent.encode(), secret.encode()):
        raise HTTPException(status_code=401, detail="Fel eller saknad webhook-hemlighet")
    log.warning(
        "sync.webhook_static_secret",
        message="Webhooken kom med det statiska X-Webhook-Secret – föråldrat. "
        "Uppgradera Integrationsplattformen så att den signerar anropen.",
    )


# ── Profile CRUD ─────────────────────────────────────────────────────────────

@router.get("/profiles", dependencies=[Depends(require_admin)])
async def list_profiles():
    """List all sync profiles."""
    profiles = _load_profiles()
    return [
        {
            "flow_id": k, **v.model_dump(),
            "platform_api_key": mask_key(v.platform_api_key),
            # The token is all it takes to start the flow: never in clear.
            "writeback_webhook": mask_key(v.writeback_webhook),
        }
        for k, v in profiles.items()
    ]


@router.post("/profiles", dependencies=[Depends(require_admin)])
async def create_or_update_profile(profile: SyncProfile):
    """Create or update a sync profile for a flow."""
    try:
        url = resolve(profile.platform_url)
    except PlatformAddressError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    profiles = _load_profiles()
    existing = profiles.get(profile.flow_id)
    if not profile.platform_api_key or is_masked(profile.platform_api_key):
        # Keeping the stored key is only for the address it was given for:
        # pointing a profile elsewhere must not carry the key along.
        if existing and _same_address(existing.platform_url, url):
            profile = profile.model_copy(update={"platform_api_key": existing.platform_api_key})
        elif is_masked(profile.platform_api_key):
            raise HTTPException(status_code=422, detail="Ange plattformens API-nyckel")
        else:
            profile = profile.model_copy(update={"platform_api_key": ""})
        if not key_for(url, profile.platform_api_key):
            raise HTTPException(status_code=422, detail="Ange plattformens API-nyckel")
    if is_masked(profile.writeback_webhook):
        # Sent back as it was listed: keep the stored token.
        profile = profile.model_copy(update={"writeback_webhook": existing.writeback_webhook if existing else ""})
    elif profile.writeback_webhook and not writeback_trigger.TOKEN_RE.fullmatch(profile.writeback_webhook):
        raise HTTPException(
            status_code=422,
            detail="Ange webhookens token (det sista ledet i dess adress på plattformen), inte hela adressen",
        )
    profiles[profile.flow_id] = profile
    _save_profiles(profiles)
    return {"status": "ok", "flow_id": profile.flow_id}


def _same_address(stored: str, url: str) -> bool:
    try:
        return resolve(stored) == url
    except PlatformAddressError:
        return False


@router.delete("/profiles/{flow_id}", dependencies=[Depends(require_admin)])
async def delete_profile(flow_id: str):
    """Delete a sync profile."""
    profiles = _load_profiles()
    if flow_id not in profiles:
        raise HTTPException(status_code=404, detail="Profile not found")
    del profiles[flow_id]
    _save_profiles(profiles)
    return {"status": "deleted"}


@router.post("/profiles/{flow_id}/run", dependencies=[Depends(require_admin)])
async def manual_sync(flow_id: str, repo: GraphRepository = Depends(get_repository)):
    """Manually trigger a sync for a profile."""
    profiles = _load_profiles()
    profile = profiles.get(flow_id)
    if not profile:
        raise HTTPException(status_code=404, detail="Profile not found")
    try:
        return await _run_sync(profile, repo)
    except SyncError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
