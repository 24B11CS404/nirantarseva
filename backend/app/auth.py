from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import re
import secrets

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import AuthToken, User

_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_MOBILE_STRIP_RE = re.compile(r"[\s\-()]+")

bearer_scheme = HTTPBearer(auto_error=False)


def normalize_mobile(raw: str) -> str:
    cleaned = _MOBILE_STRIP_RE.sub("", raw.strip())
    if cleaned.startswith("+91") and len(cleaned) == 13 and cleaned[3:].isdigit():
        cleaned = cleaned[3:]
    elif cleaned.startswith("+"):
        cleaned = cleaned[1:]
    if not cleaned.isdigit() or not (10 <= len(cleaned) <= 15):
        raise ValueError("Enter a valid mobile number (10 to 15 digits).")
    return cleaned


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return (
        f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}"
        f"${salt.hex()}${digest.hex()}"
    )


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, n_str, r_str, p_str, salt_hex, expected_hex = stored_hash.split("$")
        if scheme != "scrypt":
            return False
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(expected_hex)
        derived = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_str),
            r=int(r_str),
            p=int(p_str),
            dklen=len(expected),
        )
        return hmac.compare_digest(derived, expected)
    except Exception:
        return False


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def as_utc(dt: datetime) -> datetime:
    # SQLite returns naive datetimes for timezone-aware columns; treat them as UTC.
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def issue_token(db: Session, user: User) -> tuple[str, datetime]:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(hours=settings.token_ttl_hours)
    raw_token = secrets.token_urlsafe(32)
    token_row = AuthToken(
        token_hash=hash_token(raw_token),
        user_id=user.id,
        created_at=now,
        expires_at=expires_at,
    )
    db.add(token_row)
    db.commit()
    return raw_token, expires_at


def _resolve_active_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> tuple[AuthToken, User]:
    if (
        credentials is None
        or credentials.scheme.lower() != "bearer"
        or not credentials.credentials
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please log in.",
        )

    token_row = db.execute(
        select(AuthToken).where(
            AuthToken.token_hash == hash_token(credentials.credentials)
        )
    ).scalar_one_or_none()

    if token_row is None or token_row.revoked_at is not None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session is invalid or logged out. Please log in again.",
        )

    if as_utc(token_row.expires_at) <= datetime.now(timezone.utc):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please log in again.",
        )

    user = db.execute(
        select(User).where(User.id == token_row.user_id)
    ).scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User account not found. Please log in again.",
        )

    return token_row, user


def get_current_user(
    auth: tuple[AuthToken, User] = Depends(_resolve_active_token),
) -> User:
    return auth[1]


def get_current_auth(
    auth: tuple[AuthToken, User] = Depends(_resolve_active_token),
) -> tuple[AuthToken, User]:
    return auth
