from __future__ import annotations

from datetime import date, datetime, timezone

from sqlalchemy import Date, DateTime, Integer, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class IncomeCertificateApplication(Base):
    __tablename__ = "income_certificate_applications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    operation_id: Mapped[str] = mapped_column(
        String(128), unique=True, index=True, nullable=False
    )
    receipt_number: Mapped[str] = mapped_column(
        String(64), unique=True, index=True, nullable=False
    )

    applicant_name: Mapped[str] = mapped_column(String(200), nullable=False)
    parent_or_spouse_name: Mapped[str] = mapped_column(String(200), nullable=False)
    date_of_birth: Mapped[date] = mapped_column(Date, nullable=False)
    address: Mapped[str] = mapped_column(Text, nullable=False)
    district: Mapped[str] = mapped_column(String(120), nullable=False)
    annual_income: Mapped[float] = mapped_column(Numeric(14, 2), nullable=False)
    income_source: Mapped[str] = mapped_column(String(100), nullable=False)
    purpose: Mapped[str] = mapped_column(String(160), nullable=False)

    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
