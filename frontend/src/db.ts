import Dexie, { type EntityTable } from "dexie";
import type { DraftRecord, OutboxRecord } from "./types";

class IncomeCertificateDB extends Dexie {
  drafts!: EntityTable<DraftRecord, "id">;
  outbox!: EntityTable<OutboxRecord, "operation_id">;

  constructor() {
    super("income-certificate-pwa");
    this.version(1).stores({
      drafts: "id",
      outbox: "operation_id, status, createdAt",
    });
  }
}

export const db = new IncomeCertificateDB();
