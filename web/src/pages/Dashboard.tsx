import { Link } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../app-context';
import { BRAND } from '../brand';
import { fmtDate, STATE_LABEL } from '../format';
import { HorizonBars } from '../components/Horizon';
import { ErrorBox, Loading, useLoad } from '../components/ui';

export function Dashboard() {
  const { me, setHome, can } = useApp();
  const { data, error } = useLoad(() => api<any>('/dashboard'), []);
  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;
  const totals = data.homes.reduce((a: any, h: any) => ({ v7: a.v7 + h.vacancies.next7, v28: a.v28 + h.vacancies.next28, sw: a.sw + h.swapsAwaiting, vol: a.vol + h.volunteersWaiting }), { v7: 0, v28: 0, sw: 0, vol: 0 });
  return (
    <>
      <div className="hero" style={{ backgroundImage: `url(${BRAND.welcomePhoto})` }}>
        <div style={{ flex: 1 }}><h1>Good {new Date().getHours() < 12 ? 'morning' : 'afternoon'}, {me?.displayName.split(' ')[0]}</h1><p>{fmtDate(data.today, { year: true })} · rota overview for {data.homes.map((h: any) => h.name).join(', ')}</p></div>
        <div className="row">
          <div className="hero-stat"><strong>{totals.v7}</strong>vacancies next 7 days</div>
          <div className="hero-stat"><strong>{totals.vol}</strong>volunteers to review</div>
          <div className="hero-stat"><strong>{totals.sw}</strong>swaps to approve</div>
        </div>
        {can('absence.record') && <Link to="/sickness" className="btn urgent">✚ Someone has called in sick</Link>}
      </div>
      <div className="grid3">
        {data.homes.map((h: any) => (
          <div key={h.id} className="card" style={{ padding: 0, overflow: 'hidden' }}>
            <div className="home-card" style={{ backgroundImage: BRAND.homePhotos[h.code] ? `url(${BRAND.homePhotos[h.code]})` : undefined, borderRadius: 0, boxShadow: 'none' }}>
              <div><strong>{h.name}</strong><div className="small">{h.horizon.meets ? 'Four-week minimum met' : 'Four-week minimum not met'}</div></div>
            </div>
            <div style={{ padding: 14 }}>
              <h3 style={{ marginBottom: 8 }}>Published ahead</h3>
              <HorizonBars sections={h.horizon.sections} />
              <div className="kpis">
                <Link to="/cover" onClick={() => setHome(h.id)} className={`kpi ${h.vacancies.next7 ? 'bad' : 'good'}`}><div className="v">{h.vacancies.next7}</div><div className="l">Vacant shifts, next 7 days</div></Link>
                <Link to="/cover" onClick={() => setHome(h.id)} className={`kpi ${h.vacancies.next28 ? 'warn' : 'good'}`}><div className="v">{h.vacancies.next28}</div><div className="l">Vacant shifts, next 28 days</div></Link>
                <Link to="/cover" onClick={() => setHome(h.id)} className={`kpi ${h.volunteersWaiting ? 'warn' : ''}`}><div className="v">{h.openCoverRequests}</div><div className="l">Open cover requests ({h.volunteersWaiting} volunteers)</div></Link>
                <Link to="/swaps" onClick={() => setHome(h.id)} className={`kpi ${h.swapsAwaiting ? 'warn' : ''}`}><div className="v">{h.swapsAwaiting}</div><div className="l">Swaps awaiting approval</div></Link>
                <Link to="/cover" onClick={() => setHome(h.id)} className={`kpi ${h.helpRequests ? 'warn' : ''}`}><div className="v">{h.helpRequests}</div><div className="l">Staff asking for help</div></Link>
                <Link to="/rota" onClick={() => setHome(h.id)} className={`kpi ${h.gapsNext7 ? 'warn' : 'good'}`}><div className="v">{h.gapsNext7}</div><div className="l">Shifts below usual pattern, next 7 days</div></Link>
              </div>
              {h.gapDetails.length > 0 && (
                <>
                  <h4>Coverage gaps this week</h4>
                  <ul className="small" style={{ paddingLeft: 18, margin: '6px 0' }}>
                    {h.gapDetails.map((g: any, i: number) => <li key={i}>{fmtDate(g.date)} {g.shift}: {g.filled} of usual {g.usual} <span className={`pill ${g.state === 'no_senior' ? 'bad' : 'warn'}`}>{STATE_LABEL[g.state]}</span></li>)}
                  </ul>
                </>
              )}
              {h.recentSickness.length > 0 && (
                <>
                  <h4>Recent sickness</h4>
                  <ul className="small" style={{ paddingLeft: 18, margin: '6px 0' }}>{h.recentSickness.map((s: any) => <li key={s.id}>{s.name}: {fmtDate(s.start_date)} to {fmtDate(s.end_date)}</li>)}</ul>
                </>
              )}
              <div className="row" style={{ marginTop: 8 }}>
                <Link className="btn primary small" to="/rota" onClick={() => setHome(h.id)}>Open rota</Link>
                <Link className="btn small" to="/four-weeks" onClick={() => setHome(h.id)}>Four-week plan</Link>
              </div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
