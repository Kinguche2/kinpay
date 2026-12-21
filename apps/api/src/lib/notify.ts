import { v4 as uuid } from "uuid";
import { db, nowIso } from "../db.js";

export function notify(userId: string, title: string, body: string): void {
  db.prepare(
    `INSERT INTO notifications (id, user_id, title, body, read, created_at)
     VALUES (?, ?, ?, ?, 0, ?)`,
  ).run(uuid(), userId, title, body, nowIso());
}

export function audit(userId: string | null, action: string, ip: string | undefined, meta?: unknown): void {
  db.prepare(
    `INSERT INTO audit_logs (id, user_id, action, ip, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(uuid(), userId, action, ip ?? null, meta ? JSON.stringify(meta) : null, nowIso());
}
