/**
 * Notification delivery.
 *
 * Every notification is stored once (table `notification`) and gets one `notification_delivery` row per channel.
 * The in-app channel is delivered immediately (the Staff App and Management Website read the table).
 * Other channels (push today; email or SMS later) are queued as `pending` and handed to a channel adapter by
 * `dispatchPending`. Adding real phone push later means writing one adapter and registering it here; nothing
 * that creates notifications has to change.
 */
import type { Db } from '../db/pool.ts';
import { q } from '../db/pool.ts';

export type ChannelCode = 'in_app' | 'push' | 'email' | 'sms';

export interface OutgoingNotification {
  deliveryId: number;
  notificationId: number;
  userId: number;
  kind: string;
  title: string;
  body: string;
  payload: Record<string, unknown>;
}

export interface ChannelAdapter {
  code: ChannelCode;
  /** True when the adapter is connected to a real service. */
  configured: boolean;
  send(n: OutgoingNotification): Promise<void>;
}

/** Push is not connected in the prototype: queued pushes are marked "skipped" so the queue never builds up. */
const pushNotConnected: ChannelAdapter = {
  code: 'push',
  configured: false,
  async send() {
    throw new Error('Push notifications are not connected yet');
  },
};

const adapters = new Map<ChannelCode, ChannelAdapter>([['push', pushNotConnected]]);

/** Replace or add an adapter (for a future push service, or in tests). */
export function registerChannel(adapter: ChannelAdapter) {
  adapters.set(adapter.code, adapter);
}

/** Channels a new notification is queued on, from the "Notification channels" setting. */
export function channelsFor(setting: string): ChannelCode[] {
  return setting === 'in_app_and_push' ? ['in_app', 'push'] : ['in_app'];
}

/** Send queued deliveries for channels other than in-app. Safe to run repeatedly. */
export async function dispatchPending(db: Db, limit = 100) {
  const rows = await q(db, `SELECT d.id AS delivery_id, d.channel, n.id AS notification_id, n.user_id, n.kind, n.title, n.body, n.payload
      FROM notification_delivery d JOIN notification n ON n.id = d.notification_id
      WHERE d.status = 'pending' ORDER BY d.id LIMIT $1`, [limit]);
  const out = { sent: 0, skipped: 0, failed: 0 };
  for (const r of rows) {
    const adapter = adapters.get(r.channel);
    if (!adapter || !adapter.configured) {
      await db.query(`UPDATE notification_delivery SET status='skipped', last_error=$2, updated_at=now() WHERE id=$1`, [r.delivery_id, `${r.channel} is not connected`]);
      out.skipped++;
      continue;
    }
    try {
      await adapter.send({ deliveryId: r.delivery_id, notificationId: r.notification_id, userId: r.user_id, kind: r.kind, title: r.title, body: r.body, payload: r.payload });
      await db.query(`UPDATE notification_delivery SET status='sent', attempts=attempts+1, last_error=NULL, updated_at=now() WHERE id=$1`, [r.delivery_id]);
      out.sent++;
    } catch (e) {
      await db.query(`UPDATE notification_delivery SET status=CASE WHEN attempts+1 >= 5 THEN 'failed' ELSE 'pending' END, attempts=attempts+1, last_error=$2, updated_at=now() WHERE id=$1`,
        [r.delivery_id, String((e as Error).message).slice(0, 300)]);
      out.failed++;
    }
  }
  return out;
}
