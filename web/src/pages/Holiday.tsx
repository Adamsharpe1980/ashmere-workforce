import { useState } from 'react';
import { api } from '../api';
import { useApp } from '../app-context';
import { HomeSwitch } from '../components/Layout';
import { Empty, ErrorBox, Loading, useLoad } from '../components/ui';
import { DecideLeaveModal, LeaveTable } from './EmployeeProfile';

export function HolidayPage() {
  const { home, can } = useApp();
  const [status, setStatus] = useState('requested');
  const { data, error, reload } = useLoad(() => api<any[]>(`/leave?${status ? `status=${status}&` : ''}${home ? `location=${home}` : ''}`), [home, status]);
  const [decide, setDecide] = useState<{ r: any; approve: boolean } | null>(null);
  return (
    <>
      <div className="page-head"><div><h1>Holiday requests</h1><p>Requests from staff based at this home. Approving takes the person off any shifts in those dates, which then show as vacant.</p></div><HomeSwitch /></div>
      <div className="rota-toolbar">
        <select aria-label="Request status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="requested">Waiting for a decision</option><option value="approved">Approved</option><option value="declined">Declined</option><option value="cancelled">Cancelled</option><option value="">All</option></select>
      </div>
      <ErrorBox error={error} />
      <div className="card">{!data ? <Loading /> : data.length === 0 ? <Empty>No holiday requests here.</Empty> : <LeaveTable rows={data} showName canDecide={can('leave.approve', home)} onDecide={(r, approve) => setDecide({ r, approve })} />}</div>
      {decide && <DecideLeaveModal r={decide.r} approve={decide.approve} onClose={() => setDecide(null)} onDone={() => { setDecide(null); reload(); }} />}
    </>
  );
}
