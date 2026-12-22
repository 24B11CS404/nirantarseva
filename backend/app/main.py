from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
import secrets

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import (
    as_utc,
    get_current_auth,
    get_current_user,
    hash_password,
    issue_token,
    verify_password,
)
from app.config import get_settings
from app.db import ensure_schema, get_db
from app.models import AuthToken, IncomeCertificateApplication, User
from app.schemas import (
    ApplicationItemResponse,
    AuthResponse,
    LoginRequest,
    MeResponse,
    RegisterRequest,
    SyncApplicationRequest,
    SyncApplicationResponse,
    UserPublic,
)


def _generate_receipt_number() -> str:
    year = datetime.now(timezone.utc).year
    suffix = secrets.token_hex(4).upper()
    return f"INC-{year}-{suffix}"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    ensure_schema()
    yield


settings = get_settings()

app = FastAPI(
    title="NirantarSeva Sync API",
    version="2.0.0",
    lifespan=lifespan,
)

allow_all = "*" in settings.cors_origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if allow_all else settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post(
    "/auth/register",
    response_model=AuthResponse,
    status_code=status.HTTP_201_CREATED,
)
def register(
    payload: RegisterRequest,
    db: Session = Depends(get_db),
) -> AuthResponse:
    existing = db.execute(
        select(User).where(User.mobile_number == payload.mobile_number)
    ).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this mobile number already exists. Please log in.",
        )

    user = User(
        full_name=payload.full_name,
        mobile_number=payload.mobile_number,
        password_hash=hash_password(payload.password),
        created_at=datetime.now(timezone.utc),
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this mobile number already exists. Please log in.",
        )

    db.refresh(user)
    token, expires_at = issue_token(db, user)
    return AuthResponse(
        token=token,
        expires_at=expires_at,
        user=UserPublic.model_validate(user),
    )


@app.post("/auth/login", response_model=AuthResponse)
def login(
    payload: LoginRequest,
    db: Session = Depends(get_db),
) -> AuthResponse:
    user = db.execute(
        select(User).where(User.mobile_number == payload.mobile_number)
    ).scalar_one_or_none()

    if user is None or not verify_password(payload.password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect mobile number or password.",
        )

    token, expires_at = issue_token(db, user)
    return AuthResponse(
        token=token,
        expires_at=expires_at,
        user=UserPublic.model_validate(user),
    )


@app.post("/auth/logout")
def logout(
    auth: tuple[AuthToken, User] = Depends(get_current_auth),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    token_row, _ = auth
    token_row.revoked_at = datetime.now(timezone.utc)
    db.commit()
    return {"status": "ok"}


@app.get("/auth/me", response_model=MeResponse)
def me(
    auth: tuple[AuthToken, User] = Depends(get_current_auth),
) -> MeResponse:
    token_row, user = auth
    return MeResponse(
        user=UserPublic.model_validate(user),
        expires_at=as_utc(token_row.expires_at),
    )


@app.get("/applications", response_model=list[ApplicationItemResponse])
def list_my_applications(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ApplicationItemResponse]:
    rows = db.execute(
        select(IncomeCertificateApplication)
        .where(IncomeCertificateApplication.user_id == current_user.id)
        .order_by(IncomeCertificateApplication.received_at.desc())
    ).scalars().all()
    return [ApplicationItemResponse.model_validate(row) for row in rows]


@app.post("/sync", response_model=SyncApplicationResponse)
def sync_application(
    payload: SyncApplicationRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SyncApplicationResponse:
    existing = db.execute(
        select(IncomeCertificateApplication).where(
            IncomeCertificateApplication.operation_id == payload.operation_id
        )
    ).scalar_one_or_none()

    if existing is not None:
        if existing.user_id != current_user.id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This operation ID belongs to a different account or legacy record.",
            )
        return SyncApplicationResponse(
            operation_id=existing.operation_id,
            receipt_number=existing.receipt_number,
            received_at=existing.received_at,
            duplicate=True,
        )

    record = IncomeCertificateApplication(
        user_id=current_user.id,
        operation_id=payload.operation_id,
        receipt_number=_generate_receipt_number(),
        applicant_name=payload.applicant_name,
        parent_or_spouse_name=payload.parent_or_spouse_name,
        date_of_birth=payload.date_of_birth,
        address=payload.address,
        district=payload.district,
        annual_income=payload.annual_income,
        income_source=payload.income_source,
        purpose=payload.purpose,
        received_at=datetime.now(timezone.utc),
    )

    db.add(record)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = db.execute(
            select(IncomeCertificateApplication).where(
                IncomeCertificateApplication.operation_id == payload.operation_id
            )
        ).scalar_one_or_none()
        if existing is not None:
            if existing.user_id != current_user.id:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="This operation ID belongs to a different account or legacy record.",
                )
            return SyncApplicationResponse(
                operation_id=existing.operation_id,
                receipt_number=existing.receipt_number,
                received_at=existing.received_at,
                duplicate=True,
            )
        raise

    db.refresh(record)
    return SyncApplicationResponse(
        operation_id=record.operation_id,
        receipt_number=record.receipt_number,
        received_at=record.received_at,
        duplicate=False,
    )
