from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime, timezone
import secrets

from fastapi import Depends, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import Base, engine, get_db
from app.models import IncomeCertificateApplication
from app.schemas import SyncApplicationRequest, SyncApplicationResponse


def _generate_receipt_number() -> str:
    year = datetime.now(timezone.utc).year
    suffix = secrets.token_hex(4).upper()
    return f"INC-{year}-{suffix}"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    Base.metadata.create_all(bind=engine)
    yield


settings = get_settings()

app = FastAPI(
    title="Income Certificate Sync API",
    version="1.0.0",
    lifespan=lifespan,
)

allow_all = "*" in settings.cors_origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if allow_all else settings.cors_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/sync", response_model=SyncApplicationResponse)
def sync_application(
    payload: SyncApplicationRequest,
    db: Session = Depends(get_db),
) -> SyncApplicationResponse:
    existing = db.execute(
        select(IncomeCertificateApplication).where(
            IncomeCertificateApplication.operation_id == payload.operation_id
        )
    ).scalar_one_or_none()

    if existing is not None:
        return SyncApplicationResponse(
            operation_id=existing.operation_id,
            receipt_number=existing.receipt_number,
            received_at=existing.received_at,
            duplicate=True,
        )

    record = IncomeCertificateApplication(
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
