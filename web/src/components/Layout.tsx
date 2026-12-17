import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { useApp } from '../app-context';
import { api, post } from '../api';
import { BRAND } from '../brand';
import { initials } from '../format';

export function TestBanner() {
  return <div className="test-banner">Test environment · fictional people and data only · not for real staff information</div>;
}

export function HomeSwitch() {
  const { homes, home, setHome } = useApp();
  if (homes.length <= 1) return homes[0] ? <span className="pill teal">{homes[0].name}</span> : null;
  return (
    <div className="home-switch" role="tablist" aria-label="Home">
      {homes.map((h) => <button key={h.id} role="tab" aria-selected={home === h.id} className={home === h.id ? 'on' : ''} onClick={() => setHome(h.id)}>{h.name}</button>)}
    </div>
  );
}

export function Layout() {
  const { me, can, refreshMe } = useApp();
  const nav = useNavigate();
  const [counts, setCounts] = useState<{ swaps: number; cover: number; help: number; leave: number; sick: number }>({ swaps: 0, cover: 0, help: 0, leave: 0, sick: 0 });
  const [hrCounts, setHrCounts] = useState({ rtw: 0, att: 0, verify: 0 });
  useEffect(() => {
    const load = () => Promise.all([
      can('training.verify') ? api<any[]>('/training/verification') : Promise.resolve([]),
    ]).then(([v]) => setHrCounts((c) => ({ ...c, verify: v.length }))).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [can]);
  useEffect(() => {
    if (!can('rota.view')) return;
    const load = () => Promise.all([api<any[]>('/swaps?status=awaiting_manager'), api<any[]>('/cover-requests?status=open'), api<any[]>('/help-requests'),
      can('leave.approve') ? api<any[]>('/leave?status=waiting') : Promise.resolve([]), can('absence.record') ? api<any[]>('/sickness-reports') : Promise.resolve([])])
      .then(([s, c, h, l, r]) => setCounts({ swaps: s.length, cover: c.filter((x) => x.responses.some((r: any) => r.response === 'volunteered')).length, help: h.filter((x) => x.status === 'open').length,
        leave: l.length, sick: r.filter((x) => x.status === 'reported').length }))
      .catch(() => {});
    load();
    const t = setInterval(() => { load(); refreshMe(); }, 30000);
    return () => clearInterval(t);
  }, [can, refreshMe]);
  if (!me) return null;
  const roleText = me.roles.filter((r) => r.role_code !== 'STAFF').map((r) => `${r.name}${r.location_name ? ' · ' + r.location_name : ''}`).join(', ');
  const logout = async () => { await post('/auth/logout'); await refreshMe(); nav('/login'); };
  return (
    <>
      <TestBanner />
      <header className="app-header">
        <NavLink to="/" className="brand"><img src={BRAND.logo} alt="Ashmere" /><span className="brand-name">Workforce</span></NavLink>
        <HomeSwitch />
        <span className="spacer" />
        <NavLink to="/notifications" className="btn ghost bell" aria-label={`Notifications, ${me.unread} unread`}>🔔{me.unread > 0 && <span className="badge">{me.unread}</span>}</NavLink>
        {me.employee && <NavLink to="/staff" className="btn small" title="Open the Staff App as yourself">Staff App</NavLink>}
        <div className="me"><div className="avatar">{initials(me.displayName)}</div><div className="me-text"><strong>{me.displayName}</strong><span>{roleText}</span></div></div>
        <button className="btn small" onClick={logout}>Sign out</button>
      </header>
      <div className="shell">
        <nav className="sidebar" aria-label="Main">
          {can('rota.view') && (
            <div className="nav-group"><div className="nav-label">Rota</div>
              <NavLink to="/" end><span className="ico">◉</span>Dashboard</NavLink>
              <NavLink to="/rota"><span className="ico">▦</span>Weekly rota</NavLink>
              <NavLink to="/four-weeks"><span className="ico">▤</span>Four-week plan</NavLink>
              <NavLink to="/publications"><span className="ico">⎘</span>Published versions</NavLink>
            </div>
          )}
          {can('rota.view') && (
            <div className="nav-group"><div className="nav-label">Absence and cover</div>
              {can('absence.record') && <NavLink to="/sickness"><span className="ico">✚</span>Record sickness{counts.sick > 0 && <span className="count">{counts.sick}</span>}</NavLink>}
              <NavLink to="/cover"><span className="ico">⚑</span>Vacancies &amp; cover{counts.cover + counts.help > 0 && <span className="count">{counts.cover + counts.help}</span>}</NavLink>
              <NavLink to="/swaps"><span className="ico">⇄</span>Swap requests{counts.swaps > 0 && <span className="count">{counts.swaps}</span>}</NavLink>
            </div>
          )}
          {(can('leave.approve') || can('leave.view') || can('absence.view') || can('attendance.view') || can('training.view')) && (
            <div className="nav-group"><div className="nav-label">HR</div>
              {(can('leave.approve') || can('leave.view')) && <NavLink to="/holiday"><span className="ico">☀</span>Holiday{counts.leave > 0 && <span className="count">{counts.leave}</span>}</NavLink>}
              {can('absence.view') && <NavLink to="/absence"><span className="ico">✚</span>Absence{hrCounts.rtw > 0 && <span className="count">{hrCounts.rtw}</span>}</NavLink>}
              {can('attendance.view') && <NavLink to="/attendance"><span className="ico">◷</span>Attendance{hrCounts.att > 0 && <span className="count">{hrCounts.att}</span>}</NavLink>}
              {can('training.view') && <NavLink to="/training"><span className="ico">✓</span>Training{hrCounts.verify > 0 && <span className="count">{hrCounts.verify}</span>}</NavLink>}
            </div>
          )}
          {(can('review.view') || can('compliance.view') || can('policy.view') || can('recruitment.view')) && (
            <div className="nav-group"><div className="nav-label">People management</div>
              {can('review.view') && <NavLink to="/reviews"><span className="ico">◎</span>Probation &amp; reviews</NavLink>}
              {can('compliance.view') && <NavLink to="/compliance"><span className="ico">✔</span>Staff checks</NavLink>}
              {can('policy.view') && <NavLink to="/policies"><span className="ico">§</span>Policies</NavLink>}
              {can('recruitment.view') && <NavLink to="/recruitment"><span className="ico">✦</span>Recruitment</NavLink>}
            </div>
          )}
          {(can('callout.manage') || can('payroll.view') || can('payroll.consolidate') || can('employee.view')) && (
            <div className="nav-group"><div className="nav-label">People and hours</div>
              {can('employee.view') && <NavLink to="/employees"><span className="ico">☺</span>Employees</NavLink>}
              {can('callout.manage') && <NavLink to="/maintenance"><span className="ico">⚒</span>Maintenance call-outs</NavLink>}
              {(can('payroll.view') || can('payroll.consolidate') || can('payroll.export')) && <NavLink to="/payroll"><span className="ico">£</span>Payroll</NavLink>}
              {can('payroll.view') && <NavLink to="/hours"><span className="ico">◷</span>Hours &amp; pay periods</NavLink>}
            </div>
          )}
          <div className="nav-group"><div className="nav-label">Administration</div>
            {can('audit.view') && <NavLink to="/audit"><span className="ico">☰</span>Audit history</NavLink>}
            <NavLink to="/settings"><span className="ico">⚙</span>Settings &amp; permissions</NavLink>
            {can('admin.technical') && <NavLink to="/users"><span className="ico">⚿</span>User accounts</NavLink>}
          </div>
          <div className="sidebar-foot">Ashmere Workforce · prototype<br />{BRAND.company}</div>
        </nav>
        <main className="main"><Outlet /></main>
      </div>
    </>
  );
}
