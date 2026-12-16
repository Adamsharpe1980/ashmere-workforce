import type { Db } from '../db/pool.ts';
import type { CurrentUser } from '../auth/permissions.ts';

export interface AuditInput {
  action: string;
  entityType: string;
  entityId?: string | number | null;
  locationId?: number | null;
  summary: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

/** Append an audit record. Call inside the same transaction as the change. */
export async function audit(db: Db, actor: CurrentUser | { id: number | null; displayName: string }, a: AuditInput) {
  await db.query(
    `INSERT INTO audit_event (user_id, actor_name, action, entity_type, entity_id, location_id, summary, before, after, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [actor.id, actor.displayName, a.action, a.entityType, a.entityId == null ? null : String(a.entityId), a.locationId ?? null,
      a.summary, a.before === undefined ? null : JSON.stringify(a.before), a.after === undefined ? null : JSON.stringify(a.after), a.reason ?? null],
  );
}
