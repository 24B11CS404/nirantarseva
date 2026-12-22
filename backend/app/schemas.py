from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.auth import normalize_mobile


class UserPublic(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    full_name: str
    mobile_number: str
    created_at: datetime


class RegisterRequest(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=200)
    mobile_number: str = Field(..., min_length=10, max_length=24)
    password: str = Field(..., min_length=6, max_length=128)

    @field_validator("full_name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Full name must be at least 2 characters.")
        return cleaned

    @field_validator("mobile_number")
    @classmethod
    def validate_mobile(cls, value: str) -> str:
        return normalize_mobile(value)


class LoginRequest(BaseModel):
    mobile_number: str = Field(..., min_length=10, max_length=24)
    password: str = Field(..., min_length=1, max_length=128)

    @field_validator("mobile_number")
    @classmethod
    def validate_mobile(cls, value: str) -> str:
        return normalize_mobile(value)


class AuthResponse(BaseModel):
    token: str
    token_type: Literal["bearer"] = "bearer"
    expires_at: datetime
    user: UserPublic


class MeResponse(BaseModel):
    user: UserPublic
    expires_at: datetime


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


class ApplicationItemResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    operation_id: str
    receipt_number: str
    applicant_name: str
    parent_or_spouse_name: str
    date_of_birth: date
    address: str
    district: str
    annual_income: float
    income_source: str
    purpose: str
    received_at: datetime
