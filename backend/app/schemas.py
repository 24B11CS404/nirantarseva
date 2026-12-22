from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class SyncApplicationRequest(BaseModel):
    operation_id: str = Field(..., min_length=8, max_length=128)
    applicant_name: str = Field(..., min_length=2, max_length=200)
    parent_or_spouse_name: str = Field(..., min_length=2, max_length=200)
    date_of_birth: date
    address: str = Field(..., min_length=5, max_length=1000)
    district: str = Field(..., min_length=2, max_length=120)
    annual_income: Decimal = Field(..., ge=0, le=Decimal("999999999999.99"))
    income_source: str = Field(..., min_length=2, max_length=100)
    purpose: str = Field(..., min_length=2, max_length=160)

    @field_validator(
        "operation_id",
        "applicant_name",
        "parent_or_spouse_name",
        "address",
        "district",
        "income_source",
        "purpose",
    )
    @classmethod
    def strip_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned


class SyncApplicationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    status: Literal["confirmed"] = "confirmed"
    message: Literal["Received by Office"] = "Received by Office"
    operation_id: str
    receipt_number: str
    received_at: datetime
    duplicate: bool = False
