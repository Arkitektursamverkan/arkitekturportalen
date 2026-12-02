"""Ask the Integration Platform to write back, right after an edit.

The platform writes the portal's data back to the source on a schedule. An
edit made in the portal should not have to wait for it: when the object's sync
profile names a webhook on the platform (`writeback_webhook`, the path token
of a webhook that runs the write-back flow), the portal calls it once the edit
is saved.

Calls are gathered: a short wait lets a burst of saves ride on one run, and an
edit that arrives while a run is under way gets one more run afterwards. A
failed call is only logged — the schedule still writes back, and the edit
stands in the portal meanwhile (app.services.local_changes).
"""
from __future__ import annotations

import asyncio
import re

import httpx
import structlog

log = structlog.get_logger(__name__)

TOKEN_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
#: How long a save waits for more saves before the platform is called.
WAIT_SECONDS = 5.0
#: The platform answers when the flow has run.
TIMEOUT_SECONDS = 300.0

_running: dict[str, asyncio.Task[None]] = {}
_again: set[str] = set()


async def call(url: str) -> None:
    """One call to the platform's webhook; raises on a refusal."""
    async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
        resp = await client.post(url, json={"source": "arkitekturportalen"})
        resp.raise_for_status()


async def _run(key: str, url: str) -> None:
    try:
        while True:
            await asyncio.sleep(WAIT_SECONDS)
            _again.discard(key)
            try:
                await call(url)
                log.info("writeback.triggered", profile=key)
            except Exception as exc:  # the schedule is the fallback
                log.warning("writeback.trigger_failed", profile=key, error=str(exc)[:200])
            if key not in _again:
                return
    finally:
        _running.pop(key, None)
        _again.discard(key)


def request(key: str, url: str) -> None:
    """Have the platform write back for this profile, soon. Never raises."""
    task = _running.get(key)
    if task is not None and not task.done():
        _again.add(key)
        return
    try:
        _running[key] = asyncio.get_running_loop().create_task(_run(key, url))
    except RuntimeError:  # no loop: nothing to schedule on
        log.warning("writeback.no_loop", profile=key)
