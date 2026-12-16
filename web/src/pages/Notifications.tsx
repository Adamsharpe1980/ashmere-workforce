import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDateTime } from '../format';
import { Empty, ErrorBox, Loading, useLoad } from '../components/ui';

export function NotificationList({ compact }: { compact?: boolean }) {
  const { refreshMe } = useApp();
  const { data, error, reload } = useLoad(() => api<any[]>('/notifications'), []);
  const read = async (id: number) => { await post(`/notifications/${id}/read`, {}); reload(); refreshMe(); };
  const readAll = async () => { await post('/notifications/read-all', {}); reload(); refreshMe(); };
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  return (
    <>
      {data.some((n) => !n.read_at) && <button className="btn small" onClick={readAll} style={{ marginBottom: 8 }}>Mark all as read</button>}
      {data.length === 0 ? <Empty>No notifications.</Empty> : (
        <ul className="notif-list">{data.map((n) => (
          <li key={n.id} className={n.read_at ? '' : 'unread'} data-testid="notification">
            <div style={{ flex: 1 }}><strong>{n.title}</strong><div className={compact ? 'small' : ''}>{n.body}</div><div className="tiny muted">{fmtDateTime(n.created_at)}</div></div>
            {!n.read_at && <button className="btn ghost small" onClick={() => read(n.id)}>Mark read</button>}
          </li>
        ))}</ul>
      )}
    </>
  );
}

export function NotificationsPage() {
  return <><div className="page-head"><div><h1>Notifications</h1><p>Messages sent to you by the system.</p></div></div><div className="card"><NotificationList /></div></>;
}
