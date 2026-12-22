# Income Certificate PWA (Monorepo)

Offline-first Income Certificate application form with:
- **Frontend** (`frontend/`): React, TypeScript, Vite, Tailwind CSS, Dexie (IndexedDB), `vite-plugin-pwa`
- **Backend** (`backend/`): FastAPI, SQLAlchemy 2, PostgreSQL (defaults to SQLite locally)

## Features (strictly scoped)
- Single Income Certificate form that autosaves every change to IndexedDB (`drafts`).
- Outbox (`outbox`) persisted in IndexedDB that syncs on **app open**, on the browser **`online`** event, and immediately after submission when online.
- Idempotent **`POST /sync`** endpoint deduplicated by `operation_id` (unique constraint + `IntegrityError` handling).
- Displays **`Received by Office`** only after the server confirms receipt with HTTP 200, matching `operation_id`, `status: "confirmed"`, and a `receipt_number`.
- CORS configured via `CORS_ORIGINS`.
- Deployment configs for **Vercel** (`frontend/vercel.json`) and **Render** (`render.yaml`).

## Local Setup

### 1. Backend (SQLite by default)
```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```
Health check: `http://127.0.0.1:8000/health`

Run backend tests:
```powershell
cd backend
pytest
```

### 2. Frontend
Requires Node.js LTS (v20+).
```powershell
cd frontend
npm install
npm run build
npm run preview
```
Open `http://127.0.0.1:4173` (use `build` + `preview` to test the production Service Worker offline).

For development HMR (without service worker caching):
```powershell
npm run dev
```

## How to Test Offline
1. Start backend on `http://127.0.0.1:8000` and frontend preview on `http://127.0.0.1:4173`.
2. Open `http://127.0.0.1:4173` once while **online** so the Service Worker installs and caches the app shell.
3. In Chrome/Edge DevTools, open **Network** → change throttling from **No throttling** to **Offline**. (The top-right badge switches to **Offline**.)
4. Fill out half the form and **refresh the page** while still offline — the app loads offline and restores your autosaved draft from IndexedDB.
5. Finish filling out the form and click **Submit Application**.
   - Status shows **`Pending sync`** (NOT `Received by Office`).
   - Refresh again while offline — it still shows **`Pending sync`**.
6. Switch DevTools **Network** back to **No throttling** (Online).
   - The `online` event fires automatically, the Outbox sends `POST /sync` with the stored `operation_id`, and only after the server confirms does the badge change to **`Received by Office`** with the receipt number.
7. Optional idempotency check: inspect the `Operation ID` on the confirmation card and resend it with `curl` to `POST /sync` — the server returns the same `receipt_number` with `"duplicate": true`.

## Deployment

### Backend → Render
1. Push this repo to GitHub.
2. In Render, create a new **Blueprint** pointing to this repo (uses `render.yaml`).
3. Set `CORS_ORIGINS` to your deployed Vercel URL (e.g. `https://income-cert.vercel.app`, no trailing slash).

### Frontend → Vercel
1. Import this repo in Vercel and set **Root Directory** to `frontend`.
2. Set environment variable `VITE_API_BASE_URL` to your Render API URL (e.g. `https://income-cert-api.onrender.com`).
3. Deploy (uses `frontend/vercel.json` for SPA routing and service worker cache headers).
