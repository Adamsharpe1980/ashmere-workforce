import { useState } from 'react';
import { api } from '../api';
import { useApp } from '../app-context';
import { fmtDate, fmtDateTime } from '../format';
import { HomeSwitch } from '../components/Layout';
import { Empty, ErrorBox, Loading, Modal, useLoad } from '../components/ui';

export function PublicationsPage() {
  const { home } = useApp();
  const { data, error } = useLoad(() => (home ? api<any[]>(`/rota/publications?location=${home}`) : Promise.resolve([])), [home]);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      <div className="page-head"><div><h1>Published rota history</h1><p>Every publication is kept as a snapshot. Open one to compare what staff were told with the rota now.</p></div><HomeSwitch /></div>
      <ErrorBox error={error} />
      {!data ? <Loading /> : data.length === 0 ? <Empty>Nothing published yet.</Empty> : (
        <div className="card"><table className="t"><thead><tr><th>Published</th><th>By</th><th>Section</th><th>Dates</th><th className="num">Shifts</th><th /></tr></thead><tbody>
          {data.map((p) => <tr key={p.id}><td>{fmtDateTime(p.published_at)}</td><td>{p.published_by}</td><td>{p.section_name}</td><td>{fmtDate(p.date_from)} – {fmtDate(p.date_to)}</td><td className="num">{p.shift_count}</td><td><button className="btn small" onClick={() => setOpen(p.id)}>Compare with now</button></td></tr>)}
        </tbody></table></div>
      )}
      {open && <PublicationDiff id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function PublicationDiff({ id, onClose }: { id: number; onClose: () => void }) {
  const { data, error } = useLoad(() => api<any>(`/rota/publications/${id}`), [id]);
  const [onlyChanges, setOnlyChanges] = useState(true);
  const rows = (data?.rows ?? []).filter((r: any) => !onlyChanges || r.change);
  return (
    <Modal wide title={data ? `${data.publication.location_name}: published ${fmtDateTime(data.publication.published_at)}` : 'Publication'} onClose={onClose}>
      <ErrorBox error={error} />
      {!data ? <Loading /> : <>
        <div className="row" style={{ marginBottom: 8 }}><span className="small">Published by {data.publication.published_by_name}, {fmtDate(data.publication.date_from)} – {fmtDate(data.publication.date_to)}.</span>
          <label className="row small"><input type="checkbox" checked={onlyChanges} onChange={(e) => setOnlyChanges(e.target.checked)} /> Only show changes since</label>
          <span className="pill">{data.rows.filter((r: any) => r.change).length} changes</span></div>
        {rows.length === 0 ? <Empty>No changes since this was published.</Empty> : (
          <table className="t"><thead><tr><th>Date</th><th>Time</th><th>Role</th><th>As published</th><th>Now</th></tr></thead><tbody>
            {rows.map((r: any, i: number) => (
              <tr key={i}><td>{fmtDate(r.date)}</td><td>{r.start}–{r.end}</td><td>{r.role}</td>
                <td>{r.change === 'added' ? <span className="muted">–</span> : (r.employee ?? <span className="pill bad">Vacant</span>)}</td>
                <td>{r.change === 'removed' ? <span className="pill bad">Removed</span> : r.change === 'added' ? <span className="pill info">Added: {r.employee ?? 'Vacant'}</span> : r.change === 'changed' ? <span className="pill warn">{r.now.employee ?? 'Vacant'} {r.now.start}–{r.now.end}</span> : <span className="muted">Unchanged</span>}</td></tr>
            ))}
          </tbody></table>
        )}
      </>}
    </Modal>
  );
}
