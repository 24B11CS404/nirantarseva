from __future__ import annotations

from datetime import datetime, timedelta, timezone
import os
import sqlite3
import tempfile

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select

# Point tests at an isolated SQLite database before importing the app.
_tmp_db = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
_tmp_db.close()
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp_db.name}"
os.environ["CORS_ORIGINS"] = "http://localhost:5173,https://example.vercel.app"

from app.auth import hash_token  # noqa: E402
from app.db import SessionLocal, ensure_schema  # noqa: E402
from app.main import app  # noqa: E402
from app.models import AuthToken, IncomeCertificateApplication, User  # noqa: E402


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


def _register(client: TestClient, full_name: str, mobile: str, password: str) -> dict:
    res = client.post(
        "/auth/register",
        json={
            "full_name": full_name,
            "mobile_number": mobile,
            "password": password,
        },
    )
    assert res.status_code == 201, res.text
    return res.json()


def test_health():
    with TestClient(app) as client:
        response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_auth_lifecycle_and_password_hashing():
    with TestClient(app) as client:
        reg = _register(client, "Asha Devi", "+91 98765-43210", "secret123")
        token = reg["token"]
        assert reg["user"]["mobile_number"] == "9876543210"

        # Password is hashed, never stored in plaintext.
        with SessionLocal() as db:
            user = db.execute(
                select(User).where(User.mobile_number == "9876543210")
            ).scalar_one()
            assert user.password_hash != "secret123"
            assert user.password_hash.startswith("scrypt$")

        # Duplicate registration rejected.
        dup = client.post(
            "/auth/register",
            json={
                "full_name": "Asha Duplicate",
                "mobile_number": "9876543210",
                "password": "otherpassword",
            },
        )
        assert dup.status_code == 409

        # Wrong password rejected.
        bad_login = client.post(
            "/auth/login",
            json={"mobile_number": "9876543210", "password": "wrong"},
        )
        assert bad_login.status_code == 401

        # Valid login works.
        good_login = client.post(
            "/auth/login",
            json={"mobile_number": "9876543210", "password": "secret123"},
        )
        assert good_login.status_code == 200
        login_token = good_login.json()["token"]

        # /auth/me works and logout revokes token.
        me = client.get(
            "/auth/me", headers={"Authorization": f"Bearer {login_token}"}
        )
        assert me.status_code == 200
        assert me.json()["user"]["full_name"] == "Asha Devi"

        out = client.post(
            "/auth/logout", headers={"Authorization": f"Bearer {login_token}"}
        )
        assert out.status_code == 200

        after_out = client.get(
            "/auth/me", headers={"Authorization": f"Bearer {login_token}"}
        )
        assert after_out.status_code == 401

        # Expire the first token in DB and verify 401.
        with SessionLocal() as db:
            tok = db.execute(
                select(AuthToken).where(AuthToken.token_hash == hash_token(token))
            ).scalar_one()
            tok.expires_at = datetime.now(timezone.utc) - timedelta(minutes=5)
            db.commit()

        expired = client.get(
            "/auth/me", headers={"Authorization": f"Bearer {token}"}
        )
        assert expired.status_code == 401
        assert "expired" in expired.json()["detail"].lower()


def test_sync_auth_idempotency_and_user_isolation():
    with TestClient(app) as client:
        # Unauthenticated sync fails with 401.
        unauth = client.post("/sync", json=SAMPLE_PAYLOAD)
        assert unauth.status_code == 401

        user_a = _register(client, "User One", "9111111111", "pass1111")
        user_b = _register(client, "User Two", "9222222222", "pass2222")
        headers_a = {"Authorization": f"Bearer {user_a['token']}"}
        headers_b = {"Authorization": f"Bearer {user_b['token']}"}

        first = client.post("/sync", json=SAMPLE_PAYLOAD, headers=headers_a)
        second = client.post("/sync", json=SAMPLE_PAYLOAD, headers=headers_a)

        assert first.status_code == 200
        body1 = first.json()
        assert body1["status"] == "confirmed"
        assert body1["message"] == "Received by Office"
        assert body1["receipt_number"].startswith("INC-")
        assert body1["duplicate"] is False

        assert second.status_code == 200
        body2 = second.json()
        assert body2["receipt_number"] == body1["receipt_number"]
        assert body2["received_at"] == body1["received_at"]
        assert body2["duplicate"] is True

        # User B cannot reuse User A's operation_id.
        stolen = client.post("/sync", json=SAMPLE_PAYLOAD, headers=headers_b)
        assert stolen.status_code == 403

        # Dashboard endpoint returns only each user's own applications.
        list_a = client.get("/applications", headers=headers_a)
        list_b = client.get("/applications", headers=headers_b)
        assert list_a.status_code == 200
        assert len(list_a.json()) == 1
        assert list_a.json()[0]["receipt_number"] == body1["receipt_number"]
        assert list_b.status_code == 200
        assert list_b.json() == []

        with SessionLocal() as db:
            count = db.execute(
                select(func.count())
                .select_from(IncomeCertificateApplication)
                .where(
                    IncomeCertificateApplication.operation_id
                    == SAMPLE_PAYLOAD["operation_id"]
                )
            ).scalar_one()
        assert count == 1


def test_legacy_sqlite_migration_preserves_existing_rows():
    legacy_file = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
    legacy_file.close()

    conn = sqlite3.connect(legacy_file.name)
    conn.execute(
        """
        CREATE TABLE income_certificate_applications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            operation_id VARCHAR(128) NOT NULL UNIQUE,
            receipt_number VARCHAR(64) NOT NULL UNIQUE,
            applicant_name VARCHAR(200) NOT NULL,
            parent_or_spouse_name VARCHAR(200) NOT NULL,
            date_of_birth DATE NOT NULL,
            address TEXT NOT NULL,
            district VARCHAR(120) NOT NULL,
            annual_income NUMERIC(14, 2) NOT NULL,
            income_source VARCHAR(100) NOT NULL,
            purpose VARCHAR(160) NOT NULL,
            received_at DATETIME NOT NULL
        )
        """
    )
    conn.execute(
        """
        INSERT INTO income_certificate_applications (
            operation_id, receipt_number, applicant_name, parent_or_spouse_name,
            date_of_birth, address, district, annual_income, income_source,
            purpose, received_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            "legacy-op-00000001",
            "INC-2026-LEGACY01",
            "Legacy Citizen",
            "Parent Name",
            "1990-01-01",
            "Old Road 1",
            "Nagpur",
            95000,
            "Agriculture",
            "Ration Card",
            "2026-12-22 10:00:00",
        ),
    )
    conn.commit()
    conn.close()

    legacy_engine = create_engine(
        f"sqlite:///{legacy_file.name}",
        connect_args={"check_same_thread": False},
    )
    ensure_schema(legacy_engine)
    # Run twice to confirm idempotency.
    ensure_schema(legacy_engine)

    conn = sqlite3.connect(legacy_file.name)
    tables = {
        row[0]
        for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'"
        ).fetchall()
    }
    assert {"users", "auth_tokens", "income_certificate_applications"}.issubset(
        tables
    )
    row = conn.execute(
        "SELECT operation_id, receipt_number, user_id "
        "FROM income_certificate_applications"
    ).fetchone()
    conn.close()
    assert row == ("legacy-op-00000001", "INC-2026-LEGACY01", None)


def test_cors_allows_authorization_header():
    with TestClient(app) as client:
        response = client.options(
            "/sync",
            headers={
                "Origin": "https://example.vercel.app",
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,authorization",
            },
        )
    assert response.status_code == 200
    assert (
        response.headers.get("access-control-allow-origin")
        == "https://example.vercel.app"
    )
    allow_headers = (
        response.headers.get("access-control-allow-headers") or ""
    ).lower()
    assert "authorization" in allow_headers
