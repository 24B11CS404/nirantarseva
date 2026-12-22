import type { AuthResponse, AuthSession } from "./types";

export const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000"
).replace(/\/+$/, "");

const SESSION_STORAGE_KEY = "nirantarseva_auth_session";
export const AUTH_EXPIRED_EVENT = "nirantarseva:auth-expired";

export function isSessionExpired(session: AuthSession | null): boolean {
  if (!session) return false;
  if (session.expired || !session.token) return true;
  const expiryMs = new Date(session.expiresAt).getTime();
  return Number.isNaN(expiryMs) || expiryMs <= Date.now();
}

export function getStoredSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthSession;
    if (!parsed?.user || typeof parsed.user.id !== "number") {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveAuthSession(response: AuthResponse): AuthSession {
  const session: AuthSession = {
    token: response.token,
    user: response.user,
    expiresAt: response.expires_at,
    expired: false,
  };
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  return session;
}

export function markSessionExpired(): AuthSession | null {
  const current = getStoredSession();
  if (!current) return null;
  const updated: AuthSession = {
    ...current,
    token: null,
    expired: true,
  };
  localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(updated));
  window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  return updated;
}

export function clearStoredSession(): void {
  // Intentionally never clears IndexedDB drafts or pending outbox applications.
  localStorage.removeItem(SESSION_STORAGE_KEY);
}

async function readErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await response.json()) as { detail?: unknown };
    if (typeof data.detail === "string" && data.detail.trim()) {
      return data.detail;
    }
  } catch {
    // Fall back to default message.
  }
  return fallback;
}

export async function registerUser(input: {
  full_name: string;
  mobile_number: string;
  password: string;
}): Promise<AuthSession> {
  const response = await fetch(`${API_BASE_URL}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, "Could not create account. Please try again.")
    );
  }
  const data = (await response.json()) as AuthResponse;
  return saveAuthSession(data);
}

export async function loginUser(input: {
  mobile_number: string;
  password: string;
}): Promise<AuthSession> {
  const response = await fetch(`${API_BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, "Incorrect mobile number or password.")
    );
  }
  const data = (await response.json()) as AuthResponse;
  return saveAuthSession(data);
}

export async function logoutUser(token: string | null): Promise<void> {
  if (token && navigator.onLine) {
    try {
      await fetch(`${API_BASE_URL}/auth/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      // Allow local logout even if network is unreachable.
    }
  }
  clearStoredSession();
}
