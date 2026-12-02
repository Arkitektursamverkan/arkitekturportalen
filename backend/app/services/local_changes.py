"""Changes made in the portal to an object that a source owns.

A sync replaces a synced object's name, description and attributes with the
source's. That is right as long as the source is where the object is
maintained — and wrong once people maintain it in the portal and the portal
writes back to the source: the next sync would undo the edit before it got
there.

So when the object's sync profile says so (`keep_local_changes`), an edit in
the portal is noted per field, and the sync leaves a noted field alone until
the source carries the same value — the write-back has arrived — and then
drops the note. Until then the portal's value stands, also against a change
made in the source meanwhile: the portal's edit is the newer one.

Field keys: "name", "description", and "attr:<key>" for an attribute. The
own fields (x_…) are never the source's and are never noted.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from app.domain_lists import OWN_PREFIX

ATTR = "attr:"
# Attributes the portal keeps for itself; changing them is not an edit of the
# source's data.
_INTERNAL = frozenset({"parent_id"})


def same(a: Any, b: Any) -> bool:
    """Two values that would read the same: None and "" are one, 3 and "3" too."""
    def norm(v: Any) -> str:
        if v is None:
            return ""
        if isinstance(v, bool):
            return "true" if v else "false"
        if isinstance(v, float) and v.is_integer():
            v = int(v)
        return " ".join(str(v).split())
    return norm(a) == norm(b)


def changed_fields(before: dict[str, Any], after: dict[str, Any]) -> list[str]:
    """The source-owned fields that differ between two node snapshots."""
    fields = [f for f in ("name", "description") if not same(before.get(f), after.get(f))]
    old, new = before.get("attributes") or {}, after.get("attributes") or {}
    for key in sorted(set(old) | set(new)):
        if key.startswith(OWN_PREFIX) or key in _INTERNAL:
            continue
        if not same(old.get(key), new.get(key)):
            fields.append(ATTR + key)
    return fields


def note(local: dict[str, Any] | None, fields: list[str], by: str | None) -> dict[str, Any]:
    """The notes with these fields added (or renewed)."""
    out = dict(local or {})
    at = datetime.now(UTC).isoformat(timespec="seconds")
    for field in fields:
        out[field] = {"at": at, "by": by or ""}
    return out


def apply_incoming(
    *,
    name: str,
    description: str | None,
    attributes: dict[str, Any],
    local: dict[str, Any] | None,
    incoming_name: str,
    incoming_description: str | None,
    incoming_attributes: dict[str, Any],
) -> tuple[str, str | None, dict[str, Any], dict[str, Any]]:
    """What a sync writes on an object with noted fields.

    `attributes` are the object's own, `incoming_attributes` what the sync
    would otherwise set. Returns (name, description, attributes, notes): a
    noted field keeps the portal's value until the source's matches it.
    """
    left = dict(local or {})
    out_name, out_description, out_attributes = incoming_name, incoming_description, dict(incoming_attributes)
    if "name" in left:
        if same(name, incoming_name):
            del left["name"]
        else:
            out_name = name
    if "description" in left:
        if same(description, incoming_description):
            del left["description"]
        else:
            out_description = description
    for field in [f for f in left if f.startswith(ATTR)]:
        key = field[len(ATTR):]
        if same(attributes.get(key), incoming_attributes.get(key)):
            del left[field]
        elif key in attributes:
            out_attributes[key] = attributes[key]
        else:
            out_attributes.pop(key, None)  # cleared in the portal
    return out_name, out_description, out_attributes, left
