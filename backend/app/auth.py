"""Entra ID + local-account JWT verification and user resolution.

Two token formats are accepted:
  - **Entra-issued (RS256)** — verified against Microsoft's JWKS. The
    preferred_username must match ALLOWED_EMAIL_DOMAINS. Users are
    auto-created in ea_users on first login. A B2B guest (an account from
    another organisation, invited to the tenant) is let in only when an
    administrator has invited that account here (ea_users.is_external).
  - **Locally-issued (HS256)** — verified against LOCAL_AUTH_SECRET. These
    are issued by /auth/login when a user signs in with email + password
    against an entry an admin created in ea_users.

Bootstrap admins (BOOTSTRAP_ADMIN_EMAILS) become admin on first Entra login –
only while the installation has no admin yet.

Local tokens carry the user's token_version ("tv"); raising it (password
change, blocking the account) invalidates every token issued before. A token
without the claim counts as version 0, so tokens issued before the claim
existed stay valid until they expire.
"""
from __future__ import annotations

import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import bcrypt
import httpx
import jwt
import structlog
from jwt import PyJWKClient
from sqlalchemy import and_, delete, or_, select

from app.config import settings
from app.models.user import UserORM
from app.services import org_settings

log = structlog.get_logger(__name__)

LOCAL_ISSUER = "ea-application"
LOCAL_AUDIENCE = "ea-application"


@dataclass
class CurrentUser:
    id: str
    entra_oid: str
    name: str
    email: str
    role: str  # "admin" | "superuser" | "user" | "system" (last is API-key fallback)


_JWKS_CLIENT: PyJWKClient | None = None
_JWKS_CACHE_TS: float = 0.0
_JWKS_TTL_SECONDS: float = 3600.0


def _get_jwks_client() -> PyJWKClient:
    global _JWKS_CLIENT, _JWKS_CACHE_TS
    now = time.time()
    if _JWKS_CLIENT is None or (now - _JWKS_CACHE_TS) > _JWKS_TTL_SECONDS:
        _JWKS_CLIENT = PyJWKClient(settings.entra_jwks_uri, cache_keys=True)
        _JWKS_CACHE_TS = now
    return _JWKS_CLIENT


class AuthError(Exception):
    """Raised when token verification or domain check fails."""


# ── Password hashing ────────────────────────────────────────────────────────

# bcrypt only uses the first 72 bytes of a password. bcrypt 4 cut longer
# passwords silently; bcrypt 5 refuses them. Cutting here keeps the hashes
# made before bcrypt 5 valid and lets passwords up to the schema's 128
# characters through, exactly as before.
_BCRYPT_MAX_BYTES = 72


def _password_bytes(plain: str) -> bytes:
    return plain.encode()[:_BCRYPT_MAX_BYTES]


def hash_password(plain: str) -> str:
    return bcrypt.hashpw(_password_bytes(plain), bcrypt.gensalt()).decode()


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(_password_bytes(plain), hashed.encode())
    except ValueError:
        return False


# Attrapp att jämföra mot när e-postadressen är okänd, så att svaret tar lika
# lång tid som för ett befintligt konto och inte avslöjar vilka adresser som
# finns. Samma kostnad som hash_password ger.
DUMMY_PASSWORD_HASH = bcrypt.hashpw(b"ingen-anvandare-har-detta-losenord", bcrypt.gensalt()).decode()


# ── Local JWT issue/verify ──────────────────────────────────────────────────

def issue_local_token(user: UserORM) -> str:
    now = datetime.now(UTC)
    payload = {
        "sub": str(user.id),
        "name": user.name,
        "email": user.email,
        "iss": LOCAL_ISSUER,
        "aud": LOCAL_AUDIENCE,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=settings.LOCAL_TOKEN_TTL_HOURS)).timestamp()),
        "jti": str(uuid.uuid4()),
        "tv": user.token_version or 0,
    }
    return jwt.encode(payload, settings.LOCAL_AUTH_SECRET, algorithm="HS256")


def _verify_local(token: str) -> dict[str, Any]:
    try:
        return jwt.decode(
            token,
            settings.LOCAL_AUTH_SECRET,
            algorithms=["HS256"],
            audience=LOCAL_AUDIENCE,
            issuer=LOCAL_ISSUER,
        )
    except jwt.PyJWTError as e:
        raise AuthError(f"Invalid local token: {e}") from e


def _verify_entra(token: str) -> dict[str, Any]:
    if not settings.ENTRA_TENANT_ID or not settings.ENTRA_CLIENT_ID:
        raise AuthError("Entra auth not configured")
    try:
        signing_key = _get_jwks_client().get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token,
            signing_key,
            algorithms=["RS256"],
            audience=settings.entra_audience,
        )
    except jwt.PyJWTError as e:
        raise AuthError(f"Invalid Entra token: {e}") from e

    iss = claims.get("iss")
    if iss not in settings.entra_issuers:
        raise AuthError(f"Invalid Entra token: unexpected issuer {iss!r}")

    # Set here, after the signature is verified, whatever the token itself
    # says: find_or_create_user lets a guest in only when it is invited.
    claims[GUEST_CLAIM] = is_guest_account(claims)
    if claims[GUEST_CLAIM]:
        # The guest's own domain is not the organisation's: the invitation
        # is what lets the account in, not ALLOWED_EMAIL_DOMAINS.
        return claims

    upn = (claims.get("preferred_username") or claims.get("upn") or "").lower()
    if not upn:
        raise AuthError("Token missing preferred_username/upn claim")
    if not org_settings.email_domain_allowed(upn):
        raise AuthError(f"Email domain not allowed: {upn}")
    return claims


GUEST_CLAIM = "_guest"

GUEST_NOT_INVITED = (
    "Gästkontot (B2B) är inte inbjudet. En administratör bjuder in det under "
    "Användare → Bjud in externt konto."
)


def guest_emails(claims: dict[str, Any]) -> list[str]:
    """The addresses a guest's token gives for the account, most telling
    first. No claim is always there: `email` is the address the guest was
    invited with, `preferred_username` (v2.0) the sign-in name at home, and
    v1.0 tokens carry `unique_name` (`live.com#anna@example.com` for a
    personal account). The guest's name in this tenant (`…#EXT#@…`) is not an
    address anyone would type in, and is left out."""
    found: list[str] = []
    for key in ("email", "preferred_username", "upn", "unique_name"):
        value = claims.get(key)
        if not isinstance(value, str):
            continue
        value = value.strip().lower()
        if "#ext#" in value:
            continue
        value = value.rsplit("#", 1)[-1]
        if "@" in value and value not in found:
            found.append(value)
    return found


async def invited_guest(session: Any, oid: str, emails: list[str]) -> UserORM | None:
    """The account an administrator has invited this guest to, or None.

    A guest that has signed in before is known by its object id. Before the
    first sign-in the invitation is matched on the e-mail address – only an
    invitation nobody has claimed yet, never a local account. Reads only.

    ONE query for both: the web app sends several requests at once after the
    first sign-in, and each links the account. REGRESSION: with two queries,
    a request could look for the object id before another request's link was
    committed and for the unclaimed invitation after – finding neither, and
    refusing the guest that had just been let in."""
    unclaimed = and_(
        UserORM.is_external.is_(True),
        UserORM.entra_oid.is_(None),
        UserORM.password_hash.is_(None),
        UserORM.email.in_(emails),
    )
    rows = (
        await session.execute(
            select(UserORM)
            .where(or_(UserORM.entra_oid == oid, unclaimed) if emails else UserORM.entra_oid == oid)
            .order_by(UserORM.created_at)
        )
    ).scalars().all()
    known = next((r for r in rows if r.entra_oid == oid), None)
    if known is not None:
        return known if known.is_external else None
    return rows[0] if rows else None


def is_guest_account(claims: dict[str, Any]) -> bool:
    """Is the Entra token for a B2B guest rather than a member of the tenant?

    `iss` and `tid` name the resource tenant also for a guest, so they cannot
    tell the two apart. What can:
      - `idp` (identity provider): Entra sets it only when the user was
        authenticated by someone other than the tenant itself – another
        tenant (`https://sts.windows.net/<their tid>/`), a Microsoft account
        (`live.com`), Google and so on. A member has no `idp`, or one naming
        the home tenant.
      - `acct` (optional claim, if the app registration emits it): 1 = guest.
    `tid`, when present, must also be the home tenant (it always is for a
    token that passed the issuer check, but a mismatch is never a member).
    """
    home = (settings.ENTRA_TENANT_ID or "").lower()
    acct = claims.get("acct")
    if acct is not None and str(acct) != "0":
        return True
    tid = claims.get("tid")
    if tid and home and str(tid).lower() != home:
        return True
    idp = claims.get("idp")
    if idp:
        return not (home and home in str(idp).lower())
    return False


def verify_token(token: str) -> tuple[Literal["entra", "local"], dict[str, Any]]:
    """Verify a token (either Entra RS256 or local HS256). Returns (type, claims)."""
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as e:
        raise AuthError(f"Malformed token: {e}") from e

    alg = header.get("alg")
    if alg == "RS256":
        return "entra", _verify_entra(token)
    if alg == "HS256":
        return "local", _verify_local(token)
    raise AuthError(f"Unsupported token algorithm: {alg}")


def entra_groups_in(claims: dict[str, Any]) -> set[str] | None:
    """The Entra groups (object ids) a token says the user is in, or None
    when the token cannot say: too many groups ("overage" – Entra then sends
    a link to Graph instead of the list)."""
    if "groups" in (claims.get("_claim_names") or {}) or claims.get("hasgroups"):
        return None
    raw = claims.get("groups") or []
    return {str(g).strip().lower() for g in raw if isinstance(g, str)} if isinstance(raw, list) else set()


async def sync_entra_groups(session: Any, row: UserORM, claims: dict[str, Any]) -> None:
    """The user's place in the groups linked to an Entra group follows the
    token's groups claim, at every request: in the group when Entra says so,
    out of it otherwise. Groups without a link are never touched. An
    overage token (too many groups to list) changes nothing.

    The app registration must emit the groups claim (Token configuration →
    groups claim; "Groups assigned to the application" keeps it short)."""
    from app.models.access import GroupMemberORM, GroupORM

    linked = (await session.execute(
        select(GroupORM.id, GroupORM.entra_group_id).where(GroupORM.entra_group_id.is_not(None))
    )).all()
    if not linked:
        return
    in_entra = entra_groups_in(claims)
    if in_entra is None:
        log.warning("auth.entra_groups_overage", user_id=str(row.id))
        return
    want = {gid for gid, eid in linked if str(eid).lower() in in_entra}
    have = set((await session.execute(
        select(GroupMemberORM.group_id).where(
            GroupMemberORM.user_id == row.id, GroupMemberORM.group_id.in_([gid for gid, _ in linked]),
        )
    )).scalars().all())
    if want == have:
        return
    for gid in want - have:
        session.add(GroupMemberORM(group_id=gid, user_id=row.id))
    if have - want:
        await session.execute(
            delete(GroupMemberORM).where(GroupMemberORM.user_id == row.id, GroupMemberORM.group_id.in_(have - want))
        )
    log.info("auth.entra_groups_synced", user_id=str(row.id),
             added=[str(g) for g in want - have], removed=[str(g) for g in have - want])


async def find_or_create_user(
    session: Any,
    token_type: Literal["entra", "local"],
    claims: dict[str, Any],
) -> UserORM:
    """Resolve a token's claims to a UserORM row.

    Entra: find by oid; else link an existing row by email (pre-provisioned
    or local account); else auto-create (bootstrap-admin lookup).
    Local: find by user-id (sub); the user must already exist (admin-created).
    """
    now = datetime.now(UTC)

    if token_type == "entra":
        oid = claims.get("oid")
        if not oid:
            raise AuthError("Token missing oid claim")
        if claims.get(GUEST_CLAIM):
            return await _sign_in_guest(session, oid, claims, now)
        row = (await session.execute(select(UserORM).where(UserORM.entra_oid == oid))).scalar_one_or_none()
        name = claims.get("name") or claims.get("preferred_username") or claims.get("upn") or ""
        email = (
            claims.get("preferred_username")
            or claims.get("upn")
            or claims.get("email")
            or ""
        ).lower()
        if row is None and email:
            # Pre-provisioned account (no password) with the same
            # email: link the Entra identity to it instead of creating a
            # duplicate row. A local account (with a password) is never taken
            # over this way – the email in the token is not proof enough that
            # it is the same person; an admin has to link it.
            row = (
                await session.execute(select(UserORM).where(UserORM.email == email))
            ).scalar_one_or_none()
            if row is not None:
                if row.password_hash is not None:
                    log.warning("user.link_refused_local", oid=oid, email=email, user_id=str(row.id))
                    raise AuthError(
                        "Det finns redan ett lokalt konto med den e-postadressen. "
                        "En administratör måste koppla det till Microsoft-inloggningen "
                        "(Användare → Koppla till Microsoft)."
                    )
                if not row.is_active:
                    raise AuthError("Kontot är spärrat")
                old_oid = row.entra_oid
                row.entra_oid = oid
                log.info("user.linked", old_oid=old_oid, oid=oid, email=email, user_id=str(row.id), role=row.role)
                if await _bootstrap_admin_allowed(session, email) and row.role != "admin":
                    log.warning("user.role_raised", user_id=str(row.id), email=email,
                                old_role=row.role, new_role="admin", reason="bootstrap_admin")
                    row.role = "admin"
        if row is None:
            is_bootstrap_admin = await _bootstrap_admin_allowed(session, email)
            row = UserORM(
                entra_oid=oid,
                name=name,
                email=email,
                role="admin" if is_bootstrap_admin else "user",
                last_login_at=now,
            )
            session.add(row)
            await session.flush()
            log.info("user.created", oid=oid, email=email, role=row.role)
            if is_bootstrap_admin:
                log.warning("user.role_raised", user_id=str(row.id), email=email,
                            old_role=None, new_role="admin", reason="bootstrap_admin")
        else:
            if not row.is_active:
                raise AuthError("Kontot är spärrat")
            if name and row.name != name:
                row.name = name
            if email and row.email != email:
                row.email = email
            row.last_login_at = now
        await sync_entra_groups(session, row, claims)
        return row

    # Local
    user_id = claims.get("sub")
    if not user_id:
        raise AuthError("Local token missing sub claim")
    try:
        row = await session.get(UserORM, uuid.UUID(user_id))
    except (TypeError, ValueError):
        raise AuthError("Local token has invalid sub claim")
    if row is None or row.password_hash is None:
        raise AuthError("Local user no longer exists")
    if not row.is_active:
        raise AuthError("Kontot är spärrat")
    # Saknat fält = version 0: token från före tokenversionen gäller tills de går ut.
    try:
        token_version = int(claims.get("tv", 0))
    except (TypeError, ValueError):
        raise AuthError("Local token has invalid token version")
    if token_version != (row.token_version or 0):
        raise AuthError("Token har återkallats – logga in igen")
    row.last_login_at = now
    return row


async def _sign_in_guest(session: Any, oid: str, claims: dict[str, Any], now: datetime) -> UserORM:
    """A B2B guest: only the account an administrator has invited. Nothing is
    created here, the role is the one the invitation gave, and the address
    stays the one the administrator typed in."""
    emails = guest_emails(claims)
    row = await invited_guest(session, oid, emails)
    if row is None:
        log.warning("auth.guest_refused", oid=oid, emails=emails)
        raise AuthError(GUEST_NOT_INVITED)
    if not row.is_active:
        raise AuthError("Kontot är spärrat")
    if row.entra_oid is None:
        row.entra_oid = oid
        log.info("user.guest_linked", oid=oid, email=row.email, user_id=str(row.id), role=row.role)
    name = claims.get("name")
    if isinstance(name, str) and name.strip() and row.name != name.strip():
        row.name = name.strip()
    row.last_login_at = now
    await sync_entra_groups(session, row, claims)
    return row


async def _bootstrap_admin_allowed(session: Any, email: str) -> bool:
    """BOOTSTRAP_ADMIN_EMAILS only seeds the first admin: once the
    installation has an admin, the list grants nothing – roles are then
    handed out in the user administration."""
    if not email or email not in settings.bootstrap_admin_emails_list:
        return False
    has_admin = (
        await session.execute(select(UserORM.id).where(UserORM.role == "admin").limit(1))
    ).first()
    return has_admin is None


async def fetch_jwks_health() -> bool:
    """Best-effort check that the JWKS endpoint is reachable."""
    if not settings.ENTRA_TENANT_ID:
        return False
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(settings.entra_jwks_uri)
            return r.status_code == 200
    except Exception:
        return False
