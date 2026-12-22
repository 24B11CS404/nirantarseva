import Dexie, { type EntityTable } from "dexie";
import type { DraftRecord, OutboxRecord } from "./types";

class IncomeCertificateDB extends Dexie {
  drafts!: EntityTable<DraftRecord, "id">;
  outbox!: EntityTable<OutboxRecord, "operation_id">;

  constructor() {
    super("income-certificate-pwa");
    // Preserve v1 schema verbatim so existing drafts and outbox records upgrade safely.
    this.version(1).stores({
      drafts: "id",
      outbox: "operation_id, status, createdAt",
    });
    // v2 adds optional ownerUserId index without removing or altering existing rows.
    this.version(2).stores({
      drafts: "id",
      outbox: "operation_id, status, createdAt, ownerUserId",
    });
  }
}

export const db = new IncomeCertificateDB();
