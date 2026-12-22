import {
  API_BASE_URL,
  getStoredSession,
  isSessionExpired,
  markSessionExpired,
} from "./auth";
import { db } from "./db";
import type {
  IncomeCertificatePayload,
  ServerApplication,
  SyncResponse,
} from "./types";

let activeSync: Promise<void> | null = null;
let rerunRequested = false;

export function generateOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export async function queueSubmission(
  payload: IncomeCertificatePayload,
  ownerUserId: number
): Promise<string> {
  const operationId = generateOperationId();
  await db.outbox.put({
    operation_id: operationId,
    ownerUserId,
    payload,
    status: "pending",
    attempts: 0,
    createdAt: new Date().toISOString(),
  });
  return operationId;
}

export async function claimUnclaimedPending(userId: number): Promise<number> {
  const all = await db.outbox.toArray();
  const unclaimed = all.filter(
    (item) => item.ownerUserId === undefined && item.status !== "confirmed"
  );
  for (const item of unclaimed) {
    await db.outbox.update(item.operation_id, {
      ownerUserId: userId,
      lastError: undefined,
    });
  }
  return unclaimed.length;
}

async function runSync(): Promise<void> {
  const session = getStoredSession();
  if (!session) {
    return;
  }
  if (isSessionExpired(session)) {
    markSessionExpired();
    return;
  }

  const userId = session.user.id;
  const token = session.token!;

  // Recover any records left in "syncing" state for this user if the tab closed mid-request.
  const stale = await db.outbox.where("status").equals("syncing").toArray();
  for (const item of stale) {
    if (item.ownerUserId === userId) {
      await db.outbox.update(item.operation_id, { status: "pending" });
    }
  }

  if (!navigator.onLine) {
    return;
  }

  const allPending = await db.outbox
    .where("status")
    .equals("pending")
    .sortBy("createdAt");
  const pendingItems = allPending.filter((item) => item.ownerUserId === userId);

  for (const item of pendingItems) {
    if (!navigator.onLine) {
      break;
    }

    await db.outbox.update(item.operation_id, {
      status: "syncing",
      attempts: item.attempts + 1,
      lastError: undefined,
    });

    try {
      const response = await fetch(`${API_BASE_URL}/sync`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          operation_id: item.operation_id,
          ...item.payload,
        }),
      });

      if (response.status === 401) {
        // Keep pending application intact and prompt user to log in again.
        await db.outbox.update(item.operation_id, {
          status: "pending",
          lastError: "Login expired. Please log in again to resume syncing.",
        });
        markSessionExpired();
        break;
      }

      if (response.status === 403) {
        await db.outbox.update(item.operation_id, {
          status: "pending",
          lastError: "This application ID belongs to another account.",
        });
        continue;
      }

      if (!response.ok) {
        const detail = await response.text().catch(() => "");
        throw new Error(
          `Server returned ${response.status}${detail ? `: ${detail.slice(0, 120)}` : ""}`
        );
      }

      const data = (await response.json()) as Partial<SyncResponse>;
      if (
        data.status !== "confirmed" ||
        data.operation_id !== item.operation_id ||
        typeof data.receipt_number !== "string" ||
        !data.receipt_number
      ) {
        throw new Error("Server response did not confirm receipt.");
      }

      await db.outbox.update(item.operation_id, {
        status: "confirmed",
        receiptNumber: data.receipt_number,
        receivedAt: data.received_at ?? new Date().toISOString(),
        lastError: undefined,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Network error while syncing";
      await db.outbox.update(item.operation_id, {
        status: "pending",
        lastError: message,
      });
    }
  }
}

export function flushOutbox(): Promise<void> {
  if (activeSync) {
    rerunRequested = true;
    return activeSync;
  }
  activeSync = (async () => {
    do {
      rerunRequested = false;
      await runSync();
    } while (rerunRequested && navigator.onLine);
  })().finally(() => {
    activeSync = null;
  });
  return activeSync;
}

export async function fetchMyApplications(): Promise<ServerApplication[] | null> {
  const session = getStoredSession();
  if (!session || !navigator.onLine) {
    return null;
  }
  if (isSessionExpired(session)) {
    markSessionExpired();
    return null;
  }

  const response = await fetch(`${API_BASE_URL}/applications`, {
    method: "GET",
    headers: { Authorization: `Bearer ${session.token}` },
  });

  if (response.status === 401) {
    markSessionExpired();
    return null;
  }

  if (!response.ok) {
    throw new Error(`Could not load applications (${response.status}).`);
  }

  return (await response.json()) as ServerApplication[];
}
