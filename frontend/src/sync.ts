import { db } from "./db";
import type { IncomeCertificatePayload, SyncResponse } from "./types";

const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || "http://127.0.0.1:8000"
).replace(/\/+$/, "");

let activeSync: Promise<void> | null = null;
let rerunRequested = false;

export function generateOperationId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `op-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export async function queueSubmission(
  payload: IncomeCertificatePayload
): Promise<string> {
  const operationId = generateOperationId();
  await db.outbox.put({
    operation_id: operationId,
    payload,
    status: "pending",
    attempts: 0,
    createdAt: new Date().toISOString(),
  });
  return operationId;
}

async function runSync(): Promise<void> {
  // Recover any records left in "syncing" state if the tab closed mid-request.
  const stale = await db.outbox.where("status").equals("syncing").toArray();
  for (const item of stale) {
    await db.outbox.update(item.operation_id, { status: "pending" });
  }

  if (!navigator.onLine) {
    return;
  }

  const pendingItems = await db.outbox
    .where("status")
    .equals("pending")
    .sortBy("createdAt");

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
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation_id: item.operation_id,
          ...item.payload,
        }),
      });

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
