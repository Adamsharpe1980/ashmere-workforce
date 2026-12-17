import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useApp } from './app-context';
import { Layout } from './components/Layout';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { RotaPage } from './pages/Rota';
import { FourWeek } from './pages/FourWeek';
import { SicknessPage } from './pages/Sickness';
import { CoverPage } from './pages/Cover';
import { SwapsPage } from './pages/Swaps';
import { MaintenancePage } from './pages/Maintenance';
import { HoursPage } from './pages/Hours';
import { PayrollPage } from './pages/Payroll';
import { EmployeesPage } from './pages/Employees';
import { EmployeePage } from './pages/EmployeeProfile';
import { HolidayPage } from './pages/Holiday';
import { Activate } from './pages/Activate';
import { PublicationsPage } from './pages/Publications';
import { AuditPage } from './pages/Audit';
import { SettingsPage } from './pages/Settings';
import { UsersPage } from './pages/Users';
import { NotificationsPage } from './pages/Notifications';
import { StaffApp } from './staff/StaffApp';
import { AttendancePage } from './pages/hr/Attendance';
import { AbsenceDetailPage, AbsencePage } from './pages/hr/Absence';
import { TrainingPage } from './pages/hr/Training';
import { CompliancePage, PoliciesPage, PolicyDetailPage, RecruitmentPage, ReviewsPage, VacancyDetailPage } from './pages/hr/People';
import { Loading } from './components/ui';

export function App() {
  const { me, loading, can } = useApp();
  const loc = useLocation();
  if (loading) return <Loading />;
  if (loc.pathname === '/activate') return <Activate />;
  if (!me) return loc.pathname === '/login' ? <Login /> : <Navigate to={`/login?next=${encodeURIComponent(loc.pathname)}`} replace />;
  if (loc.pathname.startsWith('/staff')) return <StaffApp />;
  const isManager = can('rota.view') || can('admin.technical') || can('settings.manage') || can('employee.view') || can('recruitment.view') || can('policy.view') || can('review.view') || can('compliance.view') || can('training.view');
  if (!isManager) return <Navigate to="/staff" replace />;
  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route element={<Layout />}>
        <Route path="/" element={can('rota.view') ? <Dashboard /> : can('training.view') ? <Navigate to="/training" replace /> : can('employee.view') ? <Navigate to="/employees" replace /> : can('recruitment.view') ? <Navigate to="/recruitment" replace /> : <Navigate to="/users" replace />} />
        <Route path="/rota" element={<RotaPage />} />
        <Route path="/four-weeks" element={<FourWeek />} />
        <Route path="/sickness" element={<SicknessPage />} />
        <Route path="/cover" element={<CoverPage />} />
        <Route path="/swaps" element={<SwapsPage />} />
        <Route path="/maintenance" element={<MaintenancePage />} />
        <Route path="/hours" element={<HoursPage />} />
        <Route path="/payroll" element={<PayrollPage />} />
        <Route path="/employees" element={<EmployeesPage />} />
        <Route path="/employees/:id" element={<EmployeePage />} />
        <Route path="/holiday" element={<HolidayPage />} />
        <Route path="/attendance" element={<AttendancePage />} />
        <Route path="/absence" element={<AbsencePage />} />
        <Route path="/absence/:id" element={<AbsenceDetailPage />} />
        <Route path="/training" element={<TrainingPage />} />
        <Route path="/reviews" element={<ReviewsPage />} />
        <Route path="/compliance" element={<CompliancePage />} />
        <Route path="/policies" element={<PoliciesPage />} />
        <Route path="/policies/:id" element={<PolicyDetailPage />} />
        <Route path="/recruitment" element={<RecruitmentPage />} />
        <Route path="/recruitment/:id" element={<VacancyDetailPage />} />
        <Route path="/publications" element={<PublicationsPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/users" element={<UsersPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
