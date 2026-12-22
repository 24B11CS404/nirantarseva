from __future__ import annotations

import os
import tempfile

from fastapi.testclient import TestClient

# Point tests at an isolated SQLite database before importing the app.
_tmp_db = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
_tmp_db.close()
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp_db.name}"
os.environ["CORS_ORIGINS"] = "http://localhost:5173,https://example.vercel.app"

from app.main import app  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models import IncomeCertificateApplication  # noqa: E402
from sqlalchemy import func, select  # noqa: E402


SAMPLE_PAYLOAD = {
    "operation_id": "11111111-2222-4333-8444-555555555555",
    "applicant_name": "Asha Devi",
    "parent_or_spouse_name": "Ramesh Kumar",
    "date_of_birth": "1995-04-12",
    "address": "14 Gandhi Nagar, Ward 5",
    "district": "Pune",
    "annual_income": 180000,
    "income_source": "Salaried",
    "purpose": "Scholarship",
}


def test_health():
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_sync_is_idempotent_by_operation_id():
    with TestClient(app) as client:
        first = client.post("/sync", json=SAMPLE_PAYLOAD)
        second = client.post("/sync", json=SAMPLE_PAYLOAD)

    assert first.status_code == 200
    body1 = first.json()
    assert body1["status"] == "confirmed"
    assert body1["message"] == "Received by Office"
    assert body1["operation_id"] == SAMPLE_PAYLOAD["operation_id"]
    assert body1["receipt_number"].startswith("INC-")
    assert body1["duplicate"] is False

    assert second.status_code == 200
    body2 = second.json()
    assert body2["status"] == "confirmed"
    assert body2["message"] == "Received by Office"
    assert body2["receipt_number"] == body1["receipt_number"]
    assert body2["received_at"] == body1["received_at"]
    assert body2["duplicate"] is True

    with SessionLocal() as db:
        count = db.execute(
            select(func.count()).select_from(IncomeCertificateApplication)
        ).scalar_one()
    assert count == 1


def test_cors_allows_configured_origin():
    with TestClient(app) as client:
        response = client.options(
            "/sync",
            headers={
                "Origin": "https://example.vercel.app",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type",
            },
        )
    assert response.status_code == 200
    assert (
        response.headers.get("access-control-allow-origin")
        == "https://example.vercel.app"
    )
