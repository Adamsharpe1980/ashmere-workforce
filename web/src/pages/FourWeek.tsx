import { useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { api } from '../api';
import { useApp } from '../app-context';
import { addDays, dayName, fmtDate, fmtRange, SECTION_NAMES, weekStart } from '../format';
import { HomeSwitch } from '../components/Layout';
import { HorizonBars } from '../components/Horizon';
import { ErrorBox, Loading, useLoad } from '../components/ui';

export function FourWeek() {
  const { home, meta } = useApp();
  const nav = useNavigate();
  const today = meta?.today ?? '';
  const [from, setFrom] = useState(weekStart(today));
  const { data, error } = useLoad(() => (home ? api<any>(`/rota/overview?location=${home}&from=${from}&weeks=4`) : Promise.resolve(null)), [home, from]);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const weeks = [0, 1, 2, 3].map((w) => addDays(data.from, w * 7));
  const homeName = meta?.locations.find((l) => l.id === home)?.name;
  return (
    <>
      <div className="page-head">
        <div><h1>Four-week plan · {homeName}</h1><p>Each day shows publication status and coverage by department. Click a day to open that week.</p></div>
        <HomeSwitch />
      </div>
      <div className="card"><h2 style={{ marginBottom: 10 }}>How far ahead the rota is published</h2><HorizonBars sections={data.horizon.sections} /></div>
      <div className="rota-toolbar">
        <div className="week-nav"><button onClick={() => setFrom(addDays(from, -7))} aria-label="Earlier">‹</button><strong>{fmtRange(data.from, data.to)}</strong><button onClick={() => setFrom(addDays(from, 7))} aria-label="Later">›</button></div>
        <div className="legend"><span className="secline pub">Published</span><span className="secline mixed">Partly</span><span className="secline draft">Draft</span><span className="secline none">No shifts</span><span>numbers = filled / positions; red = vacancies</span></div>
      </div>
      <div className="fw">
        <div />
        {[0, 1, 2, 3, 4, 5, 6].map((i) => <div key={i} className="h">{dayName(addDays(data.from, i))}</div>)}
        {weeks.map((wk) => [
          <div key={wk} className="wk">Week of<br />{fmtDate(wk, { day: false })}</div>,
          ...[0, 1, 2, 3, 4, 5, 6].map((i) => {
            const d = addDays(wk, i);
            return (
              <div key={d} className={`day ${d < today ? 'past' : ''}`} role="button" tabIndex={0} onClick={() => nav(`/rota?week=${wk}`)} onKeyDown={(e) => e.key === 'Enter' && nav(`/rota?week=${wk}`)} aria-label={`Open week of ${wk}`}>
                <strong className="small">{fmtDate(d, { day: false })}</strong>
                {['CARE', 'KITCHEN', 'HSK_DOM'].map((sec) => {
                  const st = data.status.find((x: any) => x.shift_date === d && x.rota_section === sec);
                  const cls = !st ? 'none' : st.drafts === 0 ? 'pub' : st.drafts === st.total ? 'draft' : 'mixed';
                  return <div key={sec} className={`secline ${cls}`} title={`${SECTION_NAMES[sec]}: ${st ? `${st.total - st.vacant}/${st.total} filled, ${st.drafts} draft` : 'no shifts yet'}`}>
                    <span>{SECTION_NAMES[sec].split(' ')[0]}</span><span>{st ? <>{st.total - st.vacant}/{st.total}{st.vacant > 0 && <b style={{ color: 'var(--danger)' }}> ·{st.vacant}</b>}</> : '–'}</span></div>;
                })}
                {data.coverage.cells.filter((c: any) => c.date === d && (c.state === 'no_senior' || c.state === 'below_usual') && c.section === 'CARE').map((c: any) => <span key={c.shiftTypeId} className={`pill ${c.state === 'no_senior' ? 'bad' : 'warn'}`} style={{ fontSize: '.64rem' }}>{c.shiftName}: {c.state === 'no_senior' ? 'no Senior' : 'below usual'}</span>)}
              </div>
            );
          }),
        ])}
      </div>
    </>
  );
}
