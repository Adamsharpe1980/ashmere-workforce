import { useState } from 'react';
import { api, post } from '../api';
import { useApp } from '../app-context';
import { fmtDateTime } from '../format';
import { ErrorBox, Loading, useLoad } from '../components/ui';

export function UsersPage() {
  const { toast, me } = useApp();
  const { data, error, reload } = useLoad(() => api<any[]>('/users'), []);
  const [filter, setFilter] = useState('');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const act = async (fn: () => Promise<unknown>, msg: string) => { setErr(null); try { await fn(); toast(msg, 'ok'); reload(); } catch (e) { setErr(e); } };
  const rows = (data ?? []).filter((u) => !filter || `${u.display_name} ${u.email} ${u.roles}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      <div className="page-head"><div><h1>User accounts</h1><p>Fictional test accounts only. Each person has their own sign-in; shared logins are not allowed.</p></div></div>
      <div className="row" style={{ marginBottom: 10 }}><input placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 260 }} aria-label="Search users" /><input placeholder="Reason for activating or deactivating" value={reason} onChange={(e) => setReason(e.target.value)} style={{ width: 320 }} aria-label="Reason" /></div>
      <ErrorBox error={err || error} />
      {!data ? <Loading /> : (
        <div className="card table-wrap"><table className="t"><thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Last sign-in</th><th>Status</th><th /></tr></thead><tbody>
          {rows.map((u) => {
            const locked = u.locked_until && new Date(u.locked_until) > new Date();
            return (
              <tr key={u.id}><td><strong>{u.display_name}</strong></td><td className="small">{u.email}</td><td className="small">{u.roles}</td><td className="small">{u.last_login_at ? fmtDateTime(u.last_login_at) : '–'}</td>
                <td>{!u.is_active ? <span className="pill">Deactivated</span> : locked ? <span className="pill bad">Locked</span> : <span className="pill ok">Active</span>}{u.failed_attempts > 0 && <span className="tiny muted"> {u.failed_attempts} failed</span>}</td>
                <td className="row">{locked && <button className="btn small" onClick={() => act(() => post(`/users/${u.id}/unlock`, {}), 'Account unlocked.')}>Unlock</button>}
                  {u.id !== me?.id && <button className="btn small" disabled={reason.trim().length < 3} title={reason.trim().length < 3 ? 'Enter a reason above first' : ''} onClick={() => act(() => post(`/users/${u.id}/active`, { active: !u.is_active, reason }), u.is_active ? 'Account deactivated.' : 'Account activated.')}>{u.is_active ? 'Deactivate' : 'Activate'}</button>}</td></tr>
            );
          })}
        </tbody></table></div>
      )}
    </>
  );
}
